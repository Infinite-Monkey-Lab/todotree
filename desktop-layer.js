// 桌面层锚定（WorkerW / Progman）：把窗口挂进资源管理器的桌面窗口树，
// 位于桌面图标之上、所有普通窗口之下。通过 koffi 直接调用 user32，免编译原生模块。
"use strict";
const koffi = require("koffi");

const user32 = koffi.load("user32.dll");
const FindWindowW = user32.func(
  "void * __stdcall FindWindowW(str16 cls, str16 win)",
);
const FindWindowExW = user32.func(
  "void * __stdcall FindWindowExW(void *parent, void *after, str16 cls, str16 win)",
);
const SendMessageTimeoutW = user32.func(
  "uintptr __stdcall SendMessageTimeoutW(void *hwnd, uint32 msg, uintptr wp, intptr lp, uint32 flags, uint32 timeout, void *result)",
);
const SetParent = user32.func(
  "void * __stdcall SetParent(void *child, void *parent)",
);
const GetParent = user32.func("void * __stdcall GetParent(void *hwnd)");
const SetWindowPos = user32.func(
  "int __stdcall SetWindowPos(void *hwnd, void *after, int32 x, int32 y, int32 cx, int32 cy, uint32 flags)",
);
const GetWindowLongW = user32.func(
  "int32 __stdcall GetWindowLongW(void *hwnd, int32 index)",
);
const SetWindowLongW = user32.func(
  "int32 __stdcall SetWindowLongW(void *hwnd, int32 index, int32 value)",
);
const IsWindow = user32.func("int __stdcall IsWindow(void *hwnd)");
const RECT = koffi.struct("RECT", {
  left: "long",
  top: "long",
  right: "long",
  bottom: "long",
});
const GetWindowRect = user32.func(
  "int __stdcall GetWindowRect(void *hwnd, _Out_ RECT *rect)",
);

const GWL_STYLE = -16;
const WS_CHILD = 0x40000000;
const WS_POPUP = 0x80000000;
const HWND_TOP = 0;
const HWND_NOTOPMOST = -2;
const SWP_NOSIZE = 0x0001;
const SWP_NOMOVE = 0x0002;
const SWP_NOACTIVATE = 0x0010;
const SMTO_ABORTIFHUNG = 0x0008;
const WM_SPAWN_WORKERW = 0x052c;
const RETRY_COOLDOWN_MS = 60000;

// 当前锚定状态：{ hwnd, parent, defview, screen }
let attached = null;
let lastAttachError = 0;

/** 从 Electron BrowserWindow 提取原生 Win32 HWND 数值。 */
function hwndOf(win) {
  const handle = win.getNativeWindowHandle();
  if (!handle || (handle.length !== 8 && handle.length !== 4)) {
    throw new Error("无效的原生窗口句柄");
  }
  return handle.length === 8
    ? Number(handle.readBigUInt64LE(0))
    : handle.readUInt32LE(0);
}

/** 查询窗口屏幕矩形；GetWindowRect 失败时返回 ok=false 避免使用脏坐标。 */
function containerRect(handle) {
  const rc = { left: 0, top: 0, right: 0, bottom: 0 };
  const ok = !!GetWindowRect(handle, rc);
  return { ok, ...rc };
}

/**
 * 寻找承载桌面图标的容器：多数 Win10/11 会派生含 SHELLDLL_DefView 的 WorkerW，
 * 否则图标层直接在 Progman 下，直接使用 Progman 本身。
 */
function findDesktopContainer() {
  const progman = FindWindowW("Progman", null);
  if (!progman) return null;
  let defview = FindWindowExW(progman, null, "SHELLDLL_DefView", null);
  if (!defview) {
    try {
      SendMessageTimeoutW(
        progman,
        WM_SPAWN_WORKERW,
        0,
        0,
        SMTO_ABORTIFHUNG,
        1000,
        null,
      );
    } catch (_) {
      /* 若 explorer 繁忙则直接继续枚举既有 WorkerW */
    }
    defview = FindWindowExW(progman, null, "SHELLDLL_DefView", null);
  }
  let container = progman;
  let w = null;
  for (let guard = 0; guard < 1024; guard++) {
    w = FindWindowExW(null, w, "WorkerW", null);
    if (!w) break;
    const dv = FindWindowExW(w, null, "SHELLDLL_DefView", null);
    if (dv) {
      container = w;
      defview = dv;
      break;
    }
  }
  if (!defview) return null;
  return { container, defview };
}

/** 在 WS_CHILD 与 WS_POPUP 窗口样式之间切换，避免桌面层子窗口失焦闪烁或无法脱离。 */
function setChildStyle(hwnd, child) {
  const style = GetWindowLongW(hwnd, GWL_STYLE) >>> 0;
  const next = child
    ? (style | WS_CHILD) & ~WS_POPUP
    : (style | WS_POPUP) & ~WS_CHILD;
  SetWindowLongW(hwnd, GWL_STYLE, next | 0);
}

/** 将已挂接状态的窗口统一还原到桌面屏幕坐标。 */
function detachState(win, state) {
  if (!state) return false;
  if (!win || win.isDestroyed() || !IsWindow(state.hwnd)) return false;
  const parentAlive = IsWindow(state.parent);
  const rc = parentAlive
    ? containerRect(state.parent)
    : { ok: false, left: 0, top: 0, right: 0, bottom: 0 };
  const bounds = win.getBounds();
  const screenX = parentAlive && rc.ok ? bounds.x + rc.left : state.screen.x;
  const screenY = parentAlive && rc.ok ? bounds.y + rc.top : state.screen.y;
  setChildStyle(state.hwnd, false);
  SetParent(state.hwnd, null);
  SetWindowPos(
    state.hwnd,
    HWND_NOTOPMOST,
    screenX,
    screenY,
    bounds.width,
    bounds.height,
    SWP_NOACTIVATE,
  );
  if (!win.isDestroyed()) {
    win.setBounds({
      x: screenX,
      y: screenY,
      width: bounds.width,
      height: bounds.height,
    });
  }
  return true;
}

/** 挂入桌面层。抛错表示环境不支持（调用方应回退为普通浮动窗口）。 */
function attach(win) {
  if (!win || win.isDestroyed()) return false;
  const hwnd = hwndOf(win);
  if (
    attached &&
    IsWindow(attached.hwnd) &&
    IsWindow(attached.parent) &&
    attached.hwnd === hwnd &&
    Number(GetParent(hwnd)) === Number(attached.parent)
  ) {
    return true;
  }
  attached = null;
  const target = findDesktopContainer();
  if (!target) throw new Error("找不到桌面容器 (Progman/WorkerW)");
  const screen = win.getBounds();
  const rc = containerRect(target.container);
  if (!rc.ok) throw new Error("无法获取桌面容器边界");
  setChildStyle(hwnd, true);
  SetParent(hwnd, target.container);
  if (Number(GetParent(hwnd)) !== Number(target.container)) {
    setChildStyle(hwnd, false);
    SetParent(hwnd, null);
    win.setBounds(screen);
    throw new Error("无法挂入桌面容器");
  }
  SetWindowPos(
    hwnd,
    HWND_TOP,
    screen.x - rc.left,
    screen.y - rc.top,
    screen.width,
    screen.height,
    SWP_NOACTIVATE,
  );
  // 把图标层压到自己下方：既贴住桌面，又不被图标挡住、还能点击交互
  SetWindowPos(
    target.defview,
    hwnd,
    0,
    0,
    0,
    0,
    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
  );
  attached = {
    hwnd,
    parent: target.container,
    defview: target.defview,
    screen,
  };
  lastAttachError = 0;
  console.log(
    `[desktop-layer] attached, parent=0x${Number(target.container).toString(16)}`,
  );
  return true;
}

/** 从桌面层摘回普通窗口（按容器偏移换算回屏幕坐标）。 */
function detach(win) {
  if (!attached) return false;
  const state = attached;
  attached = null;
  const restored = detachState(win, state);
  if (restored) console.log("[desktop-layer] detached");
  return restored;
}

/** 看门狗：检测 explorer 重启导致的容器丢失、窗口销毁或外部强行脱离，并协同上层恢复。 */
function ensureAttached(win) {
  if (!win || win.isDestroyed()) {
    attached = null;
    return "window-destroyed";
  }
  if (!attached) {
    // 上次 attach 失败后每 60 秒静默重试一次（例如开机 explorer 尚未就绪）
    if (Date.now() - lastAttachError > RETRY_COOLDOWN_MS) {
      try {
        if (attach(win)) {
          lastAttachError = 0;
          return "reattached";
        }
      } catch (_) {
        lastAttachError = Date.now();
      }
    }
    return "idle";
  }
  const hwndAlive = IsWindow(attached.hwnd);
  const parentAlive = IsWindow(attached.parent);
  if (hwndAlive && !parentAlive) {
    // 容器没了但窗口还在：先摘回屏幕，由调用方恢复可操作的浮动窗口
    const state = attached;
    attached = null;
    detachState(win, state);
    lastAttachError = 0;
    return "container-lost";
  }
  if (!hwndAlive) {
    // 窗口被连带销毁：主进程会收到 closed 事件并自动重建
    attached = null;
    return "window-destroyed";
  }
  // 防御外部窗口管理工具强行篡改父句柄
  if (Number(GetParent(attached.hwnd)) !== Number(attached.parent)) {
    const state = attached;
    attached = null;
    detachState(win, state);
    return "container-lost";
  }
  return "ok";
}

function isAttached() {
  return !!attached;
}

module.exports = { attach, detach, ensureAttached, isAttached };
