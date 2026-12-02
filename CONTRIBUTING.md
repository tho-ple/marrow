# Contributing to Marrow

Thanks for wanting to help. Marrow is small and opinionated; the fastest way to a merged PR is
to open an issue first for anything bigger than a fix, so we can agree on the behaviour.

## Setup

Windows 10/11, Node.js 22+, and Claude Code if you want to try real sessions (tests don't need it).

```sh
npm ci             # also installs the pre-push hook, see Tests
npm start          # build and run the app
npm run test:all   # typecheck, unit tests, build, e2e
```

`npm start` uses your real data folder (`%APPDATA%\cockpit`). To try things without touching it,
set `COCKPIT_DATA` to an empty folder first.

## Tests

| When | What runs | Time |
| --- | --- | --- |
| Every push and PR (CI) | typecheck, unit tests, the e2e smoke test (`npm run test:smoke`) | ~3 min |
| Before each push, on your PC (`.githooks/pre-push`) | `npm run test:all`: everything, all e2e tests | ~8 min |
| Before each release (CI) | everything, all e2e tests | ~12 min |
| On demand (Actions → CI → Run workflow) | everything, all e2e tests | ~9 min |

Changes to docs alone (README, CHANGELOG, `docs/`, templates…) skip CI and the hook. E2E windows
run in the background, so the hook doesn't stop you working. A test that only passes on its
second try is reported as flaky and doesn't stop a push. To push without the suite once:
`git push --no-verify`.

The smoke test (`test/e2e/smoke.spec.ts`, tag `@smoke`) is one pass through what must never
break. Keep it short and independent of window size; anything more belongs in the full suite.

## Where things live

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). In short: logic goes in `src/core/` as plain
functions with a `*.test.ts` next to them; `src/main/` and `src/renderer/` stay thin.

## What a good PR has

- **A test for the behaviour.** Unit tests for logic in `src/core/`; an e2e test in `test/e2e/`
  when the change is something you see or click. E2E tests drive the real app with a stub Claude
  (`test/stub-claude.mjs`) and a temp data folder, so they never call a model.
- **Proof it works in the app.** For UI changes, a before/after screenshot in the PR.
- **Nothing leaves the PC.** No new network calls, analytics, update checks, CDN fonts or remote
  images. Dependencies that phone home can't come in. If you're unsure, ask in the issue.
- **Plain words in the UI.** Short sentences, no jargon, say what happens.
- **Green CI.** `npm run test:all` passes locally.

## Commits

One logical change per commit, message in the imperative ("Show card age in the lane"). Keep
`.work/` out of commits; it is ignored on purpose.

## Reporting bugs and security issues

Bugs: open an issue with the template. Security problems: please don't open an issue, see
[SECURITY.md](SECURITY.md).

By contributing you agree that your contribution is licensed under the [MIT license](LICENSE) and
that you follow the [Code of Conduct](CODE_OF_CONDUCT.md).
