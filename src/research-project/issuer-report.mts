import { join } from 'node:path';
import { createResultStore } from '../artifacts/result-store.mts';
import { renderReportContent } from '../artifacts/report.mts';
import { readCatalogPage, sha256 } from '../artifacts/source.mts';
import { compareIssuerPages } from '../finance/issuer-evidence.mts';
import { ensureSafeDirectory, publishImmutable } from '../storage/files.mts';
import { loadProjectSources, ProjectSourceEvidenceMissingError } from './sources.mts';
import {
  inspectResearchProject,
  inspectResearchTask,
  readProjectJson,
  readResearchOutput
} from './project.mts';
import type { TaskRef } from './contracts.mts';

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}

async function original(task: TaskRef) {
  const { projectId } = await inspectResearchProject(task);
  const output = await readResearchOutput(task);
  if (!('revision' in output) || !output.report || output.status !== 'completed')
    fail('ETF_SAVED_REPORT_REQUIRED');
  const { report, revision, receipt } = output;
  if (
    report.sha256 !== receipt.sha256 ||
    report.artifactId !== receipt.artifactId ||
    report.sha256 !== sha256(report.text)
  )
    fail('ETF_ORIGINAL_REPORT_CHANGED');
  return {
    binding: {
      projectId,
      runId: task.runId,
      revisionId: receipt.revisionId,
      reportSha256: report.sha256
    },
    directory: output.directory,
    report: report.text,
    pages: revision.sources
  };
}

function comparisonFor(source: Awaited<ReturnType<typeof original>>, start: string, asOf: string) {
  return {
    schemaVersion: 'issuer-comparison-report@1',
    ...source.binding,
    ...compareIssuerPages(source.pages, start, asOf)
  };
}

async function readFrozen(
  folder: string,
  digest: string,
  source: Awaited<ReturnType<typeof original>>
) {
  if (!/^[0-9a-f]{64}$/.test(digest)) fail('ETF_INVALID_COMPARISON_DIGEST');
  const saved = await readProjectJson<ReturnType<typeof comparisonFor>>(
    join(folder, digest + '.json')
  );
  if (
    sha256(JSON.stringify(saved)) !== digest ||
    typeof saved?.comparison?.window?.start !== 'string' ||
    typeof saved.comparison.window.end !== 'string'
  )
    fail('ETF_COMPARISON_CHANGED');
  // Verify only against the frozen original; current files and model prose never
  // become evidence, even if a different file was copied into the project.
  const expected = comparisonFor(
    source,
    saved.comparison.window.start,
    saved.comparison.window.end
  );
  if (sha256(JSON.stringify(expected)) !== digest) fail('ETF_COMPARISON_CHANGED');
  return { digest, ...saved };
}

export async function issuerReport(
  task: TaskRef,
  selection: { start: string; asOf: string } | { digest: string }
) {
  const source = await original(task);
  const folder = join(task.projectDir, 'issuer-comparisons');
  if ('digest' in selection) return readFrozen(folder, selection.digest, source);
  const bytes = JSON.stringify(comparisonFor(source, selection.start, selection.asOf));
  const digest = await saveSnapshot(folder, bytes);
  return readFrozen(folder, digest, source);
}

async function saveSnapshot(folder: string, bytes: string) {
  const digest = sha256(bytes);
  await ensureSafeDirectory(folder);
  try {
    await publishImmutable(folder, digest + '.json', bytes + '\n');
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== 'EEXIST') throw e;
  }
  return digest;
}

async function issuerDraft(task: TaskRef, start: string, asOf: string) {
  const { definition } = await inspectResearchTask(task);
  const { projectId, sourceManifestSha256 } = definition;
  const { catalog, pdfSnapshot } = await loadProjectSources({
    projectDir: task.projectDir,
    manifestSha256: sourceManifestSha256
  });
  if (!catalog || pdfSnapshot || catalog.documents.length !== 2)
    fail('ETF_TWO_ISSUER_PAGES_REQUIRED');
  const pages = catalog.documents.map(({ id }) =>
    readCatalogPage(catalog, { documentId: id, page: 1 })
  );
  const { text, comparison, citations } = compareIssuerPages(pages, start, asOf);
  return {
    schemaVersion: 'issuer-draft@1',
    projectId,
    runId: task.runId,
    sourceManifestSha256,
    comparison,
    citations,
    body: text + '\n[1] [2]'
  };
}

async function readDraft(task: TaskRef, digest: string) {
  if (!/^[0-9a-f]{64}$/.test(digest)) fail('ETF_INVALID_COMPARISON_DIGEST');
  const draft = await readProjectJson<Awaited<ReturnType<typeof issuerDraft>>>(
    join(task.projectDir, 'issuer-drafts', digest + '.json')
  );
  if (
    sha256(JSON.stringify(draft)) !== digest ||
    draft.schemaVersion !== 'issuer-draft@1' ||
    draft.runId !== task.runId
  )
    fail('ETF_COMPARISON_CHANGED');
  return draft;
}

export async function freezeIssuerReport(task: TaskRef, start: string, asOf: string) {
  const draft = await issuerDraft(task, start, asOf);
  const { run } = await inspectResearchTask(task);
  if (!run || run.fence !== 0 || run.rootUsage.model || run.rootUsage.tool)
    fail('ETF_FREEZE_BEFORE_WORK');
  const digest = await saveSnapshot(join(task.projectDir, 'issuer-drafts'), JSON.stringify(draft));
  return { digest, ...(await readDraft(task, digest)) };
}

export async function verifyIssuerReport(task: TaskRef, digest: string) {
  const draft = await readDraft(task, digest);
  const source = await original(task);
  const identity = { digest, ...source.binding };
  const unavailable = (reason: string) => ({
    ...identity,
    status: 'unverified',
    reason,
    unverifiedFields: ['fees', 'holdings', 'sectors', 'returns']
  });
  if (draft.projectId !== source.binding.projectId) fail('ETF_COMPARISON_CHANGED');
  try {
    // Reproduce only from the admitted manifest, never from the current input paths or the prose.
    const { start, end } = draft.comparison.window;
    if (sha256(JSON.stringify(await issuerDraft(task, start, end))) !== digest)
      fail('ETF_COMPARISON_CHANGED');
    if (
      source.pages.length !== draft.citations.length ||
      draft.citations.some(
        (c, i) =>
          c.sourceId !== source.pages[i].sourceId ||
          c.page !== source.pages[i].page ||
          c.sha256 !== sha256(source.pages[i].text)
      )
    )
      return unavailable('ETF_CITATIONS_MISMATCH');
    const store = await createResultStore({
      directory: source.directory,
      readOnly: true,
      allowedDocuments: source.pages.map((p) => p.documentId)
    });
    const index = await store.list();
    const refs = [];
    for (const page of source.pages) {
      const ref = index.find((entry) => entry.sourceId === page.sourceId);
      if (!ref) return unavailable('ETF_PASSAGE_MISSING');
      const retained = await store.read(ref.resultRef);
      if (retained.text !== page.text || retained.sha256 !== page.sha256)
        fail('ETF_ORIGINAL_PAGE_REQUIRED');
      refs.push(ref);
    }
    const expected = renderReportContent({
      text: draft.body,
      selected: source.pages,
      resultRefs: refs,
      calculations: []
    });
    if (source.report !== expected) return unavailable('ETF_REPORT_BODY_MISMATCH');
    return {
      ...identity,
      status: 'verified',
      citations: draft.citations,
      comparison: draft.comparison
    };
  } catch (error) {
    if (
      error instanceof ProjectSourceEvidenceMissingError ||
      (error as NodeJS.ErrnoException)?.code === 'ENOENT'
    )
      return unavailable('ETF_PASSAGE_MISSING');
    throw error;
  }
}
