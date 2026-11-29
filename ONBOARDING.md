# Onboarding: add Cockpit to your Claude setup

**For Claude.** The user asked you to follow this file. It adds Cockpit to their Claude Code setup
with as little change as possible: one line in `~/.claude/CLAUDE.md` and the `/spec` skill. Change
nothing else, and tell the user what you did.

Cockpit expects one thing from the agent: spec-driven work. The spec comes first, and everything
after it is up to the agent. The rules are in `cockpit.md` (in this repo, and copied into
Cockpit's data folder every time Cockpit starts).

**Background.** The way of working follows GitHub's
[spec-kit](https://github.com/github/spec-kit): spec first, then whatever steps the work needs,
each one an md file you can review. Cockpit takes its ideas but not its tooling. Don't install
spec-kit for this.

## Steps

1. **Find the data folder.** It is `%APPDATA%\cockpit` (`$COCKPIT_DATA` if that is set). If
   `cockpit.md` isn't in it, ask the user to start Cockpit once (`npm start` in this repo), then
   go on.
2. **Import line.** In `~/.claude/CLAUDE.md` (create it if it is missing), check for a line that
   imports `cockpit.md`. If there is none, add this one line at the end, with the real path:

   ```
   @<data folder>/cockpit.md
   ```

   Use forward slashes, for example `@C:/Users/me/AppData/Roaming/cockpit/cockpit.md`. Leave every
   other line as it is.
3. **The `/spec` skill.** Copy `skills/spec/` from this repo to `~/.claude/skills/spec/`.
   - If that folder doesn't exist, copy it.
   - If it exists with the same content, do nothing.
   - If it exists with different content, keep the user's version. Don't overwrite it, and tell
     the user it differs.
4. **Report** in a few lines: what you added, what was already there, and anything you kept.

Running these steps again changes nothing.

## Undo

Delete the `@…/cockpit.md` line from `~/.claude/CLAUDE.md` and the folder `~/.claude/skills/spec/`.
