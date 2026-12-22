#!/usr/bin/env python3
"""Generate AccessLobby's design-token files from design/tokens.json.

One source feeds every surface so they cannot drift:
  apps/web/app/tokens.css                                         web app and PWA
  infra/keycloak/themes/accesslobby/login/resources/css/tokens.css  sign-in pages
  infra/keycloak/themes/accesslobby/email/html/accesslobby-tokens.ftl  sign-in service emails (inline styles)
  apps/api/src/mail-tokens.ts                                     AccessLobby's own emails (inline styles)

A colour may carry a "signin" pair of values. Sign-in pages and emails use it instead of the
shared value (the owner kept the sign-in blue #1558d6 apart from the web app's #0d5ae5).

Run with no arguments to write the files, or with --check to fail when any is stale.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "design/tokens.json"
WEB = ROOT / "apps/web/app/tokens.css"
LOGIN = ROOT / "infra/keycloak/themes/accesslobby/login/resources/css/tokens.css"
EMAIL = ROOT / "infra/keycloak/themes/accesslobby/email/html/accesslobby-tokens.ftl"
MAIL = ROOT / "apps/api/src/mail-tokens.ts"
HEADER = "Generated from design/tokens.json by infra/scripts/design_tokens.py. Do not edit by hand."
HEX = re.compile(r"^#[0-9a-f]{6}$")
NAME = re.compile(r"^[a-z][a-z0-9-]*$")


def load() -> dict:
    tokens = json.loads(SOURCE.read_text())
    for name, value in tokens["color"].items():
        if not NAME.match(name):
            raise ValueError(f"token name {name!r} must be lower-case words joined by hyphens")
        for mode in ("light", "dark"):
            for source, values in (("", value), (".signin", value.get("signin", value))):
                if not HEX.match(values[mode]):
                    raise ValueError(f"color.{name}{source}.{mode} must be a lower-case #rrggbb value")
    for group in ("size", "font"):
        for name, value in tokens[group].items():
            if not NAME.match(name) or any(c in value for c in "{};<>"):
                raise ValueError(f"{group}.{name} is not a safe token")
    return tokens


def luminance(hex_value: str) -> float:
    def channel(c: float) -> float:
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
    r, g, b = (int(hex_value[i:i + 2], 16) / 255 for i in (1, 3, 5))
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)


def contrast(a: str, b: str) -> float:
    high, low = sorted((luminance(a), luminance(b)), reverse=True)
    return (high + 0.05) / (low + 0.05)


def palette(tokens: dict, surface: str) -> dict[str, dict[str, str]]:
    """Colours for one surface: "web", or "signin" for sign-in pages and emails."""
    return {name: (value.get("signin", value) if surface == "signin" else value)
            for name, value in tokens["color"].items()}


def contrast_failures(tokens: dict) -> list[str]:
    failures = []
    for surface in ("web", "signin"):
        colors = palette(tokens, surface)
        for pair in tokens["contrast"]:
            for mode in ("light", "dark"):
                ratio = contrast(colors[pair["text"]][mode], colors[pair["on"]][mode])
                if ratio < pair["min"]:
                    failures.append(f"{surface} {mode}: {pair['text']} on {pair['on']} is {ratio:.2f}:1, "
                                    f"needs {pair['min']}:1")
    return failures


def declarations(tokens: dict, mode: str, indent: str, include_static: bool, surface: str = "web") -> str:
    lines = [f"{indent}--color-{name}: {value[mode]};" for name, value in palette(tokens, surface).items()]
    if include_static:
        lines += [f"{indent}--{name}: {value};" for name, value in tokens["size"].items()]
        lines += [f"{indent}--font-{name}: {value};" for name, value in tokens["font"].items()]
    return "\n".join(lines)


def web_css(tokens: dict) -> str:
    # The web app has a manual theme switch (data-theme) and otherwise follows the system.
    return (
        f"/* {HEADER} */\n"
        f":root {{\n{declarations(tokens, 'light', '  ', True)}\n}}\n\n"
        f":root[data-theme=\"dark\"] {{\n{declarations(tokens, 'dark', '  ', False)}\n}}\n\n"
        "@media (prefers-color-scheme: dark) {\n"
        f"  :root:not([data-theme=\"light\"]) {{\n{declarations(tokens, 'dark', '    ', False)}\n  }}\n}}\n"
    )


def login_css(tokens: dict) -> str:
    # Sign-in pages have no theme switch: they follow the system setting.
    return (
        f"/* {HEADER} */\n"
        f":root {{\n{declarations(tokens, 'light', '  ', True, 'signin')}\n}}\n\n"
        "@media (prefers-color-scheme: dark) {\n"
        f"  :root {{\n{declarations(tokens, 'dark', '    ', False, 'signin')}\n  }}\n}}\n"
    )


def email_ftl(tokens: dict) -> str:
    # Mail apps drop custom properties, so emails get plain values to write into inline styles.
    def mapping(mode: str) -> str:
        return ", ".join(f'"{name}": "{value[mode]}"' for name, value in palette(tokens, "signin").items())
    font = tokens["font"]["family-email"].replace('"', "'")
    return (
        f"<#-- {HEADER} -->\n"
        f"<#assign light = {{{mapping('light')}}}>\n"
        f"<#assign dark = {{{mapping('dark')}}}>\n"
        f"<#assign font = \"{font}\">\n"
    )


def mail_ts(tokens: dict) -> str:
    # Only what the email layout uses, so an unrelated colour change does not touch the API.
    names = ("canvas", "surface", "text", "text-muted", "border-strong", "action-primary", "on-action-primary")
    colors = palette(tokens, "signin")

    def mapping(mode: str) -> str:
        return ", ".join(f"'{name}': '{colors[name][mode]}'" for name in names)
    font = tokens["font"]["family-email"].replace('"', "'")
    return (
        f"// {HEADER}\n"
        f"export const light = {{ {mapping('light')} }} as const;\n"
        f"export const dark = {{ {mapping('dark')} }} as const;\n"
        f"export const font = \"{font}\";\n"
    )


def outputs(tokens: dict) -> dict[Path, str]:
    return {WEB: web_css(tokens), LOGIN: login_css(tokens), EMAIL: email_ftl(tokens),
            MAIL: mail_ts(tokens)}


def main(argv: list[str]) -> int:
    tokens = load()
    failures = contrast_failures(tokens)
    if failures:
        print("Contrast below WCAG 2.2 AA:\n  " + "\n  ".join(failures), file=sys.stderr)
        return 1
    stale = []
    for path, text in outputs(tokens).items():
        if "--check" in argv:
            if not path.exists() or path.read_text() != text:
                stale.append(str(path.relative_to(ROOT)))
        else:
            path.write_text(text)
    if stale:
        print("Stale token files, run python3 infra/scripts/design_tokens.py:\n  " + "\n  ".join(stale), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
