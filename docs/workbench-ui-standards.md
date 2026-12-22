# Fundlix 工作台 UI 设计规范 / Workspace UI standards

Version: workbench-ui-standards@1 · 2026-12-23

This is a practical design and review contract for Fundlix, independent of
deployment versions. It applies to the authenticated owner workspace and
offline/synthetic previews. It does not grant permissions or introduce tools.

## 产品方向 / Product direction

Fundlix helps a person examine financial decisions, follow research, and manage
long-term preferences. The UI should feel like a quiet research desk, rather than
a generic administration dashboard. The conversation is the primary surface,
history and asset navigation support it, and sources are opened when needed.

| Layer | Fundlix standard |
| --- | --- |
| Palette | Reuse `--base` #faf9f6, `--paper` #fff, `--panel` #f3f2ee, `--ink` #202b27, `--muted` #54615b, `--line` #dedfd8, `--primary` #215f52, `--accent` #e8f2ec, `--focus` #216b5c. See [brand assets](brand.md) for stand-alone identity assets. |
| Typography | One existing system font; page title 24–35 px where space permits, body 15–16 px, standard control label 14 px, explanatory text 13–14 px. Use headings for structure, not ornament. |
| Structure | Prefer whitespace and appropriate separators to repeated boxed panels. One obvious primary action per task. Keep source text, user prompts and reported financial facts readable. |
| Interaction | Native semantic controls, visible keyboard focus, 44 px primary touch targets, explicit selected and disabled states, useful labels for icon controls, status announcements. Do not rely on color alone. |
| Responsive design | Preserve the question composer and core navigation on 390 px phones and 1440 px screens; verify 320 px and short/keyboard-constrained viewports where practical. Wrap long Chinese and English text without page-level overflow. Respect reduced motion. |

## 用户路径 / Product flows

- New conversation: identify what the user can do and how to ask a first
  question. Only present real enabled capabilities. Show an exact suggested
  prompt before it is submitted.
- Tools and evidence: progressively reveal actual sources, privacy/permission
  scope, optional attachments and advanced options. An attractive UI must not
  imply that unavailable tools have been enabled.
- Memory: show totals for enabled and disabled records, a helpful verified-empty
  state and an explicitly stale state after refresh failure. Preserve editing,
  source and version-conflict safeguards. Never imply that an unread list is empty.
- Scheduled tasks: show the task identity and its schedule, state, recent
  execution and available actions distinctly. Never imply that a scheduled task
  ran simply because it is enabled. Keep unavailable-data and truly empty states
  separate. Use real receipts when displaying execution outcomes.
- Accessibility: all actions need labels and keyboard reachability; maintain
  focus after opening a surface or recovering an error. Keep destructive
  confirmations and permission boundaries intact.

## 交付验收 / Acceptance

1. Record the branch/commit, actual routes and baseline screenshots. If a
   live authenticated route is inaccessible, label the evidence limitation; use a
   local synthetic preview rather than creating production data.
2. For a redesign, agree on a coherent visual concept that includes both primary
   screens and important alternate states. For narrow improvements, reuse
   existing tokens and patterns rather than moving to a new framework.
3. Implement with existing components; exercise actual navigation, keyboard
   focus, long labels, responsive overflow, loading, confirmed empty, stale
   data, error recovery and permission-hidden controls. Use no real model calls
   for visual-only tests.
4. For repository checks, run `npm run build` and relevant test suites. The
   owner-workspace and memory browser suites support Chromium via their documented
   environment variables, with a synthetic application fixture. Review before and
   after screenshots at desktop and phone widths; do not claim browser acceptance
   merely because static/source-level checks passed.
5. Report changed files and the exact evidence, plus any untested states.
   Accessibility, data provenance and safety remain requirements, not decoration.

## References / 参考

These first-party references were reviewed on 2026-12-23 for design ideas. This
document is an original Fundlix-specific synthesis, not a bundled third-party
skill or copied rulebook.

- [Anthropic frontend-design](https://github.com/anthropics/skills/blob/main/skills/frontend-design/SKILL.md):
  visual identity grounded in the actual product; purposeful hierarchy.
- [OpenAI frontend-app-builder](https://github.com/openai/plugins/blob/main/plugins/build-web-apps/skills/frontend-app-builder/SKILL.md):
  explicit design system and visual verification of implemented screens.
- [Vercel Web Interface Guidelines (pinned revision)](https://github.com/vercel-labs/web-interface-guidelines/blob/434b7f91364665f2f733b310ec54809bf8f37937/command.md):
  accessibility, focus, responsive content handling and interaction review.
