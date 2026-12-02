/**
 * The workflow editor and the report. The editor is one view of the workflow file: a column of
 * nodes from the prompt to the PR, loops drawn as arrows on the side. What it saves is the file
 * the agent reads (core/workflows.ts). The report is what I look at instead of code and logs.
 */
import { autonomy, EVIDENCE, newNode, validate, type Evidence, type NodeKind, type ReportRow, type Show, type Stop, type WfNode, type Workflow } from '../core/workflows';
import type { CheckApproval } from '../core/checkPins';
import type { WorkflowFile, WorkflowView } from '../shared/api';
import { api, h } from './dom';
import { confirmBox, modal, toast } from './ui';

const KIND_LABEL: Record<NodeKind, string> = { step: 'Step', check: 'Check', gate: 'Gate' };
const KIND_HINT: Record<NodeKind, string> = {
  step: 'What the agent does. It works freely inside a step.',
  check: 'What must be true. With a command, Marrow re-runs it: exit code 0 is a pass.',
  gate: 'Where I might come in.',
};
const EVIDENCE_LABEL: Record<Evidence, string> = { none: 'nothing', output: 'command output', screenshot: 'screenshot', diff: 'diff', note: 'a short note' };
const SHOW_LABEL: Record<Show, string> = { always: 'always', 'on-fail': 'only when it fails', never: 'never' };
const STOP_LABEL: Record<Stop, string> = { 'on-fail': 'only when a check failed', always: 'always: wait for my ok' };

const blank = (): Workflow => ({ name: 'New workflow', about: '', nodes: [newNode('step', [], ''), newNode('check', ['step-1'], 'Tests pass')], notes: '' });
const clone = (w: Workflow): Workflow => JSON.parse(JSON.stringify(w));

const select = <T extends string>(values: T[], labels: Record<T, string>, value: T, onchange: (v: T) => void) => {
  const s = h('select', {}, values.map((v) => h('option', { value: v, text: labels[v], selected: v === value }))) as HTMLSelectElement;
  s.addEventListener('change', () => onchange(s.value as T));
  return s;
};

/** The editor. `repo` makes "this repo" a place to save to; `pick` turns it into a picker that runs one. */
export async function workflowEditor(o: { repo?: string; pick?: (file: string) => void; open?: string; onClose?: () => void } = {}): Promise<void> {
  let files: WorkflowFile[] = [];
  let current: WorkflowFile | null = null;
  let wf: Workflow = blank();
  let scope: 'mine' | 'repo' = 'mine';
  let dirty = false;

  const list = h('ul.wf-list');
  const editor = h('div.wf-editor');
  const body = h('div.wf-root', {}, h('aside.wf-side', {}, h('div.wf-side-head', { text: 'Workflows' }), list, h('button.mini.wf-new', { text: '+ new workflow', onclick: () => void choose(null) })), editor);
  const close = modal(o.pick ? 'Run a workflow' : 'Workflows', body, { wide: true, onClose: o.onClose });
  body.closest('.modal')?.classList.add('xwide');

  const load = async () => {
    files = await api.workflows(o.repo);
  };

  const choose = async (f: WorkflowFile | null) => {
    if (dirty && !(await confirmBox('Unsaved changes', 'Drop the changes to this workflow?', 'Drop them'))) return;
    current = f;
    wf = f?.wf ? clone(f.wf) : blank();
    scope = f?.scope ?? 'mine';
    dirty = false;
    renderList();
    renderEditor();
  };

  const renderList = () => {
    list.replaceChildren(
      ...files.map((f) =>
        h(
          'li',
          { class: f.file === current?.file ? 'sel' : '', title: f.file, onclick: () => void choose(f) },
          h('div.wf-li-name', {}, h('span', { text: f.wf?.name ?? f.id }), f.scope === 'repo' ? h('span.tag', { text: 'repo' }) : null),
          f.error ? h('div.small.error', { text: f.error }) : h('div.small.muted', { text: f.autonomy }),
        ),
      ),
      files.length ? '' : h('li.muted.small', { text: 'None yet.' }),
    );
  };

  /** Structure changed (a node added, moved, a loop set): draw it again. */
  const changed = () => {
    dirty = true;
    renderEditor();
  };
  /** Only text or a setting changed: keep focus where it is, refresh the badge and the problems. */
  const touched = () => {
    dirty = true;
    const a = autonomy(wf);
    const problems = validate(wf);
    const badge = editor.querySelector<HTMLElement>('.wf-badge');
    if (badge) {
      badge.textContent = a.label;
      badge.className = `wf-badge ${a.automated ? 'auto' : 'loop'}`;
    }
    const ul = editor.querySelector<HTMLElement>('.wf-problems');
    if (ul) {
      ul.replaceChildren(...problems.map((p) => h('li', { text: p })));
      ul.classList.toggle('hidden', !problems.length);
    }
    const save = editor.querySelector<HTMLButtonElement>('.wf-save');
    if (save) save.disabled = problems.length > 0;
    editor.querySelector('.wf-run')?.remove();
  };

  const renderEditor = () => {
    const keepScroll = editor.querySelector('.wf-graph-wrap')?.scrollTop ?? 0;
    const a = autonomy(wf);
    const problems = validate(wf);
    const name = h('input.wf-name', { type: 'text', value: wf.name, placeholder: 'Name' }) as HTMLInputElement;
    name.addEventListener('input', () => ((wf.name = name.value), touched()));
    const about = h('input.wf-about', { type: 'text', value: wf.about, placeholder: 'What it is for, in one line' }) as HTMLInputElement;
    about.addEventListener('input', () => ((wf.about = about.value), touched()));
    const notes = h('textarea.wf-notes', { rows: 3, placeholder: 'Notes for the agent: anything the graph doesn’t say.' }) as HTMLTextAreaElement;
    notes.value = wf.notes;
    notes.addEventListener('input', () => ((wf.notes = notes.value), touched()));

    const graph = h('div.wf-graph');
    graph.append(h('div.wf-end.wf-start', {}, h('span', { text: 'Prompt or ticket' })));
    graph.append(inserter(0));
    wf.nodes.forEach((n, i) => {
      graph.append(nodeCard(n, i));
      graph.append(inserter(i + 1));
    });
    graph.append(h('div.wf-end.wf-finish', {}, h('span', { text: 'Report: the checks I asked to see' })));
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('wf-loops');
    graph.append(svg);

    const save = h('button.primary.wf-save', { text: 'Save', disabled: problems.length > 0, onclick: () => void doSave() });
    const run = o.pick && current && !dirty ? h('button.primary.wf-run', { text: '▶ Run on this item', onclick: () => (close(), o.pick!(current!.file)) }) : null;
    const scopeSel =
      !current && o.repo
        ? h('label.wf-scope', {}, 'Save for ', select<'mine' | 'repo'>(['mine', 'repo'], { mine: 'all my repos', repo: 'this repo only' }, scope, (v) => (scope = v)))
        : null;

    editor.replaceChildren(
      h('div.wf-head', {}, name, h('span.wf-badge', { class: a.automated ? 'auto' : 'loop', text: a.label })),
      about,
      h('div.wf-graph-wrap', {}, graph),
      notes,
      h('ul.wf-problems', { class: problems.length ? '' : 'hidden' }, problems.map((p) => h('li', { text: p }))),
      h(
        'div.actions',
        {},
        current ? h('button.danger', { text: 'Delete', onclick: () => void doDelete() }) : null,
        h('span.muted.small.wf-file', { text: current ? current.file : 'Not saved yet.', title: current?.file ?? '' }),
        scopeSel,
        save,
        run,
      ),
    );
    const wrap = editor.querySelector<HTMLElement>('.wf-graph-wrap')!;
    wrap.scrollTop = keepScroll;
    requestAnimationFrame(() => drawLoops(graph, svg));
  };

  /** The "+" between two nodes: adds a step, a check or a gate right there. */
  const inserter = (at: number) =>
    h(
      'div.wf-insert',
      {},
      h('span.wf-line'),
      h(
        'span.wf-insert-btns',
        {},
        (['step', 'check', 'gate'] as NodeKind[]).map((k) =>
          h('button.mini', {
            text: `+ ${k}`,
            'data-insert': `${at}:${k}`,
            onclick: () => {
              wf.nodes.splice(at, 0, newNode(k, wf.nodes.map((n) => n.id)));
              changed();
              requestAnimationFrame(() => editor.querySelectorAll<HTMLElement>('.wf-node')[at]?.querySelector<HTMLElement>('textarea, input')?.focus());
            },
          }),
        ),
      ),
    );

  let dragFrom = -1;
  const nodeCard = (n: WfNode, i: number) => {
    /** Loops and their max change the drawing; everything else only the data. */
    const set = <K extends keyof WfNode>(k: K, v: WfNode[K]) => {
      n[k] = v;
      if (k === 'loop') changed();
      else touched();
    };
    const text =
      n.kind === 'step'
        ? (h('textarea.wf-text', { rows: 2, placeholder: 'What the agent does… ({KEY} is the work item key, a /skill works too)' }) as HTMLTextAreaElement)
        : (h('input.wf-text', { type: 'text', placeholder: n.kind === 'check' ? 'What must be true' : 'Name of the stop' }) as HTMLInputElement);
    text.value = n.text;
    text.addEventListener('input', () => set('text', text.value));

    const fields: HTMLElement[] = [];
    if (n.kind === 'check') {
      const cmd = h('input.wf-cmd', { type: 'text', value: n.run ?? '', placeholder: 'optional, e.g. npm test: Marrow re-runs it, exit code 0 is a pass' }) as HTMLInputElement;
      cmd.addEventListener('input', () => set('run', cmd.value.trim() || null));
      const earlier = wf.nodes.slice(0, i).filter((x) => x.kind === 'step');
      const loop = h('select', {}, h('option', { value: '', text: 'stop and report' }), earlier.map((s) => h('option', { value: s.id, text: `go back to “${s.text.slice(0, 30) || s.id}”`, selected: s.id === n.loop }))) as HTMLSelectElement;
      loop.addEventListener('change', () => set('loop', loop.value || null));
      const max = h('input.wf-max', { type: 'number', min: 1, max: 9, value: n.max, title: 'At most this many tries' }) as HTMLInputElement;
      max.addEventListener('change', () => set('max', Math.max(1, Math.min(9, Number(max.value) || 3))));
      fields.push(
        h('label.wf-field.wide', {}, h('span', { text: 'Command' }), cmd),
        h('label.wf-field', {}, h('span', { text: 'Evidence' }), select(EVIDENCE, EVIDENCE_LABEL, n.evidence, (v) => set('evidence', v))),
        h('label.wf-field', {}, h('span', { text: 'Show me' }), select(['always', 'on-fail', 'never'] as Show[], SHOW_LABEL, n.show, (v) => set('show', v))),
        h('label.wf-field', {}, h('span', { text: 'If it fails' }), loop, n.loop ? h('span.muted.small', {}, 'max ', max) : null),
      );
    }
    if (n.kind === 'gate') fields.push(h('label.wf-field', {}, h('span', { text: 'Stop for me' }), select(['on-fail', 'always'] as Stop[], STOP_LABEL, n.stop, (v) => set('stop', v))));

    const handle = h('span.wf-handle', { text: '⋮⋮', title: 'Drag to move' });
    const card = h(
      'div.wf-node',
      { class: `k-${n.kind}`, 'data-id': n.id, 'data-i': i, 'data-loop': n.kind === 'check' ? n.loop : null },
      h(
        'div.wf-node-head',
        {},
        handle,
        h('span.wf-kind', { text: KIND_LABEL[n.kind], title: KIND_HINT[n.kind] }),
        h('span.wf-id.muted', { text: n.id }),
        h('span.spacer'),
        h('button.wf-mv', { text: '↑', title: 'Move up', disabled: i === 0, onclick: () => move(i, i - 1) }),
        h('button.wf-mv', { text: '↓', title: 'Move down', disabled: i === wf.nodes.length - 1, onclick: () => move(i, i + 1) }),
        h('button.wf-del', { text: '×', title: 'Remove', onclick: () => remove(i) }),
      ),
      text,
      fields.length ? h('div.wf-fields', {}, fields) : null,
    );
    // Dragging starts on the handle only, so text in the fields stays selectable.
    handle.addEventListener('mousedown', () => card.setAttribute('draggable', 'true'));
    card.addEventListener('dragstart', (e) => {
      dragFrom = i;
      e.dataTransfer?.setData('text/plain', String(i));
      card.classList.add('dragging');
    });
    card.addEventListener('dragend', () => {
      card.removeAttribute('draggable');
      card.classList.remove('dragging');
    });
    card.addEventListener('dragover', (e) => {
      if (dragFrom < 0) return;
      e.preventDefault();
      card.classList.add('drop');
    });
    card.addEventListener('dragleave', () => card.classList.remove('drop'));
    card.addEventListener('drop', (e) => {
      e.preventDefault();
      const from = dragFrom;
      dragFrom = -1;
      if (from >= 0 && from !== i) move(from, i);
    });
    return card;
  };

  const move = (from: number, to: number) => {
    const [n] = wf.nodes.splice(from, 1);
    wf.nodes.splice(to, 0, n);
    changed();
  };
  const remove = (i: number) => {
    const [n] = wf.nodes.splice(i, 1);
    for (const x of wf.nodes) if (x.loop === n.id) x.loop = null;
    changed();
  };

  const doSave = async () => {
    const r = await api.saveWorkflow({ file: current?.file ?? null, scope, repo: o.repo, wf });
    if (!r.ok) return toast(r.error ?? 'Could not save.');
    dirty = false;
    await load();
    current = files.find((f) => f.file === r.file) ?? null;
    toast(`${wf.name} saved.`);
    renderList();
    renderEditor();
  };
  const doDelete = async () => {
    if (!current || !(await confirmBox('Delete workflow', `Delete “${current.wf?.name ?? current.id}”? Items that ran it keep their copy.`, 'Delete'))) return;
    await api.deleteWorkflow(current.file);
    dirty = false;
    await load();
    await choose(files[0] ?? null);
  };

  await load();
  await choose(files.find((f) => f.file === o.open || f.id === o.open) ?? files[0] ?? null);
}

/** Loops as arrows on the right: from the check back up to the step it retries. */
function drawLoops(graph: HTMLElement, svg: SVGSVGElement): void {
  const box = graph.getBoundingClientRect();
  svg.setAttribute('width', String(box.width));
  svg.setAttribute('height', String(graph.scrollHeight));
  svg.replaceChildren();
  const ns = 'http://www.w3.org/2000/svg';
  const cards = [...graph.querySelectorAll<HTMLElement>('.wf-node')];
  const byId = new Map(cards.map((c) => [c.dataset.id!, c]));
  let lane = 0;
  for (const c of cards) {
    const target = c.dataset.loop ? byId.get(c.dataset.loop) : undefined;
    if (!target) continue;
    const a = c.getBoundingClientRect();
    const b = target.getBoundingClientRect();
    const x0 = a.right - box.left;
    const x = x0 + 14 + lane * 12;
    const y1 = a.top - box.top + 18;
    const y2 = b.top - box.top + 18;
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', `M ${x0} ${y1} H ${x} V ${y2} H ${b.right - box.left + 4}`);
    path.setAttribute('class', 'wf-loop');
    path.setAttribute('marker-end', 'url(#wf-arrow)');
    svg.append(path);
    lane++;
  }
  if (lane) {
    const defs = document.createElementNS(ns, 'defs');
    const m = document.createElementNS(ns, 'marker');
    for (const [k, v] of Object.entries({ id: 'wf-arrow', viewBox: '0 0 8 8', refX: '6', refY: '4', markerWidth: '7', markerHeight: '7', orient: 'auto' })) m.setAttribute(k, v);
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', 'M 8 0 L 0 4 L 8 8 z');
    p.setAttribute('class', 'wf-arrowhead');
    m.append(p);
    defs.append(m);
    svg.prepend(defs);
  }
}

// ---------- the report ----------

const ROW_MARK: Record<ReportRow['state'], string> = { pass: '✓', fail: '✗', pending: '○', claimed: '?' };

/** What I see instead of code and logs: each check I asked for, who says it passed, the evidence. */
export function workflowReport(o: { item: string; repo: string; w: WorkflowView; openDoc: (rel: string) => void; showFile: (rel: string) => void }): HTMLElement {
  const { w } = o;
  const rows = w.rows.map((r) => {
    const failing = r.state === 'fail' || r.disagrees;
    const img = r.evidence && /\.(png|jpe?g|gif|webp)$/i.test(r.evidence) ? r.evidence : null;
    const ev = r.evidence
      ? img
        ? h('img.wf-shot', { src: `file:///${(o.repo.replace(/\\/g, '/') + '/' + r.evidence).replace(/^\/+/, '')}`, title: `${r.evidence}: click to show the file`, onclick: () => o.showFile(r.evidence!) })
        : h('a', { href: '#', text: r.evidence.split('/').pop()!, title: r.evidence, onclick: (e: MouseEvent) => (e.preventDefault(), /\.md$/i.test(r.evidence!) ? o.openDoc(r.evidence!) : o.showFile(r.evidence!)) })
      : r.evidenceKind !== 'none' && r.state !== 'pending' && !(r.evidenceKind === 'output' && r.output !== null)
        ? h('span.muted.small', { text: `no ${r.evidenceKind} left` })
        : null;
    const who =
      r.source === 'cockpit'
        ? h('span.tag.wf-who.cockpit', { text: 'Marrow re-ran it', title: r.run ?? '' })
        : r.source === 'agent'
          ? h('span.tag.wf-who', { text: r.run ? 'agent says · not re-run yet' : 'agent says', title: r.run ? (w.approval ? 'Marrow re-runs it once you approved the commands' : 'Marrow re-runs it when the agent is through') : 'No command: the agent’s word and its evidence' })
          : null;
    const out = r.output
      ? h('details.wf-out', { open: failing }, h('summary', { text: `output of ${r.run}` }), h('pre', { text: r.output || '(nothing)' }))
      : null;
    return h(
      'li.wf-row',
      { class: `r-${r.state}${r.disagrees ? ' disagrees' : ''}`, 'data-id': r.id },
      h('span.wf-mark', { text: ROW_MARK[r.state] }),
      h(
        'div.wf-row-body',
        {},
        h('div.wf-row-head', {}, h('strong', { text: r.text }), who, r.disagrees ? h('span.tag.wait', { text: 'agent said otherwise' }) : null),
        r.note ? h('div.small.muted', { text: r.note }) : null,
        ev ? h('div.wf-ev', {}, ev) : null,
        out,
      ),
    );
  });
  return h(
    'div.wf-report',
    {},
    w.approval ? approvalBox(o.item, w, w.approval) : null,
    h(
      'div.wf-report-head',
      {},
      h('span.small', {}, h('a', { href: '#', text: w.name, title: w.rel, onclick: (e: MouseEvent) => (e.preventDefault(), o.openDoc(w.rel)) }), ` · ${w.autonomy}`),
      h('span.spacer'),
      w.verifiedAt ? h('span.muted.small', { text: `re-run ${new Date(w.verifiedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` }) : null,
      !w.approval && (w.rows.some((r) => r.run) || w.hidden)
        ? h('button.mini.wf-verify', { text: w.verifying ? 'running…' : 're-run checks', disabled: w.verifying, onclick: () => void api.verifyWorkflow(o.item) })
        : null,
    ),
    rows.length ? h('ul.wf-rows', {}, rows) : h('p.muted.small', { text: w.total ? 'Nothing to show yet.' : 'This workflow has no checks.' }),
    w.hidden ? h('p.muted.small.wf-hidden', { text: `${w.hidden} more check${w.hidden === 1 ? '' : 's'} out of sight: your workflow shows ${w.hidden === 1 ? 'it' : 'them'} only when ${w.hidden === 1 ? 'it fails' : 'they fail'}.` }) : null,
  );
}

/** Characters that could hide part of a command (controls, bidi and zero-width) become visible. */
const visible = (s: string) =>
  s.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u00a0\u00ad\u061c\u115f\u1160\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\u3164\ufe00-\ufe0f\ufeff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** SAFE-1: check commands I haven't agreed to. Shown in full, because yes means they run on this PC. */
function approvalBox(item: string, w: WorkflowView, a: CheckApproval): HTMLElement {
  const text = (id: string) => w.rows.find((r) => r.id === id)?.text ?? id;
  const cmd = (cls: string, label: string, run: string | null) => h('div.wf-cmd', { class: cls }, h('span.wf-cmd-label', { text: label }), run === null ? h('span.muted', { text: 'none' }) : h('code', { text: visible(run) }));
  const row = (c: CheckApproval['changes'][number]) =>
    h('li', { 'data-id': c.id }, h('div.wf-cmd-check', { text: text(c.id) }), a.why === 'new' || c.old === c.now ? cmd('same', 'runs', c.now) : [cmd('old', 'was', c.old), cmd('new', 'now', c.now)]);
  const differ = a.changes.filter((c) => a.why === 'new' || c.old !== c.now);
  // Only the order moved: there is nothing to set side by side, so show them all.
  const shown = differ.length ? differ : a.changes;
  const same = a.changes.filter((c) => !shown.includes(c));
  const none = a.changes.every((c) => c.now === null);
  return h(
    'section.wf-approve',
    {},
    h('strong', { text: a.why === 'changed' ? 'The checks changed since you approved them' : 'Marrow has not run these checks before' }),
    h('p.muted.small', { text: none ? 'All check commands were taken out.' : `They run on this PC, in ${w.folder}. Nothing runs until you approve.` }),
    h('ul', {}, shown.map(row)),
    same.length ? h('details', {}, h('summary', { text: `${same.length} unchanged` }), h('ul', {}, same.map(row))) : null,
    h('div.row', {}, h('button.mini.primary.wf-approve-run', { text: none ? 'Approve' : 'Approve and run', disabled: w.verifying, onclick: () => void api.verifyWorkflow(item, a.hash) })),
  );
}

/** For an item without a workflow: pick one and run it. */
export function workflowStarter(o: { item: string; repo: string; opened: (tab: unknown) => void }): HTMLElement {
  const sel = h('select.wf-pick', {}, h('option', { value: '', text: 'loading…' })) as HTMLSelectElement;
  void api.workflows(o.repo).then((files) => {
    const ok = files.filter((f) => f.wf);
    sel.replaceChildren(...(ok.length ? ok.map((f) => h('option', { value: f.file, text: `${f.wf!.name} · ${f.autonomy}` })) : [h('option', { value: '', text: 'no workflows yet' })]));
  });
  const run = async (file: string) => file && o.opened(await api.runWorkflow(o.item, file));
  return h(
    'div.wf-starter',
    {},
    h('p.muted.small', { text: 'A workflow says what has to be done for a kind of task and which checks you want to see. The agent works freely inside it; Marrow re-runs the checks.' }),
    h(
      'div.wf-starter-row',
      {},
      sel,
      h('button.mini.primary', { text: '▶ run', onclick: () => void run(sel.value) }),
      h('button.mini', { text: 'edit workflows…', onclick: () => void workflowEditor({ repo: o.repo, pick: (f) => void run(f), open: sel.value }) }),
    ),
  );
}
