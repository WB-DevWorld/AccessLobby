/** The release that made this page or worker. Compared for equality only: a commit has no order. */
export function currentBuildId(sha = process.env.GIT_SHA) {
  return sha && /^[0-9a-f]{40}$/.test(sha) ? sha : 'local-build';
}
