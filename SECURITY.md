# Security policy

Marrow runs coding agents on your machine, with access to your repos and a shell. Security
reports are taken seriously.

## Reporting a vulnerability

Please **don't open a public issue**. Use GitHub's private reporting instead:
**Security → Report a vulnerability** on this repository. Include what you found, how to
reproduce it, and what an attacker could do with it.

You'll get a reply within a week. Fixes go into the next release, and you're credited in the
changelog unless you'd rather not be.

## In scope

- Data leaving the PC through Marrow (anything other than Claude's own model calls).
- Content in a repo (specs, docs, diffs, file names) that makes Marrow run code, load remote
  resources or reach another machine (for example `file://host/…` / SMB).
- Ways around the risk warnings for agent tool calls or the secret check before a commit.
- Script injection in the renderer (markdown, mermaid, diffs, terminal output).

## Out of scope

- What Claude Code or the model itself does once you've approved it.
- Issues that need someone who already controls your user account.

## Supported versions

Only the latest release on `main` gets fixes.
