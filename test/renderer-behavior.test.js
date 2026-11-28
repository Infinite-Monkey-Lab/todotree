"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");

function createRendererHarness(apiOverrides = {}) {
  const elements = new Map();
  const makeEl = (id = "") => ({
    id,
    dataset: {},
    hidden: false,
    disabled: false,
    open: false,
    textContent: "",
    value: "",
    title: "",
    scrollTop: 0,
    clientHeight: 0,
    options: [],
    style: { setProperty: () => {} },
    classList: { toggle: () => {}, add: () => {}, remove: () => {} },
    setAttribute: () => {},
    replaceChildren: () => {},
    append: () => {},
    add: () => {},
    focus: () => {},
    querySelectorAll: () => [],
    querySelector: () => null,
    addEventListener: () => {},
    contains: () => false,
  });
  const document = {
    getElementById: (id) => {
      if (!elements.has(id)) elements.set(id, makeEl(id));
      return elements.get(id);
    },
    createElement: (tag) => makeEl(tag),
    createTextNode: (t) => ({ textContent: t }),
    addEventListener: () => {},
    querySelectorAll: () => [],
    documentElement: { dataset: {}, style: { setProperty: () => {} } },
    body: { classList: { toggle: () => {} } },
  };
  const intervals = [];
  let saveCalls = 0;
  const todoAPI = {
    save: async (req) => {
      saveCalls++;
      return { success: true, revision: "rev-" + saveCalls, content: req.content };
    },
    openBackups: async () => "",
    onPinStateChanged: () => () => {},
    onCloseRequested: () => () => {},
    ...apiOverrides,
  };
  const context = vm.createContext({
    window: {
      TaskModel: require("../renderer/task-model"),
      todoAPI,
      addEventListener: () => {},
    },
    document,
    localStorage: { getItem: () => null, setItem: () => {} },
    Option: function Option(text, value) {
      return { text, value };
    },
    requestAnimationFrame: (fn) => fn(),
    setInterval: (fn, ms) => {
      intervals.push({ fn, ms });
      return intervals.length;
    },
    Intl,
    Date,
    console,
  });
  vm.runInContext(
    fs.readFileSync(path.join(root, "renderer", "app.js"), "utf8"),
    context,
  );
  return {
    run: (code) => vm.runInContext(code, context),
    elements,
    intervals,
    getSaveCalls: () => saveCalls,
  };
}

test("hasDueSettle skips idle cloning and triggers only when buffer expires", () => {
  const h = createRendererHarness();
  const now = 200000;
  assert.equal(
    h.run(
      `hasDueSettle([{ id: '1', zone: 'todo', status: 'done', statusChangedAt: ${now - 10000} }], ${now})`,
    ),
    false,
  );
  assert.equal(
    h.run(
      `hasDueSettle([{ id: '1', zone: 'goals', status: 'done', statusChangedAt: ${now - 90000} }], ${now})`,
    ),
    false,
  );
  assert.equal(
    h.run(
      `hasDueSettle([{ id: '1', zone: 'todo', status: 'done', statusChangedAt: ${now - 60000} }], ${now})`,
    ),
    true,
  );
});

test("undo and redo preserve state, clear redo on new edits, and respect switching guard", async () => {
  const h = createRendererHarness();
  h.run(
    "ready=true; revision='r0'; filePath='tasks.md'; items=[{id:'a',text:'v1',zone:'todo',status:'pending',order:0,parentId:null,collapsed:false}];",
  );
  h.run("mutate(() => { items[0].text = 'v2'; });");
  assert.equal(h.run("items[0].text"), "v2");
  h.run("undo();");
  assert.equal(h.run("items[0].text"), "v1");
  assert.equal(h.run("redoStack.length"), 1);
  h.run("redo();");
  assert.equal(h.run("items[0].text"), "v2");
  assert.equal(h.run("redoStack.length"), 0);
  // 切换文件期间 undo/redo 必须被阻断
  h.run("switching=true; undo();");
  assert.equal(h.run("items[0].text"), "v2");
  // 新操作必须清空 redoStack
  h.run("switching=false; undo(); mutate(() => { items[0].text = 'v3'; });");
  assert.equal(h.run("redoStack.length"), 0);
  assert.equal(h.run("items[0].text"), "v3");
});

test("reorderZone ignores unknown dragged zone IDs without corrupting zoneOrder", () => {
  const h = createRendererHarness();
  const before = h.run("zoneOrder.slice()");
  assert.equal(h.run("reorderZone('malicious-zone', 'todo')"), false);
  assert.deepEqual(h.run("zoneOrder.slice()"), before);
  assert.equal(h.run("reorderZone('done', 'goals')"), true);
  assert.equal(h.run("zoneOrder[0]"), "done");
  assert.equal(h.run("zoneOrder.length"), 4);
});

test("setAllItemsCollapsed is a no-op when already collapsed and does not trigger save", () => {
  const h = createRendererHarness();
  h.run(
    "ready=true; revision='r0'; filePath='tasks.md'; items=[{id:'a',text:'t',zone:'todo',status:'pending',order:0,parentId:null,collapsed:true}];",
  );
  h.run("setAllItemsCollapsed(true);");
  assert.equal(h.run("undoStack.length"), 0);
  assert.equal(h.getSaveCalls(), 0);
  h.run("setAllItemsCollapsed(false);");
  assert.equal(h.run("undoStack.length"), 1);
  assert.equal(h.run("items[0].collapsed"), false);
});

test("openBackupFolder surfaces shell.openPath error strings via notice banner", async () => {
  const h = createRendererHarness({
    openBackups: async () => "Access denied",
  });
  await h.run("openBackupFolder()");
  assert.equal(h.elements.get("notice").hidden, false);
  assert.match(h.elements.get("notice-text").textContent, /Access denied/);
});

test("midnight rollover detection refreshes today banner automatically", () => {
  const h = createRendererHarness();
  h.run("ready=true; renderedDay='1999-12-31'; items=[];");
  const settleTimer = h.intervals.find((i) => i.ms === 1000);
  assert.ok(settleTimer);
  settleTimer.fn();
  assert.equal(h.run("renderedDay"), require("../renderer/task-model").localDate());
  assert.ok(h.elements.get("today").textContent.length > 0);
});

test("repository hygiene, CSP, preview API parity, start.bat CRLF, and JS syntax checks", () => {
  // 1. 不得包含误提交的 release/ 构建二进制产物
  assert.equal(
    fs.existsSync(path.join(root, "release")),
    false,
    "release/ 构建目录不应被追踪入库",
  );
  // 2. index.html CSP 完整且禁止 unsafe-eval 与外部连接
  const html = fs.readFileSync(path.join(root, "renderer", "index.html"), "utf8");
  assert.match(html, /default-src 'self'/);
  assert.match(html, /script-src 'self'/);
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /object-src 'none'/);
  // 3. start.bat 无 UTF-8 BOM、严格 CRLF 且包含缺失 Electron 指引
  const batBytes = fs.readFileSync(path.join(root, "start.bat"));
  assert.ok(
    !(batBytes[0] === 0xef && batBytes[1] === 0xbb && batBytes[2] === 0xbf),
    "start.bat 不应含 UTF-8 BOM",
  );
  const batText = batBytes.toString("utf8");
  assert.equal(/(?<!\r)\n/.test(batText), false, "start.bat 必须使用 CRLF 换行");
  assert.match(batText, /npm ci/);
  // 4. preview.js 覆盖 preload.js 全部暴露方法
  const preloadSrc = fs.readFileSync(path.join(root, "preload.js"), "utf8");
  const previewSrc = fs.readFileSync(
    path.join(root, "renderer", "preview.js"),
    "utf8",
  );
  for (const method of [
    "load",
    "save",
    "saveCopy",
    "openBackups",
    "changeFile",
    "getFilePath",
    "togglePin",
    "beginTransientEdit",
    "closeApp",
    "getAutoStart",
    "toggleAutoStart",
    "getZoneHeights",
    "saveZoneHeights",
    "onPinStateChanged",
    "onCloseRequested",
  ]) {
    assert.ok(preloadSrc.includes(method + ":"), `preload.js 缺少 ${method}`);
    assert.ok(previewSrc.includes(method + ":"), `preview.js 缺少 ${method}`);
  }
  // 5. 全仓库全部核心 JS 语法校验
  for (const rel of [
    "main.js",
    "preload.js",
    "desktop-layer.js",
    "lib/file-store.js",
    "renderer/task-model.js",
    "renderer/app.js",
    "renderer/preview.js",
  ]) {
    execFileSync(process.execPath, ["--check", path.join(root, rel)]);
  }
});
