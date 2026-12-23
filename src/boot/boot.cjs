// The part of a marrow that picks the version to start (SAFE-2, SAFE-4). Birth copies this file next
// to the source folder, not into a version: no change a marrow makes to itself can reach it.
// Plain CommonJS on purpose: it must run even when nothing can be built.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const home = __dirname;
const file = path.join(home, 'state.json');

/** `starting` is still there when the last start never got a window up. Pure, so it can be tested. */
function pick(state, isAlive, exists) {
  const s = { failed: [], ...state };
  const died = s.starting && s.starting.id === s.current && s.current !== s.good && !isAlive(s.starting.pid);
  if (died) {
    s.failed = [...s.failed.filter((x) => x !== s.current), s.current].slice(-50);
    s.fellBack = s.current;
    s.current = s.good;
  }
  s.starting = null;
  const run = [s.current, s.good, 'born'].find((id) => id && exists(id));
  if (run && run !== s.current) s.current = run;
  return s;
}

const alive = (pid) => {
  if (pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const dir = (id) => path.join(home, 'versions', id);
const save = (s) => {
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(s, null, 2));
  fs.renameSync(`${file}.tmp`, file);
};

function start() {
  if (process.argv.includes('--as-born')) {
    globalThis.__marrow = { home, version: 'born', asBorn: true };
    require(path.join(dir('born'), 'main.js'));
    return;
  }
  let state = {};
  try {
    state = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    /* unreadable: as born */
  }
  // Another Marrow is still coming up: that one decides, this one only brings its window forward.
  const other = state.starting && alive(state.starting.pid);
  const s = other ? state : pick(state, alive, (id) => fs.existsSync(path.join(dir(id), 'main.js')));
  if (!other) {
    s.starting = { id: s.current, pid: process.pid };
    save(s);
  }
  globalThis.__marrow = { home, version: s.current, asBorn: false };
  try {
    require(path.join(dir(s.current), 'main.js'));
  } catch (e) {
    if (s.current === s.good) throw e;
    // `starting` stays, with this process gone: the next start falls back. Start it right away.
    const { app } = require('electron');
    fs.appendFileSync(path.join(home, 'boot.log'), `${new Date().toISOString()} ${s.current} did not start: ${(e && e.stack) || e}\n`);
    // A test starts it again itself.
    if (!process.env.COCKPIT_DATA) app.relaunch();
    app.exit(1);
  }
}

module.exports = { pick };
if (process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE) start();
