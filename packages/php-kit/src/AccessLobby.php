<?php

declare(strict_types=1);

namespace AccessLobby\Kit;

use Firebase\JWT\BeforeValidException;
use Firebase\JWT\ExpiredException;
use Firebase\JWT\JWK;
use Firebase\JWT\JWT;

/**
 * AccessLobby sign-in for a PHP app (DEV-008). It keeps no tokens: after the
 * checks, your server's session holds the person's ID and the session receipt.
 */
final class AccessLobby
{
    private const string UUID = '/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iD';
    private const int FLOW_SECONDS = 1800;
    /** How long someone may look at "connect these two accounts?" before saying yes. */
    private const int CONNECT_SECONDS = 600;
    private const int LONGEST_CHECK_SECONDS = 30;
    private const int LONGEST_GRACE_SECONDS = 90;
    private const int RETRY_SECONDS = 15;

    private readonly string $issuer;
    /** @var non-empty-string */
    private readonly string $api;
    private readonly string $origin;
    private readonly ?string $website;
    private readonly SessionStore $store;
    /** @var \Closure(non-empty-string, non-empty-string, list<string>, ?string, int): array{int, string} */
    private readonly \Closure $http;
    /** @var \Closure(): int */
    private readonly \Closure $now;

    /**
     * @param string $origin Your app's own address, for example https://app.example.com
     * @param ?string $privateKey PKCS #8 PEM of the key registered in developer tools
     * @param ?string $logoutUri The registered sign-out return address, if it is not `$origin/`
     * @param ?string $website The AccessLobby website. Set it to read the one organization the person chose to share
     * @param null|\Closure(Person, ?array<string, ?string>, array{signedInAt: ?\DateTimeImmutable, fresh: bool}): mixed $onSignIn Find or create your user. What it returns comes back as `$session->data`
     * @param null|\Closure(SignInError): mixed $onError For your log: `kind`, `reason` and `requestId` are safe, `getPrevious()` may not be
     * @param null|\Closure(SignInError): Reply $errorPage Your own page
     * @param null|callable(non-empty-string, non-empty-string, list<string>, ?string, int): array{int, string} $http
     * @param null|callable(): int $now
     */
    public function __construct(
        string $issuer,
        string $api,
        private readonly string $clientId,
        string $origin,
        #[\SensitiveParameter] private readonly ?string $privateKey = null,
        private readonly string $callbackPath = '/auth/callback',
        private readonly ?string $logoutUri = null,
        private readonly string $signedOutPath = '/',
        ?string $website = null,
        private readonly ?\Closure $onSignIn = null,
        private readonly ?\Closure $onError = null,
        private readonly ?\Closure $errorPage = null,
        ?SessionStore $store = null,
        ?callable $http = null,
        ?callable $now = null,
    ) {
        $this->issuer = self::address($issuer, 'issuer', false);
        $this->api = self::address($api, 'api', true);
        $this->origin = self::address($origin, 'origin', true);
        $this->website = $website === null ? null : self::address($website, 'website', true);
        if (!preg_match('/^[a-z0-9_-]{1,80}$/D', $clientId)) {
            throw new \InvalidArgumentException('AccessLobby: clientId is missing or malformed');
        }
        foreach (['callbackPath' => $callbackPath, 'signedOutPath' => $signedOutPath] as $name => $path) {
            if (self::localPath($path) !== $path) {
                throw new \InvalidArgumentException("AccessLobby: $name must be a path");
            }
        }
        $this->store = $store ?? new PhpSession(str_starts_with($this->origin, 'https:'));
        $this->http = \Closure::fromCallable($http ?? new Http());
        $this->now = \Closure::fromCallable($now ?? time(...));
    }

    /** Only a path on this app. Anything else could send the person to another site. */
    public static function localPath(mixed $value): string
    {
        if (!is_string($value) || strlen($value) > 1000 || !preg_match('#^/(?![/\\\\])[^\\\\\x00-\x20\x7f]*$#D', $value)) {
            return '/';
        }
        // A browser resolves dots, and "/..//other.example" would become "//other.example".
        return preg_match('~^[^?#]*(//|/\.{1,2}(/|$|[?#])|%2e)~i', $value) ? '/' : $value;
    }

    // ---- The three addresses ----

    /** For plain PHP: answer the current request. `$step` is `sign-in`, `callback` or `sign-out`. */
    public function serve(string $step): void
    {
        $this->handle($step, $_SERVER['REQUEST_METHOD'] ?? 'GET', $_GET, $_POST, $_SERVER['HTTP_ORIGIN'] ?? null)->send();
    }

    /**
     * @param array<mixed> $query
     * @param array<mixed> $form
     */
    public function handle(string $step, string $method, array $query, array $form, ?string $origin): Reply
    {
        return match (true) {
            $step === 'sign-in' && $method === 'GET' => $this->signIn($query),
            $step === 'callback' && $method === 'GET' => $this->callback($query),
            $step === 'sign-out' => $this->signOut($method, $form, $origin),
            default => new Reply(404, ['Content-Type' => 'text/plain'], 'Not found'),
        };
    }

    /**
     * Send the person to AccessLobby. `returnTo=/path` brings them back there; `create=1` opens "Create account";
     * `fresh=1` asks for the password or passkey again, before a sensitive step.
     *
     * @param array<mixed> $query
     * @param ?string $email Fills in the address, for a shopper who already typed it. It proves nothing. Take it from your server, never from the page's address
     */
    public function signIn(array $query = [], ?string $email = null): Reply
    {
        try {
            $email = $email !== null && strlen($email) <= 254 && preg_match('/^[^\s@]+@[^\s@]+$/Du', $email) ? $email : null;
            return $this->begin(['returnTo' => self::localPath($query['returnTo'] ?? '/')], ($query['fresh'] ?? null) === '1',
                (($query['create'] ?? null) === '1' ? ['prompt' => 'create'] : []) + ($email === null ? [] : ['login_hint' => $email]));
        } catch (\Throwable $error) {
            return $this->failed($error);
        }
    }

    /**
     * The registered callback address. Checks everything, then starts the session.
     *
     * @param array<mixed> $query
     */
    public function callback(array $query): Reply
    {
        try {
            return $this->finish($query);
        } catch (\Throwable $error) {
            return $this->failed($error);
        }
    }

    /**
     * POST only. Ends the session in this app; with the form field `everywhere=1`, the AccessLobby sign-in in this browser too.
     *
     * @param array<mixed> $form
     */
    public function signOut(string $method, array $form, ?string $origin): Reply
    {
        if (($refused = $this->notOurForm($method, $origin)) !== null) {
            return $refused;
        }
        try {
            $held = $this->read('session');
            $this->update('session', static fn (): null => null);
            $this->store->renew();
        } catch (\Throwable $error) {
            return $this->failed($error);
        }
        if (($form['everywhere'] ?? null) !== '1') {
            return Reply::redirect($this->origin . $this->signedOutPath);
        }
        try {
            $endpoint = $this->discover()['end_session_endpoint'];
            if ($held !== null) {
                try {
                    $this->ask('POST', '/v1/peer-sessions/end', $this->receiptHeaders($held));
                } catch (SignInError $error) {
                    if ($error->reason !== 'invalid_peer_session') {
                        throw $error;
                    }
                    // Already ended.
                }
            }
            return Reply::redirect(self::withQuery($endpoint, ['client_id' => $this->clientId, 'post_logout_redirect_uri' => $this->logoutUri ?? "$this->origin/"]));
        } catch (\Throwable) {
            return $this->failed(new SignInError('signed_in_elsewhere', 'shared_sign_out_unavailable'));
        }
    }

    // ---- The session ----

    /** `active` (with person and data), `signed-out`, or `unavailable`: ask to try again, never say "no access". */
    public function session(): Session
    {
        $held = $this->check('session');
        if (is_string($held)) {
            return new Session($held);
        }
        $organization = $this->website === null ? null : $held['organization'] ?? ['state' => 'unavailable'];
        return new Session('active', new Person(...$held['person']), $held['data'], $organization, self::time($held['expiresAt']), self::time($held['signedInAt'] ?? null));
    }

    // ---- Connecting an account your app already has ----

    /**
     * Start connecting. Call it only for a person who is signed in the old way. AccessLobby asks for the password or passkey again,
     * and the person comes back to `$confirmPath`, your page that shows both accounts.
     *
     * @param string $account Names that sign-in in your app: its session ID and user ID together. It must be the same at every step, and never come from the page
     */
    public function connect(string $account, string $confirmPath): Reply
    {
        $mark = $this->mark($account);
        if (self::localPath($confirmPath) !== $confirmPath) {
            throw new \InvalidArgumentException('AccessLobby: confirmPath must be a path');
        }
        try {
            return $this->begin(['returnTo' => $confirmPath, 'account' => $mark], true);
        } catch (\Throwable $error) {
            return $this->failed($error);
        }
    }

    /** For your page at `$confirmPath`: show this person beside your own account, and ask. `null` when nothing waits for this account. */
    public function pendingConnection(string $account): ?PendingConnection
    {
        $held = $this->waiting($account);
        return $held === null ? null : new PendingConnection(new Person(...$held['person']), new \DateTimeImmutable('@' . $held['until']));
    }

    /**
     * POST only, from your own page: the person said yes. They are then signed in with AccessLobby.
     *
     * @param \Closure(Person): mixed $save Store the link in one transaction. Throw `new SignInError('already_connected', 'your_reason')` when either side has another link. What it returns comes back as `$session->data`
     */
    public function finishConnection(string $method, ?string $origin, string $account, \Closure $save, string $returnTo = '/'): Reply
    {
        if (($refused = $this->notOurForm($method, $origin)) !== null) {
            return $refused;
        }
        try {
            if ($this->waiting($account) === null) {
                throw new SignInError('expired', 'connection_not_waiting');
            }
            $held = $this->check('connect');
            if (is_string($held)) {
                throw $held === 'unavailable' ? new SignInError('unavailable', 'api_unavailable') : new SignInError('ended', 'session_ended');
            }
            $data = $save(new Person(...$held['person']));
            $this->update('connect', static fn (): null => null);
            unset($held['account'], $held['until']);
            return $this->start(['data' => $data] + $held, $returnTo);
        } catch (\Throwable $error) {
            return $this->failed($error);
        }
    }

    // ---- Inside ----

    /** Without it, one person could finish what another one started in the same browser. */
    private function mark(string $account): string
    {
        if ($account === '' || strlen($account) > 1000) {
            throw new \InvalidArgumentException('AccessLobby: account must name the current sign-in in your app, for example its session ID and user ID');
        }
        return hash('sha256', $account);
    }

    /** @return array<string, mixed>|null */
    private function waiting(string $account): ?array
    {
        $mark = $this->mark($account);
        $held = $this->read('connect');
        return $held !== null && ($this->now)() < $held['until'] && hash_equals($held['account'], $mark) ? $held : null;
    }

    /**
     * What is kept under this name, when AccessLobby still stands behind it. Otherwise `signed-out` or `unavailable`.
     *
     * @return array<string, mixed>|'signed-out'|'unavailable'
     */
    private function check(string $name): array|string
    {
        $held = $this->read($name);
        $now = ($this->now)();
        if ($held === null || $now >= $held['expiresAt']) {
            return 'signed-out';
        }
        $age = $now - $held['checkedAt'];
        if (($age < 0 || $age >= $held['check']) && $now - $held['triedAt'] >= min(self::RETRY_SECONDS, $held['check'])) {
            try {
                $reply = $this->ask('POST', '/v1/peer-sessions/status', $this->receiptHeaders($held));
                $active = ($reply['contract'] ?? null) === 'accesslobby.peer-session.v0.1' ? $reply['active'] ?? null : null;
            } catch (SignInError $error) {
                // Otherwise an outage: only the remaining grace applies, and the next requests do not wait as well.
                $active = $error->reason === 'invalid_peer_session' ? false : null;
            }
            $receipt = $held['receipt'];
            // The time spent waiting for the answer counts against the session, never for it.
            $news = $active === true ? ['checkedAt' => $now, 'triedAt' => 0] : ['triedAt' => $now];
            $held = null;
            $this->update($name, static function (?array $current) use (&$held, $receipt, $active, $news): ?array {
                if (($current['receipt'] ?? null) !== $receipt) {
                    // Someone signed out, or in again, while this request waited for the answer.
                    return $current;
                }
                return $held = $active === false ? null : $news + $current;
            });
            if ($held === null) {
                return 'signed-out';
            }
            $now = ($this->now)();
            $age = $now - $held['checkedAt'];
        }
        if ($now >= $held['expiresAt']) {
            return 'signed-out';
        }
        if ($age < 0 || $age >= $held['grace']) {
            return 'unavailable';
        }
        return $held;
    }

    // Each app has its own names, so that two apps in one PHP session never read each other's.
    /** @return array<string, mixed>|null */
    private function read(string $name): ?array
    {
        return $this->store->read("$name-$this->clientId");
    }

    /** @param callable(array<string, mixed>|null): (array<string, mixed>|null) $change */
    private function update(string $name, callable $change): void
    {
        $this->store->update("$name-$this->clientId", $change);
    }

    private function notOurForm(string $method, ?string $origin): ?Reply
    {
        return match (true) {
            $method !== 'POST' => new Reply(405, ['Allow' => 'POST', 'Content-Type' => 'text/plain'], 'Method not allowed'),
            $origin !== $this->origin => new Reply(403, ['Content-Type' => 'text/plain'], 'Origin rejected'),
            default => null,
        };
    }

    /**
     * @param array<string, string> $kept
     * @param bool $fresh Ask for the password or passkey again. A new account is a fresh sign-in by itself
     * @param array<string, string> $extra
     */
    private function begin(array $kept, bool $fresh, array $extra = []): Reply
    {
        $endpoint = $this->discover()['authorization_endpoint'];
        $now = ($this->now)();
        [$state, $nonce, $verifier] = [self::random(), self::random(), self::random()];
        $flow = $kept + ['state' => $state, 'nonce' => $nonce, 'verifier' => $verifier, 'until' => $now + self::FLOW_SECONDS] + ($fresh ? ['freshFrom' => $now] : []);
        $this->update('flow', static fn (): array => $flow);
        return Reply::redirect(self::withQuery($endpoint, $extra + ($fresh ? ['prompt' => 'login', 'max_age' => '0'] : []) + ['response_type' => 'code', 'client_id' => $this->clientId,
            'redirect_uri' => $this->origin . $this->callbackPath, 'scope' => 'openid profile email', 'state' => $state, 'nonce' => $nonce,
            'code_challenge' => self::base64url(hash('sha256', $verifier, true)), 'code_challenge_method' => 'S256']));
    }

    /** @param array<string, mixed> $held */
    private function start(array $held, string $returnTo): Reply
    {
        // A new session ID, so that one planted before the sign-in is worth nothing.
        $this->store->renew();
        $this->update('session', static fn (): array => $held);
        return Reply::redirect($this->origin . self::localPath($returnTo));
    }

    private static function time(?int $seconds): ?\DateTimeImmutable
    {
        return $seconds === null ? null : new \DateTimeImmutable("@$seconds");
    }

    /** @param array<mixed> $query */
    private function finish(array $query): Reply
    {
        $flow = $this->read('flow');
        $one = static fn (string $name): string => is_string($query[$name] ?? null) ? $query[$name] : '';
        if ($flow === null || ($this->now)() >= $flow['until'] || !hash_equals($flow['state'], $one('state'))) {
            throw new SignInError('expired', 'state_mismatch');
        }
        // One answer for each start, whatever comes of it.
        $this->update('flow', static fn (): null => null);
        if (isset($query['error'])) {
            throw new SignInError(in_array($one('error'), ['temporarily_unavailable', 'server_error'], true) ? 'unavailable' : 'cancelled', 'authorization_refused');
        }
        if ($one('code') === '' || (isset($query['iss']) && $one('iss') !== $this->issuer)) {
            throw new SignInError('expired', 'callback_malformed');
        }
        [$id, $access, $token] = $this->exchange($one('code'), $flow);

        // Entry first: someone who may not enter must leave no account behind here.
        $bearer = "Authorization: Bearer $token";
        $entry = $this->ask('GET', '/v1/application-entry', [$bearer]);
        if (($entry['contract'] ?? null) !== 'accesslobby.app-entry.v0.1' || ($entry['clientId'] ?? null) !== $this->clientId || ($entry['admitted'] ?? null) !== true) {
            throw new SignInError('unavailable', 'entry_malformed');
        }
        $askedAt = ($this->now)();
        $me = $this->ask('GET', '/v1/me', [$bearer, 'X-AccessLobby-Session-Receipt: 1']);
        $personId = $me['person']['id'] ?? null;
        $peer = $me['peerSession'] ?? null;
        $positive = static fn (mixed $value): bool => (is_int($value) || is_float($value)) && $value > 0;
        if (($me['contract'] ?? null) !== 'accesslobby.identity.v0.1' || ($me['person']['status'] ?? null) !== 'active' || !is_string($personId) || !preg_match(self::UUID, $personId) ||
            !is_array($peer) || ($peer['contract'] ?? null) !== 'accesslobby.peer-session.v0.1' || !is_string($peer['receipt'] ?? null) || !preg_match('/^[A-Za-z0-9_-]{43}$/D', $peer['receipt']) ||
            !is_int($peer['expiresAt'] ?? null) || $peer['expiresAt'] <= ($this->now)() || $peer['expiresAt'] > $access['exp'] ||
            !$positive($peer['checkAfterSeconds'] ?? null) || !$positive($peer['offlineGraceSeconds'] ?? null)) {
            throw new SignInError('unavailable', 'identity_malformed');
        }
        $person = ['id' => strtolower($personId), 'issuer' => $this->issuer, 'subject' => $id['sub'], 'email' => is_string($id['email'] ?? null) ? $id['email'] : null,
            'emailVerified' => ($id['email_verified'] ?? null) === true, 'name' => is_string($id['name'] ?? null) ? $id['name'] : null];
        $organization = $this->website === null ? null : $this->sharedOrganization($bearer, $personId);
        $signedInAt = is_int($id['auth_time'] ?? null) && $id['auth_time'] > 0 ? $id['auth_time'] : null;
        $held = ['person' => $person, 'organization' => $organization, 'signedInAt' => $signedInAt, 'receipt' => $peer['receipt'], 'expiresAt' => $peer['expiresAt'],
            'checkedAt' => $askedAt, 'triedAt' => 0, 'check' => min($peer['checkAfterSeconds'], self::LONGEST_CHECK_SECONDS), 'grace' => min($peer['offlineGraceSeconds'], self::LONGEST_GRACE_SECONDS)];
        if (isset($flow['account'])) {
            // Two accounts are to be connected. Nothing is saved, and nobody is signed in, until the person has seen both and said yes.
            $held += ['account' => $flow['account'], 'until' => min($peer['expiresAt'], ($this->now)() + self::CONNECT_SECONDS)];
            $this->update('connect', static fn (): array => $held);
            return Reply::redirect($this->origin . self::localPath($flow['returnTo']));
        }
        $data = $this->onSignIn === null ? null : ($this->onSignIn)(new Person(...$person), $organization, ['signedInAt' => self::time($signedInAt), 'fresh' => isset($flow['freshFrom'])]);
        return $this->start(['data' => $data] + $held, $flow['returnTo']);
    }

    /**
     * @param array<string, mixed> $flow
     * @return array{array<mixed>, array<mixed>, string} ID token claims, access token claims and the access token
     */
    private function exchange(string $code, array $flow): array
    {
        $endpoints = $this->discover();
        $body = http_build_query(['grant_type' => 'authorization_code', 'client_id' => $this->clientId, 'code' => $code,
            'redirect_uri' => $this->origin . $this->callbackPath, 'code_verifier' => $flow['verifier']] + $this->clientProof(), '', '&');
        [$status, $tokens] = $this->fetch('POST', $endpoints['token_endpoint'], ['Content-Type: application/x-www-form-urlencoded'], $body, 8, 'token_unavailable');
        if ($status !== 200) {
            $refused = in_array($tokens['error'] ?? null, ['invalid_client', 'unauthorized_client'], true);
            throw new SignInError($status >= 500 ? 'unavailable' : ($refused ? 'setup' : 'expired'), $refused ? 'client_refused' : 'code_refused');
        }
        [$status, $set] = $this->fetch('GET', $endpoints['jwks_uri'], [], null, 5, 'keys_unavailable');
        // The issuer also lists keys for other uses. Only its RS256 signing keys count here.
        $signing = array_values(array_filter(is_array($set['keys'] ?? null) ? $set['keys'] : [],
            static fn (mixed $key): bool => is_array($key) && ($key['kty'] ?? null) === 'RSA' && ($key['use'] ?? 'sig') === 'sig' && ($key['alg'] ?? 'RS256') === 'RS256'));
        if ($status !== 200 || $signing === []) {
            throw new SignInError('unavailable', 'keys_unavailable');
        }
        $id = $this->claims($tokens['id_token'] ?? null, $signing, $this->clientId);
        $access = $this->claims($tokens['access_token'] ?? null, $signing, 'accesslobby-api');
        $azp = $id['azp'] ?? null;
        if (($id['nonce'] ?? null) !== $flow['nonce'] || ($azp !== null && $azp !== $this->clientId) || (is_array($id['aud']) && count($id['aud']) > 1 && $azp !== $this->clientId) ||
            ($access['azp'] ?? null) !== $this->clientId || $access['sub'] !== $id['sub'] || ($access['sid'] ?? null) !== ($id['sid'] ?? null)) {
            throw new SignInError('expired', 'token_mismatch');
        }
        // The person can take the request for a fresh sign-in out of the address. The signed time tells. Clocks may differ by a few seconds.
        if (isset($flow['freshFrom']) && (!is_int($id['auth_time'] ?? null) || $id['auth_time'] < $flow['freshFrom'] - 5)) {
            throw new SignInError('not_fresh', 'sign_in_not_fresh');
        }
        return [$id, $access, $tokens['access_token']];
    }

    /**
     * @param list<array<mixed>> $keys
     * @return array<mixed>
     */
    private function claims(mixed $token, array $keys, string $audience): array
    {
        [$leeway, $timestamp] = [JWT::$leeway, JWT::$timestamp];
        try {
            JWT::$leeway = 5;
            JWT::$timestamp = ($this->now)();
            $claims = json_decode((string) json_encode(JWT::decode(is_string($token) ? $token : '', JWK::parseKeySet(['keys' => $keys], 'RS256'))), true);
        } catch (ExpiredException) {
            throw new SignInError('expired', 'token_exp_invalid');
        } catch (BeforeValidException) {
            throw new SignInError('expired', 'token_nbf_invalid');
        } catch (\Throwable) {
            throw new SignInError('expired', 'token_invalid');
        } finally {
            // Your app may use the same library with its own settings.
            [JWT::$leeway, JWT::$timestamp] = [$leeway, $timestamp];
        }
        if (($claims['iss'] ?? null) !== $this->issuer) {
            throw new SignInError('expired', 'token_iss_invalid');
        }
        // A wrong audience means the app is registered or configured wrongly; trying again cannot help.
        if (!in_array($audience, (array) ($claims['aud'] ?? []), true)) {
            throw new SignInError('setup', 'token_aud_invalid');
        }
        if (!is_string($claims['sub'] ?? null) || $claims['sub'] === '' || !is_numeric($claims['exp'] ?? null) || !is_numeric($claims['iat'] ?? null)) {
            throw new SignInError('expired', 'token_invalid');
        }
        return $claims;
    }

    /**
     * Proves this is the app (private_key_jwt). The key ID is the one developer tools shows.
     *
     * @return array<string, string>
     */
    private function clientProof(): array
    {
        if ($this->privateKey === null) {
            return [];
        }
        $key = openssl_pkey_get_private($this->privateKey);
        $details = $key === false ? false : openssl_pkey_get_details($key);
        $member = static fn (string $bytes, int $length = 0): string => self::base64url(str_pad($bytes, $length, "\0", STR_PAD_LEFT));
        if ($key !== false && isset($details['ec']) && ($details['ec']['curve_name'] ?? null) === 'prime256v1') {
            [$algorithm, $jwk] = ['ES256', ['crv' => 'P-256', 'kty' => 'EC', 'x' => $member($details['ec']['x'], 32), 'y' => $member($details['ec']['y'], 32)]];
        } elseif ($key !== false && isset($details['rsa']) && $details['bits'] >= 2048) {
            [$algorithm, $jwk] = ['RS256', ['e' => $member($details['rsa']['e']), 'kty' => 'RSA', 'n' => $member($details['rsa']['n'])]];
        } else {
            throw new SignInError('setup', 'private_key_unusable');
        }
        $at = ($this->now)();
        // The key ID is the RFC 7638 thumbprint: the members in alphabetical order, with no spaces.
        $proof = JWT::encode(['iss' => $this->clientId, 'sub' => $this->clientId, 'aud' => $this->issuer, 'jti' => self::random(), 'iat' => $at, 'exp' => $at + 60],
            $key, $algorithm, self::base64url(hash('sha256', (string) json_encode($jwk), true)));
        return ['client_assertion_type' => 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', 'client_assertion' => $proof];
    }

    /**
     * The one organization the person chose for this app (ORG-001). It never decides entry, so an outage here does not stop sign-in.
     *
     * @return array<string, ?string>
     */
    private function sharedOrganization(string $bearer, string $personId): array
    {
        try {
            $reply = $this->ask('GET', '/v1/my-organizations', [$bearer, 'X-AccessLobby-Memberships-Contract: accesslobby.memberships.v0.3']);
        } catch (SignInError $error) {
            if (in_array($error->kind, ['unavailable', 'busy'], true)) {
                return ['state' => 'unavailable'];
            }
            throw $error;
        }
        $state = $reply['choice']['state'] ?? null;
        $path = "/apps/connected/$this->clientId/organization";
        $list = $reply['organizations'] ?? null;
        if (($reply['contract'] ?? null) !== 'accesslobby.memberships.v0.3' || ($reply['person']['id'] ?? null) !== $personId || !in_array($state, ['not_chosen', 'chosen', 'none', 'ended'], true) ||
            ($reply['choice']['path'] ?? null) !== $path || !is_array($list) || count($list) !== ($state === 'chosen' ? 1 : 0)) {
            throw new SignInError('unavailable', 'organization_malformed');
        }
        $shared = ['state' => $state, 'chooseUrl' => $this->website . $path];
        if ($list === []) {
            return $shared;
        }
        $found = $list[0] ?? null;
        $type = $found['organizationType'] ?? null;
        if (!is_array($found) || !is_string($found['id'] ?? null) || !preg_match(self::UUID, $found['id']) || !is_string($found['name'] ?? null) || !preg_match('/^.{2,120}$/Dsu', $found['name']) ||
            !in_array($found['role'] ?? null, ['owner', 'administrator', 'member'], true) || !in_array($found['organizationStatus'] ?? null, ['active', 'suspended'], true) ||
            !($type === null || (is_string($type) && preg_match('/^[a-z_]{1,40}$/D', $type))) ||
            !in_array($found['typeStatus'] ?? null, ['self_described', 'pending', 'verified', 'rejected'], true)) {
            throw new SignInError('unavailable', 'organization_malformed');
        }
        return $shared + ['id' => strtolower($found['id']), 'name' => $found['name'], 'role' => $found['role'], 'status' => $found['organizationStatus'], 'type' => $type, 'typeStatus' => $found['typeStatus']];
    }

    /** @return array<string, non-empty-string> */
    private function discover(): array
    {
        [$status, $document] = $this->fetch('GET', "$this->issuer/.well-known/openid-configuration", [], null, 5, 'issuer_unavailable');
        if ($status !== 200) {
            throw new SignInError('unavailable', 'issuer_unavailable');
        }
        $found = [];
        foreach (['authorization_endpoint', 'token_endpoint', 'jwks_uri', 'end_session_endpoint'] as $name) {
            $url = $document[$name] ?? null;
            if (($document['issuer'] ?? null) !== $this->issuer || !is_string($url) || $url === '' || self::originOf($url) !== self::originOf($this->issuer)) {
                throw new SignInError('setup', 'issuer_mismatch');
            }
            $found[$name] = $url;
        }
        return $found;
    }

    /**
     * @param non-empty-string $method
     * @param list<string> $headers
     * @return array<mixed>
     */
    private function ask(string $method, string $path, array $headers): array
    {
        [$status, $body] = $this->fetch($method, $this->api . $path, $headers, $method === 'POST' ? '' : null, 5, 'api_unavailable');
        return $status === 200 ? $body : throw SignInError::fromApi($status, $body);
    }

    /**
     * @param non-empty-string $method
     * @param non-empty-string $url
     * @param list<string> $headers
     * @return array{int, array<mixed>}
     */
    private function fetch(string $method, string $url, array $headers, ?string $body, int $seconds, string $reason): array
    {
        try {
            [$status, $text] = ($this->http)($method, $url, ['Accept: application/json', ...$headers], $body, $seconds);
            $value = json_decode($text, true, 32, JSON_THROW_ON_ERROR);
        } catch (\Throwable) {
            throw new SignInError('unavailable', $reason);
        }
        return is_array($value) ? [$status, $value] : throw new SignInError('unavailable', $reason);
    }

    /**
     * @param array<string, mixed> $held
     * @return list<string>
     */
    private function receiptHeaders(array $held): array
    {
        return ["Authorization: PeerSession {$held['receipt']}", "X-AccessLobby-Client-Id: $this->clientId"];
    }

    private function failed(\Throwable $error): Reply
    {
        // Never the error text itself: it could hold an address with a one-time code.
        $known = $error instanceof SignInError ? $error : new SignInError('setup', 'app_error', null, $error);
        if ($this->onError !== null) {
            ($this->onError)($known);
        }
        return $this->errorPage === null ? $known->page() : ($this->errorPage)($known);
    }

    /** @return non-empty-string */
    private static function address(string $value, string $name, bool $originOnly): string
    {
        $url = parse_url($value);
        $local = in_array($url['host'] ?? '', ['localhost', '127.0.0.1'], true);
        $scheme = $url['scheme'] ?? '';
        if (!isset($url['host']) || !($scheme === 'https' || ($scheme === 'http' && $local)) || isset($url['user']) || isset($url['pass']) || isset($url['query']) || isset($url['fragment']) ||
            preg_match('/[\s\\\\]/', $value) || ($originOnly && !in_array($url['path'] ?? '', ['', '/'], true))) {
            throw new \InvalidArgumentException("AccessLobby: $name must be an https address" . ($originOnly ? ' with no path' : ''));
        }
        return $originOnly ? self::originOf($value) : $scheme . substr(rtrim($value, '/'), strlen($scheme));
    }

    /** @return non-empty-string */
    private static function originOf(string $value): string
    {
        $url = parse_url($value);
        $port = $url['port'] ?? null;
        $scheme = strtolower($url['scheme'] ?? '');
        return $scheme . '://' . strtolower($url['host'] ?? '') . ($port === null || $port === ['https' => 443, 'http' => 80][$scheme] ? '' : ":$port");
    }

    /** @param array<string, string> $values */
    private static function withQuery(string $url, array $values): string
    {
        return $url . (str_contains($url, '?') ? '&' : '?') . http_build_query($values, '', '&', PHP_QUERY_RFC3986);
    }

    private static function random(): string
    {
        return self::base64url(random_bytes(32));
    }

    private static function base64url(string $bytes): string
    {
        return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
    }
}
