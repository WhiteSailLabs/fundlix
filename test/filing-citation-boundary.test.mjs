import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

test('filing references work without any UI module and code samples cannot attest to the answer', async () => {
  const hooks = registerHooks({
    load(url, context, next) {
      if (/\/src\/(?:gui|gui-host|guest-ui|account-ui)\//u.test(url))
        throw new Error('UI crossed the filing boundary: ' + url);
      return next(url, context);
    }
  });
  try {
    // A positive control proves this isolated process would detect the former GUI dependency.
    await assert.rejects(import('../src/gui/markdown.mts'), /UI crossed the filing boundary/);
    const { finalizeFilingAnswer } =
      await import('../src/research-project/filing-answer-finalizer.mts');
    const sourceRef = 'web-pdf-page:sha256:' + 'a'.repeat(64);
    const marker = '[[PDF:' + sourceRef + ']]';
    const messages = [
      { role: 'assistant', calls: [{ id: 'sample', name: 'public_web_linked_pdf_page' }] },
      {
        role: 'tool',
        callId: 'sample',
        result: {
          callId: 'sample',
          dispatched: true,
          status: 'succeeded',
          value: { kind: 'web-pdf-original-page', sourceRef, text: 'A synthetic original excerpt.' }
        }
      }
    ];
    const run = (text) =>
      finalizeFilingAnswer({ text, question: 'Cite the original PDF.', messages });
    const answer = 'Synthetic answer ' + marker + ' and the same reference ' + marker;
    assert.deepEqual(run(answer), { text: answer });
    for (const text of [
      '~~~\n' + marker + '\n~~~',
      String.fromCharCode(96) + marker + String.fromCharCode(96),
      '[[PDF:invalid]]'
    ]) {
      const partial = run(text);
      assert.equal(partial.degraded, true);
      assert.equal(partial.excerptCount, 1);
      assert.ok(partial.text.includes('A synthetic original excerpt.'));
      assert.ok(partial.text.includes(marker));
    }
  } finally {
    hooks.deregister();
  }
});
