import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopOutboxBridge } from '@pos-pro/sync-engine/outbox-model';

const outbox: DesktopOutboxBridge = {
  hasImported: (scope) => ipcRenderer.invoke('pos:outbox:has-imported', scope),
  importSnapshot: (scope, data) => ipcRenderer.invoke('pos:outbox:import', scope, data),
  snapshot: (scope) => ipcRenderer.invoke('pos:outbox:snapshot', scope),
  get: (scope, clientId) => ipcRenderer.invoke('pos:outbox:get', scope, clientId),
  enqueue: (scope, command) => ipcRenderer.invoke('pos:outbox:enqueue', scope, command),
  settle: (scope, clientId, result) => ipcRenderer.invoke('pos:outbox:settle', scope, clientId, result),
  recordReviewCheck: (scope, clientId, resolution) => ipcRenderer.invoke('pos:outbox:review', scope, clientId, resolution),
};

contextBridge.exposeInMainWorld('posDesktop', {
  printDocument: () => ipcRenderer.invoke('pos:print-document'),
  outbox,
  updates: {
    configuration: () => ipcRenderer.invoke('pos:update:configuration'),
    perform: (action: 'check' | 'download' | 'install') => ipcRenderer.invoke('pos:update:perform', action),
  },
});
