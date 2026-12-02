# PWA update cadence after browser clock correction

Source base: PR110 head448d5ab, with Cursor's fixture-only62a2cbd preserved.
Relates to #10 and #85; no host or installed-device acceptance is claimed.

The actual lifecycle component used negative elapsed wall time as a reason to
throttle a check. After a browser clock correction backward, focus/reconnect
checks could therefore remain suppressed until the old clock value returned.
The reproduced component regression failed with one update instead of two.

The correction permits one fresh local update check when elapsed time is
negative, then starts the existing sixty-second throttle from the new
observation. Normal early focus still throttles, and the exact sixty-second
boundary permits the next check. Registration, dirty-form and multiwindow
activation authority, offline shell policy and identity/session behavior remain.

The actual component-effect regression and existing activation/cache suites
pass29cases. A corresponding production-Next/browser regression counts actual
native ServiceWorkerRegistration.update calls while injecting browser-only
wall-clock offsets. It preserves worker updates, ordinary throttling, no
identity cookie and no page error controls. That new browser proof requires
the integrated build/run before it can be reported passing.

No dependency, native clock, token lifetime, host setting or physical device is
changed. Clock injection is restricted to an owned local browser fixture.
