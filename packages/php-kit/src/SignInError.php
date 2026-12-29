<?php

declare(strict_types=1);

namespace AccessLobby\Kit;

/** `kind` separates "no access" from "try again"; `reason` is a fixed word that is safe to log. */
final class SignInError extends \RuntimeException
{
    /** What to tell the person, by kind: status, title and text. */
    private const array OUTCOMES = [
        'denied' => [403, 'You do not have access yet', 'You are signed in to AccessLobby, but this app has not let you in. Ask the people who run it.'],
        'suspended' => [403, 'Your AccessLobby account is suspended', 'You cannot sign in to this app for now. Contact AccessLobby support.'],
        'signup_closed' => [403, 'This app is not taking new members', 'You are signed in to AccessLobby, but sign-up for this app is closed.'],
        'ended' => [401, 'Your sign-in ended', 'It ended before we could finish. Please sign in again.'],
        'expired' => [400, 'This sign-in took too long', 'It was already finished, or it was open too long. Please sign in again.'],
        'cancelled' => [400, 'Sign-in was not finished', 'Nothing was changed. You can try again.'],
        'not_fresh' => [400, 'Please sign in once more', 'This page needs you to enter your password or use your passkey again. Go back and try once more.'],
        'already_connected' => [409, 'That account is already connected', 'One of these two accounts is connected to a different one. Nothing was changed. Sign in with the other account, or ask the people who run this app.'],
        'busy' => [429, 'Too many tries', 'Please wait a minute, then try again.'],
        'unavailable' => [503, 'Sign-in is not available right now', 'We could not reach the sign-in service. This does not affect your access. Please try again soon.'],
        'signed_in_elsewhere' => [503, 'You are signed out of this app only', 'We could not reach AccessLobby, so other apps in this browser may still be signed in. Open AccessLobby and sign out there.'],
        'setup' => [500, 'This app’s sign-in is not set up correctly', 'Please tell the people who run this app.'],
    ];

    private const array REFUSALS = [
        'application_entry_denied' => 'denied', 'application_unavailable' => 'setup', 'application_signup_closed' => 'signup_closed', 'identity_suspended' => 'suspended',
        'invalid_peer_session' => 'denied', 'unauthorized' => 'setup', 'session_ended' => 'ended', 'missing_session' => 'setup',
        'session_receipt_limit' => 'busy', 'request_budget_exceeded' => 'busy', 'session_receipt_unavailable' => 'setup',
    ];

    public readonly int $status;
    public readonly string $title;
    public readonly string $detail;

    /** `getPrevious()` is your own error from `onSignIn` or `save`, if there was one. It may hold private data. */
    public function __construct(public readonly string $kind, public readonly string $reason, public readonly ?string $requestId = null, ?\Throwable $previous = null)
    {
        [$this->status, $this->title, $this->detail] = self::OUTCOMES[$kind];
        parent::__construct("Sign-in $kind: $reason", 0, $previous);
    }

    /** @param array<mixed> $body */
    public static function fromApi(int $status, array $body): self
    {
        $code = is_string($body['error'] ?? null) && preg_match('/^[a-z_]{1,64}$/D', $body['error']) ? $body['error'] : 'unexpected_reply';
        $id = is_string($body['requestId'] ?? null) && preg_match('/^[A-Za-z0-9_-]{1,80}$/D', $body['requestId']) ? $body['requestId'] : null;
        return new self($status >= 500 ? 'unavailable' : self::REFUSALS[$code] ?? ($status === 429 ? 'busy' : 'setup'), $code, $id);
    }

    public function page(): Reply
    {
        $id = $this->requestId === null ? '' : "<p>Request ID: <code>{$this->requestId}</code></p>";
        return new Reply($this->status, ['Content-Type' => 'text/html; charset=utf-8', 'Cache-Control' => 'no-store', 'Referrer-Policy' => 'no-referrer'], <<<HTML
            <!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>{$this->title}</title>
            <style>:root{color-scheme:light dark}body{font:1rem/1.6 system-ui,sans-serif;max-width:34rem;margin:15vh auto;padding:0 1.25rem}a{display:inline-block;padding:.6rem 0}</style>
            <main><h1>{$this->title}</h1><p>{$this->detail}</p>{$id}<p><a href="/">Go to the start page</a></p></main></html>
            HTML);
    }
}
