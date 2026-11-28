"use strict";
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("todoAPI", {
  load: () => ipcRenderer.invoke("load-todo"),
  save: (request) => ipcRenderer.invoke("save-todo", request),
  saveCopy: (content) => ipcRenderer.invoke("save-copy", content),
  openBackups: () => ipcRenderer.invoke("open-backups"),
  changeFile: () => ipcRenderer.invoke("change-file"),
  getFilePath: () => ipcRenderer.invoke("get-file-path"),
  togglePin: () => ipcRenderer.invoke("toggle-pin"),
  beginTransientEdit: () => ipcRenderer.invoke("begin-transient-edit"),
  closeApp: () => ipcRenderer.invoke("close-app"),
  getAutoStart: () => ipcRenderer.invoke("get-auto-start"),
  toggleAutoStart: () => ipcRenderer.invoke("toggle-auto-start"),
  getZoneHeights: () => ipcRenderer.invoke("get-zone-heights"),
  saveZoneHeights: (h) => ipcRenderer.invoke("save-zone-heights", h),
  onPinStateChanged: (callback) => {
    if (typeof callback !== "function") return () => {};
    const listener = (_event, pinned) => callback(Boolean(pinned));
    ipcRenderer.on("pin-state-changed", listener);
    return () => ipcRenderer.removeListener("pin-state-changed", listener);
  },
  onCloseRequested: (callback) => {
    if (typeof callback !== "function") return () => {};
    // 不向渲染层透传原生 IpcRendererEvent 对象，避免内部 sender 暴露
    const listener = () => callback();
    ipcRenderer.on("close-requested", listener);
    return () => ipcRenderer.removeListener("close-requested", listener);
  },
});
