import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { readFile, readdir } from 'node:fs/promises';

test('all data modules are strictly typed without exceptions', async () => {
  const configFile = fileURLToPath(new URL('../tsconfig.json', import.meta.url));
  const config = ts.getParsedCommandLineOfConfigFile(
    configFile,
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
  const typechecked = new Set(config.fileNames);
  const root = new URL('../src/data/', import.meta.url);
  for (const filename of await readdir(root, { recursive: true })) {
    if (!/\.(?:c|m)?(?:ts|js)$/.test(filename)) continue;
    const file = new URL(filename, root);
    const source = await readFile(file, 'utf8');
    assert.ok(typechecked.has(fileURLToPath(file)), `No compiler coverage for ${filename}`);
    assert.ok(!/@ts-(?:nocheck|ignore|expect-error)\b/.test(source), filename);
    assert.ok(
      filename.endsWith('.mts') || (filename.endsWith('.mjs') && /^\/\/ @ts-check\b/m.test(source)),
      `Use .mts or checked .mjs for ${filename}`
    );
  }
});
