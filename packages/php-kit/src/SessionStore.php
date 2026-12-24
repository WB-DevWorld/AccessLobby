<?php

declare(strict_types=1);

namespace AccessLobby\Kit;

/**
 * Where the kit keeps its part of the visitor's session. It must be on the
 * server: the values include the session receipt, which is as good as a key.
 */
interface SessionStore
{
    /** @return array<string, mixed>|null */
    public function read(string $name): ?array;

    /**
     * Replace the value with what `$change` makes of the current one. `null` removes it. Values are plain: no objects.
     *
     * @param callable(array<string, mixed>|null): (array<string, mixed>|null) $change
     */
    public function update(string $name, callable $change): void;

    /** Give the session a new ID and make the old one useless, keeping what it holds. */
    public function renew(): void;
}
