<?php

declare(strict_types=1);

namespace AccessLobby\Kit;

/** Who waits to be connected to an account your app already has. Nothing is saved yet. */
final readonly class PendingConnection
{
    public function __construct(public Person $person, public \DateTimeImmutable $expiresAt)
    {
    }
}
