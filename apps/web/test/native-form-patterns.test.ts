import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const paths = ['app/organizations/[id]/page.tsx', 'app/apps/manage/page.tsx', 'app/apps/manage/[id]/page.tsx',
  'app/apps/manage/[id]/grants/page.tsx', 'app/admin/applications/[id]/page.tsx',
  'app/admin/applications/[id]/suspension/page.tsx', 'app/admin/organizations/[id]/suspension/page.tsx', 'app/admin/applications/[id]/launch/page.tsx', 'app/admin/applications/[id]/logo/page.tsx',
  'app/admin/people/[id]/page.tsx', 'app/admin/people/[id]/sessions/page.tsx'];
export const nativePatterns: { path: string; name: string; pattern: string }[] = [];
for (const path of paths) {
  const source = ts.createSourceFile(path, readFileSync(new URL('../' + path, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  function inspect(node: ts.Node) {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(source) === 'input') {
      const attributes = new Map(node.attributes.properties.filter(ts.isJsxAttribute).map(attribute =>
        [attribute.name.getText(source), attribute.initializer && ts.isStringLiteral(attribute.initializer) ? attribute.initializer.text : null]));
      const name = attributes.get('name'), pattern = attributes.get('pattern');
      if (name && pattern) nativePatterns.push({ path, name, pattern });
    }
    ts.forEachChild(node, inspect);
  }
  inspect(source);
}

test('actual native form constraints compile under the browser Unicode-sets pattern rules', () => {
  assert(nativePatterns.length >= 15);
  for (const field of nativePatterns) assert.doesNotThrow(() => new RegExp(`^(?:${field.pattern})$`, 'v'),
    `${field.path}: ${field.name} must retain native browser validation`);
});

test('person IDs, client IDs and action references reject malformed text before a native POST', () => {
  const values: Record<string, { valid: string[]; invalid: string[] }> = {
    personId: { valid: ['b81b1db0-98b3-4e61-9922-e1bedfefba11', 'B81B1DB0-98B3-4E61-9922-E1BEDFEFBA11'],
      invalid: ['not-a-person', 'f'.repeat(36), 'b81b1db0_98b3_4e61_9922_e1bedfefba11'] },
    clientId: { valid: ['reference-consumer_2'], invalid: ['UPPERCASE CLIENT', 'client/id', 'client@example'] },
    reference: { valid: ['review-2026/12:one', 'case_1234.ok'], invalid: ['bad reference?', '<reference>', 'ab'] },
  };
  for (const field of nativePatterns) {
    const cases = values[field.name]; if (!cases) continue;
    const constraint = new RegExp(`^(?:${field.pattern})$`, 'v');
    for (const value of cases.valid) assert.equal(constraint.test(value), true, `${field.path}: ${field.name} accepts its valid input`);
    for (const value of cases.invalid) assert.equal(constraint.test(value), false, `${field.path}: ${field.name} blocks malformed input`);
  }
});
