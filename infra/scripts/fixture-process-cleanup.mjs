/** Test-fixture lifecycle only. This is not an operations/host process runner. */
export class FixtureProcessCleanupError extends Error {
  constructor(code) { super(code); this.name = 'FixtureProcessCleanupError'; this.code = code; }
}

/** A signal being sent (or kill returning false) never proves process exit. */
export async function stopOwnedFixtureProcess(child, { gracefulMs = 5000, killedMs = 1000 } = {}) {
  if (![gracefulMs, killedMs].every(value => Number.isSafeInteger(value) && value >= 1 && value <= 30000)
      || !child || typeof child.on !== 'function' || typeof child.off !== 'function' || typeof child.kill !== 'function') {
    throw new FixtureProcessCleanupError('fixture_process_cleanup_input_invalid');
  }
  const exitedState = () => typeof child.exitCode === 'number' || typeof child.signalCode === 'string';
  const ownsPid = () => Number.isSafeInteger(child.pid) && child.pid > 0;
  let exited = exitedState(), spawnFailed = !ownsPid() && exited, wake, timer;
  const onExit = () => { exited = true; wake?.(); };
  const onError = () => { if (!ownsPid()) { spawnFailed = true; wake?.(); } };
  child.on('exit', onExit); child.on('error', onError);
  function wait(milliseconds) {
    if (exited || spawnFailed || exitedState()) return Promise.resolve();
    return new Promise(resolve => {
      const finish = () => { clearTimeout(timer); timer = undefined; wake = undefined; resolve(); };
      wake = finish; timer = setTimeout(finish, milliseconds);
    });
  }
  function signal(name) {
    try { child.kill(name); } catch { /* Still require an observed exit within the bound. */ }
  }
  function confirmed() {
    if (spawnFailed) throw new FixtureProcessCleanupError('fixture_process_spawn_failed');
    return exited || exitedState();
  }
  try {
    if (confirmed()) return { exitConfirmed: true, escalated: false };
    signal('SIGTERM'); await wait(gracefulMs);
    if (confirmed()) return { exitConfirmed: true, escalated: false };
    signal('SIGKILL'); await wait(killedMs);
    if (confirmed()) return { exitConfirmed: true, escalated: true };
    throw new FixtureProcessCleanupError('fixture_process_exit_unconfirmed');
  } finally {
    clearTimeout(timer); wake = undefined;
    child.off('exit', onExit); child.off('error', onError);
  }
}

/** A failed resource must not skip the remaining owned fixture cleanup. */
export async function cleanupFixtureResources(resources) {
  const failures = [];
  for (const { name, run } of resources) {
    try { await run(); }
    catch (error) {
      failures.push({ name, code: typeof error?.code === 'string' && /^[a-z][a-z0-9_]{0,79}$/.test(error.code)
        ? error.code : 'fixture_cleanup_failed' });
    }
  }
  return failures;
}
