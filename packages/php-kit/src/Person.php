<?php

declare(strict_types=1);

namespace AccessLobby\Kit;

final readonly class Person
{
    /** `id` is the lasting ID. Store it with `issuer` and `subject`; never match people by email. */
    public function __construct(
        public string $id,
        public string $issuer,
        public string $subject,
        public ?string $email,
        public bool $emailVerified,
        public ?string $name,
    ) {
    }
}
