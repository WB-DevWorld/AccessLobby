<?php

declare(strict_types=1);

use AccessLobby\Kit\AccessLobby;
use AccessLobby\Kit\LaravelSession;
use AccessLobby\Kit\PhpSession;
use AccessLobby\Kit\Reply;
use AccessLobby\Kit\SessionStore;
use AccessLobby\Kit\SignInError;
use Firebase\JWT\JWT;
use Firebase\JWT\Key;
use PHPUnit\Framework\TestCase;

/** Keeps one visitor's session in memory and counts new session IDs. */
final class MemoryStore implements SessionStore
{
    /** @var array<string, array<string, mixed>> */
    public array $held = [];
    public int $renewed = 0;

    public function read(string $name): ?array
    {
        return $this->held[$name] ?? null;
    }

    public function update(string $name, callable $change): void
    {
        $value = $change($this->read($name));
        if ($value === null) {
            unset($this->held[$name]);
        } else {
            // What a real store does: plain values only.
            $this->held[$name] = json_decode(json_encode($value, JSON_THROW_ON_ERROR), true);
        }
    }

    public function renew(): void
    {
        $this->renewed++;
    }
}

final class KitTest extends TestCase
{
    private const string ISSUER = 'https://id.test/realms/one';
    private const string ORIGIN = 'https://app.test';
    private const string PERSON = '0b6f3a52-8f0e-4c5e-9a51-3f1f6a1d2c3b';
    private const string OTHER = '1b6f3a52-8f0e-4c5e-9a51-3f1f6a1d2c3b';

    private static OpenSSLAsymmetricKey $signing;
    /** @var array<string, string> */
    private static array $jwk;
    private MemoryStore $store;
    private int $clock;
    /** What the small issuer and API below answer. */
    private array $world;
    private array $calls = [];
    private array $errors = [];
    private ?string $tokenRequest = null;
    private string $nonce = '';

    public static function setUpBeforeClass(): void
    {
        self::$signing = openssl_pkey_new(['private_key_bits' => 2048, 'private_key_type' => OPENSSL_KEYTYPE_RSA]);
        $rsa = openssl_pkey_get_details(self::$signing)['rsa'];
        self::$jwk = ['kty' => 'RSA', 'n' => JWT::urlsafeB64Encode($rsa['n']), 'e' => JWT::urlsafeB64Encode($rsa['e'])];
    }

    protected function setUp(): void
    {
        $this->store = new MemoryStore();
        $this->clock = time();
        $this->world = [];
    }

    private function kit(mixed ...$options): AccessLobby
    {
        return new AccessLobby(...$options + ['issuer' => self::ISSUER, 'api' => 'https://api.test', 'clientId' => 'example', 'origin' => self::ORIGIN, 'store' => $this->store,
            'http' => $this->answer(...), 'now' => fn (): int => $this->clock, 'onError' => function (SignInError $error): void {
                $this->errors[] = $error->reason;
            }]);
    }

    /** @return array{int, string} */
    private function answer(string $method, string $url, array $headers, ?string $body): array
    {
        $path = parse_url($url, PHP_URL_PATH);
        $this->calls[] = $path;
        if (in_array($path, $this->world['down'] ?? [], true)) {
            throw new RuntimeException('connection refused');
        }
        if (isset($this->world['hook'][$path])) {
            $this->world['hook'][$path]();
        }
        $reply = static fn (array $value): array => [200, json_encode($value, JSON_THROW_ON_ERROR)];
        $refuse = static fn (array $refusal): array => [$refusal[0], json_encode(['error' => $refusal[1], 'requestId' => 'req-1'], JSON_THROW_ON_ERROR)];
        $issuer = self::ISSUER;
        $at = $this->clock;
        switch ($path) {
            case '/realms/one/.well-known/openid-configuration':
                return $reply(($this->world['discovery'] ?? []) + ['issuer' => $issuer, 'authorization_endpoint' => "$issuer/auth", 'token_endpoint' => "$issuer/token", 'jwks_uri' => "$issuer/certs", 'end_session_endpoint' => "$issuer/logout"]);
            case '/realms/one/certs':
                return $reply(['keys' => [['kid' => 'e', 'use' => 'enc', 'alg' => 'RSA-OAEP'] + self::$jwk, ['kid' => 'k', 'use' => 'sig', 'alg' => 'RS256'] + self::$jwk]]);
            case '/realms/one/token':
                $this->tokenRequest = $body;
                if (isset($this->world['token'])) {
                    return $refuse($this->world['token']);
                }
                $sign = static fn (array $claims): string => JWT::encode($claims + ['sub' => 'subject', 'sid' => 'sid-1', 'azp' => 'example', 'iss' => $issuer, 'iat' => $at, 'exp' => $at + 900], self::$signing, 'RS256', 'k');
                return $reply(['id_token' => $sign(($this->world['id'] ?? []) + ['aud' => 'example', 'nonce' => $this->nonce, 'email' => 'a@b.test', 'email_verified' => true]),
                    'access_token' => $sign(($this->world['access'] ?? []) + ['aud' => ['accesslobby-api']])]);
            case '/v1/application-entry':
                return isset($this->world['entry']) ? $refuse($this->world['entry']) : $reply(['contract' => 'accesslobby.app-entry.v0.1', 'clientId' => 'example', 'admitted' => true]);
            case '/v1/me':
                self::assertContains('X-AccessLobby-Session-Receipt: 1', $headers);
                return $reply(($this->world['me'] ?? []) + ['contract' => 'accesslobby.identity.v0.1', 'person' => ['id' => self::PERSON, 'status' => 'active'],
                    'peerSession' => ['contract' => 'accesslobby.peer-session.v0.1', 'receipt' => str_repeat('r', 43), 'expiresAt' => $at + 900, 'checkAfterSeconds' => 30, 'offlineGraceSeconds' => 90]]);
            case '/v1/my-organizations':
                self::assertContains('X-AccessLobby-Memberships-Contract: accesslobby.memberships.v0.3', $headers);
                $rows = $this->world['organizations'] ?? [];
                return isset($this->world['organizationRefusal']) ? $refuse($this->world['organizationRefusal']) : $reply(($this->world['sharing'] ?? []) + ['contract' => 'accesslobby.memberships.v0.3',
                    'person' => ['id' => self::PERSON], 'choice' => ['state' => $rows ? 'chosen' : 'not_chosen', 'path' => '/apps/connected/example/organization'], 'organizations' => $rows]);
            case '/v1/peer-sessions/status':
                self::assertContains('Authorization: PeerSession ' . str_repeat('r', 43), $headers);
                self::assertContains('X-AccessLobby-Client-Id: example', $headers);
                return isset($this->world['status']) ? $refuse($this->world['status']) : $reply(['contract' => 'accesslobby.peer-session.v0.1', 'active' => $this->world['active'] ?? true]);
            case '/v1/peer-sessions/end':
                return $reply(['ended' => true]);
        }
        throw new LogicException("Unexpected $url");
    }

    /** @return array<string, string> */
    private static function query(Reply $reply): array
    {
        parse_str((string) parse_url($reply->headers['Location'], PHP_URL_QUERY), $query);
        return $query;
    }

    private function enter(AccessLobby $kit, array $wanted = ['returnTo' => '/reports?x=1']): Reply
    {
        $query = self::query($kit->signIn($wanted));
        $this->nonce = $query['nonce'];
        return $kit->callback(['code' => 'c', 'state' => $query['state']]);
    }

    public function testSignInUsesPkceStateAndNonceAndComesBackToThePageThePersonWanted(): void
    {
        $kit = $this->kit(onSignIn: static fn ($person): array => ['user' => "local-$person->subject"]);
        $query = self::query($kit->signIn(['create' => '1']));
        self::assertSame(['S256', self::ORIGIN . '/auth/callback', 'openid profile email', 'create'], [$query['code_challenge_method'], $query['redirect_uri'], $query['scope'], $query['prompt']]);
        $reply = $this->enter($kit);
        self::assertSame([303, self::ORIGIN . '/reports?x=1', 1], [$reply->status, $reply->headers['Location'], $this->store->renewed]);
        parse_str((string) $this->tokenRequest, $sent);
        self::assertArrayNotHasKey('client_assertion', $sent);
        self::assertSame(43, strlen($sent['code_verifier']));
        $session = $kit->session();
        self::assertSame(['active', self::PERSON, true, ['user' => 'local-subject'], null], [$session->state, $session->person?->id, $session->person?->emailVerified, $session->data, $session->organization]);
        self::assertSame($this->clock + 900, $session->expiresAt?->getTimestamp());
        self::assertLessThan(array_search('/v1/me', $this->calls, true), array_search('/v1/application-entry', $this->calls, true), 'entry is asked first');
        self::assertStringNotContainsString('eyJ', json_encode($this->store->held, JSON_THROW_ON_ERROR), 'no token is kept');
    }

    public function testAPersonWhoMayNotEnterGetsNoSessionAndNoLocalAccount(): void
    {
        $created = 0;
        $kit = $this->kit(onSignIn: static function () use (&$created): void {
            $created++;
        });
        foreach ([[[403, 'application_entry_denied'], 'do not have access', 403], [[403, 'application_signup_closed'], 'not taking new members', 403], [[403, 'identity_suspended'], 'suspended', 403],
            [[401, 'session_ended'], 'sign-in ended', 401], [[503, 'identity_unavailable'], 'not available', 503], [[429, 'request_budget_exceeded'], 'Too many', 429]] as [$entry, $words, $status]) {
            $this->world = ['entry' => $entry];
            $reply = $this->enter($kit);
            self::assertSame($status, $reply->status);
            self::assertStringContainsString($words, $reply->body);
            self::assertSame('signed-out', $kit->session()->state);
        }
        self::assertSame(0, $created);
    }

    public function testAChangedStateNonceAudienceClientSubjectOrIssuerIsRefused(): void
    {
        $kit = $this->kit();
        self::assertSame(400, $kit->callback(['code' => 'c', 'state' => 'x'])->status);
        $state = self::query($kit->signIn())['state'];
        foreach ([['code' => 'c', 'state' => 'other'], ['code' => 'c'], ['code' => 'c', 'state' => [$state]], ['state' => $state, 'code' => 'c', 'iss' => 'https://other.test']] as $query) {
            self::assertSame(400, $kit->callback($query)->status);
        }
        $this->store->held = [];
        $state = self::query($kit->signIn())['state'];
        $this->clock += 1801;
        self::assertSame(400, $kit->callback(['code' => 'c', 'state' => $state])->status, 'open too long');
        foreach ([['id' => ['azp' => 'other']], ['access' => ['azp' => 'other']], ['access' => ['sub' => 'other']], ['access' => ['sid' => 'other']], ['id' => ['exp' => 1]],
            ['id' => ['iss' => 'https://other.test']], ['id' => ['nonce' => 'other']], ['id' => ['iat' => time() + 9000]], ['id' => ['aud' => ['example', 'x'], 'azp' => null]]] as $change) {
            [$this->world, $this->calls] = [$change, []];
            self::assertSame(400, $this->enter($kit)->status, json_encode($change, JSON_THROW_ON_ERROR));
            self::assertNotContains('/v1/me', $this->calls);
        }
        foreach ([['id' => ['aud' => 'other']], ['access' => ['aud' => 'other']]] as $change) {
            [$this->world, $this->errors] = [$change, []];
            self::assertSame([500, ['token_aud_invalid']], [$this->enter($kit)->status, $this->errors], 'a setup mistake is not called a slow sign-in');
        }
        $this->world = ['discovery' => ['issuer' => 'https://other.test']];
        self::assertSame(500, $kit->signIn()->status);
        $this->world = ['discovery' => ['token_endpoint' => 'https://id.test.evil.test/token']];
        self::assertSame(500, $kit->signIn()->status);
    }

    public function testATokenSignedByAnotherKeyOrWithNoKeyIsRefused(): void
    {
        $good = self::$signing;
        $kit = $this->kit();
        self::$signing = openssl_pkey_new(['private_key_bits' => 2048, 'private_key_type' => OPENSSL_KEYTYPE_RSA]);
        try {
            self::assertSame([400, ['token_invalid']], [$this->enter($kit)->status, $this->errors]);
        } finally {
            self::$signing = $good;
        }
        self::assertSame([0, null], [JWT::$leeway, JWT::$timestamp], 'the app’s own settings of the library are put back');
    }

    public function testOneAnswerForEachStart(): void
    {
        $kit = $this->kit();
        ['state' => $state, 'nonce' => $this->nonce] = self::query($kit->signIn());
        self::assertSame(303, $kit->callback(['code' => 'c', 'state' => $state])->status);
        self::assertSame(400, $kit->callback(['code' => 'c', 'state' => $state])->status);
    }

    public function testTheSessionIsCheckedEvery30SecondsAndEndsWhenAccessLobbySaysSo(): void
    {
        $kit = $this->kit();
        $this->enter($kit);
        $checks = fn (): int => count(array_keys($this->calls, '/v1/peer-sessions/status', true));
        $this->clock += 29;
        $kit->session();
        self::assertSame(0, $checks());
        $this->clock += 2;
        self::assertSame(['active', 'active', 1], [$kit->session()->state, $kit->session()->state, $checks()]);
        $this->clock += 31;
        $this->world = ['active' => false];
        self::assertSame('signed-out', $kit->session()->state);
        $this->world = [];
        self::assertSame('signed-out', $kit->session()->state, 'an ended session does not return');
        $this->enter($kit);
        $this->clock += 901;
        self::assertSame('signed-out', $kit->session()->state, 'and never outlives the receipt');
    }

    public function testAnOutageKeepsACheckedSessionForUnder90SecondsThenSaysUnavailableThenRecovers(): void
    {
        $kit = $this->kit();
        $this->enter($kit);
        $this->world = ['down' => ['/v1/peer-sessions/status']];
        $this->clock += 40;
        $before = count($this->calls);
        self::assertSame(['active', 'active'], [$kit->session()->state, $kit->session()->state]);
        self::assertCount($before + 1, $this->calls, 'the next request does not wait for the same outage');
        $this->clock += 50;
        self::assertSame('unavailable', $kit->session()->state);
        $this->world = [];
        $this->clock += 16;
        self::assertSame('active', $kit->session()->state);
        $this->world = ['status' => [401, 'invalid_peer_session']];
        $this->clock += 31;
        self::assertSame('signed-out', $kit->session()->state);
    }

    public function testASignOutDuringACheckWins(): void
    {
        $kit = $this->kit();
        $this->enter($kit);
        $this->clock += 40;
        $this->world = ['hook' => ['/v1/peer-sessions/status' => fn () => $kit->signOut('POST', [], self::ORIGIN)]];
        self::assertSame(['signed-out', []], [$kit->session()->state, $this->store->held]);
    }

    public function testSigningOutNeedsAFormOnThisAppAndEndsThisAppOrTheSharedSignIn(): void
    {
        $kit = $this->kit();
        $this->enter($kit);
        self::assertSame([405, 403, 403], [$kit->signOut('GET', [], self::ORIGIN)->status, $kit->signOut('POST', [], 'https://evil.test')->status, $kit->signOut('POST', [], null)->status]);
        self::assertSame('active', $kit->session()->state);
        self::assertSame(self::ORIGIN . '/', $kit->signOut('POST', [], self::ORIGIN)->headers['Location']);
        self::assertSame(['signed-out', 2], [$kit->session()->state, $this->store->renewed]);
        self::assertNotContains('/v1/peer-sessions/end', $this->calls);
        $this->enter($kit);
        $reply = $kit->signOut('POST', ['everywhere' => '1'], self::ORIGIN);
        self::assertStringStartsWith(self::ISSUER . '/logout?', $reply->headers['Location']);
        self::assertSame(['client_id' => 'example', 'post_logout_redirect_uri' => self::ORIGIN . '/'], self::query($reply));
        self::assertContains('/v1/peer-sessions/end', $this->calls);
        $this->enter($kit);
        $this->world = ['down' => ['/v1/peer-sessions/end']];
        $partial = $kit->signOut('POST', ['everywhere' => '1'], self::ORIGIN);
        self::assertSame([503, 'signed-out'], [$partial->status, $kit->session()->state]);
        self::assertStringContainsString('signed out of this app only', $partial->body);
    }

    public function testWithTheWebsiteTheAppSeesOnlyTheOrganizationThePersonChose(): void
    {
        $given = [];
        $kit = $this->kit(website: 'https://accesslobby.test', onSignIn: static function ($person, $organization) use (&$given): void {
            $given[] = $organization['state'];
        });
        $url = 'https://accesslobby.test/apps/connected/example/organization';
        $row = ['id' => self::OTHER, 'name' => 'Ama’s Shop', 'role' => 'owner', 'organizationStatus' => 'active', 'organizationType' => 'business', 'typeStatus' => 'self_described'];
        $this->enter($kit);
        self::assertSame(['state' => 'not_chosen', 'chooseUrl' => $url], $kit->session()->organization);
        $this->world = ['organizations' => [$row]];
        $this->enter($kit);
        self::assertSame(['state' => 'chosen', 'chooseUrl' => $url, 'id' => self::OTHER, 'name' => 'Ama’s Shop', 'role' => 'owner', 'status' => 'active', 'type' => 'business', 'typeStatus' => 'self_described'], $kit->session()->organization);
        foreach ([[503, 'identity_unavailable'], [429, 'request_budget_exceeded']] as $refusal) {
            $this->world = ['organizationRefusal' => $refusal];
            $this->enter($kit);
            self::assertSame(['active', ['state' => 'unavailable']], [$kit->session()->state, $kit->session()->organization]);
        }
        self::assertSame(['not_chosen', 'chosen', 'unavailable', 'unavailable'], $given);
        $this->world = ['organizationRefusal' => [403, 'identity_suspended']];
        self::assertSame(403, $this->enter($kit)->status);
        $path = '/apps/connected/example/organization';
        foreach ([[[$row, ['id' => self::PERSON] + $row], []], [[$row], ['choice' => ['state' => 'none', 'path' => $path]]], [[$row], ['person' => ['id' => self::OTHER]]],
            [[$row], ['contract' => 'accesslobby.memberships.v0.1']], [[['role' => 'god'] + $row], []], [[], ['choice' => ['state' => 'not_chosen', 'path' => '//evil.test']]]] as [$rows, $sharing]) {
            [$this->world, $this->errors] = [['organizations' => $rows, 'sharing' => $sharing], []];
            self::assertSame([503, ['organization_malformed']], [$this->enter($kit)->status, $this->errors]);
        }
    }

    public function testWithAPrivateKeyEveryTokenRequestProvesTheApp(): void
    {
        foreach ([['ES256', ['curve_name' => 'prime256v1', 'private_key_type' => OPENSSL_KEYTYPE_EC]], ['RS256', ['private_key_bits' => 2048, 'private_key_type' => OPENSSL_KEYTYPE_RSA]]] as [$algorithm, $kind]) {
            $key = openssl_pkey_new($kind);
            openssl_pkey_export($key, $pem);
            $this->enter($this->kit(privateKey: $pem));
            parse_str((string) $this->tokenRequest, $sent);
            $header = new stdClass();
            $proof = JWT::decode($sent['client_assertion'], new Key(openssl_pkey_get_details($key)['key'], $algorithm), $header);
            self::assertSame(['example', 'example', self::ISSUER, 60], [$proof->iss, $proof->sub, $proof->aud, $proof->exp - $proof->iat]);
            self::assertMatchesRegularExpression('/^[A-Za-z0-9_-]{43}$/', $header->kid);
        }
        self::assertSame([500, ['private_key_unusable']], [$this->enter($this->kit(privateKey: 'not a key'))->status, $this->errors]);
    }

    public function testAFailureInTheAppIsReportedWithoutItsText(): void
    {
        $seen = null;
        $reply = $this->enter($this->kit(onSignIn: static fn () => throw new RuntimeException('database password'), onError: static function (SignInError $error) use (&$seen): void {
            $seen = $error;
        }));
        self::assertSame([500, 'app_error', 'database password'], [$reply->status, $seen?->reason, $seen?->getPrevious()?->getMessage()]);
        self::assertStringNotContainsString('database', $reply->body);
        $own = $this->kit(errorPage: static fn (SignInError $error): Reply => new Reply($error->status, [], "Mine: $error->title"));
        self::assertSame('Mine: This sign-in took too long', $own->callback([])->body);
    }

    public function testUnsafeSettingsAreRefusedAtTheStart(): void
    {
        foreach ([['issuer' => 'http://id.test/realms/one'], ['origin' => 'https://app.test/path'], ['origin' => 'https://a@app.test'], ['clientId' => 'A B'], ['callbackPath' => '//evil.test'], ['website' => 'ftp://x.test']] as $bad) {
            try {
                $this->kit(...$bad);
                self::fail(json_encode($bad, JSON_THROW_ON_ERROR));
            } catch (InvalidArgumentException) {
                self::addToAssertionCount(1);
            }
        }
        foreach (['//evil.test', '/\\evil.test', 'https://evil.test', "/a\nb", null, ['/x'], '/..//evil.test', '/a/../..//evil.test', '/.%2e//evil.test', "/x\n"] as $path) {
            self::assertSame('/', AccessLobby::localPath($path));
        }
        self::assertSame('/a.b/c?b=//1#c', AccessLobby::localPath('/a.b/c?b=//1#c'));
    }

    public function testLaravelsSessionIsLookedUpAtEachUse(): void
    {
        $laravel = $this->createMock(Illuminate\Contracts\Session\Session::class);
        $laravel->expects(self::once())->method('put')->with('accesslobby.flow', ['a' => 1]);
        $laravel->expects(self::once())->method('forget')->with('accesslobby.flow');
        $laravel->expects(self::once())->method('migrate')->with(true);
        $looked = 0;
        $store = new LaravelSession(static function () use ($laravel, &$looked) {
            $looked++;
            return $laravel;
        });
        $store->update('flow', static fn (): array => ['a' => 1]);
        $store->update('flow', static fn (): null => null);
        $store->renew();
        self::assertSame(6, $looked);
    }

    public function testAFreshSignInIsAskedForAndProvedByTheSignedTime(): void
    {
        $given = [];
        $kit = $this->kit(onSignIn: static function ($person, $organization, array $details) use (&$given): void {
            $given[] = [$details['signedInAt']?->getTimestamp(), $details['fresh']];
        });
        $query = self::query($kit->signIn(['fresh' => '1']));
        self::assertSame(['login', '0'], [$query['prompt'], $query['max_age']]);
        self::assertArrayNotHasKey('max_age', self::query($kit->signIn([])));
        self::assertSame(['create', '0'], array_values(array_intersect_key(self::query($kit->signIn(['fresh' => '1', 'create' => '1'])), ['prompt' => 1, 'max_age' => 1])));
        $at = $this->clock;
        foreach ([[$at, 303], [$at - 5, 303], [$at - 6, 400], [null, 400], [(string) $at, 400]] as [$time, $status]) {
            $this->world = ['id' => ['auth_time' => $time]];
            self::assertSame($status, $this->enter($kit, ['fresh' => '1'])->status, json_encode($time, JSON_THROW_ON_ERROR));
        }
        self::assertSame(['sign_in_not_fresh', 'sign_in_not_fresh', 'sign_in_not_fresh'], $this->errors);
        $this->world = ['id' => ['auth_time' => $at - 6000]];
        $this->enter($kit);
        self::assertSame([$at - 6000, [[$at, true], [$at - 5, true], [$at - 6000, false]]], [$kit->session()->signedInAt?->getTimestamp(), $given]);
    }

    public function testAnEmailIsOnlyFilledIn(): void
    {
        $kit = $this->kit();
        self::assertSame('ama@shop.test', self::query($kit->signIn(['create' => '1'], 'ama@shop.test'))['login_hint']);
        foreach (['no address', "a@b.test\n", str_repeat('a', 250) . '@b.test', null] as $bad) {
            self::assertArrayNotHasKey('login_hint', self::query($kit->signIn(['login_hint' => 'x@y.test', 'email' => 'x@y.test'], $bad)));
        }
    }

    public function testAppsInOnePhpSessionDoNotReadEachOther(): void
    {
        $this->enter($this->kit());
        self::assertSame(['active', 'signed-out'], [$this->kit()->session()->state, $this->kit(clientId: 'other')->session()->state]);
        foreach ([[true, '123'], [true, 'a b'], [true, 'shop', '/shop/'], [true, 'shop', '/a;b'], [true, 'shop', 'shop']] as $bad) {
            try {
                new PhpSession(...$bad);
                self::fail(json_encode($bad, JSON_THROW_ON_ERROR));
            } catch (InvalidArgumentException) {
                self::addToAssertionCount(1);
            }
        }
    }

    private function comeBack(AccessLobby $kit, ?int $signedInAt = null): Reply
    {
        $query = self::query($kit->connect('session-1:user-1', '/account/connect'));
        self::assertSame(['login', '0'], [$query['prompt'], $query['max_age']]);
        $this->nonce = $query['nonce'];
        $this->world['id'] = ['auth_time' => $signedInAt ?? $this->clock];
        return $kit->callback(['code' => 'c', 'state' => $query['state']]);
    }

    public function testAnAccountTheAppAlreadyHasIsConnectedOnlyAfterAFreshSignInAndAYes(): void
    {
        [$signedIn, $saved] = [0, []];
        $kit = $this->kit(onSignIn: static function () use (&$signedIn): void {
            $signedIn++;
        });
        self::assertSame(self::ORIGIN . '/account/connect', $this->comeBack($kit)->headers['Location']);
        self::assertSame([0, 'signed-out', 0], [$signedIn, $kit->session()->state, $this->store->renewed], 'nobody is signed in yet');
        $waiting = $kit->pendingConnection('session-1:user-1');
        self::assertSame([self::PERSON, 'a@b.test', $this->clock + 600], [$waiting?->person->id, $waiting?->person->email, $waiting?->expiresAt->getTimestamp()]);
        $reply = $kit->finishConnection('POST', self::ORIGIN, 'session-1:user-1', static function ($person) use (&$saved): array {
            $saved[] = $person->id;
            return ['user' => 'user-1'];
        }, '/account');
        self::assertSame([303, self::ORIGIN . '/account', [self::PERSON], 1], [$reply->status, $reply->headers['Location'], $saved, $this->store->renewed]);
        self::assertSame(['active', ['user' => 'user-1'], null], [$kit->session()->state, $kit->session()->data, $kit->pendingConnection('session-1:user-1')]);
    }

    public function testAnotherUserAnotherSignInAnotherSiteOrALateAnswerConnectsNothing(): void
    {
        $kit = $this->kit();
        $save = static fn () => self::fail('nothing may be saved');
        $this->comeBack($kit);
        foreach (['session-1:user-2', 'session-2:user-1'] as $account) {
            self::assertSame([null, 400], [$kit->pendingConnection($account), $kit->finishConnection('POST', self::ORIGIN, $account, $save)->status]);
        }
        self::assertSame([403, 403, 405], [$kit->finishConnection('POST', 'https://evil.test', 'session-1:user-1', $save)->status, $kit->finishConnection('POST', null, 'session-1:user-1', $save)->status,
            $kit->finishConnection('GET', self::ORIGIN, 'session-1:user-1', $save)->status]);
        $this->clock += 600;
        self::assertSame([null, 400], [$kit->pendingConnection('session-1:user-1'), $kit->finishConnection('POST', self::ORIGIN, 'session-1:user-1', $save)->status]);
        $this->comeBack($kit);
        $this->clock += 31;
        $this->world['active'] = false;
        self::assertSame(401, $kit->finishConnection('POST', self::ORIGIN, 'session-1:user-1', $save)->status, 'the AccessLobby session ended while the page was open');
        foreach ([['', '/x'], ['a', 'https://evil.test']] as $bad) {
            try {
                $kit->connect(...$bad);
                self::fail('accepted');
            } catch (InvalidArgumentException) {
                self::addToAssertionCount(1);
            }
        }
    }

    public function testAnOldSignInARefusedEntryOrAnotherLinkConnectsNothing(): void
    {
        $kit = $this->kit();
        self::assertSame([400, ['sign_in_not_fresh']], [$this->comeBack($kit, $this->clock - 60)->status, $this->errors]);
        $this->world = ['entry' => [403, 'application_entry_denied']];
        self::assertSame([403, null], [$this->comeBack($kit)->status, $kit->pendingConnection('session-1:user-1')]);
        $this->world = [];
        $this->comeBack($kit);
        $reply = $kit->finishConnection('POST', self::ORIGIN, 'session-1:user-1', static fn () => throw new SignInError('already_connected', 'link_exists'));
        self::assertSame([409, 'signed-out', 'link_exists'], [$reply->status, $kit->session()->state, end($this->errors)]);
        self::assertStringContainsString('already connected', $reply->body);
    }
}
