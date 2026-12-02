import type { TabInfo } from '../shared/api';
import type { SessionEntry } from './entries';
import type { Selection } from './state';

/** Cross-module actions, filled in by renderer.ts (keeps the modules free of import cycles). */
export const actions = {
  /** Show a spec or a session without a spec in the center. */
  select: (_sel: Selection) => {},
  /** Open one of a spec's artifacts (overview, a doc, changes) as a tab. */
  openArtifact: (_item: string, _key: string) => {},
  /** Open an artifact at a source line. */
  openArtifactAt: (_item: string, _rel: string, _line: number) => {},
  /** Show a session's terminal (resume it here when it runs outside Marrow). */
  showSession: (_s: SessionEntry) => {},
  /** A new Claude session for a spec. */
  newSession: (_item: string) => {},
  /** A main call opened a tab; it arrives as an event too, this just shows it. */
  opened: (_info: TabInfo | null) => {},
  /** A session tab was closed. */
  closed: (_tab: string) => {},
  refreshBoard: async () => {},
};
