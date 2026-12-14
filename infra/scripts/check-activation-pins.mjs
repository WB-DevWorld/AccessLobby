// Fails when the compiled worker or provisioner no longer matches the hashes
// pinned in run-reviewed-activation.mjs. The runner refuses an unpinned binary
// at activation time; this check makes the drift visible in CI instead.
// Run after `pnpm build`: node infra/scripts/check-activation-pins.mjs
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { profiles } from './run-reviewed-activation.mjs';

const apiRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../apps/api');
const files = { workerSha256: 'dist/activation-worker.js', provisionerSha256: 'dist/provision-app.js' };
let failed = false;
for (const [key, relative] of Object.entries(files)) {
  const actual = createHash('sha256').update(readFileSync(resolve(apiRoot, relative))).digest('hex');
  for (const [name, profile] of Object.entries(profiles)) {
    if (profile[key] === actual) continue;
    failed = true;
    console.error(`${relative}: built ${actual}, ${name} profile pins ${profile[key]}. ` +
      'Review the source change, then update the pin in infra/scripts/run-reviewed-activation.mjs and docs/runbooks/reviewed-activation-runner.md.');
  }
  if (!failed) console.log(`${relative}: ${actual} matches every profile`);
}
if (failed) process.exit(1);
