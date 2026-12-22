import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

test('linked PDF loading does not initialize Project orchestration or a Workspace host', async () => {
  const hooks = registerHooks({
    load(url, context, next) {
      if (url.endsWith('/src/research-project/project.mts') || url.includes('/src/gui-host/'))
        throw new Error('Linked PDF pulled a Project or Workspace host: ' + url);
      return next(url, context);
    }
  });
  try {
    // Make sure the guard is active in this isolated Node test process.
    await assert.rejects(import('../src/research-project/project.mts'), /Linked PDF pulled/);
    const { openLinkedWebPdfOwner } = await import('../src/pdf/linked.mts');
    // Removing an import must not grant a default authority.
    assert.throws(() => openLinkedWebPdfOwner(), /WEB_PDF_SCOPE_DENIED/);
  } finally {
    hooks.deregister();
  }
});
