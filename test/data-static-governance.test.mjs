import assert from 'node:assert/strict';
import test from 'node:test';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { ESLint } from 'eslint';
import { readFile, readdir } from 'node:fs/promises';

const root = fileURLToPath(new URL('../src/', import.meta.url));
const pinnedVendor = 'markdown/vendor/marked-16.4.2.mjs';

// Only a single, local forwarding statement is not a second implementation.
// A launcher that calls a function or inspects argv must itself be typechecked.
function forwardsToCheckedTypeScript(file, source, inputs) {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (ast.parseDiagnostics.length || ast.statements.length !== 1) return false;
  const [statement] = ast.statements;
  if (
    !ts.isExportDeclaration(statement) &&
    !(ts.isImportDeclaration(statement) && !statement.importClause)
  )
    return false;
  const target = statement.moduleSpecifier;
  return (
    !statement.attributes &&
    target &&
    ts.isStringLiteral(target) &&
    /^\.\/[\w.-]+\.mts$/u.test(target.text) &&
    inputs.has(resolve(dirname(file), target.text))
  );
}

function coverage(name, source, inputs) {
  if (name === pinnedVendor) return 'vendor';
  const file = resolve(root, name);
  assert.doesNotMatch(source, /@ts-(?:nocheck|ignore|expect-error)\b/, name);
  if (file.endsWith('.mts') || /^(?:#![^\n]*\n)?\/\/ @ts-check\b/.test(source)) {
    assert.ok(inputs.has(file), 'Missing strict compiler input: ' + name);
    return 'checked';
  }
  // Preserve the existing stronger policy for Data, including its JavaScript API.
  if (!name.startsWith('data/') && forwardsToCheckedTypeScript(file, source, inputs))
    return 'bridge';
  assert.fail('Use checked TypeScript or a checked JavaScript compiler input: ' + name);
}

test('owned source-directory JavaScript and Data TypeScript have explicit compiler coverage', async (t) => {
  const config = ts.getParsedCommandLineOfConfigFile(
    fileURLToPath(new URL('../tsconfig.json', import.meta.url)),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic(error) {
        assert.fail(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
      }
    }
  );
  assert.ok(config);
  assert.deepEqual(config.errors, []);
  assert.equal(config.options.strict, true);
  const inputs = new Set(config.fileNames.map((name) => resolve(name)));
  const lint = new ESLint({ cwd: resolve(root, '..') });
  const inventory = { checked: [], bridge: [], vendor: [] };
  for (const path of (await readdir(root, { recursive: true })).sort()) {
    const name = path.split(sep).join('/');
    if (!name.includes('/') || !(/\.[cm]?jsx?$/.test(name) || /^data\/.*\.[cm]?ts$/.test(name)))
      continue;
    const group = coverage(name, await readFile(join(root, path), 'utf8'), inputs);
    if (group !== 'vendor' && /\.[cm]?js$/.test(name)) {
      const rules = (await lint.calculateConfigForFile(join(root, path)))?.rules;
      assert.equal(rules?.eqeqeq?.[0], 2, name);
      assert.equal(rules?.['no-unused-vars']?.[0], 2, name);
    }
    inventory[group].push(name);
  }
  for (const [group, names] of Object.entries(inventory))
    t.diagnostic(group + ': ' + names.join(', '));
});

test('a compatibility bridge cannot hide executable code or an unchecked implementation', () => {
  const name = 'owner-memory/example.mjs';
  const inputs = new Set([resolve(root, 'owner-memory/owner.mts')]);
  const bridge = "export { read } from './owner.mts';";
  assert.equal(coverage(name, bridge, inputs), 'bridge');
  assert.equal(coverage(name, "import './owner.mts';", inputs), 'bridge');
  assert.throws(() => coverage(name, bridge + '\nread();', inputs), /Use checked TypeScript/);
  assert.throws(
    () => coverage(name, "export * from './absent.mts';", inputs),
    /Use checked TypeScript/
  );
  assert.throws(
    () => coverage(name, '// @ts-check\n' + bridge, inputs),
    /Missing strict compiler input/
  );
});
