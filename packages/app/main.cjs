// LocalCoder desktop app: starts the local LocalCoder server and shows its UI in a native window.
const { app, BrowserWindow, Tray, Menu, dialog, shell, ipcMain, nativeImage, clipboard, session } = require("electron");
const { spawn, execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PORT = Number(process.env.LOCALCODER_PORT || 7421);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const LC_HOME = process.env.LOCALCODER_HOME || path.join(os.homedir(), ".localcoder");
const APP_STATE = path.join(LC_HOME, "app.json");
const ASSETS = path.join(__dirname, "assets");
const { Updater } = require("./updater.cjs");

let win = null;
let tray = null;
let server = null;
let ownServer = false;
let quitting = false;
const state = loadState();

function loadState() {
  try {
    return { remote: false, bounds: null, ...JSON.parse(fs.readFileSync(APP_STATE, "utf8")) };
  } catch {
    return { remote: false, bounds: null };
  }
}
function saveState() {
  fs.mkdirSync(LC_HOME, { recursive: true });
  fs.writeFileSync(APP_STATE, JSON.stringify(state, null, 2));
}

/** The server binary: the compiled exe when packaged, the TypeScript entry (run with Bun) in development. */
function serverCommand() {
  const args = ["--port", String(PORT)];
  if (app.isPackaged) return { cmd: path.join(process.resourcesPath, "bin", "localcoder-server.exe"), args };
  const entry = path.join(__dirname, "..", "server", "src", "index.ts");
  return { cmd: process.env.BUN_PATH || "bun", args: [entry, ...args] };
}

async function health(timeoutMs = 800) {
  try {
    const r = await fetch(`${ORIGIN}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    return r.ok;
  } catch {
    return false;
  }
}

async function startServer() {
  // another LocalCoder server (e.g. started from a terminal) is already serving: use it
  if (await health()) {
    ownServer = false;
    return;
  }
  const { cmd, args } = serverCommand();
  const logFile = fs.openSync(path.join(LC_HOME, "server.log"), "a");
  const cdp = await devtoolsPort();
  server = spawn(cmd, args, { stdio: ["ignore", logFile, logFile], windowsHide: true, env: { ...process.env, LOCALCODER_APP: "1", ...(cdp ? { LOCALCODER_APP_CDP: String(cdp) } : {}) } });
  ownServer = true;
  server.on("exit", (code) => {
    server = null;
    if (!quitting && code !== 0 && code !== null) dialog.showErrorBox("LocalCoder", `The LocalCoder server stopped (exit ${code}). See ${path.join(LC_HOME, "server.log")}.`);
  });
  for (let i = 0; i < 100; i++) {
    if (await health()) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("The LocalCoder server did not start within 15 seconds.");
}

function stopServer() {
  return new Promise((resolve) => {
    if (!server || !ownServer) return resolve();
    const pid = server.pid;
    server.once("exit", () => resolve());
    // the server owns terminals and shells: end the whole process tree
    execFile("taskkill", ["/PID", String(pid), "/T", "/F"], () => setTimeout(resolve, 1500));
  });
}

/** Is any chat reachable from a phone? Then closing the window keeps LocalCoder running in the tray. */
async function remoteListening() {
  try {
    const r = await fetch(`${ORIGIN}/api/remote`, { signal: AbortSignal.timeout(800) });
    return !!(await r.json()).listening;
  } catch {
    return false;
  }
}

let theme = state.theme === "light" ? "light" : "dark";
const overlay = () => (theme === "light" ? { color: "#FAF9F5", symbolColor: "#3D3D3A", height: 47 } : { color: "#262624", symbolColor: "#C2C0B6", height: 47 });
const windowPrefs = () => ({
  icon: path.join(ASSETS, process.platform === "win32" ? "icon.ico" : "icon.png"),
  backgroundColor: theme === "light" ? "#FAF9F5" : "#262624",
  titleBarStyle: "hidden",
  titleBarOverlay: overlay(),
  webPreferences: {
    preload: path.join(__dirname, "preload.cjs"),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webviewTag: true,
    spellcheck: true,
  },
});

const APP_ID = app.isPackaged ? "com.localcoder.app" : "com.localcoder.dev";
/**
 * Taskbar button: always the LocalCoder logo. Windows uses the icon given here only
 * together with a relaunch command; without one it falls back to whatever it once
 * cached for this app id (for us: Electron's atom from early dev runs). The icon is a
 * plain .ico next to the app, so no stale cache entry for the exe can win either.
 */
function taskbarIcon(w) {
  if (process.platform !== "win32") return;
  const appIconPath = app.isPackaged ? path.join(process.resourcesPath, "icon.ico") : path.join(ASSETS, "icon.ico");
  const relaunchCommand = app.isPackaged ? `"${process.execPath}"` : `"${process.execPath}" "${app.getAppPath()}"`;
  try {
    w.setAppDetails({ appId: APP_ID, appIconPath, appIconIndex: 0, relaunchCommand, relaunchDisplayName: "LocalCoder" });
  } catch {}
}

/** A panel (terminal, diff, browser…) popped out of the main window. */
function openPaneWindow(url, title) {
  const w = new BrowserWindow({ width: 760, height: 860, minWidth: 380, minHeight: 300, title: `${title || "Panel"} · LocalCoder`, show: false, ...windowPrefs() });
  taskbarIcon(w);
  w.once("ready-to-show", () => w.show());
  w.loadURL(ORIGIN + (String(url).startsWith("/") ? url : "/"));
  guardNavigation(w);
}

function guardNavigation(w) {
  // links to the web open in the default browser, never inside an app window
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(ORIGIN + "/?pane=")) {
      openPaneWindow(url.slice(ORIGIN.length), "Panel");
      return { action: "deny" };
    }
    if (/^https?:|^mailto:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  w.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(ORIGIN)) {
      e.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });
  // the Browser panel's <webview> may show any site, but without node or preload access
  w.webContents.on("will-attach-webview", (_e, prefs) => {
    delete prefs.preload;
    prefs.nodeIntegration = false;
    prefs.contextIsolation = true;
  });
}

function createWindow() {
  const b = state.bounds || { width: 1360, height: 880 };
  win = new BrowserWindow({ ...b, minWidth: 720, minHeight: 480, title: "LocalCoder", show: false, ...windowPrefs() });
  taskbarIcon(win);
  win.once("ready-to-show", () => win.show());
  win.loadURL(ORIGIN);
  guardNavigation(win);

  const remember = () => {
    if (!win.isMaximized() && !win.isMinimized()) {
      state.bounds = win.getBounds();
      saveState();
    }
  };
  win.on("resize", remember);
  win.on("move", remember);
  let closing = false;
  win.on("close", (e) => {
    // while a chat has Remote Control on, closing the window keeps LocalCoder running in the tray
    if (quitting || closing) return;
    e.preventDefault();
    remoteListening().then((on) => {
      if (on) {
        win.hide();
        tray?.displayBalloon?.({ title: "LocalCoder keeps running", content: "A chat has Remote Control on. Quit from the tray icon." });
      } else {
        closing = true;
        app.quit();
      }
    });
  });
  win.on("closed", () => (win = null));
}

function showWindow() {
  if (!win) createWindow();
  else {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
}

function buildTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open LocalCoder", click: showWindow },
      { type: "separator" },
      { label: "Open server log", click: () => shell.openPath(path.join(LC_HOME, "server.log")) },
      { label: "Quit LocalCoder", click: () => app.quit() },
    ]),
  );
  tray.setToolTip("LocalCoder");
}

/** IPC answers only LocalCoder's own pages, never a site loaded into a webview or window by accident. */
const fromApp = (e) => {
  try {
    return new URL(e.senderFrame?.url ?? "").origin === ORIGIN;
  } catch {
    return false;
  }
};
// openPath runs programs on Windows: open folders and documents, show programs in Explorer instead
const RUNNABLE = /\.(exe|com|bat|cmd|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|msi|msp|scr|hta|lnk|url|reg|cpl|jar|appref-ms)$/i;

// updates: only the installed app updates itself (a dev checkout runs from source)
const updater = new Updater({
  currentVersion: app.getVersion(),
  settingsFile: path.join(LC_HOME, "settings.json"),
  onStatus: (s) => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send("lc:update-status", s);
  },
});
let pendingInstaller = null;
ipcMain.handle("lc:update-status", (e) => (fromApp(e) ? { ...updater.status, packaged: app.isPackaged } : null));
ipcMain.handle("lc:update-check", async (e) => {
  if (!fromApp(e)) return null;
  if (!app.isPackaged) return { ...updater.status, state: "dev", packaged: false };
  return { ...(await updater.check(false)), packaged: true };
});
ipcMain.handle("lc:update-install", (e) => {
  if (!fromApp(e) || updater.status.state !== "ready" || !updater.installer) return false;
  pendingInstaller = updater.installer;
  app.quit(); // the installer starts in will-quit, after the server has stopped
  return true;
});
app.on("will-quit", () => {
  // silent one-click install over the running copy, then start the new version
  if (pendingInstaller) spawn(pendingInstaller, ["/S", "--force-run"], { detached: true, stdio: "ignore", windowsHide: true }).unref();
});

ipcMain.handle("lc:pick-folder", async (e) => {
  if (!fromApp(e)) return null;
  const r = await dialog.showOpenDialog(win, { properties: ["openDirectory", "createDirectory"] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle("lc:open-path", (e, p) => {
  if (!fromApp(e)) return "refused";
  const target = String(p);
  if (RUNNABLE.test(target)) return shell.showItemInFolder(target);
  return shell.openPath(target);
});
ipcMain.handle("lc:show-in-folder", (e, p) => fromApp(e) && shell.showItemInFolder(String(p)));
ipcMain.handle("lc:open-external", (e, url) => {
  if (fromApp(e) && /^https?:|^mailto:/.test(String(url))) return shell.openExternal(String(url));
});
ipcMain.handle("lc:popout", (e, url, title) => fromApp(e) && openPaneWindow(String(url), String(title ?? "")));
ipcMain.handle("lc:set-theme", (e, t) => {
  if (!fromApp(e)) return;
  theme = t === "light" ? "light" : "dark";
  if (state.theme !== theme) {
    state.theme = theme;
    saveState();
  }
  for (const w of BrowserWindow.getAllWindows()) {
    try {
      w.setTitleBarOverlay(overlay());
      w.setBackgroundColor(theme === "light" ? "#FAF9F5" : "#262624");
    } catch {}
  }
});

// a development copy can run next to the installed app with its own profile
if (process.env.LOCALCODER_USERDATA) app.setPath("userData", process.env.LOCALCODER_USERDATA);
// the agent's Browser tool drives the Browser panel through the DevTools protocol, on a free local port
if (!app.commandLine.hasSwitch("remote-debugging-port")) app.commandLine.appendSwitch("remote-debugging-port", "0");

/** The DevTools port Chromium picked (it writes it to userData/DevToolsActivePort). */
async function devtoolsPort() {
  const file = path.join(app.getPath("userData"), "DevToolsActivePort");
  for (let i = 0; i < 30; i++) {
    try {
      const port = Number(fs.readFileSync(file, "utf8").split(/\r?\n/)[0]);
      if (port > 0) return port;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  return 0;
}

// sites opened in the Browser panel: links that want a new window open in the panel itself
app.on("web-contents-created", (_e, wc) => {
  if (wc.getType() !== "webview") return;
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) wc.loadURL(url);
    return { action: "deny" };
  });
});
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", showWindow);
  app.setAppUserModelId(APP_ID);
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    // microphone (dictation) and clipboard only for LocalCoder's own UI; everything else is denied
    const ownOrigin = (u) => {
      try {
        const h = new URL(u).hostname;
        return h === "127.0.0.1" || h === "localhost";
      } catch {
        return false;
      }
    };
    const allowed = new Set(["media", "clipboard-read", "clipboard-sanitized-write", "fullscreen", "notifications"]);
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => {
      const audioOnly = permission !== "media" || !(details.mediaTypes ?? []).includes("video");
      cb(allowed.has(permission) && audioOnly && ownOrigin(details.requestingUrl ?? wc.getURL()));
    });
    session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => allowed.has(permission) && ownOrigin(origin));
    // the Browser panel looks like plain Chrome to websites (some shops refuse unknown browsers)
    const browserSession = session.fromPartition("persist:browser");
    browserSession.setUserAgent(browserSession.getUserAgent().replace(/\s(Electron|localcoder|LocalCoder)\/\S+/g, ""));
    tray = new Tray(nativeImage.createFromPath(path.join(ASSETS, "tray.png")));
    tray.on("click", showWindow);
    buildTrayMenu();
    try {
      await startServer();
    } catch (e) {
      dialog.showErrorBox("LocalCoder", String(e?.message ?? e));
      app.quit();
      return;
    }
    createWindow();
    if (app.isPackaged) {
      setTimeout(() => updater.check(true), 60 * 1000);
      setInterval(() => updater.check(true), 6 * 60 * 60 * 1000);
    }
  });
  app.on("window-all-closed", () => {
    remoteListening().then((on) => !on && app.quit());
  });
  app.on("before-quit", async (e) => {
    if (quitting) return;
    quitting = true;
    if (server && ownServer) {
      e.preventDefault();
      await stopServer();
      app.quit();
    }
  });
}
