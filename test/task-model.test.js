const { test } = require("node:test");
const assert = require("node:assert/strict");
const M = require("../renderer/task-model");
const roundTrip = (text) => {
  const first = M.parse(text);
  return M.parse(M.serialize(first.items, first.blocks));
};
test("legacy Markdown imports deadlines, statuses and nested tasks", () => {
  const result = roundTrip(
    "# TodoTree\n## 待完成\n- [!] parent | ddl:2026-12-31\n  - [X] child\n    - [ ] grandchild",
  );
  assert.equal(result.items.length, 3);
  assert.equal(result.items[0].ddl, "2026-12-31");
  assert.equal(result.items[1].parentId, result.items[0].id);
  assert.equal(result.items[2].parentId, result.items[1].id);
  assert.equal(result.items[1].status, "done");
});
test("cross-zone child survives save and reload with its original parent", () => {
  const doc = M.parse("## 待完成\n- [ ] parent\n  - [x] child");
  doc.items[1].zone = "done";
  doc.items[1].collapsed = true;
  const saved = M.parse(M.serialize(doc.items, doc.blocks));
  assert.equal(saved.items.length, 2);
  assert.equal(
    saved.items.find((i) => i.text === "child").parentId,
    doc.items[0].id,
  );
  assert.equal(saved.items.find((i) => i.text === "child").collapsed, true);
});
test("deep trees are not flattened at level five", () => {
  const text =
    "## 目标\n" +
    Array.from(
      { length: 12 },
      (_, i) => "  ".repeat(i) + "- [>] level " + i,
    ).join("\n");
  const result = roundTrip(text);
  for (let n = 1; n < 12; n++)
    assert.equal(result.items[n].parentId, result.items[n - 1].id);
});
test("preserves prose, unknown sections and fenced code without importing code tasks", () => {
  const text =
    "# My plan\nPersonal introduction\n## 待完成\nA note\n- [ ] real task\n\n~~~md\n- [ ] sample\n## 目标\n~~~\n## 自由笔记\n- [ ] keep raw\nhello";
  const parsed = M.parse(text),
    saved = M.serialize(parsed.items, parsed.blocks);
  assert.equal(parsed.items.length, 1);
  for (const part of [
    "Personal introduction",
    "A note",
    "~~~md\n- [ ] sample\n## 目标\n~~~",
    "## 自由笔记\n- [ ] keep raw\nhello",
  ])
    assert.ok(saved.includes(part));
  assert.equal(M.parse(saved).items.length, 1);
});
test("IDs and status timer survive a round trip; external status edits cancel stale timer", () => {
  const doc = M.parse("## 待完成\n- [ ] task");
  doc.items[0].statusChangedAt = 1234;
  const saved = M.serialize(doc.items, doc.blocks),
    loaded = M.parse(saved);
  assert.equal(loaded.items[0].id, doc.items[0].id);
  assert.equal(loaded.items[0].statusChangedAt, 1234);
  assert.equal(
    M.parse(saved.replace("- [ ]", "- [x]")).items[0].statusChangedAt,
    null,
  );
});
test("settling status preserves parent relation across sections and does not move goals", () => {
  const doc = M.parse(
    "## 待完成\n- [ ] parent\n  - [x] child\n## 目标\n- [>] goal",
  );
  doc.items.forEach((i) => {
    i.statusChangedAt = 1;
  });
  assert.equal(M.settle(doc.items, 60000), false);
  assert.equal(M.settle(doc.items, 60001), true);
  assert.equal(doc.items[1].zone, "done");
  assert.equal(doc.items[1].parentId, doc.items[0].id);
  assert.equal(doc.items[2].zone, "goals");
});
test("invalid dates remain literal task text instead of silently disappearing", () => {
  assert.equal(M.validDate("2026-02-30"), false);
  assert.equal(M.validDate("2028-02-29"), true);
  const item = roundTrip("## 待完成\n- [ ] task | ddl:2026-02-30").items[0];
  assert.equal(item.ddl, null);
  assert.ok(item.text.includes("2026-02-30"));
});
test("malformed metadata and HTML-like task names remain data", () => {
  const text = '<img src=x onerror=alert(1)> "hello"';
  assert.equal(roundTrip("## 待完成\n- [ ] " + text).items[0].text, text);
  assert.equal(
    roundTrip("## 待完成\n- [ ] hi <!-- todotree:broken -->").items[0].text,
    "hi <!-- todotree:broken -->",
  );
});
test("cycles and duplicate IDs in edited files cannot lose tasks", () => {
  const meta = (value) =>
    "<!-- todotree:" + encodeURIComponent(JSON.stringify(value)) + " -->";
  const doc = M.parse(
    "## 待完成\n- [ ] a " +
      meta({ id: "a", p: "b" }) +
      "\n- [ ] b " +
      meta({ id: "b", p: "a" }) +
      "\n- [ ] c " +
      meta({ id: "a" }),
  );
  assert.equal(new Set(doc.items.map((i) => i.id)).size, 3);
  assert.equal(M.parse(M.serialize(doc.items, doc.blocks)).items.length, 3);
});
test("external indentation edits update same-section parent relationships", () => {
  const doc = M.parse("## 待完成\n- [ ] parent\n  - [ ] child");
  const saved = M.serialize(doc.items, doc.blocks).replace(
    "  - [ ] child",
    "- [ ] child",
  );
  assert.equal(
    M.parse(saved).items.find((i) => i.text === "child").parentId,
    null,
  );
});
test("non-object metadata stays literal and does not crash the importer", () => {
  for (const value of ["null", "123", "%5B%5D"]) {
    assert.equal(
      M.parse("## 待完成\n- [ ] text <!-- todotree:" + value + " -->").items
        .length,
      1,
    );
  }
});
test("Chinese top-level numbering formats 1..99+ accurately and settle promotes urgent order", () => {
  assert.equal(M.toChineseNum(1), "一、");
  assert.equal(M.toChineseNum(10), "十、");
  assert.equal(M.toChineseNum(11), "十一、");
  assert.equal(M.toChineseNum(20), "二十、");
  assert.equal(M.toChineseNum(25), "二十五、");
  assert.equal(M.toChineseNum(100), "100、");

  const doc = M.parse("## 待完成\n- [ ] first\n- [ ] second");
  doc.items[1].status = "urgent";
  doc.items[1].statusChangedAt = 1000;
  // Before 60s buffer expires, order is untouched
  assert.equal(M.settle(doc.items, 30000), false);
  assert.ok(doc.items[1].order > doc.items[0].order);
  // After 60s buffer expires, urgent item settles to top order
  assert.equal(M.settle(doc.items, 61001), true);
  assert.ok(doc.items[1].order < doc.items[0].order);
});
test("repeated parse and serialize round-trips are strictly idempotent without blank-line bloat", () => {
  const initial =
    "# Todo\n\n## 目标\n\n- [>] 长期目标\n\n## 待完成\n\n- [ ] 任务一\n  - [ ] 子任务\n\n附注说明\n\n## 已完成\n\n- [x] 已完成任务\n\n## 放弃\n";
  const firstDoc = M.parse(initial);
  const s1 = M.serialize(firstDoc.items, firstDoc.blocks);
  let current = s1;
  for (let i = 0; i < 5; i++) {
    const parsed = M.parse(current);
    const next = M.serialize(parsed.items, parsed.blocks);
    assert.equal(next, current, `第 ${i + 1} 轮往返序列化应严格幂等`);
    current = next;
  }
});
test("CommonMark fenced code closing requires no trailing info text", () => {
  const md = [
    "## 待完成",
    "- [ ] real task",
    "```md",
    "```not-a-closing-fence",
    "- [ ] fake task inside code fence",
    "```",
  ].join("\n");
  const parsed = M.parse(md);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].text, "real task");
});
test("settling a non-goal item marked as goal moves it into goals zone", () => {
  const doc = M.parse("## 待完成\n- [ ] promote me");
  doc.items[0].status = "goal";
  doc.items[0].statusChangedAt = 1000;
  assert.equal(M.settle(doc.items, 61001), true);
  assert.equal(doc.items[0].zone, "goals");
  assert.equal(doc.items[0].statusChangedAt, null);
});
test("sanitizes blank or oversized metadata IDs and control characters in task text", () => {
  const badMeta = encodeURIComponent(JSON.stringify({ id: "   ", p: 123 }));
  const hugeMeta = encodeURIComponent(
    JSON.stringify({ id: "x".repeat(200) }),
  );
  const doc = M.parse(
    `## 待完成\n- [ ] a <!-- todotree:${badMeta} -->\n- [ ] b <!-- todotree:${hugeMeta} -->`,
  );
  assert.equal(doc.items.length, 2);
  assert.ok(doc.items[0].id.trim().length > 0 && doc.items[0].id.length <= 128);
  assert.ok(doc.items[1].id.length <= 128);
  assert.equal(doc.items[0].parentId, null);
  doc.items[0].text = "clean\u0007text\nline2";
  const serialized = M.serialize(doc.items, doc.blocks);
  assert.ok(serialized.includes("clean text line2"));
  assert.equal(M.parse(null).items.length, 0);
});
test("linear-time tree operations handle 1000 tasks rapidly and accurately", () => {
  const lines = ["## 待完成"];
  for (let i = 0; i < 1000; i++) {
    const indent = i % 5 === 0 ? "" : "  ";
    lines.push(`${indent}- [ ] task-${i}`);
  }
  const start = Date.now();
  const parsed = M.parse(lines.join("\n"));
  const out = M.serialize(parsed.items, parsed.blocks);
  const desc = M.descendants(parsed.items, parsed.items[0].id);
  const elapsed = Date.now() - start;
  assert.equal(parsed.items.length, 1000);
  assert.equal(desc.length, 4);
  assert.equal(M.parse(out).items.length, 1000);
  assert.ok(elapsed < 1000, `1000 节点处理耗时过长: ${elapsed}ms`);
});
