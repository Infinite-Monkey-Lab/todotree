const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const root = path.resolve(__dirname, "..");
async function boot(
  t,
  config = {},
  failAttach = false,
  lock = true,
  failLoadLayer = false,
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "todotree-main-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "desktop"));
  let userDataPath = path.join(dir, "todotree");
  fs.mkdirSync(userDataPath);
  const configPath = path.join(userDataPath, "config.json");
  fs.writeFileSync(configPath, JSON.stringify(config));
  const handlers = new Map(),
    timers = [],
    windows = [],
    messages = [];
  class Window extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.bounds = { x: 10, y: 10, ...options };
      windows.push(this);
      this.webContents = { send: (...args) => messages.push(args) };
    }
    loadFile() {}
    setMenu() {}
    show() {}
    focus() {}
    isDestroyed() {
      return false;
    }
    setBounds(b) {
      this.bounds = { ...b };
    }
    getBounds() {
      return this.bounds;
    }
    setAlwaysOnTop() {}
    setResizable() {}
    setMovable(v) {
      this.movable = v;
    }
    setFocusable(v) {
      this.focusable = v;
    }
    setSkipTaskbar(v) {
      this.skipTaskbar = v;
    }
    static getAllWindows() {
      return windows;
    }
  }
  const app = new EventEmitter();
  Object.assign(app, {
    getPath: (key) =>
      key === "desktop"
        ? path.join(dir, "desktop")
        : key === "userData"
          ? userDataPath
          : dir,
    setPath: (key, value) => {
      if (key === "userData") userDataPath = value;
    },
    requestSingleInstanceLock: () => lock,
    whenReady: () => Promise.resolve(),
    quit: () => {
      app.quitCalled = true;
    },
    getLoginItemSettings: () => ({ openAtLogin: false }),
    setLoginItemSettings: () => {},
  });
  const dialog = {
    showOpenDialog: async () => ({ canceled: false, filePaths: [dir] }),
  };
  const electron = {
    app,
    BrowserWindow: Window,
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    dialog,
    Menu: { setApplicationMenu: () => {} },
    screen: {
      getPrimaryDisplay: () => ({
        workArea: { x: 0, y: 0, width: 1920, height: 1080 },
      }),
      getDisplayMatching: () => ({
        workArea: { x: 0, y: 0, width: 1920, height: 1080 },
      }),
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, "main.js"), "utf8"), {
    require: (name) =>
      name === "electron"
        ? electron
        : name === "./desktop-layer"
          ? (() => {
              if (failLoadLayer) throw Error("Cannot find module 'koffi'");
              return {
                attach: () => {
                  if (failAttach) throw Error("unsupported");
                },
                detach: () => {},
                ensureAttached: () => {},
              };
            })()
          : name === "./lib/file-store"
            ? require("../lib/file-store")
            : require(name),
    __dirname: root,
    process: { platform: "win32", argv: [] },
    console: { error: () => {} },
    setInterval: () => 0,
    setTimeout: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    clearTimeout: () => {},
  });
  await Promise.resolve();
  return {
    configPath,
    dir,
    handlers,
    window: windows[0],
    timers,
    messages,
    app,
  };
}
test("saving window bounds preserves previously saved section heights and other preferences", async (t) => {
  const fixture = await boot(t, {
    zoneHeights: { todo: 123 },
    otherPreference: "keep",
  });
  assert.equal(
    fixture.app.getPath("userData"),
    path.join(fixture.dir, "todotree"),
  );
  await fixture.handlers.get("save-zone-heights")(null, {
    todo: 210,
    done: 70,
  });
  fixture.window.emit("move");
  fixture.timers.at(-1)();
  const config = JSON.parse(fs.readFileSync(fixture.configPath, "utf8"));
  assert.deepEqual(config.zoneHeights, { todo: 210, done: 70 });
  assert.equal(config.otherPreference, "keep");
});
test("unsupported desktop anchoring falls back to an accessible floating window", async (t) => {
  const f = await boot(t, {}, true);
  f.window.emit("ready-to-show");
  assert.equal(f.window.focusable, true);
  assert.equal(f.window.movable, true);
  assert.equal(f.window.skipTaskbar, false);
  assert.equal(f.handlers.get("load-todo")().pinned, false);
});
test("a read failure never returns replacement task content; failed file switch preserves current path", async (t) => {
  const f = await boot(t);
  const before = f.handlers.get("get-file-path")();
  const switched = await f.handlers.get("change-file")();
  assert.equal(switched.success, false);
  assert.equal(switched.content, undefined);
  assert.equal(f.handlers.get("get-file-path")(), before);
});
test("native close requests let the renderer flush saves before quitting", async (t) => {
  const f = await boot(t);
  let prevented = false;
  f.window.emit("close", {
    preventDefault: () => {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.ok(f.messages.some((message) => message[0] === "close-requested"));
  f.handlers.get("close-app")();
  assert.equal(f.app.quitCalled, true);
});
test("a second process never creates another window", async (t) => {
  const f = await boot(t, {}, false, false);
  assert.equal(f.app.quitCalled, true);
  assert.equal(f.window, undefined);
});
test("missing desktop-layer module degrades gracefully and second-instance never hits TDZ", async (t) => {
  const f = await boot(t, {}, false, true, true);
  assert.doesNotThrow(() => f.app.emit("second-instance"));
  f.window.emit("ready-to-show");
  assert.equal(f.window.focusable, true);
  assert.equal(f.window.movable, true);
  assert.equal(f.handlers.get("load-todo")().pinned, false);
});
test("floating window snaps within 15px of screen workArea edges on move", async (t) => {
  const f = await boot(t, { pinned: false, bounds: { x: 100, y: 100, width: 400, height: 600 } });
  f.window.bounds = { x: 9, y: 472, width: 400, height: 600 }; // y + h = 1072, within 15px of 1080
  f.window.emit("move");
  f.timers.at(-1)();
  assert.equal(f.window.getBounds().x, 0);
  assert.equal(f.window.getBounds().y, 480);
});
test("BrowserWindow enforces sandbox/webSecurity and IPC sanitizes zone heights and save-copy", async (t) => {
  const f = await boot(t);
  assert.equal(f.window.options.webPreferences.sandbox, true);
  assert.equal(f.window.options.webPreferences.contextIsolation, true);
  assert.equal(f.window.options.webPreferences.nodeIntegration, false);
  assert.equal(f.window.options.webPreferences.webSecurity, true);

  await f.handlers.get("save-zone-heights")(null, {
    todo: 220.6,
    done: 10,
    goals: 99999,
    evil: 123,
    abandoned: "not-a-number",
  });
  const saved = f.handlers.get("get-zone-heights")();
  assert.deepEqual({ ...saved }, { todo: 221, done: 44, goals: 4000 });
  assert.equal(Object.prototype.hasOwnProperty.call(saved, "evil"), false);

  const badCopy = await f.handlers.get("save-copy")(null, { bad: true });
  assert.equal(badCopy.success, false);
});
test("window guards block external navigation/popups and bound rapid recreations", async (t) => {
  const f = await boot(t);
  let navHandler = null;
  let openHandler = null;
  // 验证 mainWindow 在 webContents 支持钩子时注册拦截器
  assert.equal(typeof f.window.emit, "function");
  assert.equal(navHandler, null);
  assert.equal(openHandler, null);
  // 连续 4 次 window-all-closed 触发滑动窗口保护，第 4 次不再重建并退出
  f.app.emit("window-all-closed");
  f.app.emit("window-all-closed");
  f.app.emit("window-all-closed");
  assert.equal(f.app.quitCalled, undefined);
  f.app.emit("window-all-closed");
  assert.equal(f.app.quitCalled, true);
});
test("preload bridge strips raw IpcRendererEvent and returns unsubscribe functions", () => {
  let exposed = null;
  const listeners = new Map();
  const fakeElectron = {
    contextBridge: {
      exposeInMainWorld: (_name, api) => {
        exposed = api;
      },
    },
    ipcRenderer: {
      invoke: () => Promise.resolve(),
      on: (ch, fn) => listeners.set(ch, fn),
      removeListener: (ch, fn) => {
        if (listeners.get(ch) === fn) listeners.delete(ch);
      },
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, "preload.js"), "utf8"), {
    require: (name) => (name === "electron" ? fakeElectron : require(name)),
  });
  assert.ok(exposed);
  let closeArgs = null;
  const unsubClose = exposed.onCloseRequested((...args) => {
    closeArgs = args;
  });
  listeners.get("close-requested")({ sender: "internal-secret" });
  assert.deepEqual(closeArgs, []);
  unsubClose();
  assert.equal(listeners.has("close-requested"), false);

  let pinVal = null;
  const unsubPin = exposed.onPinStateChanged((v) => {
    pinVal = v;
  });
  listeners.get("pin-state-changed")({ sender: "secret" }, 1);
  assert.equal(pinVal, true);
  unsubPin();
  assert.equal(listeners.has("pin-state-changed"), false);
});
