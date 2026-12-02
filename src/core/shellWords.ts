/**
 * Splits a shell command into the simple commands it runs, for risk.ts. Not a shell: just enough
 * of bash, PowerShell and cmd to tell a command from text that only mentions one, so quoted text,
 * heredocs and commit messages don't look like commands, and substitutions do.
 */

export type Dialect = 'bash' | 'ps' | 'cmd';

export interface Cmd {
  words: Array<{ t: string; q: boolean }>;
  redirs: Array<{ op: string; to: string }>;
  /** Heredoc and here-string text fed to this command. */
  bodies: string[];
  /** The command whose output is piped in. */
  from: Cmd | null;
  /** Commands in substitutions and parentheses inside this one. */
  subs: Cmd[];
}

const newCmd = (from: Cmd | null = null): Cmd => ({ words: [], redirs: [], bodies: [], from, subs: [] });

/** All commands, nested ones too (each also in its parent's subs). Throws when nested too deep. */
export function splitCommands(src: string, dialect: Dialect, depth = 0): Cmd[] {
  const all: Cmd[] = [];
  const s = src.replace(/\r\n/g, '\n');
  const bash = dialect === 'bash';
  const ps = dialect === 'ps';
  const esc = bash ? '\\' : ps ? '`' : '^';
  let i = 0;

  function nested(end: string): Cmd[] {
    if (++depth > 40) throw new Error('nested too deep');
    const r = script(end);
    depth--;
    return r;
  }
  /** Commands in text cut out of this one: backticks, heredoc bodies. */
  function inner(text: string): Cmd[] {
    if (depth > 40) throw new Error('nested too deep');
    const cmds = splitCommands(text, 'bash', depth + 1);
    all.push(...cmds);
    return cmds;
  }

  function script(end: string | null): Cmd[] {
    const mine: Cmd[] = [];
    let cur = newCmd();
    const word: { v: { t: string; q: boolean } | null } = { v: null };
    let redir: string | null = null;
    let heredocs: Array<{ tag: string; raw: boolean; strip: boolean; to: Cmd }> = [];

    const add = (t: string, q = false) => {
      word.v ??= { t: '', q: false };
      word.v.t += t;
      word.v.q ||= q;
    };
    const endWord = () => {
      const w = word.v;
      if (!w) return;
      if (redir === '<<<') cur.bodies.push(w.t);
      else if (redir !== null) cur.redirs.push({ op: redir, to: w.t });
      else cur.words.push(w);
      redir = null;
      word.v = null;
    };
    const endCmd = (pipe = false) => {
      endWord();
      redir = null;
      if (cur.words.length || cur.subs.length || cur.redirs.length) {
        mine.push(cur);
        all.push(cur);
        cur = newCmd(pipe ? cur : null);
      }
    };
    const backtick = () => {
      const e = s.indexOf('`', i);
      cur.subs.push(...inner(s.slice(i, e < 0 ? s.length : e)));
      i = e < 0 ? s.length : e + 1;
    };
    /** At a `$`: a variable, or a substitution to run into. */
    const dollar = () => {
      if (bash && s.startsWith('$((', i)) {
        const e = s.indexOf('))', i);
        i = e < 0 ? s.length : e + 2;
        add('$');
      } else if (s[i + 1] === '(') {
        i += 2;
        add('$()');
        cur.subs.push(...nested(')'));
      } else {
        add('$');
        i++;
      }
    };
    const readHeredocs = () => {
      for (const d of heredocs) {
        const lines: string[] = [];
        for (let closed = false; i < s.length && !closed; ) {
          const e = s.indexOf('\n', i);
          const line = s.slice(i, e < 0 ? s.length : e);
          // Inside $( … ) the closing parenthesis may follow the tag directly.
          const bare = d.strip ? line.replace(/^\t+/, '') : line;
          if (bare === d.tag || (end === ')' && bare.startsWith(`${d.tag})`))) {
            closed = true;
            i = bare === d.tag ? (e < 0 ? s.length : e + 1) : i + line.indexOf(')');
          } else {
            lines.push(line);
            i = e < 0 ? s.length : e + 1;
          }
        }
        const body = lines.join('\n');
        d.to.bodies.push(body);
        // An unquoted heredoc still runs its $( … ).
        if (!d.raw) for (const m of body.matchAll(/\$\(([^()]*)\)/g)) d.to.subs.push(...inner(m[1]));
      }
      heredocs = [];
    };

    while (i < s.length) {
      const c = s[i];
      const here = ps && word.v?.t === '@';
      if (end && c === end) {
        i++;
        endCmd();
        return mine;
      }
      if (c === esc) {
        if (s[i + 1] === '\n') i += 2;
        // A Windows path written without quotes keeps its backslashes.
        else if (bash && /[A-Za-z0-9._]/.test(s[i + 1] ?? '')) (add('\\'), i++);
        else (add(s[i + 1] ?? ''), (i += 2));
      } else if (c === "'" && dialect !== 'cmd') {
        // PowerShell's here-string @'…'@ ends on its own line; '' is a quote.
        let e = here ? s.indexOf("\n'@", i) : s.indexOf("'", i + 1);
        while (ps && !here && e >= 0 && s[e + 1] === "'") e = s.indexOf("'", e + 2);
        add(s.slice(i + 1, e < 0 ? s.length : e), true);
        i = e < 0 ? s.length : e + (here ? 3 : 1);
      } else if (c === '"') {
        i++;
        add('', true);
        while (i < s.length) {
          const d = s[i];
          if (here ? s.startsWith('\n"@', i) : d === '"') {
            if (here) i += 2;
            else if (ps && s[i + 1] === '"') {
              add('"');
              i += 2;
              continue;
            }
            break;
          }
          if (dialect !== 'cmd' && d === esc) {
            // In bash only these are escaped; before anything else the backslash stays.
            add(!bash || /[\\"$`\n]/.test(s[i + 1] ?? '') ? (s[i + 1] ?? '') : d + (s[i + 1] ?? ''));
            i += 2;
          } else if (d === '$' && dialect !== 'cmd') dollar();
          else if (d === '`' && bash) (i++, backtick());
          else (add(d), i++);
        }
        i++;
      } else if (c === '$' && dialect !== 'cmd') {
        if (bash && s[i + 1] === "'") i++;
        else dollar();
      } else if (c === '`' && bash) {
        i++;
        add('');
        backtick();
      } else if (c === '<' && ps && s[i + 1] === '#') {
        const e = s.indexOf('#>', i);
        i = e < 0 ? s.length : e + 2;
      } else if (c === '#' && !word.v && dialect !== 'cmd') {
        while (i < s.length && s[i] !== '\n') i++;
      } else if (c === '\n') {
        i++;
        endCmd();
        readHeredocs();
      } else if (c === ' ' || c === '\t') {
        endWord();
        i++;
      } else if (c === ';') {
        i++;
        endCmd();
      } else if (c === '|') {
        const or = s[i + 1] === '|';
        i += or || s[i + 1] === '&' ? 2 : 1;
        endCmd(!or);
      } else if (c === '&') {
        if (s[i + 1] === '>') (i++, endWord());
        else {
          i += s[i + 1] === '&' ? 2 : 1;
          // PowerShell's call operator at the start of a command is no separator.
          if (cur.words.length || word.v) endCmd();
        }
      } else if (c === '<' && bash && s[i + 1] === '(') {
        i += 2;
        add('<()');
        cur.subs.push(...nested(')'));
      } else if (c === '<' && bash && s.startsWith('<<<', i)) {
        i += 3;
        endWord();
        redir = '<<<';
      } else if (c === '<' && bash && s[i + 1] === '<') {
        endWord();
        const m = /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|(\\?)([^\s;|&<>()]+))/.exec(s.slice(i, i + 200));
        if (m) heredocs.push({ tag: m[2] ?? m[3] ?? m[5], raw: m[5] === undefined || !!m[4], strip: !!m[1], to: cur });
        i += m ? m[0].length : 2;
      } else if (c === '>' || c === '<') {
        // 2>file: the digit is no word.
        if (word.v && !word.v.q && /^[\d*]$/.test(word.v.t)) word.v = null;
        endWord();
        let op = c;
        i++;
        while (s[i] === '>' || s[i] === '|') op += s[i++];
        if (s[i] === '&') {
          i++;
          while (/[\d-]/.test(s[i] ?? '')) i++;
        } else redir = op;
      } else if (c === '(') {
        i++;
        if (bash) {
          endCmd();
          mine.push(...nested(')'));
        } else {
          add('');
          cur.subs.push(...nested(')'));
        }
      } else if (c === '{' && ps) {
        i++;
        cur.subs.push(...nested('}'));
      } else if (c === ')' || (c === '}' && ps)) {
        i++;
        endCmd();
      } else {
        add(c);
        i++;
      }
    }
    endCmd();
    return mine;
  }

  script(null);
  return all;
}
