(function (root, factory) {
  const model = factory();
  if (typeof module === "object" && module.exports) module.exports = model;
  else root.TaskModel = model;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const zones = [
    { id: "goals", name: "目标" },
    { id: "todo", name: "待完成" },
    { id: "done", name: "已完成" },
    { id: "abandoned", name: "放弃" },
  ];
  const marks = {
    pending: " ",
    done: "x",
    urgent: "!",
    goal: ">",
    abandoned: "~",
  };
  const statuses = {
    "": "pending",
    x: "done",
    X: "done",
    "!": "urgent",
    ">": "goal",
    "~": "abandoned",
  };
  const MAX_ID_LENGTH = 128;
  const id = () => globalThis.crypto.randomUUID();

  /** 校验 YYYY-MM-DD 是否为真实存在的公历日期（含闰年校验）。 */
  function validDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return false;
    const d = new Date(`${value}T12:00:00`);
    return !Number.isNaN(+d) && localDate(d) === value;
  }

  /** 将 Date 格式化为本地时区 YYYY-MM-DD 字符串。 */
  function localDate(date = new Date()) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }

  /** 线性时间查找指定父节点下的全部后代任务（防循环图死循环）。 */
  function descendants(items, parentId) {
    const childrenByParent = new Map();
    for (const item of items) {
      if (!item.parentId) continue;
      let list = childrenByParent.get(item.parentId);
      if (!list) {
        list = [];
        childrenByParent.set(item.parentId, list);
      }
      list.push(item);
    }
    const seen = new Set([parentId]);
    const queue = [parentId];
    const result = [];
    for (let idx = 0; idx < queue.length; idx++) {
      const children = childrenByParent.get(queue[idx]);
      if (!children) continue;
      for (const child of children) {
        if (!seen.has(child.id)) {
          seen.add(child.id);
          queue.push(child.id);
          result.push(child);
        }
      }
    }
    return result;
  }

  /** 将本地 Markdown 文本解析为结构化任务列表与保留的非任务文本块。 */
  function parse(text) {
    const source = typeof text === "string" ? text : String(text ?? "");
    const items = [];
    const usedIds = new Set();
    const blocks = [{ zone: null, heading: null, raw: [] }];
    let block = blocks[0];
    let stack = [];
    let fence = null;

    for (const line of source.replace(/^\uFEFF/, "").split(/\r?\n/)) {
      if (!fence) {
        const openFence = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
        // CommonMark 规则：反引号围栏的 info string 不能再包含反引号
        if (
          openFence &&
          (openFence[1][0] === "~" || !openFence[2].includes("`"))
        ) {
          fence = openFence[1];
          block.raw.push(line);
          continue;
        }
      } else {
        // CommonMark 规则：关闭围栏行后面只能跟空白字符，且长度 >= 开启围栏
        const closeFence = line.match(/^\s{0,3}(`{3,}|~{3,})\s*$/);
        if (
          closeFence &&
          closeFence[1][0] === fence[0] &&
          closeFence[1].length >= fence.length
        ) {
          fence = null;
        }
        block.raw.push(line);
        continue;
      }

      const heading = line.match(/^##\s+(.+?)\s*#*\s*$/);
      if (heading) {
        block = {
          zone: zones.find((z) => z.name === heading[1])?.id || null,
          heading: line,
          raw: [],
        };
        blocks.push(block);
        stack = [];
        continue;
      }

      const task =
        block.zone && line.match(/^(\s*)-\s*\[([ xX!>~]?)\]\s+(.+)$/);
      if (!task) {
        block.raw.push(line);
        continue;
      }

      let taskText = task[3];
      let meta = {};
      const metadata = taskText.match(/\s+<!-- todotree:([^ ]+) -->$/);
      if (metadata) {
        try {
          const parsed = JSON.parse(decodeURIComponent(metadata[1]));
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new Error("Invalid metadata");
          }
          meta = parsed;
          taskText = taskText.slice(0, metadata.index);
        } catch (_) {
          /* 无法识别的注释保持原样可见，绝不静默丢弃 */
        }
      }

      const ddl = taskText.match(/\s*\|\s*ddl:\s*(\d{4}-\d{2}-\d{2})$/);
      const hasValidDdl = Boolean(ddl && validDate(ddl[1]));
      if (hasValidDdl) taskText = taskText.slice(0, ddl.index);

      const indent = task[1].replace(/\t/g, "  ").length;
      while (stack.length && stack.at(-1).indent >= indent) stack.pop();

      const status = statuses[task[2].trim()] || "pending";
      const validMetaId =
        typeof meta.id === "string" &&
        meta.id.trim().length > 0 &&
        meta.id.length <= MAX_ID_LENGTH &&
        !usedIds.has(meta.id);
      const itemId = validMetaId ? meta.id : id();
      usedIds.add(itemId);

      const item = {
        id: itemId,
        text: taskText,
        zone: block.zone,
        status,
        ddl: hasValidDdl ? ddl[1] : null,
        parentId: Object.hasOwn(meta, "p")
          ? typeof meta.p === "string" || meta.p === null
            ? meta.p
            : null
          : stack.at(-1)?.id || null,
        collapsed: meta.c === true,
        order: items.length,
        statusChangedAt:
          meta.s === status && Number.isFinite(meta.t) ? meta.t : null,
      };
      items.push(item);
      stack.push({ id: item.id, indent });
    }

    // 防止外部手工编辑或损坏的元数据引入环形父子依赖或悬空父引用
    const byId = new Map(items.map((i) => [i.id, i]));
    for (const item of items) {
      const seen = new Set([item.id]);
      let parent = item.parentId;
      while (parent) {
        if (seen.has(parent) || !byId.has(parent)) {
          item.parentId = null;
          break;
        }
        seen.add(parent);
        parent = byId.get(parent).parentId;
      }
    }
    return { items, blocks };
  }

  /** 将任务列表与原始非任务文本块幂等序列化为干净的 Markdown。 */
  function serialize(
    items,
    blocks = [{ zone: null, heading: null, raw: ["# Todo", ""] }],
  ) {
    const lines = [];
    const written = new Set();
    const byId = new Map(items.map((i) => [i.id, i]));

    function writeZone(zone) {
      const members = items
        .filter((i) => i.zone === zone && !i.isCopy)
        .sort((a, b) => a.order - b.order);
      const ids = new Set(members.map((i) => i.id));
      const childrenByParent = new Map();
      for (const m of members) {
        if (!m.parentId || !ids.has(m.parentId)) continue;
        let list = childrenByParent.get(m.parentId);
        if (!list) {
          list = [];
          childrenByParent.set(m.parentId, list);
        }
        list.push(m);
      }
      const emitted = new Set();
      function visit(item, depth) {
        if (emitted.has(item.id)) return;
        emitted.add(item.id);
        const meta = { id: item.id };
        const parent = item.parentId ? byId.get(item.parentId) : null;
        // 同分区内保持普通 Markdown 缩进作为权威父子结构，仅跨分区引用写入隐藏父 ID
        if (parent && parent.zone !== item.zone) meta.p = parent.id;
        if (item.collapsed) meta.c = true;
        if (item.statusChangedAt) {
          meta.t = item.statusChangedAt;
          meta.s = item.status;
        }
        const content = String(item.text ?? "").replace(
          /[\r\n\x00-\x08\x0b\x0c\x0e-\x1f]+/g,
          " ",
        );
        lines.push(
          `${"  ".repeat(depth)}- [${marks[item.status] ?? " "}] ${content}${item.ddl ? ` | ddl:${item.ddl}` : ""} <!-- todotree:${encodeURIComponent(JSON.stringify(meta))} -->`,
        );
        const kids = childrenByParent.get(item.id);
        if (kids) {
          for (const child of kids) visit(child, depth + 1);
        }
      }
      for (const item of members) {
        if (!ids.has(item.parentId)) visit(item, 0);
      }
      for (const item of members) visit(item, 0);
      return members.length;
    }

    for (let idx = 0; idx < blocks.length; idx++) {
      const block = blocks[idx];
      if (block.heading) lines.push(block.heading);
      if (block.zone && !written.has(block.zone)) {
        lines.push("");
        const count = writeZone(block.zone);
        written.add(block.zone);
        // 剥离历史保存遗留在受管分区首尾的多余空行，确保 parse→serialize 严格幂等不膨胀
        const raw = Array.isArray(block.raw) ? block.raw : [];
        let start = 0;
        while (start < raw.length && raw[start].trim() === "") start++;
        let end = raw.length;
        while (end > start && raw[end - 1].trim() === "") end--;
        if (end > start) {
          if (count > 0) lines.push("");
          lines.push(...raw.slice(start, end));
        }
        const hasNextBlock =
          idx < blocks.length - 1 ||
          zones.some((z) => !written.has(z.id));
        if (hasNextBlock && lines.at(-1) !== "") {
          lines.push("");
        }
      } else if (Array.isArray(block.raw)) {
        lines.push(...block.raw);
      }
    }

    for (const zone of zones) {
      if (!written.has(zone.id)) {
        if (lines.length && lines.at(-1) !== "") lines.push("");
        lines.push(`## ${zone.name}`, "");
        writeZone(zone.id);
        lines.push("");
      }
    }
    return lines.join("\n");
  }

  /** 将 1..99+ 顶级任务序号格式化为中文编号（一、二、…、九十九、100、）。 */
  function toChineseNum(n) {
    if (!Number.isInteger(n) || n < 1) return "";
    const digits = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
    if (n <= 10) return (n === 10 ? "十" : digits[n]) + "、";
    if (n < 20) return "十" + digits[n % 10] + "、";
    if (n < 100) {
      return digits[Math.floor(n / 10)] + "十" + digits[n % 10] + "、";
    }
    return n + "、";
  }

  /**
   * 对超过 60 秒缓冲期的状态变更执行分区流转与紧急置顶结算。
   * 原本位于「目标」分区的任务受保护不自动移出；其余分区手动设为「目标」的任务会归位至「目标」区。
   */
  function settle(items, now = Date.now()) {
    let changed = false;
    let minOrder = items.reduce(
      (min, i) => (Number.isFinite(i.order) ? Math.min(min, i.order) : min),
      0,
    );
    const targetZones = {
      done: "done",
      abandoned: "abandoned",
      pending: "todo",
      urgent: "todo",
      goal: "goals",
    };
    for (const item of items) {
      if (
        !item.statusChangedAt ||
        now - item.statusChangedAt < 60000 ||
        item.zone === "goals"
      ) {
        continue;
      }
      const target = targetZones[item.status];
      if (target && target !== item.zone) {
        item.zone = target;
        changed = true;
      }
      if (item.status === "urgent") {
        minOrder -= 1;
        item.order = minOrder;
      }
      item.statusChangedAt = null;
      changed = true;
    }
    return changed;
  }

  return {
    zones,
    id,
    parse,
    serialize,
    descendants,
    localDate,
    validDate,
    toChineseNum,
    settle,
  };
});
