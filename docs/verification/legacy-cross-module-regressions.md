# Legacy cross-module regression inventory

Compare the legacy ten-scenario snapshot `d11d372dd8711dbb29cb563cc32d3858315df201`
with main at `121155b0f64cc52461bd0d453d7a3852239d1131`. Reuse the current test
entry points, not the old runtime modules, service configurations or historical
live results. This inventory is a code and test comparison, not a deployment
qualification.

| Scenario | Current checks | Disposition |
| --- | --- | --- |
| Follow-up and original answer selection | [Owner follow-ups](../../test/owner-followups.test.mjs) | Same suite as the snapshot: bounded UTF-8 context, stable chronology, verified source conversation and no replay on read. |
| Tool selection | [Turn tool surface](../../test/turn-tool-surface.test.mjs) | Same suite: ambiguous mappings are refused before transport, first-turn-only tools stay unavailable, and a withdrawn tool does not dispatch. |
| Request usage | [Request usage](../../test/request-usage.test.mjs), [PostgreSQL request usage](../../test/postgres-runtime-request-usage.test.mjs) | Existing suites distinguish original reservations, missing usage and legitimate zero. PostgreSQL requires its own disposable qualification. |
| Model routing and switching | [Provider failover](../../test/provider-failover-runtime.test.mjs), [PostgreSQL protocol swap](../../test/postgres-runtime-model-protocol-swap.test.mjs) | Existing cases preserve original Run identity and bounded fallbacks; the protocol swap requires its own PostgreSQL qualification. No live provider is tested by the fixture. |
| Selected visual PDF page | [Visual page](../../test/pdf-visual-page.test.mjs), [Research method selection](../../test/research-method-selection.test.mjs) | Main retained the frozen-definition rejection, but no longer checked the public submission entry point. The restored regression expects rejection before a task file is created and verifies that the same Run ID can still be submitted without the conflicting method. |
| Research comparison and method | [Issuer comparison](../../test/research-issuer-comparison.test.mjs), [Research method selection](../../test/research-method-selection.test.mjs) | Current tests extend the archived checks on effective date, units, cold readback and original citations. Scripted runs do not prove a model-quality gain. |
| Workspace progress and handoff | [GUI progress reduction](../../test/gui-progress-disclosure.test.mjs), [Owner timeline](../../test/postgres-runtime-owner-timeline.test.mjs) | Existing progress fixtures cover reconnect, fallback and expansion. The separate Owner timeline suite retains concurrent recovery and replay checks; browser and database cases need their own environment. |

Use the following offline targets. The visual PDF integration uses synthetic
pages with the supported Linux Poppler tools, and no real provider or email:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node --test --test-concurrency=1 test/owner-followups.test.mjs \
  test/turn-tool-surface.test.mjs test/request-usage.test.mjs \
  test/provider-failover-runtime.test.mjs test/pdf-visual-page.test.mjs \
  test/research-issuer-comparison.test.mjs test/research-method-selection.test.mjs \
  test/gui-progress-disclosure.test.mjs
```

PostgreSQL/browser qualification, real provider calls and Stage acceptance are
separate. On Node 24.24.0, the build and all 37 cases in those eight test files
passed after adding the submission regression; no cases were skipped. The old
scheduled model-grant tests are handled in #663 and are not
restored by this inventory.
