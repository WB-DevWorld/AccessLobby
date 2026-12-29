<?php

declare(strict_types=1);

namespace AccessLobby\Kit;

/**
 * PHP's own sessions. If your app already started one, the kit uses it. If not,
 * the kit starts it with a safe cookie and closes it again after each use.
 *
 * For several apps on one host name, give each its own `$name` and `$path`, such as `shop` and `/shop`.
 * They count only when the kit starts the session.
 */
final readonly class PhpSession implements SessionStore
{
    public function __construct(private bool $secure = true, private ?string $name = null, private string $path = '/')
    {
        // PHP does not accept a session name of digits only.
        if ($name !== null && !preg_match('/^(?=.*[a-z])[a-z0-9_-]{1,40}$/iD', $name)) {
            throw new \InvalidArgumentException('AccessLobby: the session name must be 1 to 40 letters, digits, "-" or "_"');
        }
        if ($path !== '/' && (AccessLobby::localPath($path) !== $path || preg_match('/[;,?#]|\/$/', $path))) {
            throw new \InvalidArgumentException('AccessLobby: the session path must be a path with no slash at the end');
        }
    }

    public function read(string $name): ?array
    {
        // Someone who never signed in here needs no session cookie.
        if (session_id() === '' && !isset($_COOKIE[$this->name ?? session_name()])) {
            return null;
        }
        return $this->with(static function () use ($name): ?array {
            $value = $_SESSION['accesslobby'][$name] ?? null;
            return is_array($value) ? $value : null;
        });
    }

    public function update(string $name, callable $change): void
    {
        // PHP holds a lock on the session here, so two requests cannot undo each other's change.
        $this->with(static function () use ($name, $change): void {
            $value = $_SESSION['accesslobby'][$name] ?? null;
            $value = $change(is_array($value) ? $value : null);
            if ($value === null) {
                unset($_SESSION['accesslobby'][$name]);
            } else {
                $_SESSION['accesslobby'][$name] = $value;
            }
        });
    }

    public function renew(): void
    {
        $this->with(static fn (): bool => session_regenerate_id(true));
    }

    /**
     * @template T
     * @param callable(): T $work
     * @return T
     */
    private function with(callable $work): mixed
    {
        $own = session_status() !== PHP_SESSION_ACTIVE;
        // Lax, because the visitor comes back from another site. Strict would lose the sign-in.
        if ($own && !session_start(['use_strict_mode' => true, 'use_only_cookies' => true, 'cookie_httponly' => true, 'cookie_samesite' => 'Lax', 'cookie_secure' => $this->secure, 'cookie_path' => $this->path] + ($this->name === null ? [] : ['name' => $this->name]))) {
            throw new \RuntimeException('AccessLobby: the PHP session could not be started');
        }
        try {
            return $work();
        } finally {
            if ($own) {
                session_write_close();
            }
        }
    }
}
