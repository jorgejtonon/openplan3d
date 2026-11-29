'use strict';
// The only bridge between the page and Windows: the files the app was opened with
// (double click or "Abrir com" on a .dwg, .dxf or project .json). See src/lib/native/launchFiles.ts.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('op3dDesktop', {
  onOpenFiles(callback) {
    if (typeof callback !== 'function') return;
    ipcRenderer.invoke('op3d:take-files').then(files => {
      if (Array.isArray(files) && files.length) callback(files);
    }, () => {});
  },
});
