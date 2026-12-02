# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

AgentCanopy is a VS Code extension that drives the locally installed Claude Code CLI (Ask, Plan and Agent modes, change review, checkpoints, forking).

- The plan in force, with a status table per phase: `docs/planning/2026-11-10-implementation-plan.md`.
- Plans for work after the first release are in `roadmap/plans/`. Built: `roadmap/plans/2026-11-13-chat-cards-and-concurrent-send.md` (Phase 9 in the status table, with what was decided along the way). Built: `roadmap/plans/2026-11-13-agent-auto-mode.md` (Phase 10; the status table's paragraphs record where it differs from the roadmap). Built: `roadmap/plans/2026-11-15-saved-permissions.md` (Phase 11; its Progress section records what each stage built, where it differs from the plan, what was verified and what was not, and the points left open for the owner). Phase 12 (no separate plan; the paragraph under the status table): approving a plan turns Auto on for the conversation. Built: `roadmap/plans/2026-11-17-fewer-permission-prompts.md` (Phase 13; its Progress section records what was built and where it differs from the plan). Phase 14 (no separate plan; the paragraph under the status table): a folder outside the workspace can be saved for edits, from the card or the Permissions view, which reverses decision 4 of Phase 11 for saved folders. Phase 15 (no separate plan; the paragraph under the status table): `agentCanopy.agent.auto.webTools` defaults to on, so Auto approves web fetch and web search. Phase 16 (no separate plan; the paragraph under the status table): the model selector shows versions (a built-in table corrected by what a completed turn reported), and a model choice ending in `+delegate` makes that model orchestrate Agent turns and delegate routine work to subagents. Phase 17 (no separate plan file; the paragraph under the status table): an Agent turn that left files pending ends with a "Changed files" card on the chat timeline (a `changes` message part), a pending file has its buttons in the card of the last turn that changed it, and the pinned card is now a strip for configuration changes and for pending files no card of the open conversation acts on, which reverses the Phase 9 placement for file changes. Phase 18 (no separate plan file; the paragraph under the status table): on Windows the temp folder, `<home>\AppData\Local\Temp`, is no longer a credential location, so it can be saved for reads or edits and is covered by the reads switch, which narrows the `AppData` entry of Phase 11's "always asks" list. Phase 19 (no separate plan file; the paragraph under the status table): `agentCanopy.defaultModel` defaults to `fable+delegate`, and the selector has a second built-in delegate entry, `opus+delegate`, which amends Phase 16's decision 3. Phase 20 (no separate plan file; the paragraph under the status table): inside the workspace folder only `.git` and `.env` files ask as protected by default; `agentCanopy.agent.protectedEdits` (`git-env`, `all`, `none`) decides it, folders outside the workspace keep the full list, which deviates from SPEC section 2.2 and Phase 11 decision 4 for files inside the folder. Phase 21 (no separate plan file; the paragraph under the status table): context management after an audit of token use; every model request is logged with its tokens, an approved plan executes in a new Claude Code session that holds only the plan, a session receives the plan in full once and then a pointer, `/compact` and `/clear` work in the composer beside a context meter, and `agentCanopy.context.autoCompactTokens` sets when Claude Code compacts.
- The owner's specification: `docs/SPEC.md`. Evidence for CLI and VS Code facts: `docs/planning/2026-11-10-research-and-architecture.md`.
- Layers, enforced by ESLint: `src/shared` and `src/core` import neither `vscode` nor React; `src/webview` imports only `src/shared`; `src/vscode` adapts core to VS Code.
- `package.json`, the lockfile, `src/shared/`, `src/core/contracts/` and `src/vscode/extension.ts` are changed only by the primary model. Subagents report the dependency or contract change they need instead of editing them.

## Commands

| Command | Purpose |
| :- | :- |
| `npm run typecheck` | Type-check both TypeScript projects (Node side and webview) |
| `npm run lint` / `npm run format:check` | ESLint and Prettier |
| `npm test` | Unit tests (vitest). One file: `npx vitest run <path>` |
| `npm run build` | Bundle the extension and the webview into `dist/` |
| `npm run test:integration` | VS Code integration tests against the installed VS Code, in an isolated profile. Opens a second window briefly |
| `npm run test:live` | Opt-in tests against the real CLI. They use the owner's subscription; run only when asked |
| `npm run build && node scripts/preview-webview.mjs` | Serve the built webview with sample data in a browser, under the extension's CSP. Add `--check` to render it in headless Chrome and write screenshots (on Windows set `CHROME_PATH` to `chrome.exe`) |
| `npm run package` | Production build and VSIX (`AGENTCANOPY_PUBLISHER` overrides the publisher) |

Commits are local, on `develop`, one or more per phase. Nothing is pushed.

## Model delegation

Work in this project is split across models by task type. Two project-local subagents are defined in `.claude/agents/`:

| Subagent | Model | Use for |
| :- | :- | :- |
| `simple-tasks` | Haiku | Codebase exploration, file searches, reading files, simple analysis. Read-only: it must never modify files. |
| `implementation` | Sonnet | Routine coding, refactoring, and writing and running automated tests. |

The primary (session) model keeps architecture, complex decisions, task orchestration, and final code review. It does not hand those off.

Delegate to the matching subagent whenever practical, so the primary model is not spent on lookups or routine edits:

- Give `implementation` a decided design: the files, the behavior, and the checks that prove it works. If it reports an open design question, the primary model decides and re-briefs.
- Review every change `implementation` returns before treating it as done.
- Treat `simple-tasks` output as leads to confirm when a decision depends on it.

These subagents are project-scoped. Do not move them to `~/.claude/agents/` or change global Claude Code settings.
