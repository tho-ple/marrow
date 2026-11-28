import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseTrace, why } from './why';

const dir = path.resolve(__dirname, '../../.work/COCKPIT-1');
const have = existsSync(path.join(dir, 'spec.md')) && existsSync(path.join(dir, 'testplan.md'));

describe.skipIf(!have)('"why?" on this ticket’s own spec and test plan', () => {
  const read = (f: string) => readFileSync(path.join(dir, f), 'utf8');
  const trace = have ? parseTrace(read('spec.md'), read('testplan.md'), read('ticket.md')) : null!;

  it('names the requirement, its done-when and the acceptance criterion of a spec line', () => {
    const a = why(trace, 'spec', 'Closing a tab that still runs asks first.', 'Terminal');
    expect(a.match).toBe('words');
    expect(a.items.map((i) => i.req.id)).toEqual(['TERM-4']);
    expect(a.items[0].serves.map((s) => s.id)).toContain('AC1');
    expect(a.items[0].serves.find((s) => s.id === 'AC1')!.text).toMatch(/whole day/);
    expect(a.items[0].tests.map((t) => t.id)).toEqual(['T03']);
    const t1 = why(trace, 'spec', 'SES-1', null).items[0];
    expect(t1.req.doneWhen).toMatch(/within 1 s/);
  });

  it('on a test plan line also says how it is tested', () => {
    const a = why(trace, 'testplan', 'Closing a tab that still runs asks first. Closing an ended one doesn’t.', 'Terminal');
    expect(a.tests.map((t) => [t.id, t.level])).toEqual([['T03', 'e2e']]);
    expect(a.items.map((i) => i.req.id)).toEqual(['TERM-4']);
  });

  it('shows the section’s requirements for a line it can’t place, instead of guessing', () => {
    const a = why(trace, 'spec', 'Something unrelated entirely.', 'Terminal');
    expect(a.match).toBe('section');
    expect(a.items.map((i) => i.req.id)).toEqual(['TERM-1', 'TERM-2', 'TERM-3', 'TERM-4', 'TERM-5']);
  });
});
