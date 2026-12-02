# Changelog

All notable changes to Marrow. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- Open-source groundwork: README, MIT license, contributing guide, security policy, code of
  conduct, CI on Windows, issue and PR templates, `npm run screenshot`.
- Release workflow: a `v*` tag publishes the Windows installer with a SHA-256 checksum.
- E2E tests run in the background (no focus, invisible, 100% scaling) and leave the clipboard as it was.
- Tests in layers: CI runs typecheck, unit tests and one e2e smoke test; the full e2e suite runs
  before each push (pre-push hook, installed by `npm ci`), before each release, and on demand.
  Docs-only changes skip both.

### Fixed
- A repo opened through a short (8.3) Windows path, like `C:\Users\RUNNER~1\…`, was listed as
  its own worktree.
- New Claude sessions start in auto mode by default.

## [0.1.0] - 2026-12-01

First version used day to day.

### Added
- Specs as `.work/<KEY>/` folders: Input lane, glance, artifacts in the order the agent wrote them.
- Claude chat sessions (Agent SDK) and terminals (Claude Code CLI, shells) next to their spec;
  history, resume and search.
- Review: docs and diffs with line comments that reach the agent as a prompt; commits proposed
  from uncommitted changes, chosen by you; undo.
- Safety: risk warnings for tool calls, secret check before commits, crash log.
- Privacy: telemetry and non-essential traffic off for every session; no remote content, no SMB
  links, no updater.
- Workflows with checks the CLI verifies; spec-kit repos read from `specs/`.
- Per-user Windows installer (`npm run installer`).

[Unreleased]: https://github.com/tho-ple/marrow/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/tho-ple/marrow/releases/tag/v0.1.0
