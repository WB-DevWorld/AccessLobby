<?php

declare(strict_types=1);

namespace AccessLobby\Kit;

use Illuminate\Contracts\Session\Session as Store;

/** Laravel's session, looked up at each use so that it is always the current visitor's. */
final readonly class LaravelSession implements SessionStore
{
    /** @param \Closure(): Store $current For example `fn () => request()->session()` */
    public function __construct(private \Closure $current)
    {
    }

    public function read(string $name): ?array
    {
        $value = ($this->current)()->get("accesslobby.$name");
        return is_array($value) ? $value : null;
    }

    public function update(string $name, callable $change): void
    {
        $value = $change($this->read($name));
        $value === null ? ($this->current)()->forget("accesslobby.$name") : ($this->current)()->put("accesslobby.$name", $value);
    }

    public function renew(): void
    {
        ($this->current)()->migrate(true);
        ($this->current)()->regenerateToken();
    }
}
