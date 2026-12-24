import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { Code, DeveloperPage } from '@/components/developer-docs';

export const metadata = { title: 'Code kit for Python', description: 'Ready-made AccessLobby sign-in for Flask, Django and FastAPI apps.' };

export default function PythonKit() {
  return <DeveloperPage current="/developers/kits/python" title="Code kit for Python"
    lede="Sign-in, session checks and sign-out for Flask, Django and FastAPI apps, with every check in the guide already done.">
    <section id="install"><h2>1. Install it</h2>
      <p>You need Python 3.11 or newer. The kit is not on PyPI yet, so install it from our source:</p>
      <Code label="Install command">{`pip install "accesslobby-kit @ git+https://github.com/wb-devworld/accesslobby#subdirectory=packages/python-kit"`}</Code></section>

    <section id="settings"><h2>2. Add your settings</h2>
      <Code label="Environment settings">{`ACCESSLOBBY_ISSUER={issuer}
ACCESSLOBBY_API={api}
ACCESSLOBBY_CLIENT_ID=your-client-id
APP_ORIGIN=https://your-app.example
COOKIE_SECRET={random, at least 32 characters}`}</Code>
      <p>The issuer and API are on the <Link href="/developers">overview page</Link>. Register <code>https://your-app.example/auth/callback</code> as your callback address and <code>https://your-app.example/</code> as your sign-out return address.</p>
      <p>Make the cookie secret with <code>openssl rand -base64 32</code>. Changing it signs everyone out.</p>
      <p>Then make the kit once, in a file such as <code>signin.py</code>:</p>
      <Code label="signin.py">{`import os
from accesslobby_kit import AccessLobby

def on_sign_in(person, organization):
    # Find or create your own user by person.id, never by email.
    return {"user_id": find_or_create_user(person)}

kit = AccessLobby(
    issuer=os.environ["ACCESSLOBBY_ISSUER"],
    api=os.environ["ACCESSLOBBY_API"],
    client_id=os.environ["ACCESSLOBBY_CLIENT_ID"],
    origin=os.environ["APP_ORIGIN"],
    cookie_secret=os.environ["COOKIE_SECRET"],
    on_sign_in=on_sign_in,
)`}</Code></section>

    <section id="flask"><h2>3. Flask</h2>
      <Code label="Flask">{`from accesslobby_kit.flask import accesslobby_blueprint
from flask import redirect, request
from signin import kit

app.register_blueprint(accesslobby_blueprint(kit))

@app.get("/reports")
def reports():
    session = kit.session(request.cookies)
    if session.state == "signed-out":
        return redirect("/auth/sign-in?returnTo=/reports")
    if session.state == "unavailable":
        return "Please try again soon.", 503
    session.person.id        # lasting AccessLobby ID
    session.data["user_id"]  # what on_sign_in returned`}</Code></section>

    <section id="django"><h2>4. Django</h2>
      <p>Add the sign-in addresses in <code>urls.py</code>:</p>
      <Code label="urls.py">{`from accesslobby_kit.django import accesslobby_view
from signin import kit

urlpatterns = [
    path("auth/<str:step>", accesslobby_view(kit)),
]`}</Code>
      <p>In a view, call <code>kit.session(request.COOKIES)</code> and use it as in the Flask example.</p></section>

    <section id="fastapi"><h2>5. FastAPI</h2>
      <Code label="FastAPI">{`from accesslobby_kit.fastapi import accesslobby_router
from fastapi import Request
from signin import kit

app.include_router(accesslobby_router(kit))

@app.get("/reports")
def reports(request: Request):  # def, not async def
    session = kit.session(request.cookies)`}</Code>
      <p>Use the session as in the Flask example. It sometimes waits for AccessLobby, so call it from a plain <code>def</code>, which FastAPI runs in a thread.</p></section>

    <section id="sign-out"><h2>6. Add the sign-out buttons</h2>
      <Code label="Sign-out form">{`<form method="post" action="/auth/sign-out">
  <button>Sign out of this app</button>
  <button name="everywhere" value="1">Sign out of AccessLobby and connected apps</button>
</form>`}</Code>
      <p>In Django, add <code>{'{% csrf_token %}'}</code> inside the form.</p></section>

    <section id="organization"><h2>7. If your app works for organizations</h2>
      <p>People choose one organization to share with your app, or none. Add <code>website=&quot;https://accesslobby.com&quot;</code> to the settings to read it:</p>
      <Code label="Using the organization">{`organization = session.organization
if organization["state"] == "chosen" and organization["status"] == "active":
    ...  # organization["id"], organization["name"] and organization["role"]
if organization["state"] in ("not_chosen", "ended"):
    ...  # Show a link to organization["choose_url"]`}</Code>
      <p>The states mean the same as in the <Link href="/developers/kits#organization">Node.js kit</Link>.</p></section>

    <section id="limits"><h2>Good to know</h2>
      <ul>
        <li>The browser gets one encrypted cookie that scripts cannot read. It never gets a token.</li>
        <li>A session lasts about 15 minutes. After that, <code>/auth/sign-in</code> normally renews it without a password.</li>
        <li>Keep what <code>on_sign_in</code> returns small, such as an ID. It is stored in the cookie.</li>
        <li>“Sign out of this app” removes the cookie from that browser. If you run several server processes, a stolen copy of the cookie could work on another one until the session runs out. Signing out of AccessLobby ends every copy within 30 seconds.</li>
        <li>To prove it is your app, set <code>private_key</code> and <Link href="/developers/connect#keys">register its public half</Link>.</li>
      </ul>
      <p>The kit does not link accounts your app already has. Follow <Link href="/developers/connect#existing">Link existing accounts</Link> for that, and run the <Link href="/developers/connect#before-live">checks before you go live</Link>.</p></section>
  </DeveloperPage>;
}
