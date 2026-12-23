import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { readFile, readdir } from 'node:fs/promises';

test('data modules and the scheduled-delivery launcher are strictly typed without exceptions', async () => {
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
  const files = (await readdir(root, { recursive: true }))
    .filter((filename) => /\.(?:c|m)?(?:ts|js)$/.test(filename))
    .map((filename) => new URL(filename, root));
  // TypeScript otherwise prefers cli.mts over the same-named Node ESM launcher.
  files.push(new URL('../src/schedule-delivery/cli.mjs', import.meta.url));
  for (const file of files) {
    const filename = fileURLToPath(file);
    const source = await readFile(file, 'utf8');
    assert.ok(typechecked.has(filename), `No compiler coverage for ${filename}`);
    assert.ok(!/@ts-(?:nocheck|ignore|expect-error)\b/.test(source), filename);
    assert.ok(
      filename.endsWith('.mts') || (filename.endsWith('.mjs') && /^\/\/ @ts-check\b/m.test(source)),
      `Use .mts or checked .mjs for ${filename}`
    );
  }
});
