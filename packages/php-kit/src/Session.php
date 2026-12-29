<?php

declare(strict_types=1);

namespace AccessLobby\Kit;

final readonly class Session
{
    /**
     * `person` is set only when the state is `active`. For `unavailable`, say "try again", never "no access".
     *
     * @param 'active'|'signed-out'|'unavailable' $state
     * @param mixed $data What `onSignIn` returned.
     * @param array<string, ?string>|null $organization Only with the `website` option, as it was at sign-in.
     * @param ?\DateTimeImmutable $signedInAt When the person last entered a password or used a passkey, maybe for another app.
     */
    public function __construct(
        public string $state,
        public ?Person $person = null,
        public mixed $data = null,
        public ?array $organization = null,
        public ?\DateTimeImmutable $expiresAt = null,
        public ?\DateTimeImmutable $signedInAt = null,
    ) {
    }
}
