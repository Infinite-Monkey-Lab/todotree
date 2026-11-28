"use strict";
const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  Menu,
  screen,
  shell,
} = require("electron");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const demoMode = process.argv.includes("--demo");
// 保持原有 userData 路径，确保产品名改为 Todo 后平滑继承旧版配置与备份
const legacyProfile = path.join(app.getPath("appData"), "todotree");
fs.mkdirSync(legacyProfile, { recursive: true });
app.setPath("userData", legacyProfile);
if (demoMode) {
  const demoData = path.join(app.getPath("temp"), "TodoTree-demo");
  fs.mkdirSync(demoData, { recursive: true });
  app.setPath("userData", demoData);
}

// 状态变量必须先于单实例锁声明：second-instance 事件可能在
// requestSingleInstanceLock 同步执行期间投递（并发启动竞态），
// 若声明在锁检查之后会触发 TDZ（Cannot access before initialization）
let currentFilePath = path.join(app.getPath("desktop"), "TODOTREE.md");
if (demoMode) {
  currentFilePath = path.join(app.getPath("userData"), "演示任务.md");
}
let configPath = path.join(app.getPath("userData"), "config.json");
let mainWindow = null;
let isPinned = !demoMode;
let expectQuit = false;
let transientEdit = false;
let saveBoundsTimer = null;
let watchdogTimer = null;
const recreateTimestamps = [];
let windowBounds = { x: undefined, y: undefined, width: 520, height: 740 };

const VALID_ZONES = new Set(["goals", "todo", "done", "abandoned"]);
const MIN_ZONE_HEIGHT = 44;
const MAX_ZONE_HEIGHT = 4000;
const RECREATE_WINDOW_MS = 60000;
const MAX_RECREATE_IN_WINDOW = 3;

/** 校验并清洗分区高度配置，仅保留合法分区键与合理像素值，防止原型污染或坏配置。 */
function sanitizeZoneHeights(heights) {
  const clean = {};
  if (!heights || typeof heights !== "object" || Array.isArray(heights)) {
    return clean;
  }
  for (const zone of VALID_ZONES) {
    if (!Object.prototype.hasOwnProperty.call(heights, zone)) continue;
    const raw = heights[zone];
    const num = typeof raw === "number" ? raw : Number.parseFloat(raw);
    if (Number.isFinite(num)) {
      clean[zone] = Math.max(
        MIN_ZONE_HEIGHT,
        Math.min(MAX_ZONE_HEIGHT, Math.round(num)),
      );
    }
  }
  return clean;
}

/** 校验窗口仍然存活且未销毁。 */
function hasLiveWindow() {
  return Boolean(mainWindow && !mainWindow.isDestroyed());
}

// 单实例锁：重复启动时直接退出，避免两个窗口叠在桌面层
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let desktopLayer = {
    attach: () => {
      throw new Error("desktop-layer unavailable");
    },
    detach: () => {},
    ensureAttached: () => "unattached",
  };
  try {
    desktopLayer = require("./desktop-layer");
  } catch (e) {
    console.error("[desktop-layer] load failed:", e.message);
  }
  const fileStore = require("./lib/file-store");
  const seed = demoMode
    ? fs.readFileSync(path.join(__dirname, "examples", "demo.md"), "utf8")
    : "# Todo\n\n## 目标\n\n## 待完成\n\n## 已完成\n\n## 放弃\n";

  app.on("second-instance", () => {
    if (hasLiveWindow()) {
      isPinned = false;
      transientEdit = false;
      applyPinState();
      if (typeof mainWindow.isMinimized === "function" && mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.show();
      mainWindow.focus();
    }
  });

  function readRawConfig() {
    try {
      if (!fs.existsSync(configPath)) return {};
      const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch (_) {
      /* 配置文件损坏时回落至安全默认值，不阻断启动 */
    }
    return {};
  }

  function loadConfig() {
    const config = readRawConfig();
    if (
      typeof config.filePath === "string" &&
      path.isAbsolute(config.filePath)
    ) {
      currentFilePath = config.filePath;
    }
    if (config.bounds && typeof config.bounds === "object") {
      for (const key of ["x", "y"]) {
        if (Number.isFinite(config.bounds[key])) {
          windowBounds[key] = config.bounds[key];
        }
      }
      for (const key of ["width", "height"]) {
        if (Number.isFinite(config.bounds[key]) && config.bounds[key] > 0) {
          windowBounds[key] = config.bounds[key];
        }
      }
    }
    if (Object.prototype.hasOwnProperty.call(config, "pinned")) {
      isPinned = demoMode ? false : config.pinned !== false;
    }
  }

  function saveConfig(patch = {}) {
    let temp;
    try {
      const existing = readRawConfig();
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      temp = `${configPath}.${crypto.randomUUID()}.tmp`;
      const payload = JSON.stringify(
        {
          ...existing,
          filePath: currentFilePath,
          bounds: windowBounds,
          pinned: isPinned,
          ...patch,
        },
        null,
        2,
      );
      fs.writeFileSync(temp, payload, { encoding: "utf8", mode: 0o600 });
      fs.renameSync(temp, configPath);
    } catch (e) {
      console.error("[config] save failed:", e.message);
    } finally {
      try {
        if (temp && fs.existsSync(temp)) fs.unlinkSync(temp);
      } catch (_) {
        /* 忽略临时文件清理异常 */
      }
    }
  }

  loadConfig();

  function sendToRenderer(channel, ...args) {
    if (!hasLiveWindow()) return;
    const wc = mainWindow.webContents;
    if (!wc || (typeof wc.isDestroyed === "function" && wc.isDestroyed())) {
      return;
    }
    wc.send(channel, ...args);
  }

  function applyPinState(sendEvent = true) {
    if (!hasLiveWindow()) return;
    if (isPinned) {
      mainWindow.setAlwaysOnTop(false);
      mainWindow.setSkipTaskbar(true);
      // 锁定模式下仍允许拉伸窗口边缘（如横向拉宽），只禁止拖动位置
      mainWindow.setResizable(true);
      mainWindow.setMovable(false);
      try {
        desktopLayer.attach(mainWindow);
        mainWindow.setFocusable(false);
      } catch (e) {
        // 环境不支持桌面层时回退为普通可访问浮动窗口
        console.error("[desktop-layer] attach failed:", e.message);
        isPinned = false;
        mainWindow.setFocusable(true);
        mainWindow.setSkipTaskbar(false);
        mainWindow.setMovable(true);
      }
    } else {
      mainWindow.setAlwaysOnTop(false);
      try {
        desktopLayer.detach(mainWindow);
      } catch (e) {
        console.error("[desktop-layer] detach failed:", e.message);
      }
      mainWindow.setFocusable(true);
      mainWindow.setSkipTaskbar(false);
      mainWindow.setResizable(true);
      mainWindow.setMovable(true);
    }
    if (sendEvent) sendToRenderer("pin-state-changed", isPinned);
  }

  function createWindow() {
    {
      const hasPosition =
        Number.isFinite(windowBounds.x) && Number.isFinite(windowBounds.y);
      const area = hasPosition
        ? screen.getDisplayMatching(windowBounds).workArea
        : screen.getPrimaryDisplay().workArea;
      windowBounds.width = Math.min(
        Math.max(320, windowBounds.width),
        area.width,
      );
      windowBounds.height = Math.min(
        Math.max(400, windowBounds.height),
        area.height,
      );
      if (hasPosition) {
        windowBounds.x = Math.max(
          area.x,
          Math.min(windowBounds.x, area.x + area.width - windowBounds.width),
        );
        windowBounds.y = Math.max(
          area.y,
          Math.min(windowBounds.y, area.y + area.height - windowBounds.height),
        );
      }
    }
    mainWindow = new BrowserWindow({
      x: windowBounds.x,
      y: windowBounds.y,
      width: windowBounds.width,
      height: windowBounds.height,
      minWidth: 320,
      minHeight: 400,
      resizable: true,
      frame: false,
      transparent: true,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: false,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
      },
    });
    Menu.setApplicationMenu(null);
    const indexPath = path.join(__dirname, "renderer", "index.html");
    mainWindow.loadFile(indexPath);
    mainWindow.setMenu(null);

    // 纵深安全防御：阻止拖放外部文件/链接触发导航离开主界面或弹出新窗口
    if (typeof mainWindow.webContents?.on === "function") {
      mainWindow.webContents.on("will-navigate", (event, targetUrl) => {
        const expectedPrefix =
          "file:///" + indexPath.replace(/\\/g, "/").replace(/^\/+/, "");
        if (
          typeof targetUrl !== "string" ||
          targetUrl.toLowerCase() !== expectedPrefix.toLowerCase()
        ) {
          event.preventDefault();
        }
      });
    }
    if (typeof mainWindow.webContents?.setWindowOpenHandler === "function") {
      mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    }

    mainWindow.on("blur", () => {
      // 临时输入结束（点击了其他窗口）：自动回到桌面层
      if (isPinned && transientEdit) {
        transientEdit = false;
        applyPinState();
      }
    });
    mainWindow.on("ready-to-show", () => {
      if (!hasLiveWindow()) return;
      mainWindow.show();
      applyPinState();
    });
    mainWindow.on("close", (event) => {
      if (!expectQuit) {
        event.preventDefault();
        sendToRenderer("close-requested");
      }
    });
    mainWindow.on("closed", () => {
      if (saveBoundsTimer) {
        clearTimeout(saveBoundsTimer);
        saveBoundsTimer = null;
      }
      mainWindow = null;
    });

    let snapping = false;
    const onBoundsChange = () => {
      if (snapping) return;
      if (saveBoundsTimer) clearTimeout(saveBoundsTimer);
      saveBoundsTimer = setTimeout(() => {
        saveBoundsTimer = null;
        if (!hasLiveWindow()) return;
        let b = mainWindow.getBounds();
        // 浮动解锁模式下拖近屏幕工作区边缘（15px 内）自动磁吸对齐
        if (!isPinned && typeof mainWindow.setBounds === "function") {
          const area = screen.getDisplayMatching(b).workArea;
          const SNAP = 15;
          let nx = b.x;
          let ny = b.y;
          if (Math.abs(b.x - area.x) <= SNAP) nx = area.x;
          else if (Math.abs(b.x + b.width - (area.x + area.width)) <= SNAP) {
            nx = area.x + area.width - b.width;
          }
          if (Math.abs(b.y - area.y) <= SNAP) ny = area.y;
          else if (Math.abs(b.y + b.height - (area.y + area.height)) <= SNAP) {
            ny = area.y + area.height - b.height;
          }
          if (nx !== b.x || ny !== b.y) {
            snapping = true;
            try {
              b = { x: nx, y: ny, width: b.width, height: b.height };
              mainWindow.setBounds(b);
            } finally {
              snapping = false;
            }
          }
        }
        windowBounds = { x: b.x, y: b.y, width: b.width, height: b.height };
        saveConfig();
      }, 300);
    };
    mainWindow.on("resize", onBoundsChange);
    mainWindow.on("move", onBoundsChange);
  }

  ipcMain.handle("load-todo", () => {
    return { ...fileStore.read(currentFilePath, seed), pinned: isPinned };
  });

  ipcMain.handle("save-todo", (_event, request) =>
    fileStore.save(
      currentFilePath,
      request,
      path.join(app.getPath("userData"), "backups"),
    ),
  );

  ipcMain.handle("save-copy", async (_event, content) => {
    if (
      typeof content !== "string" ||
      Buffer.byteLength(content, "utf8") > fileStore.MAX_FILE_BYTES
    ) {
      return { success: false, error: "无效的任务副本内容" };
    }
    const result = await dialog.showSaveDialog(
      hasLiveWindow() ? mainWindow : undefined,
      {
        title: "保留当前任务副本",
        defaultPath: currentFilePath.replace(/\.(md|txt)$/i, "") + "-副本.md",
        filters: [{ name: "Markdown", extensions: ["md"] }],
      },
    );
    if (result.canceled || !result.filePath) return null;
    if (
      path.resolve(result.filePath).toLowerCase() ===
      path.resolve(currentFilePath).toLowerCase()
    ) {
      return { success: false, error: "请选择其他文件名，以保留外部修改" };
    }
    const disk = fileStore.read(result.filePath);
    if (!disk.success) return disk;
    return {
      ...fileStore.save(result.filePath, {
        content,
        filePath: result.filePath,
        revision: disk.revision,
      }),
      filePath: result.filePath,
    };
  });

  ipcMain.handle("open-backups", () => {
    try {
      const dir = fileStore.backupFolder(
        currentFilePath,
        path.join(app.getPath("userData"), "backups"),
      );
      fs.mkdirSync(dir, { recursive: true });
      return shell.openPath(dir);
    } catch (e) {
      return e.message || "无法打开备份目录";
    }
  });

  ipcMain.handle("change-file", async () => {
    const result = await dialog.showOpenDialog(
      hasLiveWindow() ? mainWindow : undefined,
      {
        title: "选择 TODOTREE 文件",
        filters: [
          { name: "Markdown", extensions: ["md", "txt"] },
          { name: "All Files", extensions: ["*"] },
        ],
        properties: ["openFile"],
      },
    );
    if (!result.canceled && result.filePaths.length > 0) {
      const loaded = fileStore.read(result.filePaths[0]);
      if (!loaded.success) return loaded;
      currentFilePath = result.filePaths[0];
      saveConfig();
      return loaded;
    }
    return null;
  });

  ipcMain.handle("get-file-path", () => currentFilePath);
  ipcMain.handle("toggle-pin", () => {
    isPinned = !isPinned;
    transientEdit = false;
    applyPinState();
    saveConfig();
    return isPinned;
  });

  // 锁定模式下点击输入框：临时摘回普通窗口拿键盘焦点，失焦后自动回到桌面层
  ipcMain.handle("begin-transient-edit", () => {
    if (!isPinned || !hasLiveWindow()) return false;
    try {
      desktopLayer.detach(mainWindow);
      mainWindow.setFocusable(true);
      transientEdit = true;
      mainWindow.focus();
      return true;
    } catch (e) {
      console.error("[desktop-layer] transient edit failed:", e.message);
      return false;
    }
  });

  ipcMain.handle("close-app", () => {
    expectQuit = true;
    app.quit();
  });

  ipcMain.handle("get-zone-heights", () => {
    const config = readRawConfig();
    return sanitizeZoneHeights(config.zoneHeights);
  });

  ipcMain.handle("save-zone-heights", async (_event, heights) => {
    saveConfig({ zoneHeights: sanitizeZoneHeights(heights) });
  });

  ipcMain.handle("get-auto-start", () => {
    return app.getLoginItemSettings().openAtLogin;
  });

  ipcMain.handle("toggle-auto-start", () => {
    const current = app.getLoginItemSettings().openAtLogin;
    const settings = { openAtLogin: !current, name: "TodoTree" };
    // 开发模式跑的是 electron.exe，必须带上项目路径参数，否则开机弹出 Electron 默认页
    if (!app.isPackaged) settings.args = [__dirname];
    app.setLoginItemSettings(settings);
    return !current;
  });

  app.on("before-quit", () => {
    expectQuit = true;
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
    if (saveBoundsTimer) {
      clearTimeout(saveBoundsTimer);
      saveBoundsTimer = null;
    }
  });

  app.whenReady().then(() => {
    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on("window-all-closed", () => {
    // 挂在桌面树里的窗口会被 explorer 重启连带销毁：采用 60 秒滑动窗口防死循环并支持长期运行自愈
    const now = Date.now();
    while (
      recreateTimestamps.length &&
      now - recreateTimestamps[0] > RECREATE_WINDOW_MS
    ) {
      recreateTimestamps.shift();
    }
    if (
      process.platform !== "darwin" &&
      !expectQuit &&
      recreateTimestamps.length < MAX_RECREATE_IN_WINDOW
    ) {
      recreateTimestamps.push(now);
      setTimeout(() => {
        if (expectQuit) return;
        try {
          createWindow();
        } catch (e) {
          console.error("recreate failed:", e.message);
        }
      }, 1000);
      return;
    }
    app.quit();
  });

  // 桌面层看门狗：explorer 重启或桌面容器意外丢失后自动恢复
  watchdogTimer = setInterval(() => {
    if (!hasLiveWindow() || !isPinned || transientEdit) return;
    try {
      const result = desktopLayer.ensureAttached(mainWindow);
      if (result === "container-lost") {
        isPinned = false;
        applyPinState();
      } else if (result === "reattached") {
        mainWindow.setFocusable(false);
        sendToRenderer("pin-state-changed", true);
      }
    } catch (_) {
      /* 单次看门狗异常静默跳过，下个周期继续巡检 */
    }
  }, 5000);
}
