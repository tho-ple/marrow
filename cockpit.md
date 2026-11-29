# Cockpit

This applies when you work on a Cockpit work item, which is a folder `.work/<KEY>/` in the repo.
Cockpit shows me what you write there. It doesn't tell you how to work.

## Spec first
- I work spec-driven. `ticket.md` is the input and `spec.md` is the agreed target, written with
  `/spec <KEY>`. Build nothing before I ok the spec; a `workflow.md` run replaces this.
- After my ok, how you get there is up to you. A habit that helps me: end each step of your work
  with an md file in `.work/<KEY>/` named for it (`design.md`, `tasks.md` as `- [ ]` lines,
  `eval.md`, …), one topic per file. Cockpit shows them to me, oldest first, as the item's
  status. Skip, merge or add steps as the work needs.
- Prior art: GitHub spec-kit (https://github.com/github/spec-kit). Borrow from its templates
  when shaping a step file; where it differs, this file wins.
- `verify.md` is my checklist. Before you call the work done, tick what you verified and say how.
- `node "{{DATA}}/cockpit-cli.js" log <KEY> "<text>"` adds a line to the item's timeline.
  `… context <KEY>` shows where the item stands.

## Commits and PRs
- Cockpit proposes commits from your uncommitted changes, and I decide. Don't commit on your own.
- You may create a branch, push it and open a **draft** PR.
- Never merge, never force-push the base branch, and never commit `.work/`.
- My comments on docs and diffs reach you as a prompt.
