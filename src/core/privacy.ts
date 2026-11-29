/**
 * PRIV-1: no data leaves my PC except the model calls themselves. Every Claude session Marrow
 * starts (chat or terminal) runs with Claude Code's documented opt-outs set: no telemetry, no
 * error reports, no auto-update or other non-essential traffic. OpenTelemetry export is opt-in in
 * Claude Code; its switches are taken out so nothing can turn it on through Marrow's environment.
 * (code.claude.com/docs/en/env-vars, /data-usage)
 */
export const QUIET_ENV: Readonly<Record<string, string>> = {
  DISABLE_TELEMETRY: '1',
  DISABLE_ERROR_REPORTING: '1',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DO_NOT_TRACK: '1',
};

const EXPORT_SWITCH = /^(CLAUDE_CODE_ENABLE_TELEMETRY|OTEL_.*)$/;

/** The environment for a Claude process: the given one, minus telemetry export, plus the opt-outs. */
export function quietEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !EXPORT_SWITCH.test(k)) out[k] = v;
  return { ...out, ...QUIET_ENV };
}
