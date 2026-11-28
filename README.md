<div align="center">

<img src="icon.png" width="80" alt="TodoTree 图标" />

# TodoTree

**大事化小，琐事化了。**

把目标拆成任务树，放在每天看得见的 Windows 桌面上。

[![Release](https://img.shields.io/github/v/release/Infinite-Monkey-Lab/todotree?style=flat-square&color=d4af37)](https://github.com/Infinite-Monkey-Lab/todotree/releases)
[![Tests](https://img.shields.io/github/actions/workflow/status/Infinite-Monkey-Lab/todotree/check.yml?branch=master&style=flat-square&label=Tests)](https://github.com/Infinite-Monkey-Lab/todotree/actions)
[![Windows](https://img.shields.io/badge/Windows-10%20%2F%2011-0078D4?style=flat-square)](https://github.com/Infinite-Monkey-Lab/todotree/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-24292F?style=flat-square)](LICENSE)

本地 Markdown · 四分区任务树 · 三套主题 · 无需账号

[下载安装](https://github.com/Infinite-Monkey-Lab/todotree/releases) · [快速开始](#快速开始) · [日常操作](#日常操作) · [架构设计](#架构设计) · [数据与备份](#数据与备份) · [开发指南](#开发指南)

</div>

## 先看看它的样子

| 暗金 | 纸白 | 松绿 |
| :---: | :---: | :---: |
| ![暗金主题](docs/theme-gold.jpg) | ![纸白主题](docs/theme-paper.jpg) | ![松绿主题](docs/theme-forest.jpg) |
| 深色背景与金色点缀 | 浅色背景，便于阅读 | 低饱和绿色 |

截图使用演示数据与紧凑视图。安装后的应用名称为 **Todo**；本仓库与项目名称为 **TodoTree**。

## 快速开始

1. 从 [Releases](https://github.com/Infinite-Monkey-Lab/todotree/releases) 下载 `Todo-Setup-<版本号>.exe`，安装并启动。
2. 在顶部输入第一条任务，按 <kbd>Enter</kbd> 保存。需要拆解时，右键任务添加子任务。
3. 点击顶部定位按钮，选择桌面固定或普通浮动模式（浮动模式贴近屏幕边缘 15px 自动磁吸）；在设置中调整主题、4 档字号和背景不透明度。

默认任务文件是系统桌面上的 `TODOTREE.md`，首次添加或修改任务时才创建。你也可以在顶栏或设置中选择已有的 `.md` 或 `.txt` 文件。

> **数据由你保管。** 应用无需注册，也不上传任务。若将文件放进 OneDrive、坚果云或其他同步目录，文件同步由对应软件处理，保存阶段内置断电安全 `fsync` 与瞬时锁退避重试。

## 它能做什么

| 日常需要 | TodoTree 的做法 |
| :--- | :--- |
| 让任务留在视线里 | 固定在 Windows 桌面层（WorkerW/Progman），位于普通窗口之下；也可解锁为边缘磁吸浮动窗口 |
| 把目标拆成下一步 | 目标、待完成、已完成、放弃四个分区，支持无限层子任务与父任务中文编号 |
| 追踪任务去向 | 子任务跨分区流转后保留父任务关联与 `↳` 来源上下文提示 |
| 找到当前重点 | 名称搜索、紧急筛选、到期筛选、跨午夜自动更新的截止日期与逾期提示 |
| 调整桌面布局 | 暗金、纸白、松绿主题；4 档字号、不透明度、相邻分区全宽联动分隔线和紧凑视图 |
| 用自己的编辑器维护 | Markdown 文件可直接编辑，应用每 15 秒检查外部摘要变化并提示冲突、支持另存副本 |
| 找回之前的内容 | 最多 20 步撤回与重做，每个文件滚动保留最近 20 份历史备份 |

桌面固定模式通过 Win32 桌面容器实现。挂接失败、桌面容器丢失或 `explorer.exe` 重启时，应用会自动回退为可操作的浮动窗口并在冷却后尝试自愈。

## 日常操作

### 任务与分区

| 操作 | 方法 |
| :--- | :--- |
| 新建任务 | 顶部输入后按 <kbd>Enter</kbd>，或点击分区右上角 `+` |
| 添加子任务 | 右键任务，或打开行末 `⋯` 菜单 |
| 修改名称与截止日期 | 双击任务文本 |
| 切换状态 | 点击左侧圆点：待办 → 完成 → 紧急 → 放弃；目标分区左键受保护，右键菜单可显式切换 |
| 调整任务顺序与归属 | 拖动任务行排序；拖到其他分区标题可迁移整棵子树并升为顶级根任务 |
| 调整分区布局 | 拖动分区手柄 `⠿` 排序；拖动相邻分区间的分隔线联动调高（双击均分）；点击标题折叠 |
| 一键删除与清空分区 | 点击行尾 `×` 或分区「清除」立即执行，误操作随时按 <kbd>Ctrl</kbd>+<kbd>Z</kbd> 撤回或 <kbd>Ctrl</kbd>+<kbd>Y</kbd> 重做 |
| 切换桌面固定与浮动 | 点击顶部 `📌` / `📍` 定位图标 |

状态变更后有 **60 秒缓冲**，随后自动归档流转到对应分区（目标分区内任务受保护不自动移出；其余分区手动设为「目标」的任务会在缓冲期后自动归位至目标分区）。修改父任务状态会同步级联子任务。

完整视图显示完成度圆环与待办、紧急、完成数量；紧凑视图收起为纤细进度条。统计不包含目标和放弃项，也不受搜索筛选影响。

### 快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| <kbd>Ctrl</kbd> + <kbd>N</kbd> | 聚焦新建任务输入框 |
| <kbd>Ctrl</kbd> + <kbd>F</kbd> | 打开或聚焦搜索 |
| <kbd>Ctrl</kbd> + <kbd>O</kbd> | 打开或切换 Markdown 任务文件 |
| <kbd>Ctrl</kbd> + <kbd>R</kbd> / <kbd>F5</kbd> | 手动同步外部文件修改 |
| <kbd>Ctrl</kbd> + <kbd>Z</kbd> | 撤回任务操作（最多 20 步；输入框内保留文本撤回） |
| <kbd>Ctrl</kbd> + <kbd>Y</kbd> / <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Z</kbd> | 重做已撤回的任务操作 |
| <kbd>Enter</kbd> | 确认新建或编辑 |
| <kbd>Esc</kbd> | 关闭当前右键菜单、设置面板或对话框 |

## 架构设计

```mermaid
flowchart LR
    subgraph Renderer["渲染进程 (Sandbox + ContextIsolation + Strict CSP)"]
        UI["app.js / index.html / style.css<br/>四分区渲染 · 撤回重做 · 跨午夜刷新"]
        MODEL["task-model.js<br/>O(N) Markdown 解析/幂等序列化 · 60s 结算"]
        UI <--> MODEL
    end

    PRELOAD["preload.js<br/>contextBridge 最小权限桥接"]
    UI <--> PRELOAD

    subgraph Main["Electron 主进程 (main.js)"]
        IPC["IPC 路由与入参清洗<br/>单实例锁 · 滑动窗口自愈"]
        WIN32["desktop-layer.js (koffi)<br/>Win32 Progman/WorkerW 挂接与看门狗"]
        STORE["lib/file-store.js<br/>SHA-256 乐观锁 · fsync 原子替换 · 20 份滚动备份"]
        IPC --> WIN32
        IPC --> STORE
    end

    PRELOAD <--> IPC
    STORE <--> MD[("本地 TODOTREE.md & backups/")]
```

## 数据与备份

### Markdown 格式

四个标题对应四个分区，缩进表达同一分区内的父子关系：

```markdown
# Todo

## 目标

- [>] 完成一个开源项目
  - [>] 发布第一个可用版本

## 待完成

- [ ] 整理使用说明 | ddl:2026-12-31
  - [!] 补充安装截图

## 已完成

- [x] 搭建开发环境

## 放弃

- [~] 暂不维护旧版兼容脚本
```

完整模板见 [TODOTREE-template.md](TODOTREE-template.md)。

### 外部编辑与恢复

- **外部编辑**：应用每 15 秒检查文件摘要变化。没有待保存编辑时自动载入外部版本；存在本地改动或正在输入时阻断覆盖并提示冲突，可先另存副本。
- **断电安全保存**：保存请求串行排队执行，经 SHA-256 摘要校验、临时文件独占写入 + `fsync` 落盘与二次冲突复验后原子替换原文件（并对 Windows 同步盘瞬时锁做有限退避重试）。单文件上限 10 MB，防止误选超大文件。
- **历史备份**：每个文件按规范路径摘要分目录滚动保留最近 20 份旧版本。点击底栏「🕘 备份」或设置中打开备份目录即可恢复历史版本。

<details>
<summary>格式兼容：隐藏元数据与非任务内容</summary>

仅打开文件不会主动重写内容。首次在应用内修改并保存后，任务行会附加 `<!-- todotree:... -->` 注释，用于记录任务身份、折叠状态、流转计时与跨分区父子关系；Markdown 预览中不显示这些注释。

自定义标题、说明文字和 CommonMark 围栏代码块会完整保留，且连续多次解析与保存保持严格幂等不膨胀空行。代码块中的任务示例不会被导入。

v1.7.0+ 的元数据在旧版应用中可能显示为普通文字。需要降级时，先从“设置 → 查看自动备份”复制升级前的历史版本。

</details>

## 开发指南

### 从源码运行

需要 Windows、Git 与 Node.js（CI 使用 Node.js 24）。

```bash
git clone https://github.com/Infinite-Monkey-Lab/todotree.git
cd todotree
npm ci
npm start
```

### 演示、测试与打包

| 命令 | 用途 |
| :--- | :--- |
| `npm run demo` | 独立临时目录与示例数据，默认浮动窗口，不读写正式配置 |
| `npm run preview` | 浏览器内存预览；需 Python 3，手动打开 `http://127.0.0.1:8765` |
| `npm test` | 运行全套 Node.js 自动化测试（零外部测试框架依赖） |
| `npm run build` | 构建 Windows NSIS 安装包，输出到 `dist/` |

浏览器预览用于查看界面与演示交互，不提供 Win32 桌面挂接与真实文件存储。

<details>
<summary>代码结构</summary>

| 位置 | 职责 |
| :--- | :--- |
| [desktop-layer.js](desktop-layer.js) | 通过 koffi 调用 Win32，管理桌面挂接、看门狗自愈与安全回退 |
| [main.js](main.js)、[preload.js](preload.js) | Electron 沙箱窗口、单实例锁、配置原子保存与进程间安全桥接 |
| [renderer/](renderer/) | 界面、$O(N)$ 任务树模型、撤回/重做、跨午夜刷新与浏览器预览 |
| [lib/file-store.js](lib/file-store.js) | SHA-256 乐观锁、断电安全 `fsync` 原子保存与 20 份滚动备份 |
| [test/](test/) | 覆盖任务模型、文件存储、主进程安全、桌面层回退、保存队列与渲染器行为的自动化测试套件 |

技术栈为 Electron、原生 JavaScript / CSS 与 koffi，依赖版本以 [package.json](package.json) 和锁文件为准。

</details>

## 更新与反馈

v1.8.0 起支持顶栏快捷按钮、4 档字号、一键清除分区、相邻分区全宽联动拖拽分隔线、一键删除与 20 步撤回/重做、跨午夜自动刷新与增强的 Electron 沙箱安全加固。历史更新记录见 [CHANGELOG-1.7.md](docs/CHANGELOG-1.7.md)。

遇到问题或有改进建议，欢迎提交 [Issue](https://github.com/Infinite-Monkey-Lab/todotree/issues)。桌面挂接问题请附 Windows 版本、显示器数量与缩放比例，便于复现。

## 许可

项目采用 [MIT License](LICENSE)，第三方依赖遵循各自许可证。

由 [Infinite Monkey Lab](https://github.com/Infinite-Monkey-Lab) 维护。
