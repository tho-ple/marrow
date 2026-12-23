# Changelog

All notable changes to Marrow. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- Open-source groundwork: README, MIT license, contributing guide, security policy, code of
  conduct, CI on Windows, issue and PR templates, `npm run screenshot`.
- `npm run birth`: a marrow, a Marrow with its own source and history that rebuilds itself while you
  use it. Window changes appear in place, bad ones are taken back, and each change can be undone.

### Removed
- The Windows installer and its release workflow. It shipped compiled files only, and Marrow is
  meant to run from its own source, so it can be changed while you use it.

### Fixed
- A new item in a ticket's worktree (`shop-SHOP-42`) opens that ticket's item instead of making up
  a key like `SHOPSHOP42-1`.
- A search hit inside a document could open at the top instead of at the match.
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
