# Cockpit

This applies when you work on a Cockpit work item, which is a folder `.work/<KEY>/` in the repo.
Cockpit shows me what you write there. It doesn't tell you how to work.

## Spec first
- I work spec-driven. `ticket.md` is the input and `spec.md` is the agreed target, written with
  `/spec <KEY>`. Build nothing before I ok the spec.
- After my ok, how you get there is up to you. Create, edit and split md files in `.work/<KEY>/`
  as you see fit, one topic per file rather than one big file (a plan, notes, findings, open
  questions). Cockpit shows them to me for review, oldest first, and marks what changed.
- `node "{{DATA}}/cockpit-cli.js" log <KEY> "<text>"` adds a line to the item's timeline.
  `… context <KEY>` shows where the item stands.

## Commits and PRs
- Cockpit proposes commits from your uncommitted changes, and I decide. Don't commit on your own.
- You may create a branch, push it and open a **draft** PR.
- Never merge, never force-push the base branch, and never commit `.work/`.
- My comments on docs and diffs reach you as a prompt.
