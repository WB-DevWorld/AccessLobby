<?php

declare(strict_types=1);

namespace AccessLobby\Kit;

/** One request at a time: no redirects, a time limit and a size limit. */
final class Http
{
    private const int LARGEST = 65_536;

    /**
     * @param non-empty-string $method
     * @param non-empty-string $url
     * @param list<string> $headers
     * @return array{int, string} Status and body
     */
    public function __invoke(string $method, string $url, array $headers, ?string $body, int $seconds): array
    {
        $reply = '';
        $request = curl_init();
        curl_setopt_array($request, [
            CURLOPT_URL => $url, CURLOPT_CUSTOMREQUEST => $method, CURLOPT_HTTPHEADER => $headers, CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_PROTOCOLS_STR => 'http,https', CURLOPT_TIMEOUT => $seconds, CURLOPT_CONNECTTIMEOUT => $seconds, CURLOPT_NOSIGNAL => true,
            CURLOPT_WRITEFUNCTION => static function (\CurlHandle $handle, string $part) use (&$reply): int {
                $reply .= $part;
                return strlen($reply) > self::LARGEST ? 0 : strlen($part);
            },
        ] + ($body === null ? [] : [CURLOPT_POSTFIELDS => $body]));
        if (curl_exec($request) === false) {
            throw new \RuntimeException('Request failed: ' . curl_errno($request));
        }
        return [(int) curl_getinfo($request, CURLINFO_RESPONSE_CODE), $reply];
    }
}
