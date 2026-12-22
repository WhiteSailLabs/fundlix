import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { openResearchMaterials } from '../src/research-project/materials.mts';

test('knowledge page and acquisition receipt reads work without loading project orchestration', async (t) => {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/knowledge-read-boundary-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const scope = { projectDir, projectId: 'synthetic' };
  const file = join(projectDir, 'sample.txt');
  const contents = 'Synthetic example: a document for a cold read.';
  await writeFile(file, contents);
  const store = await openResearchMaterials({ ...scope, create: true });
  await store.import({ id: 'source', file });
  const acquisitionDir = join(projectDir, 'knowledge-acquisitions', 'still-unknown');
  await mkdir(acquisitionDir, { recursive: true });
  const before = (await readdir(projectDir)).sort();

  const workflow = new URL('../src/research-project/project.mts', import.meta.url).href;
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context);
      if (result.url === workflow) throw new Error('Project workflow is not available');
      return result;
    }
  });
  try {
    // Positive control: this same loader denies the orchestration barrel used by the old imports.
    await assert.rejects(import(workflow), /Project workflow is not available/);
    const { readCurrentKnowledgePage } = await import('../src/knowledge/current.mts');
    const { inspectKnowledgeAcquisition } = await import('../src/knowledge/acquisition.mts');
    const ref = { ...scope, id: 'source', revision: 1, page: 1 };
    const page = await readCurrentKnowledgePage(ref);
    assert.equal(page.source.text, contents);
    assert.equal(page.source.revision, 1);
    await assert.rejects(readCurrentKnowledgePage({ ...ref, expectedSha256: '0'.repeat(64) }), {
      code: 'KNOWLEDGE_PAGE_HASH_MISMATCH'
    });
    assert.deepEqual(
      await inspectKnowledgeAcquisition({ projectDir, acquisitionId: 'still-unknown' }),
      {
        status: 'unknown',
        automaticReplayAllowed: false
      }
    );
    assert.deepEqual(await readdir(acquisitionDir), []);
    assert.deepEqual((await readdir(projectDir)).sort(), before);
  } finally {
    hook.deregister();
  }
});
