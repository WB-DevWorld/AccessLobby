# Finite grant expiry fixture under concurrent integration load

The initial integrated API run passed263/264. The existing positive admission
assertion ran after arming a100ms grant deadline; under parallel build/test load
that deadline had genuinely passed before the protected read completed. The
API correctly returned denied. This is a fixture scheduling assumption, not a
demonstrated product expiry defect.

The same grant row now first proves admission with a finite one-hour deadline.
The fixture then arms a100ms deadline, waits using PostgreSQL pg_sleep(0.15)
and asserts that row's expires_at <= clock_timestamp() before requiring denied
admission. Finite future admission and genuine stored-deadline passage remain
tested, without requiring an arbitrary sub100ms protected response.

The original failure/logs are retained. No product token/grant lifetime,
production request budget, assertion of expired denial or host clock changed.
An independent finite read-only review found no blocker in this fixture repair.
Final corrected full-suite results are recorded by the integrated coordinator.
