/** UPD-001. What an open page does about the newest worker the browser has.
 * `quiet`: the page is already this release, so only the worker still has to follow.
 * `offer`: the page is another release. `none`: nothing to do. */
export function updateStep(pageBuild: string, workerBuild: unknown, waiting: boolean): 'quiet' | 'offer' | 'none' {
  if (workerBuild === pageBuild) return waiting ? 'quiet' : 'none';
  // A worker from before UPD-001 cannot say its release. One that waits is still another release.
  return waiting || typeof workerBuild === 'string' ? 'offer' : 'none';
}

/** Sent to the page just before it reloads. A form that could keep everything typed counts itself
 * in `kept`; anything that would be lost cancels the event. */
export const beforeUpdateEvent = 'accesslobby-before-update';
export type BeforeUpdate = CustomEvent<{ kept: number }>;
