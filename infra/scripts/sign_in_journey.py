#!/usr/bin/env python3
"""Sign in to AccessLobby as a person would, over HTTP only (ADR 036).

Without credentials it stops at the sign-in form. With a dedicated, unprivileged
test account (SYNTHETIC_USERNAME and SYNTHETIC_PASSWORD) it signs in, opens the
account page and signs out everywhere, so no session is left behind. Output names
the step only: never a URL, cookie, token, account or page content.
"""
import argparse
from html.parser import HTMLParser
from http.cookiejar import CookieJar, DefaultCookiePolicy
import json
import os
import sys
import time
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlencode, urljoin, urlsplit
from urllib.request import HTTPCookieProcessor, Request, build_opener

if __package__:
    from .staging_preflight import MAX_BODY, USER_AGENT, NoRedirect, checked_url
else:
    from staging_preflight import MAX_BODY, USER_AGENT, NoRedirect, checked_url

REDIRECTS = {301, 302, 303, 307, 308}


class StepFailed(Exception):
    pass


class Forms(HTMLParser):
    """Forms with their action and the names and values of their fields."""

    def __init__(self, html):
        super().__init__()
        self.forms = []
        self.open = False
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if tag == "form":
            self.forms.append({"id": values.get("id"), "action": values.get("action") or "", "fields": {}})
            self.open = True
        elif self.open and tag in {"input", "button"} and values.get("name"):
            self.forms[-1]["fields"][values["name"]] = values.get("value") or ""

    def handle_endtag(self, tag):
        if tag == "form":
            self.open = False


class Browser:
    def __init__(self, web, issuer):
        self.web, self.issuer = web, issuer
        self.iam = issuer.split("/realms/")[0]
        # checked_url allows plain HTTP only on loopback, where browsers also send Secure cookies.
        policy = DefaultCookiePolicy(secure_protocols=("https", urlsplit(issuer).scheme))
        self.opener = build_opener(NoRedirect, HTTPCookieProcessor(CookieJar(policy)))

    def ours(self, url):
        parsed = urlsplit(url)
        return f"{parsed.scheme}://{parsed.netloc}" in {self.web, self.iam}

    def open(self, url, form=None):
        if not self.ours(url):
            raise StepFailed("left_accesslobby")
        headers = {"User-Agent": USER_AGENT, "Accept": "text/html"}
        if form is not None:
            parsed = urlsplit(url)
            headers["Origin"] = f"{parsed.scheme}://{parsed.netloc}"
        request = Request(url, headers=headers, data=None if form is None else urlencode(form).encode())
        try:
            response = self.opener.open(request, timeout=20)
        except HTTPError as error:
            response = error
        except OSError:
            raise StepFailed("no_response") from None
        with response:
            return response.status, response.headers.get("Location"), response.read(MAX_BODY).decode("utf-8", "replace")

    def follow(self, url, form=None):
        """Follow redirects between the two AccessLobby origins; return the final page."""
        for _ in range(10):
            status, location, html = self.open(url, form)
            if status not in REDIRECTS or not location:
                if status != 200:
                    raise StepFailed(f"http_{status}")
                return url, html
            url, form = urljoin(url, location), None
            # The web app reports a failed sign-in as /?error=...
            if url.startswith(self.web + "/") and "error" in parse_qs(urlsplit(url).query):
                raise StepFailed("sign_in_error")
        raise StepFailed("too_many_redirects")


def journey(web, issuer, username=None, password=None):
    browser = Browser(web, issuer)
    steps = []

    def step(name, work):
        started = time.monotonic()
        entry = {"step": name, "passed": False}
        steps.append(entry)
        try:
            result = work()
            entry["passed"] = True
            return result
        except StepFailed as error:
            entry["reason"] = error.args[0]
            raise
        finally:
            entry["durationMs"] = round((time.monotonic() - started) * 1000)

    def sign_in_form():
        url, html = browser.follow(web + "/auth/login?" + urlencode({"returnTo": "/identity"}))
        form = next((form for form in Forms(html).forms if form["id"] == "kc-form-login"), None)
        if not url.startswith(issuer + "/") or not form or not {"username", "password"} <= set(form["fields"]):
            raise StepFailed("sign_in_form_missing")
        return urljoin(url, form["action"])

    def sign_in(action):
        url, html = browser.follow(action, {"username": username, "password": password, "credentialId": ""})
        if url.startswith(issuer + "/"):
            # Wrong password, a second step or a required page: this account cannot finish.
            raise StepFailed("not_accepted")
        return url

    def account_page():
        url, html = browser.follow(web + "/identity")
        if urlsplit(url).path != "/identity" or 'href="/sign-out"' not in html:
            raise StepFailed("not_signed_in")

    def sign_out():
        url, html = browser.follow(web + "/auth/logout", {"scope": "all"})
        if url.startswith(issuer + "/"):
            # Keycloak asks for confirmation when no ID token hint is sent.
            form = next((form for form in Forms(html).forms if "session_code" in form["fields"]), None)
            if not form:
                raise StepFailed("sign_out_form_missing")
            browser.follow(urljoin(url, form["action"]), form["fields"])
        # Signed out everywhere: starting again must show the form, not a silent sign-in.
        sign_in_form()

    signed_in = False
    try:
        action = step("sign_in_page", sign_in_form)
        if username:
            step("sign_in", lambda: sign_in(action))
            signed_in = True
            step("account_page", account_page)
    except StepFailed:
        pass
    if signed_in:
        try:
            step("sign_out", sign_out)
        except StepFailed:
            pass
    return {"contract": "accesslobby.sign-in-journey.v1", "account": bool(username),
            "steps": steps, "passed": all(entry["passed"] for entry in steps)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--web-origin", required=True)
    parser.add_argument("--issuer", required=True)
    args = parser.parse_args()
    username, password = os.environ.get("SYNTHETIC_USERNAME") or None, os.environ.get("SYNTHETIC_PASSWORD") or None
    if (username is None) != (password is None):
        raise SystemExit("Set both SYNTHETIC_USERNAME and SYNTHETIC_PASSWORD, or neither")
    report = journey(checked_url(args.web_origin, origin=True), checked_url(args.issuer, origin=False), username, password)
    print(json.dumps(report))
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
