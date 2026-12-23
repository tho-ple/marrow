import { contextBridge, ipcRenderer } from 'electron';
import type { CockpitApi, MainEvent } from '../shared/api';

const call =
  (name: string) =>
  (...args: unknown[]) =>
    ipcRenderer.invoke(name, ...args);

const invokeNames = [
  'board', 'settings', 'setSettings', 'projects', 'limits', 'usage',
  'openClaude', 'openShell', 'chatLog', 'chatSend', 'chatInterrupt', 'chatAnswer', 'chatMode', 'chatUndoPreview', 'chatUndo', 'chatToTerminal', 'isRunning', 'closeTab', 'sendPrompt', 'resume', 'searchDocs', 'searchChats', 'lastSessions', 'forgetLast', 'tabs',
  'startStep', 'addTicket', 'phaseDone', 'moveTo', 'moveCard', 'itemIn', 'ownWorktree', 'attach', 'detach', 'rename',
  'archive', 'cancel', 'restore', 'parkedDone', 'archiveView', 'detail', 'continueItem', 'previewIntake',
  'intake', 'discover', 'specKitFeatures', 'openSpecKit', 'logNote', 'clipboardRead', 'clipboardWrite',
  'paneDocs', 'docHistory', 'docVersion', 'restoreDoc', 'readDoc', 'markRead', 'why', 'diff', 'openExternal', 'showFile',
  'overview', 'resolveRefs', 'openInEditor', 'editorName', 'editorApps', 'pickEditor', 'commitDraft', 'commit', 'discard', 'undiscard',
  'runStep', 'addCheck', 'toggleCheck', 'editSteps',
  'workflows', 'saveWorkflow', 'deleteWorkflow', 'runWorkflow', 'verifyWorkflow',
  'showErrorLog', 'ptyBacklog',
  'marrow', 'marrowChanges', 'marrowDiff', 'marrowUndo', 'marrowRestart', 'openSource',
] as const;

const api: Record<string, unknown> = Object.fromEntries(invokeNames.map((n) => [n, call(n)]));
api.on = (cb: (e: MainEvent) => void) => ipcRenderer.on('event', (_e, ev: MainEvent) => cb(ev));
api.write = (tab: string, data: string) => ipcRenderer.send('write', tab, data);
api.resize = (tab: string, cols: number, rows: number) => ipcRenderer.send('resize', tab, cols, rows);
api.watchDiff = (item: string | null) => ipcRenderer.send('watchDiff', item);
api.exitAsked = () => ipcRenderer.send('exitAsked');
api.exitAnswer = (ok: boolean) => ipcRenderer.send('exitAnswer', ok);
api.windowUp = () => ipcRenderer.send('windowUp');
api.swapReady = () => ipcRenderer.send('swapReady');
api.zoom = (dir: number) => ipcRenderer.send('zoom', dir);
api.reportError = (where: string, message: string, stack: string) => ipcRenderer.send('reportError', where, message, stack);

contextBridge.exposeInMainWorld('cockpit', api as unknown as CockpitApi);
