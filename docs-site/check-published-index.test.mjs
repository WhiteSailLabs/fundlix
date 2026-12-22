import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyIndexResponse } from './check-published-index.mjs';

const body = '# Fundlix\n';
const response = (text, status, type) => new Response(text, { status, headers: { 'content-type': type } });
test('accepts the expected plain-text index with a charset', async () => {
  await verifyIndexResponse(response(body, 200, 'text/plain; charset=utf-8'), body);
});
test('rejects an HTTP error, HTML fallback or stale plain text', async () => {
  for (const [text, code, type] of [[body, 404, 'text/plain'], [body, 200, 'text/html'], ['stale', 200, 'text/plain']])
    await assert.rejects(verifyIndexResponse(response(text, code, type), body));
});
