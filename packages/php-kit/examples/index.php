<?php

/** A whole app with AccessLobby sign-in, in plain PHP. Send every address to this file. */

declare(strict_types=1);

use AccessLobby\Kit\AccessLobby;
use AccessLobby\Kit\SignInError;

require __DIR__ . '/vendor/autoload.php';

$keyFile = getenv('ACCESSLOBBY_PRIVATE_KEY_FILE');
$accessLobby = new AccessLobby(
    issuer: (string) getenv('ACCESSLOBBY_ISSUER'),
    api: (string) getenv('ACCESSLOBBY_API'),
    clientId: (string) getenv('ACCESSLOBBY_CLIENT_ID'),
    origin: (string) getenv('APP_ORIGIN'),
    privateKey: $keyFile ? (string) file_get_contents($keyFile) : null,
    onError: static fn (SignInError $error) => error_log("sign_in $error->kind $error->reason $error->requestId"),
);

$path = (string) parse_url((string) $_SERVER['REQUEST_URI'], PHP_URL_PATH);
if (preg_match('#^/auth/(sign-in|callback|sign-out)$#D', $path, $found)) {
    $accessLobby->serve($found[1]);
    exit;
}

$session = $accessLobby->session();
header('Cache-Control: no-store');
if ($path !== '/') {
    http_response_code(404);
    $page = '<h1>Not found</h1>';
} elseif ($session->state === 'unavailable') {
    http_response_code(503);
    $page = '<h1>Please try again soon</h1><p>We could not check your sign-in.</p>';
} elseif ($session->person === null) {
    $page = '<h1>Welcome</h1><p><a href="/auth/sign-in">Sign in with AccessLobby</a></p>';
} else {
    // Your own rules decide what this person may do. Signing in gives them no role.
    $page = "<h1>Signed in</h1><p>Your ID here: <code>{$session->person->id}</code></p>
        <form method=\"post\" action=\"/auth/sign-out\"><button>Sign out of this app</button> <button name=\"everywhere\" value=\"1\">Sign out of AccessLobby too</button></form>";
}
echo "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><title>Example</title><main>$page</main></html>";
