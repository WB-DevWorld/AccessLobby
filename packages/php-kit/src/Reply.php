<?php

declare(strict_types=1);

namespace AccessLobby\Kit;

final readonly class Reply
{
    /** @param array<string, string> $headers */
    public function __construct(public int $status, public array $headers = [], public string $body = '')
    {
    }

    public static function redirect(string $location): self
    {
        return new self(303, ['Location' => $location, 'Cache-Control' => 'no-store', 'Referrer-Policy' => 'no-referrer']);
    }

    /** For plain PHP. A framework builds its own response from the three properties. */
    public function send(): void
    {
        foreach ($this->headers as $name => $value) {
            header("$name: $value");
        }
        http_response_code($this->status);
        echo $this->body;
    }
}
