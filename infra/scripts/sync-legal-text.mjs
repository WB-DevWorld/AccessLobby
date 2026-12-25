// Copies docs/legal into the website, which shows the text on /legal/privacy
// and /legal/terms (LEG-004). Run it after every change to those two files:
//   node infra/scripts/sync-legal-text.mjs
import { readFileSync, writeFileSync } from 'node:fs';
const root = new URL('../../', import.meta.url);
const lines = name => JSON.stringify(readFileSync(new URL(`docs/legal/${name}.md`, root), 'utf8').trimEnd().split('\n'), null, 2);
writeFileSync(new URL('apps/web/lib/legal-text.generated.ts', root), `// Written by infra/scripts/sync-legal-text.mjs from docs/legal. Do not edit by hand.
export const legalText = {
privacy: ${lines('privacy-notice')},
terms: ${lines('terms-of-service')},
} as const;
`);
