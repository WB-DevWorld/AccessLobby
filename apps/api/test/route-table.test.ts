import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

// Every route with who may call it and which request budget it is charged to.
// A new route, a moved one or a weaker check shows up here as a reviewed change:
//   npx tsx test/route-table.test.ts --update   (from apps/api)
const src = new URL('../src/', import.meta.url);
const snapshot = new URL('./route-table.txt', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, src), 'utf8');

interface Route { method: string; path: string; line: string }

function decorator(node: ts.Node, names: RegExp) {
  for (const item of ts.canHaveDecorators(node) ? ts.getDecorators(node) ?? [] : []) {
    if (ts.isCallExpression(item.expression) && names.test(item.expression.expression.getText())) return item.expression;
  }
  return undefined;
}

function access(handler: ts.MethodDeclaration, method: string) {
  let found: string | undefined;
  const visit = (node: ts.Node): void => {
    if (!found && ts.isCallExpression(node)) {
      const name = node.expression.getText();
      const args = node.arguments.map(argument => argument.getText());
      const budget = (value?: string) => value?.replaceAll("'", '') ?? (method === 'GET' ? 'private-read' : 'invitation-write');
      if (name === 'this.withOperatorPerson') found = `operator ${budget(args[4])}`;
      if (name === 'this.withPerson') found = `${args[3] === 'true' ? 'accesslobby-web' : 'any-client'} ${budget(args[5])}`;
      if (name === 'this.withClosedAccount') found = `closed-account ${budget()}`;
      if (name === 'this.withSharing') found = `accesslobby-web ${budget()}`;
      if (name === 'this.withCompanyReview') found = `operator ${budget()}`;
      if (name === 'this.withMachine') found = `${args[3] && args[3] !== 'undefined' ? 'machine-or-pass' : 'machine'} ${args[4] ? budget(args[4]) : 'private-read'}`;
      if (name === 'this.withRecoveryKey') found = 'recovery-key auth-resolution';
      if (name === 'this.withPublicDirectory') found = 'public directory';
      if (name === 'this.peerSession') found = 'peer-receipt capability';
      if (name === 'authenticateBearer') found = 'bearer auth-resolution';
      if (name === 'this.acceptBudget') found = 'public capability';
    }
    ts.forEachChild(node, visit);
  };
  visit(handler);
  return found ?? 'public unmetered';
}

function routes(): Route[] {
  const classes = new Map<string, Route[]>();
  for (const file of readdirSync(new URL('controllers/', src)).sort()) {
    const source = ts.createSourceFile(file, read(`controllers/${file}`), ts.ScriptTarget.ES2022, true);
    source.forEachChild(node => {
      if (!ts.isClassDeclaration(node) || !decorator(node, /^Controller$/)) return;
      assert.equal(decorator(node, /^Controller$/)!.arguments.length, 0, `${file}: write full paths on each route`);
      const found: Route[] = [];
      for (const member of node.members) {
        const verb = decorator(member, /^(Get|Post|Put|Patch|Delete|All|Options|Head)$/);
        if (!verb || !ts.isMethodDeclaration(member)) continue;
        const method = verb.expression.getText().toUpperCase();
        const argument = verb.arguments[0];
        assert(argument && ts.isStringLiteral(argument), `${file}: route paths must be plain strings`);
        const code = decorator(member, /^HttpCode$/)?.arguments[0]?.getText();
        found.push({ method, path: argument.text,
          line: `${method} ${argument.text} ${access(member, method)}${code ? ` ${code}` : ''}` });
      }
      classes.set(node.name!.text, found);
    });
  }
  // Nest registers controllers in the order main.ts lists them.
  const listed = /controllers: \[([^\]]+)\]/.exec(read('main.ts'))![1]!.split(',').map(name => name.trim());
  assert.deepEqual([...listed].sort(), [...classes.keys()].sort(), 'main.ts must register every controller once');
  return listed.flatMap(name => classes.get(name)!);
}

const all = routes();
const table = all.map(route => route.line).sort().join('\n') + '\n';
if (process.argv.includes('--update')) {
  const { writeFileSync } = await import('node:fs');
  writeFileSync(snapshot, table);
}

test('every route keeps its reviewed caller, budget and status', () => {
  assert.equal(table, readFileSync(snapshot, 'utf8'));
});

test('no route is hidden by one registered before it', () => {
  all.forEach((later, index) => {
    for (const earlier of all.slice(0, index)) {
      const pattern = new RegExp(`^${earlier.path.replace(/:\w+/g, '[^/]+')}$`);
      assert(earlier.method !== later.method || !pattern.test(later.path), `${earlier.line} hides ${later.line}`);
    }
  });
});
