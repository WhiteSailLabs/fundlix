// Compile only. The live view has a DOM and receives four well-defined local routes.
declare const request: import('../../src/portfolio-ledger/fund-pdf-host.mts').FundPdfBrowserRequest;
const source = await request('/pdf', new Blob());
const edits = {
  account: 'demo',
  rows: source.rows.map(({ fields }) => ({ fields, exclude: false }))
};
const review = await request('/review', edits);
if (review.revision) {
  const receipt = await request('/confirm', {
    edits,
    revision: review.revision,
    acknowledge: true
  });
  const recorded: string = receipt.versionId;
  void recorded;
}
// @ts-expect-error a file is required at the binary endpoint
await request('/pdf', edits);
// @ts-expect-error pressing confirm isn't enough without the reviewed revision and acknowledgment
await request('/confirm', { edits, acknowledge: true });
// @ts-expect-error the review reply does not mean the ledger has been written
void review.versionId;
