import type { TabInfo } from '../shared/api';

/** Cross-module actions, filled in by renderer.ts (keeps the modules free of import cycles). */
export const actions = {
  activate: (_view: string) => {},
  openDetail: (_item: string) => {},
  openDocsTab: (_item: string) => {},
  /** A main call opened a tab; it arrives as an event too, this just focuses it. */
  opened: (_info: TabInfo | null) => {},
  refreshBoard: () => {},
};
