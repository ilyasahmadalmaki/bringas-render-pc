'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  info: () => ipcRenderer.invoke('app:info'),
  pick: (opts) => ipcRenderer.invoke('dialog:pick', opts),
  listAudio: (dir) => ipcRenderer.invoke('fs:listAudio', dir),
  listVideo: (dir) => ipcRenderer.invoke('fs:listVideo', dir),
  probe: (file) => ipcRenderer.invoke('fs:probe', file),
  isDirectory: (p) => ipcRenderer.invoke('fs:isDirectory', p),
  queueAdd: (form) => ipcRenderer.invoke('queue:add', form),
  queueStart: () => ipcRenderer.invoke('queue:start'),
  queueCancelCurrent: () => ipcRenderer.invoke('queue:cancelCurrent'),
  queueRemove: (id) => ipcRenderer.invoke('queue:remove', id),
  queueMove: (id, dir) => ipcRenderer.invoke('queue:move', id, dir),
  queueClearWaiting: () => ipcRenderer.invoke('queue:clearWaiting'),
  queueClearFinished: () => ipcRenderer.invoke('queue:clearFinished'),
  queueSetAutoShutdown: (on) => ipcRenderer.invoke('queue:setAutoShutdown', on),
  queueSnapshot: () => ipcRenderer.invoke('queue:snapshot'),
  shutdownCancel: () => ipcRenderer.invoke('shutdown:cancel'),
  openPath: (p) => ipcRenderer.invoke('shell:openPath', p),
  showItem: (p) => ipcRenderer.invoke('shell:showItem', p),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  onQueueUpdate: (cb) => ipcRenderer.on('queue:update', (_e, snap) => cb(snap)),
  onLog: (cb) => ipcRenderer.on('app:log', (_e, msg) => cb(msg)),
  onShutdownCountdown: (cb) => ipcRenderer.on('shutdown:countdown', (_e, d) => cb(d)),
});
