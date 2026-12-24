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

    <section id="limits"><h2>Good to know</h2>
      <ul>
        <li>The browser gets only your session cookie, never a token.</li>
        <li>A session lasts about 15 minutes. After that, <code>/auth/sign-in</code> normally renews it without a password.</li>
        <li>If you run several servers, they must share one session store.</li>
        <li>Your session cookie must be <code>SameSite=Lax</code>. With <code>Strict</code>, sign-in cannot finish.</li>
        <li>To prove it is your app, set <code>privateKey</code> and <Link href="/developers/connect#keys">register its public half</Link>.</li>
      </ul>
      <p>The kit does not link accounts your app already has. Follow <Link href="/developers/connect#existing">Link existing accounts</Link> for that, and run the <Link href="/developers/connect#before-live">checks before you go live</Link>.</p></section>
  </DeveloperPage>;
}
