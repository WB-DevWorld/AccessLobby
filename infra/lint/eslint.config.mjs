// ESLint for the API and the web app. From the repository root:
//   npm ci --prefix infra/lint --ignore-scripts && npm run --prefix infra/lint lint
// ESLint 9: Next.js 16's own config and its React, import and a11y plugins
// support ESLint up to 9, so this stays on 9 until they support 10.
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const web = resolve(root, 'apps/web');

export default defineConfig([
  globalIgnores(['**/node_modules/**', '**/dist/**', '**/.next/**', '**/next-env.d.ts', '**/coverage/**']),
  {
    name: 'accesslobby/api',
    basePath: resolve(root, 'apps/api'),
    files: ['**/*.ts', '**/*.mjs'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    languageOptions: { globals: { ...globals.node } },
    rules: {
      // Input checks deliberately reject control characters with /[\x00-\x1f]/.
      'no-control-regex': 'off'
    }
  },
  {
    // Nest hands the controller Express request and response objects; the
    // controller and test doubles keep `any` there. Everywhere else it is an error.
    name: 'accesslobby/api-boundary',
    basePath: resolve(root, 'apps/api'),
    files: ['src/main.ts', 'src/services.ts', 'src/controllers/**', 'test/**'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' }
  },
  {
    name: 'accesslobby/web',
    basePath: web,
    extends: [nextVitals, tseslint.configs.recommended],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    settings: { next: { rootDir: web } },
    rules: {
      // React Compiler rules. The app does not use the compiler, and these flag
      // deliberate patterns (hydration-safe state set in an effect, server
      // components that catch API failures). Rules of hooks and dependencies stay on.
      'react-hooks/error-boundaries': 'off',
      'react-hooks/purity': 'off',
      'react-hooks/refs': 'off',
      'react-hooks/set-state-in-effect': 'off'
    }
  },
  {
    name: 'accesslobby/web-tests',
    basePath: web,
    files: ['test/**'],
    // Tests render with createElement, whose typed props require `children`.
    rules: { '@typescript-eslint/no-explicit-any': 'off', 'react/no-children-prop': 'off' }
  },
  {
    name: 'accesslobby/shared',
    rules: {
      // Unused names are errors, except deliberate `_` placeholders.
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }]
    }
  }
]);
