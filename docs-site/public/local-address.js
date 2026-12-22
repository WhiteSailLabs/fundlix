// The address is text, never a link. No network request or clipboard read.
export function mountLocalAddress(doc, writeText) {
  const input = doc.getElementById('workspace-url');
  const button = doc.getElementById('copy-workspace-url');
  const status = doc.getElementById('copy-status');
  if (!input || !button || !status) return;
  button.addEventListener('click', async () => {
    try {
      await writeText(input.value);
      status.textContent = button.dataset.copied;
    } catch {
      input.focus();
      input.select();
      status.textContent = button.dataset.manual;
    }
  });
  button.hidden = false;
}

if (typeof document !== 'undefined') {
  mountLocalAddress(document, (value) => navigator.clipboard.writeText(value));
}
