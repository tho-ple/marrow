import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { QUIET_ENV, quietEnv } from './privacy';

describe('PRIV-1: Claude sessions send nothing but the model calls', () => {
  it('sets the opt-outs and takes out every telemetry export switch', () => {
    const env = quietEnv({ PATH: 'p', CLAUDE_CODE_ENABLE_TELEMETRY: '1', OTEL_EXPORTER_OTLP_ENDPOINT: 'https://x', OTEL_METRICS_EXPORTER: 'otlp', DISABLE_TELEMETRY: '', COCKPIT_TAB: 't1' });
    expect(env).toEqual({ PATH: 'p', COCKPIT_TAB: 't1', ...QUIET_ENV });
    expect(QUIET_ENV).toMatchObject({ DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
  });

  it('is used wherever Marrow starts Claude: the chat, the terminal and the commit draft', () => {
    const src = (f: string) => readFileSync(path.join(__dirname, '..', 'main', f), 'utf8');
    expect(src('chat.ts')).toMatch(/env: quietEnv\(env\)/);
    expect(src('main.ts')).toMatch(/execFile\(file, \[\.\.\.pre, \.\.\.DRAFT_ARGS\], \{ env: quietEnv\(process\.env\)/);
    expect(src('ptys.ts')).toMatch(/o\.kind === 'claude' \? quietEnv\(env\)/);
  });
});
