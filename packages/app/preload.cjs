// Bridge between the LocalCoder web UI and the desktop shell; exposed as window.localcoder.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("localcoder", {
  desktop: true,
  platform: process.platform,
  pickFolder: () => ipcRenderer.invoke("lc:pick-folder"),
  openPath: (p) => ipcRenderer.invoke("lc:open-path", p),
  showInFolder: (p) => ipcRenderer.invoke("lc:show-in-folder", p),
  openExternal: (url) => ipcRenderer.invoke("lc:open-external", url),
  setTheme: (theme) => ipcRenderer.invoke("lc:set-theme", theme),
  popoutPane: (url, title) => ipcRenderer.invoke("lc:popout", url, title),
  update: {
    status: () => ipcRenderer.invoke("lc:update-status"),
    check: () => ipcRenderer.invoke("lc:update-check"),
    install: () => ipcRenderer.invoke("lc:update-install"),
    onStatus: (cb) => {
      const fn = (_e, s) => cb(s);
      ipcRenderer.on("lc:update-status", fn);
      return () => ipcRenderer.removeListener("lc:update-status", fn);
    },
  },
});

window.addEventListener("DOMContentLoaded", () => document.documentElement.classList.add("desktop"));
