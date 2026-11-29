/**
 * COCKPIT-8: workflows in the renderer. The picker runs one on a work item; the editor is a
 * graph you edit in place: nodes top to bottom, loops drawn as arrows back to their step. It
 * writes the same file I could write by hand.
 */
import { autonomy, newNode, validate, type NodeKind, type RunSummary, type WfNode, type Workflow } from '../core/workflow';
import type { WorkflowInfo } from '../shared/api';
import { actions } from './actions';
import { api, h } from './dom';
import { modal, toast } from './ui';

const KIND_LABEL: Record<NodeKind, string> = { step: 'step', check: 'check', gate: 'gate' };
const KIND_HINT: Record<NodeKind, string> = {
  step: 'An instruction. The agent does it as it sees fit.',
  check: 'A verification: a command whose exit code decides, or evidence the agent attaches.',
  gate: 'The run stops here until I let it go on.',
};

// ---------- the picker ----------

export async function workflowPicker(item: string | null, onDone?: () => void): Promise<void> {
  const list = await api.workflows(item);
  const body = h('div.wf-pick');
  let close = () => {};
  const row = (w: WorkflowInfo) =>
    h(
      'li.wf-pick-row',
      { 'data-id': w.id },
      h(
        'div.wf-pick-main',
        {},
        h('div', {}, h('strong', { text: w.name }), ' ', h('span.tag.wf-auto', { 'data-auto': w.autonomy, text: w.autonomy }), ' ', h('span.muted.small', { text: w.where === 'repo' ? 'this repo' : 'mine' })),
        w.error ? h('div.small.warn', { text: `${w.id}.md: ${w.error}` }) : w.description ? h('div.muted.small', { text: w.description }) : null,
      ),
      h('span.spacer'),
      !w.error ? h('button.mini', { text: 'edit', onclick: () => (close(), void workflowEditor(item, w.id, onDone)) }) : null,
      item && !w.error
        ? h('button.mini.primary', {
            text: '▶ run',
            title: 'Start it in a new Claude tab. From here on, it runs by itself.',
            onclick: async () => {
              close();
              actions.opened(await api.runWorkflow(item, w.id));
              onDone?.();
            },
          })
        : null,
    );
  body.append(
    list.length ? h('ul.wf-pick-list', {}, list.map(row)) : h('p.muted', { text: 'No workflows yet.' }),
    h(
      'div.wf-pick-foot',
      {},
      h('button', { text: '+ new workflow', onclick: () => (close(), void workflowEditor(item, null, onDone)) }),
      h('span.muted.small', { text: 'A workflow says what a kind of task needs and which checks you want to see. Steps are instructions, not code.' }),
    ),
  );
  close = modal('Workflows', body, { wide: true });
}

// ---------- the editor ----------

function uniqueId(wf: Workflow, kind: NodeKind): string {
  for (let i = 1; ; i++) {
    const id = `${kind}-${i}`;
    if (!wf.nodes.some((n) => n.id === id)) return id;
  }
}

export async function workflowEditor(item: string | null, id: string | null, onDone?: () => void): Promise<void> {
  const doc = id ? await api.readWorkflow(item, id) : null;
  if (id && !doc?.wf) {
    toast(doc ? `${id}: ${doc.info.error}` : `No workflow ${id}.`);
    return;
  }
  const wf: Workflow = doc?.wf
    ? structuredClone(doc.wf)
    : { id: '', name: 'New workflow', description: '', notes: '', nodes: [{ ...newNode('step', 'work'), text: '' }, { ...newNode('check', 'tests'), run: 'npm test', show: 'always' }] };
  let where: 'repo' | 'mine' = doc?.info.where ?? (item ? 'repo' : 'mine');

  const graph = h('div.wf-graph');
  const list = h('div.wf-nodes');
  const loops = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  loops.classList.add('wf-loops');
  graph.append(loops, list);
  const problems = h('p.small.warn.wf-problems');
  const badge = h('span.tag.wf-auto');
  const preview = h('pre.wf-preview');
  let previewTimer = 0;

  const changed = () => {
    const p = validate(wf);
    problems.textContent = p[0] ?? '';
    const a = autonomy(wf);
    badge.dataset.auto = a;
    badge.textContent = a;
    badge.title = a === 'automated' ? 'Nothing stops for you when the checks pass.' : 'A gate or a "right away" check stops the run for you.';
    clearTimeout(previewTimer);
    previewTimer = window.setTimeout(async () => (preview.textContent = await api.previewWorkflow(item, wf)), 250);
    requestAnimationFrame(drawLoops);
  };

  /** Arrows in the left gutter: from a check back up to the step that repeats until it passes. */
  function drawLoops(): void {
    const top = graph.getBoundingClientRect().top;
    const paths: string[] = [];
    let lane = 0;
    for (const n of wf.nodes) {
      if (n.kind !== 'step' || !n.until) continue;
      const a = list.querySelector<HTMLElement>(`.wf-node[data-id="${CSS.escape(n.id)}"]`);
      const b = list.querySelector<HTMLElement>(`.wf-node[data-id="${CSS.escape(n.until)}"]`);
      if (!a || !b) continue;
      const y1 = a.getBoundingClientRect().top - top + 22;
      const y2 = b.getBoundingClientRect().top - top + 22;
      const x = 6 + (lane++ % 3) * 7;
      paths.push(`<path d="M 30 ${y2} H ${x} V ${y1} H 28" /><polygon points="30,${y1} 24,${y1 - 4} 24,${y1 + 4}" />`);
      paths.push(`<text x="${x + 3}" y="${(y1 + y2) / 2}" transform="rotate(-90 ${x + 3} ${(y1 + y2) / 2})">↺ ≤${n.max}</text>`);
    }
    loops.setAttribute('height', String(list.offsetHeight));
    loops.innerHTML = paths.join('');
  }
  new ResizeObserver(() => drawLoops()).observe(list);

  const field = (label: string, input: HTMLElement, hint?: string) => h('label.wf-field', {}, h('span.wf-field-label', { text: label }), input, hint ? h('span.muted.small', { text: hint }) : null);
  const text = (n: WfNode, placeholder: string) => {
    const t = h('textarea.wf-text', { rows: 2, placeholder }) as HTMLTextAreaElement;
    t.value = n.text;
    t.addEventListener('input', () => ((n.text = t.value), changed()));
    return t;
  };
  const select = <T extends string>(value: T, options: Array<[T, string]>, set: (v: T) => void, cls = '') => {
    const s = h('select', { class: cls }, options.map(([v, l]) => h('option', { value: v, text: l, selected: v === value }))) as HTMLSelectElement;
    s.addEventListener('change', () => (set(s.value as T), render()));
    return s;
  };

  function nodeBody(n: WfNode, i: number): HTMLElement {
    if (n.kind === 'step') {
      const later = wf.nodes.slice(i + 1).filter((x) => x.kind === 'check');
      const max = h('input.wf-max', { type: 'number', min: 1, max: 10, value: n.max }) as HTMLInputElement;
      max.addEventListener('input', () => ((n.max = Number(max.value)), changed()));
      return h(
        'div.wf-body',
        {},
        text(n, 'What the agent does, e.g. "Fix what the update breaks." or a /skill'),
        h(
          'div.wf-row',
          {},
          h('span.muted.small', { text: 'repeat until' }),
          select(n.until ?? '', [['', '— no loop'], ...later.map((c) => [c.id, c.id] as [string, string])], (v) => (n.until = v || null), 'wf-until'),
          n.until ? h('span.muted.small', { text: 'passes, at most' }) : null,
          n.until ? max : null,
          n.until ? h('span.muted.small', { text: 'rounds' }) : null,
        ),
      );
    }
    if (n.kind === 'gate') return h('div.wf-body', {}, text(n, 'What I want to see before it goes on, e.g. "the diff of the migration"'));
    const run = h('input.wf-run', { type: 'text', placeholder: 'npm test', value: n.run ?? '' }) as HTMLInputElement;
    run.addEventListener('input', () => ((n.run = run.value.trim() || ''), changed()));
    const byCommand = n.run !== null;
    return h(
      'div.wf-body',
      {},
      h(
        'div.wf-row',
        {},
        select(byCommand ? 'command' : 'evidence', [['command', 'a command decides'], ['evidence', 'the agent attaches evidence']], (v) => (n.run = v === 'command' ? '' : null), 'wf-by'),
        byCommand ? run : null,
      ),
      byCommand ? null : text(n, 'What it attaches, e.g. "a screenshot of the settings page"'),
      h(
        'div.wf-row',
        {},
        h('span.muted.small', { text: 'show me' }),
        select(n.show, [['always', 'always'], ['on-fail', 'only if it fails'], ['never', 'never (count only)']], (v) => (n.show = v), 'wf-show'),
        select(n.when, [['end', 'at the end'], ['now', 'right away (pauses)']], (v) => (n.when = v), 'wf-when'),
      ),
    );
  }

  const move = (from: number, to: number) => {
    if (to < 0 || to >= wf.nodes.length || from === to) return;
    const [n] = wf.nodes.splice(from, 1);
    wf.nodes.splice(to, 0, n);
    render();
  };

  function adder(at: number): HTMLElement {
    const slot = h('div.wf-link');
    const open = h('button.wf-add', { text: '+', title: 'Add a node here' });
    open.addEventListener('click', () =>
      slot.replaceChildren(
        ...(['step', 'check', 'gate'] as NodeKind[]).map((k) =>
          h('button.mini', {
            text: `+ ${k}`,
            title: KIND_HINT[k],
            'data-add': k,
            onclick: () => {
              const n = newNode(k, uniqueId(wf, k));
              if (k === 'check') n.run = '';
              wf.nodes.splice(at, 0, n);
              render();
              list.querySelector<HTMLElement>(`.wf-node[data-id="${n.id}"] textarea, .wf-node[data-id="${n.id}"] .wf-run`)?.focus();
            },
          }),
        ),
      ),
    );
    slot.append(open);
    return slot;
  }

  let dragFrom = -1;
  function render(): void {
    const els: HTMLElement[] = [adder(0)];
    wf.nodes.forEach((n, i) => {
      const idIn = h('input.wf-id', { type: 'text', value: n.id, title: 'The id the agent records it with', spellcheck: 'false' }) as HTMLInputElement;
      idIn.addEventListener('input', () => {
        const old = n.id;
        n.id = idIn.value.trim();
        for (const s of wf.nodes) if (s.until === old) s.until = n.id;
        node.dataset.id = n.id;
        changed();
      });
      idIn.addEventListener('change', () => render());
      const grip = h('span.wf-grip', { text: '⋮⋮', title: 'Drag to move' });
      const node = h(
        'div.wf-node',
        { 'data-kind': n.kind, 'data-id': n.id },
        h(
          'div.wf-node-head',
          {},
          grip,
          h('span.wf-kind', { text: KIND_LABEL[n.kind], title: KIND_HINT[n.kind] }),
          idIn,
          h('span.spacer'),
          h('button.mini.wf-up', { text: '↑', title: 'Move up', onclick: () => move(i, i - 1) }),
          h('button.mini.wf-down', { text: '↓', title: 'Move down', onclick: () => move(i, i + 1) }),
          h('button.mini.wf-del', {
            text: '✕',
            title: 'Remove',
            onclick: () => {
              wf.nodes.splice(i, 1);
              for (const s of wf.nodes) if (s.until === n.id) s.until = null;
              render();
            },
          }),
        ),
        nodeBody(n, i),
      );
      grip.addEventListener('mousedown', () => (node.draggable = true));
      node.addEventListener('dragstart', (e) => {
        dragFrom = i;
        e.dataTransfer?.setData('text/plain', n.id);
        node.classList.add('dragging');
      });
      node.addEventListener('dragend', () => ((node.draggable = false), node.classList.remove('dragging')));
      node.addEventListener('dragover', (e) => (e.preventDefault(), node.classList.add('drop')));
      node.addEventListener('dragleave', () => node.classList.remove('drop'));
      node.addEventListener('drop', (e) => {
        e.preventDefault();
        if (dragFrom >= 0) move(dragFrom, i);
        dragFrom = -1;
      });
      els.push(node, adder(i + 1));
    });
    list.replaceChildren(...els);
    changed();
  }

  const name = h('input.wf-name', { type: 'text', value: wf.name, placeholder: 'Name, e.g. Dependency update' }) as HTMLInputElement;
  name.addEventListener('input', () => ((wf.name = name.value.trim()), changed()));
  const desc = h('input.wf-desc', { type: 'text', value: wf.description, placeholder: 'One line: when to use it' }) as HTMLInputElement;
  desc.addEventListener('input', () => ((wf.description = desc.value.trim()), changed()));
  const whereSel = h(
    'select.wf-where',
    {},
    item ? h('option', { value: 'repo', text: 'this repo (.work/workflows)', selected: where === 'repo' }) : null,
    h('option', { value: 'mine', text: 'mine (every repo)', selected: where === 'mine' }),
  ) as HTMLSelectElement;
  whereSel.addEventListener('change', () => (where = whereSel.value as 'repo' | 'mine'));
  const notes = h('textarea.wf-notes', { rows: 3, placeholder: 'Told to the agent as it is: conventions, what not to touch…' }) as HTMLTextAreaElement;
  notes.value = wf.notes;
  notes.addEventListener('input', () => ((wf.notes = notes.value), changed()));

  const save = async (run: boolean) => {
    if (!wf.name) return void (problems.textContent = 'The workflow needs a name.');
    const r = await api.saveWorkflow(item, wf, where, id);
    if (!r.ok) return void (problems.textContent = r.error ?? 'Not saved.');
    close();
    toast(`Saved ${r.id}.md`);
    if (run && item && r.id) actions.opened(await api.runWorkflow(item, r.id));
    onDone?.();
  };

  const body = h(
    'div.wf-edit',
    {},
    h('div.wf-meta', {}, field('Name', name), field('When to use it', desc), field('Saved in', whereSel), h('div.wf-badge', {}, badge)),
    h('div.wf-legend.muted.small', {}, 'Top to bottom is the order. ', h('b', { text: 'step' }), ' = an instruction, ', h('b', { text: 'check' }), ' = a verification Cockpit records, ', h('b', { text: 'gate' }), ' = the run stops for you.'),
    graph,
    h('details.wf-more', {}, h('summary', { text: 'Notes for the agent' }), notes),
    h('details.wf-more', {}, h('summary', { text: 'What the agent gets' }), preview),
    h(
      'div.wf-foot',
      {},
      problems,
      h('span.spacer'),
      h('button', { text: 'Cancel', onclick: () => close() }),
      h('button.wf-save', { text: 'Save', onclick: () => void save(false) }),
      item ? h('button.primary.wf-save-run', { text: 'Save and run', onclick: () => void save(true) }) : null,
    ),
  );
  const close = modal(id ? `Workflow · ${wf.name}` : 'New workflow', body, { wide: true });
  render();
}

// ---------- the verification report on the overview ----------

const secs = (ms: number | null) => (ms === null ? '' : ms < 1000 ? `${ms} ms` : `${Math.round(ms / 100) / 10} s`);

export function verificationBlock(s: RunSummary, openWorkflow: (() => void) | null): HTMLElement {
  const status: Record<RunSummary['status'], string> = { running: 'running', waiting: 'waits for you', stopped: 'stopped', finished: 'finished', idle: 'not running' };
  const hiddenN = s.hidden.passed + s.hidden.open;
  return h(
    'section.ov-verify',
    { 'data-status': s.status },
    h(
      'div.ov-verify-head',
      {},
      h('strong', { text: 'Verification' }),
      h('span.muted.small', { text: `${s.name} · ${status[s.status]}` }),
      h('span.spacer'),
      h('span.ov-verify-count', { text: `${s.checks.passed}/${s.checks.total} passed` }),
      openWorkflow ? h('button.mini', { text: 'workflow', title: 'The workflow this run follows', onclick: openWorkflow }) : null,
    ),
    s.report.length
      ? h(
          'ul.ov-verify-list',
          {},
          s.report.map((e) => {
            const how =
              e.ok === null
                ? e.command
                  ? `will run ${e.command}`
                  : `asks for: ${e.asks}`
                : e.by === 'command'
                  ? `ran ${e.command} · exit ${e.code ?? '?'}${e.ms !== null ? ` · ${secs(e.ms)}` : ''}${e.runs > 1 ? ` · ${e.runs} runs` : ''}`
                  : `agent: ${e.evidence ?? ''}`;
            return h(
              'li',
              { class: e.ok === null ? 'v-open' : e.ok ? 'v-ok' : 'v-fail', 'data-check': e.id },
              h('span.v-mark', { text: e.ok === null ? '○' : e.ok ? '✓' : '✗' }),
              h('span.v-id', { text: e.id }),
              h('span.v-how', { text: how, title: e.by === 'agent' ? 'The agent’s word: no command decides this one.' : 'Recorded by cockpit-cli from the exit code.' }),
              e.output ? h('details.v-out', {}, h('summary', { text: 'output' }), h('pre', { text: e.output })) : null,
            );
          }),
        )
      : h('p.muted.small', { text: 'No check here asks to be shown.' }),
    hiddenN ? h('p.muted.small.ov-verify-hidden', { text: `${s.hidden.passed ? `${s.hidden.passed} more passed` : ''}${s.hidden.passed && s.hidden.open ? ', ' : ''}${s.hidden.open ? `${s.hidden.open} not run yet` : ''}: not shown, as the workflow asks.` }) : null,
  );
}
