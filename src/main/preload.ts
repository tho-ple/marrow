import { contextBridge, ipcRenderer } from 'electron';
import type { CockpitApi, MainEvent } from '../shared/api';

const call =
  (name: string) =>
  (...args: unknown[]) =>
    ipcRenderer.invoke(name, ...args);

const invokeNames = [
  'board', 'settings', 'setSettings', 'projects', 'limits', 'usage',
  'openClaude', 'openShell', 'isRunning', 'closeTab', 'sendPrompt', 'resume', 'tabs',
  'startStep', 'runTool', 'phaseDone', 'moveTo', 'switchTrack', 'moveCard', 'activate', 'park', 'activeItemIn', 'attach', 'detach', 'rename',
  'archive', 'cancel', 'restore', 'archiveView', 'detail', 'continueItem', 'previewIntake', 'suggestTrack',
  'intake', 'scanExisting', 'addExisting', 'openWorkflow', 'logNote', 'clipboardRead', 'clipboardWrite',
  'paneDocs', 'readDoc', 'markRead', 'why', 'diff', 'openExternal', 'showFile',
  'overview', 'resolveRefs', 'openInEditor', 'editorName', 'commitDraft', 'commit',
] as const;

const api: Record<string, unknown> = Object.fromEntries(invokeNames.map((n) => [n, call(n)]));
api.on = (cb: (e: MainEvent) => void) => ipcRenderer.on('event', (_e, ev: MainEvent) => cb(ev));
api.write = (tab: string, data: string) => ipcRenderer.send('write', tab, data);
api.resize = (tab: string, cols: number, rows: number) => ipcRenderer.send('resize', tab, cols, rows);
api.watchDiff = (item: string | null) => ipcRenderer.send('watchDiff', item);

contextBridge.exposeInMainWorld('cockpit', api as unknown as CockpitApi);
