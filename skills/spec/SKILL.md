---
name: spec
description: Write or revise the spec for a Cockpit work item (.work/<KEY>/spec.md) from its ticket — behaviour-first requirements with IDs and "Done when", an acceptance-criteria map, open questions — within a 2,500-token budget. Never writes product code. Use for the "spec" phase.
argument-hint: <KEY>
---

# /spec <KEY>

Turn the ticket into a short spec I can read at a glance and approve: what we build, in
behaviour terms, with IDs that the test plan, the diff view and "why?" in Cockpit hang on.
**No product code in this phase.**

**Deterministic steps run in `cockpit-cli`**, written `cli` below: `node "$APPDATA/cockpit/cockpit-cli.js"`
(Cockpit installs it; `cli help` lists the commands). Use its output instead of redoing the step by
hand. Only if it's missing, do that step by hand.

## Steps

1. Run `cli context $ARGUMENTS` (track, phase, files, last log lines). Read `ticket.md` and any
   other input in the folder (`from-*.md`, notes). No ticket text at all → ask for it and stop.
2. If `spec.md` exists, read it and the log: this is a revision. Find out what my feedback was
   (log, this chat, doc comments sent as prompts).
3. Look at the codebase only as far as the spec needs it: what exists already, what a
   requirement would collide with, words the code already uses for the same things. Use those words.
   **Gap scan** (adapted from spec-kit's `/clarify`): for each point, is it clear, partly covered
   or missing in the ticket? Scope and out of scope · data and state changes · error, empty and
   loading states · numbers for speed, limits and privacy · external services and how they fail ·
   edge cases (concurrent edits, limits, bad input) · words the code already uses. Ask only about gaps
   that would change what gets built. At most 5 open questions.
4. **Split check.** If the ticket holds more than one deliverable, or the spec can't fit the
   budget without dropping behaviour, propose a split (which parts become separate work items)
   as open question 1, and spec only the first part.
5. Write `.work/<KEY>/spec.md` in the shape below. A revision is **rewritten as if written fresh**:
   no "changed", "removed", "instead of", no arguing with the old version. What changed goes in the
   log line, not in the spec.
6. **Check:** run `cli check <KEY> spec`. It checks the budget (≤ 2,500 tokens), duplicate IDs,
   a `Done when:` on every requirement, every requirement in the AC map and every ticket criterion
   in it, with the same parser Cockpit uses. Fix each problem it lists and rerun until it says `ok`.
   Over budget → cut prose, never trace markup.
7. Log it (Cockpit moves the phase, not you):
   `cli log <KEY> "spec · <draft written | revised: what changed> · waiting for my ok"`
   (with open questions: `· waiting for my answer`).
8. Tell me in ≤ 6 lines: what the spec covers, the `cli check` summary line (requirements, size
   vs. budget), and the open questions. Then stop. I approve or comment.

## Shape of spec.md

````markdown
# Spec: <title> (<KEY>)

Track: **<track>** · Status: **draft** · Written <YYYY-MM-DD> · Ticket: `ticket.md`

## In short
3–6 bullets: what we build and what changes for the user. A small ASCII sketch if it's UI.

## What it does

### <area, in user words> (P1)
- **AREA-1** When <trigger>, <the app> <response>. Done when: <one observable check>.
- **AREA-2** When <trigger>, <the app> <response> within [NEEDS CLARIFICATION: Q1 time limit]. Done when: …

### <next area> (P2)
- **OTHER-1** …

## Why each requirement exists
AC1 <short text of ticket criterion 1> · AC2 <short text> · AC3 <short text>

```
AC1  ── AREA-1..3  OTHER-2
AC2  ── OTHER-1
vision "<point from the ticket's intent>"  ── AREA-4
```

## Out of scope
- One line each.

## Decisions
- D1: <decision> (one line; the reasoning lives in the log or an ADR).

## Open questions
1. <question> · my default if you don't answer: <…>
````

## Rules for requirements (Cockpit parses these, keep the markup exact)
- One list item per requirement, starting with `**ID-n**`. The ID is 2+ capital letters, a dash
  and a number (`FLOW-3`), unique in the spec. Group IDs by area; never renumber approved IDs
  (add new ones at the end of their area).
- One sentence of behaviour, EARS-style when it helps ("When …, the app …"). Observable from
  outside: what I see, what a file contains, what an API returns. No implementation unless the
  ticket demands it.
- `Done when:` in the same list item, one sentence, checkable by a test or by me looking.
- The AC line (`AC1 … · AC2 …`) and the `──` map must cover every ticket criterion; every
  requirement appears in the map at least once. A requirement that serves no criterion is scope
  creep: drop it or ask.
- Non-functional needs (speed, privacy, limits) are requirements too, with numbers.
- No restating the ticket, no rationale, no history. Plain words, short sentences.
- **Areas in priority order** (P1, P2, … in the heading). P1 must work and be testable on its own,
  so we can ship it and stop (spec-kit's user-story slices).
- **Don't guess.** Where the ticket leaves something open, put `[NEEDS CLARIFICATION: Q<n> <what>]`
  at that spot in the requirement, and add the matching open question `<n>` with your default.
  When I answer, replace the marker with the answer.

## Lighter tracks
- **improvement:** same shape, usually one area; `Why each requirement exists` may be a single line.
- **bug:** this skill isn't used; `/reproduce` writes `reproduce.md`.
