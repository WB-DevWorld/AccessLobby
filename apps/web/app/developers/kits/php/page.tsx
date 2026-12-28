import { PublicNavigationLink as Link } from '@/components/browsing-preferences';
import { Code, DeveloperPage } from '@/components/developer-docs';

export const metadata = { title: 'Code kit for PHP', description: 'Ready-made AccessLobby sign-in for Laravel and plain PHP apps.' };

export default function PhpKit() {
  return <DeveloperPage current="/developers/kits/php" title="Code kit for PHP"
    lede="Sign-in, session checks and sign-out for Laravel and plain PHP apps, with every check in the guide already done.">
    <p>Running WordPress? Use the <Link href="/developers/wordpress">WordPress plugin</Link> instead.</p>
    <section id="install"><h2>1. Install it</h2>
      <p>You need PHP 8.3 or newer and Composer. The kit is not on Packagist yet, so get our source next to your project, then run this in your project:</p>
      <Code label="Install commands">{`git clone --depth 1 https://github.com/wb-devworld/accesslobby ../accesslobby
composer config repositories.accesslobby '{"type": "path", "url": "../accesslobby/packages/php-kit", "options": {"symlink": false}}'
composer require accesslobby/php-kit`}</Code></section>

    <section id="settings"><h2>2. Add your settings</h2>
      <Code label="Environment settings">{`ACCESSLOBBY_ISSUER={issuer}
ACCESSLOBBY_API={api}
ACCESSLOBBY_CLIENT_ID=your-client-id
APP_ORIGIN=https://your-app.example`}</Code>
      <p>The issuer and API are on the <Link href="/developers">overview page</Link>. Register <code>https://your-app.example/auth/callback</code> as your callback address and <code>https://your-app.example/</code> as your sign-out return address.</p></section>

    <section id="laravel"><h2>3. Laravel</h2>
      <p>Read the settings in <code>config/accesslobby.php</code>:</p>
      <Code label="config/accesslobby.php">{`<?php

return [
    'issuer' => env('ACCESSLOBBY_ISSUER'),
    'api' => env('ACCESSLOBBY_API'),
    'client_id' => env('ACCESSLOBBY_CLIENT_ID'),
    'origin' => env('APP_ORIGIN'),
];`}</Code>
      <p>Set up the kit in the <code>register</code> method of <code>app/Providers/AppServiceProvider.php</code>:</p>
      <Code label="app/Providers/AppServiceProvider.php">{`use AccessLobby\\Kit\\{AccessLobby, LaravelSession, Person};

$this->app->singleton(AccessLobby::class, fn () => new AccessLobby(
    issuer: config('accesslobby.issuer'),
    api: config('accesslobby.api'),
    clientId: config('accesslobby.client_id'),
    origin: config('accesslobby.origin'),
    store: new LaravelSession(fn () => request()->session()),
    // Find or create your own user by $person->id, never by email.
    onSignIn: fn (Person $person) => ['userId' => findOrCreateUser($person)],
));`}</Code>
      <p>Add the sign-in routes and use the session in <code>routes/web.php</code>:</p>
      <Code label="routes/web.php">{`use AccessLobby\\Kit\\AccessLobby;
use Illuminate\\Http\\Request;

Route::match(['get', 'post'], '/auth/{step}', function (Request $request, AccessLobby $accessLobby, string $step) {
    $reply = $accessLobby->handle($step, $request->method(), $request->query(), $request->post(), $request->header('Origin'));
    return response($reply->body, $reply->status, $reply->headers);
});

Route::get('/reports', function (AccessLobby $accessLobby) {
    $session = $accessLobby->session();
    if ($session->state === 'signed-out') return redirect('/auth/sign-in?returnTo=/reports');
    if ($session->state === 'unavailable') return response('Please try again soon.', 503);
    $session->person->id;     // lasting AccessLobby ID
    $session->data['userId']; // what onSignIn returned
});`}</Code>
      <p>Keep Laravel’s sessions on the server: database, file or Redis, not the <code>cookie</code> driver.</p></section>

    <section id="php"><h2>4. Plain PHP</h2>
      <p>Make the kit once, for example in <code>accesslobby.php</code>. It keeps the sign-in in PHP’s own session:</p>
      <Code label="accesslobby.php">{`<?php
require __DIR__ . '/vendor/autoload.php';

$accessLobby = new AccessLobby\\Kit\\AccessLobby(
    issuer: getenv('ACCESSLOBBY_ISSUER'),
    api: getenv('ACCESSLOBBY_API'),
    clientId: getenv('ACCESSLOBBY_CLIENT_ID'),
    origin: getenv('APP_ORIGIN'),
);`}</Code>
      <p>Answer the three addresses:</p>
      <Code label="Routes in plain PHP">{`GET  /auth/sign-in   $accessLobby->serve('sign-in');
GET  /auth/callback  $accessLobby->serve('callback');
POST /auth/sign-out  $accessLobby->serve('sign-out');`}</Code>
      <p>In each page that needs a person, call <code>$accessLobby-&gt;session()</code> before you print anything, and use it as in the Laravel example. There is a complete small app in the kit’s <code>examples</code> folder.</p></section>

    <section id="sign-out"><h2>5. Add the sign-out buttons</h2>
      <Code label="Sign-out form">{`<form method="post" action="/auth/sign-out">
  <button>Sign out of this app</button>
  <button name="everywhere" value="1">Sign out of AccessLobby and connected apps</button>
</form>`}</Code>
      <p>In Laravel, add <code>@csrf</code> inside the form.</p></section>

    <section id="organization"><h2>6. If your app works for organizations</h2>
      <p>People choose one organization to share with your app, or none. Add <code>website: &apos;https://accesslobby.com&apos;</code> to the settings to read it:</p>
      <Code label="Using the organization">{`$organization = $session->organization;
if ($organization['state'] === 'chosen' && $organization['status'] === 'active') {
    // $organization['id'], $organization['name'] and $organization['role']
}
if (in_array($organization['state'], ['not_chosen', 'ended'])) {
    // Show a link to $organization['chooseUrl']
}`}</Code>
      <p>The states mean the same as in the <Link href="/developers/kits#organization">Node.js kit</Link>.</p></section>

    <section id="fresh"><h2>7. Ask for the password again</h2>
      <p>Send the person to <code>/auth/sign-in?fresh=1</code> before something sensitive. They enter their password or use their passkey, even if they are already signed in to AccessLobby. The kit refuses the return if they did not. Check that <code>$session-&gt;person-&gt;id</code> is still the person you expect. <code>$session-&gt;signedInAt</code> tells you when the person last did this.</p></section>

    <section id="existing"><h2>8. Connect accounts you already have</h2>
      <p>For an app that had its own sign-in first. Each person proves both accounts, sees them side by side and says yes. Read <Link href="/developers/moving">Move your users in</Link> first: it has the table for the links and the whole plan.</p>
      <Code label="Connecting an account in PHP">{`use AccessLobby\\Kit\\{Person, SignInError};

$account = "$oldSessionId:$oldUserId"; // your old sign-in

// A button for someone signed in the old way
$reply = $accessLobby->connect($account, '/account/connect');

// The page /account/connect: show both accounts and ask
$waiting = $accessLobby->pendingConnection($account);
$waiting?->person->email; // null when nothing waits: offer the button again

// The form on that page sends a POST
$save = function (Person $person) use ($oldUserId) {
    if (!addLink($oldUserId, $person)) {
        throw new SignInError('already_connected', 'link_exists');
    }
    return ['userId' => $oldUserId]; // becomes $session->data
};
$reply = $accessLobby->finishConnection($method, $originHeader, $account, $save, '/account');`}</Code>
      <p>Send <code>$reply</code> as in the routes above. In plain PHP, that is <code>$reply-&gt;send()</code>.</p>
      <ul>
        <li>Give <code>account</code> your old session’s ID and the user’s ID, read on your server. If either changes on the way, nothing is connected.</li>
        <li>Nothing is saved before the person says yes. They have 10 minutes. The first step always asks for their password or passkey again.</li>
        <li><code>$save</code> must refuse a second link, for the user and for the person, in one database transaction. If the same link is already there, let it succeed: people press twice. A second press can still show “This sign-in took too long”; the link is saved.</li>
        <li>Write a line in your security log when you save.</li>
      </ul></section>

    <section id="more"><h2>9. Several apps on one host name, and guests who bought</h2>
      <ul>
        <li>For an app under a path, add <code>store: new PhpSession(name: &apos;shop&apos;, path: &apos;/shop&apos;)</code> and a <code>callbackPath</code> inside that path. Each app needs its own registration.</li>
        <li>To offer an account after buying as a guest, call <code>$accessLobby-&gt;signIn([&apos;create&apos; =&gt; &apos;1&apos;], $order-&gt;email)</code>. The rules are the same as for the <Link href="/developers/kits#after-buying">Node.js kit</Link>.</li>
      </ul></section>

    <section id="limits"><h2>Good to know</h2>
      <ul>
        <li>The browser gets only your session cookie, never a token.</li>
        <li>A session lasts about 15 minutes. After that, <code>/auth/sign-in</code> normally renews it without a password.</li>
        <li>If you run several servers, they must share one session store.</li>
        <li>Your session cookie must be <code>SameSite=Lax</code>. With <code>Strict</code>, sign-in cannot finish.</li>
        <li>To prove it is your app, set <code>privateKey</code> and <Link href="/developers/connect#keys">register its public half</Link>.</li>
      </ul>
      <p>Run the <Link href="/developers/connect#before-live">checks before you go live</Link>.</p></section>
  </DeveloperPage>;
}
