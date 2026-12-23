# Architecture

Marrow is an Electron app written in TypeScript and bundled with esbuild (`build.mjs`). There is
no framework in the renderer: plain DOM through a small `h()` helper.

## The idea in one paragraph

A piece of work is a folder `.work/<KEY>/` in a repo. The agent writes md files there; Marrow
reads them and shows them as the work's status. Marrow never decides *how* the agent works. It
only makes visible what is already on disk (files, git, session status) and turns your review
(comments, checks, commit choices) into prompts.

## Layout

| Folder | What it is |
| --- | --- |
| `src/core/` | Pure logic: parsing specs and status, risk and secret checks, diffs, search, history, workflows. No Electron imports. Every file has a `*.test.ts` next to it. |
| `src/main/` | Electron main process. `main.ts` wires IPC and file watching; `chat.ts` runs Claude chat sessions through the Agent SDK (pointed at your own `claude` binary); `ptys.ts` runs terminals through node-pty; `editor.ts` opens files in your editor. |
| `src/renderer/` | The window. `renderer.ts` is the entry; `pane.ts` the spec view; `chat.ts` / `terminals.ts` the sessions; `sanitize.ts` makes all rendered markdown safe. |
| `src/boot/boot.cjs` | Picks the version a marrow starts and falls back when one doesn't come up. Birth copies it out of the source, so no change can reach it. |
| `src/shared/api.ts` | The typed IPC contract between main and renderer. |
| `src/hook/` | A Claude Code hook (`cockpit-hook.js`): one tiny process per Claude event that writes the session's status file. Never fails, no network. |
| `src/cli/` | `cockpit-cli.js`: the deterministic steps agents call (`context`, `log`, spec check), so tokens go to judgement only. |
| `src/bundle/` | `npm run bundle`: an onboarding zip for a second machine. |
| `skills/spec/` | The `/spec` skill that onboarding copies to `~/.claude/skills/`. |
| `cockpit.md` | The rules the agent reads (imported from `~/.claude/CLAUDE.md`). |
| `assets/brand/` | Logo, icons, color tokens, terminal theme. |
| `test/e2e/` | Playwright drives the built app with `test/stub-claude.mjs` in place of Claude. |

## Data

Everything Marrow keeps is local:

- **Data folder** `%APPDATA%\cockpit` (override with `COCKPIT_DATA`): `settings.json`,
  `items.json` (which specs exist and where), session status files, crash log, and copies of
  `cockpit.md`, `cockpit-cli.js` and `cockpit-hook.js` refreshed on every start.
- **Your repos**: `.work/<KEY>/` per spec (git-ignored by convention), or `specs/` for spec-kit
  repos, read-only.
- **Claude Code's own files** (`~/.claude`): read for session history and usage; Marrow installs
  its hook in Claude's settings on start (`COCKPIT_NO_HOOK_INSTALL=1` turns that off).

## Flow of a session

1. You start a session on a spec. Main spawns Claude (chat via the Agent SDK, or a terminal via
   node-pty) with `COCKPIT_TICKET` set and telemetry off (`src/core/privacy.ts`).
2. The hook writes status as Claude works; main watches the data folder and the `.work/` folder
   and pushes changes to the renderer.
3. Tool calls that ask for permission are checked by `src/core/risk.ts`; the dialog says in plain
   words what the call would do.
4. When the agent writes or changes an md file, it appears as a new step in the glance.
5. You comment, tick checks, choose what to commit. Comments go back to the session as a prompt.

## A marrow changing itself

`scripts/birth.mjs` lays out a home folder: `boot.cjs`, `source/` (a git repo without a remote),
`versions/<tree hash>/` (one complete build each, plus `born`), `node_modules/` and `state.json`.

`src/main/live.ts` watches `source/`. A change gets git's tree hash as its id, and is built,
typechecked and tested on the Node inside Electron. The built files then decide
(`swapKind` in `src/core/live.ts`): if main, preload, hook and CLI are byte for byte the same, only
the page is loaded again from the new version; otherwise it waits for a restart. The page saves
where you are (`place()` in `renderer.ts`), and has 10 s to say `windowUp` or the old one returns.
A change is committed to the marrow's history only once it runs.

## Rules that keep it that way

- **No data leaves the PC** except model calls. `src/core/network.ts` guards every request the
  window makes; CSP allows only local resources.
- **Core stays pure.** Anything testable without Electron goes in `src/core/`.
- **Every visible behaviour has an e2e test.**
