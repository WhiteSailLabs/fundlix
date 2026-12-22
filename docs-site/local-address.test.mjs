import assert from 'node:assert/strict';
import test from 'node:test';
import { mountLocalAddress } from './public/local-address.js';

function controls() {
  const events = [];
  const status = { textContent: '' };
  const button = { hidden: true, dataset: { copied: 'copied', manual: 'manual' },
    addEventListener(name, fn) { assert.equal(name, 'click'); this.activate = fn; } };
  const input = { value: 'http://127.0.0.1:19876', focus: () => events.push('focus'), select: () => events.push('select') };
  const doc = { getElementById: (id) => ({'copy-status': status, 'workspace-url': input, 'copy-workspace-url': button})[id] };
  return { doc, status, button, input, events };
}

test('copies only the displayed address, on explicit activation', async () => {
  const { doc, status, button, input, events } = controls();
  mountLocalAddress(doc, (s) => events.push(s));
  assert.equal(button.hidden, false);
  assert.deepEqual(events, []);
  await button.activate();
  assert.deepEqual(events, [input.value]);
  assert.equal(status.textContent, 'copied');
});

test('denied or unavailable clipboard selects the address instead', async () => {
  for (const write of [undefined, async () => { throw new Error('denied'); }]) {
    const { doc, button, events, status } = controls();
    mountLocalAddress(doc, write);
    await button.activate();
    assert.deepEqual(events, ['focus', 'select']);
    assert.equal(status.textContent, 'manual');
  }
});
