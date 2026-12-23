<p align="center">
  <img src="assets/brand/logo.svg" width="72" alt="" />
</p>

<h1 align="center">Marrow</h1>

<p align="center">
  <b>A desktop workbench for spec-driven work with Claude Code.</b><br/>
  The spec is the solution. The code is an artifact. You review both in one place.
</p>

<p align="center">
  <a href="https://github.com/tho-ple/marrow/actions/workflows/ci.yml"><img src="https://github.com/tho-ple/marrow/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-C85A32" alt="MIT license" /></a>
  <img src="https://img.shields.io/badge/platform-Windows-5C1A24" alt="Windows" />
</p>

![Marrow showing a spec, its artifacts and the overview](docs/screenshot.png)

## Why

Coding agents write a lot: specs, designs, task lists, diffs, logs. In a terminal it scrolls
past. Marrow keeps it in one window, so you can see in three seconds where a piece of work stands
and drill down only where it matters.

- **Spec first.** Each piece of work is a folder `.work/<KEY>/` in your repo. `ticket.md` goes
  in, `spec.md` is the agreed target. After that the agent works the way it likes.
- **Status from the agent's own files.** Every md file the agent writes (`design.md`,
  `tasks.md`, `verify.md`, …) shows up as a step, oldest first. No enforced phases.
- **Review in place.** Read docs and diffs, comment on a line, and the comment goes to the agent
  as a prompt. Marrow proposes commits from the uncommitted changes; you decide.
- **Sessions next to the spec.** Claude chat sessions and real terminals (Claude Code CLI,
  shells) live with the spec they belong to, and resume later.
- **Safety you can see.** Risky tool calls (reading `.env`, keys, tokens) and secrets in a
  commit are flagged before they happen.
- **Works with spec-kit.** Repos that use GitHub's [spec-kit](https://github.com/github/spec-kit)
  layout (`specs/`) are read as they are.

## Nothing leaves your PC

The only traffic is Claude's own model calls. Every session Marrow starts runs with Claude Code's
telemetry, error reporting and non-essential traffic switched off, and OpenTelemetry export can't
be switched on through Marrow. The window can't load remote content, and `file://host/…` links
(which would leak an NTLM hash over SMB on Windows) are blocked. There is no updater and no
analytics. See [`src/core/privacy.ts`](src/core/privacy.ts) and
[`src/core/network.ts`](src/core/network.ts).

## Install

You need **Windows 10/11**, **[Claude Code](https://code.claude.com)** installed and signed in
(`claude` on your PATH), and **Node.js 22+** and **git** on your PATH.

Marrow runs from its own source, so there is no installer: you clone it, and what you clone is
yours to change.

```sh
git clone https://github.com/tho-ple/marrow.git
cd marrow
npm ci
npm start
```

Then teach your Claude setup about Marrow: open Claude Code in this folder and say
*"follow ONBOARDING.md"*. It adds one import line to `~/.claude/CLAUDE.md` and the `/spec`
skill, and nothing else ([details](ONBOARDING.md), including how to undo it).

### Make it yours: a marrow

`npm start` runs the starter. `npm run birth` makes a *marrow* from it: a Marrow with its own
source, its own history and no tie back, meant to drift while you use it.

```sh
npm run birth                                # into %LOCALAPPDATA%\Marrow, named after this PC
npm run birth -- D:\my-marrow --name work    # or where and how you like
```

Start it from the Start menu. Edit its `source` folder, by hand or in a Claude session, and:

- the change is typechecked, tested and built beside the running app;
- if it only touches the window it appears in place, once you stop typing. Terminals and chats keep
  running. Anything else waits for one click on *Restart to finish*;
- a change that doesn't pass, load or start never replaces the version that works;
- a click on the logo lists every change since birth, each with its diff and *Undo*.

*Marrow (as born)* in the Start menu always opens the untouched starter on your data.

To remove it, run `npx electron . --remove-hook` (takes Marrow's hook and status line out of Claude's
settings) and delete the folder. Your data stays in `%APPDATA%\cockpit`.

## How it works

```
your repo/.work/SHOP-7/        Marrow                         Claude Code
  ticket.md   ─────────────▶  Input lane                      
  spec.md     ◀──── /spec ──  glance + artifacts  ── prompt ─▶ chat / terminal session
  design.md, tasks.md, …  ◀── written by the agent ◀────────── 
  verify.md                   checks you add, it ticks          hook events ─▶ timeline
```

The rules the agent follows are short and live in [`cockpit.md`](cockpit.md). More in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Develop

```sh
npm run typecheck     # tsc
npm test              # unit tests (vitest)
npm run test:e2e      # the real Electron app, driven by Playwright, with a stub Claude
npm run test:all      # all of the above
npm run screenshot    # re-render docs/screenshot.png
```

E2E tests never call a model: `test/stub-claude.mjs` stands in for Claude, and each test runs
against a fresh temp data folder. See [CONTRIBUTING.md](CONTRIBUTING.md).

> **Naming.** Marrow started as *Cockpit*. Code, the data folder (`%APPDATA%\cockpit`),
> environment variables (`COCKPIT_*`) and the CLI still use the old name, so existing setups keep
> working.

## Status

Early and opinionated: built for one person's daily work and used that way. Windows is the only
tested platform. Issues and PRs are welcome; see the [changelog](CHANGELOG.md) for what's in.

## License

[MIT](LICENSE) for the code. The Marrow name and logo identify this project; please don't use
them for forks in a way that suggests they are the original.

Marrow uses Anthropic's [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk),
which has its own terms, and bundles Inter and JetBrains Mono under the SIL Open Font License.
Marrow is not affiliated with or endorsed by Anthropic.
