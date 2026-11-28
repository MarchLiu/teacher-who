/**
 * e2e-battle.mjs —— 习题/战斗流程的端到端验收脚本（里程碑 4）。
 *
 * 与 vitest 集成测试的分工：
 *   vitest 连「专用测试库」验证逻辑正确性（可以 TRUNCATE，不怕破坏数据）；
 *   本脚本连「开发库 + 运行中的真实服务」（127.0.0.1:3000），完全按前端
 *   store 的调用序列走一遍战斗流程——地图加载→出题→答对→持久化→答错→错题本，
 *   最后自动清理验收痕迹，把 demo 学生还原到开局状态。
 *
 * 跑法（需要 who-server 已在运行）：
 *   node e2e-battle.mjs
 */

const BASE = "http://127.0.0.1:3000";

// ── 里程碑 6：所有 /api/students/* 路由需要登录态 ──────────────
// e2e 脚本以 student1（继承原 demo-student 进度的种子账户）身份登录，
// 用 cookie 复用会话。fetch 不自动带跨请求的 cookie——手工提取转发。
const loginResp = await fetch(`${BASE}/api/auth/login`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ username: "student1", password: "student123" }),
});
if (!loginResp.ok) {
  console.error("登录失败：确认已执行 DATABASE_URL=... pnpm seed:users");
  process.exit(1);
}
const sessionCookie = (loginResp.headers.get("set-cookie") ?? "").split(";")[0];
// 包装一层 fetch：自动附带会话 cookie，脚本其余部分无感。
const rawFetch = globalThis.fetch;
globalThis.fetch = (url, init = {}) =>
  rawFetch(url, {
    ...init,
    headers: { ...(init.headers ?? {}), cookie: sessionCookie },
  });
const j = (r) => r.json();

// 0. 清理上一轮验收痕迹，保证可重复执行。
const { default: pg } = await import("pg").then(m => m).catch(() => ({ default: null }));
if (pg) {
  const c = new pg.Client({ connectionString: "postgres://mars@localhost/who" });
  await c.connect();
  await c.query("DELETE FROM student_answer WHERE student_id = 1");
  await c.query("UPDATE student_exploration SET build_level = 0, state = 'explored' WHERE student_id = 1 AND state = 'developing'");
  await c.end();
}

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "✅" : "❌"} ${name}${detail ? " —— " + detail : ""}`);
}

// 1. 拉个人地图：已点亮节点存在。
const map = await fetch(`${BASE}/api/students/1/map`).then(j);
const lit = map.nodes.filter((n) => ["explored", "developing", "mastered"].includes(n.state));
check("地图加载：存在已点亮节点", lit.length === 3, lit.map((n) => n.key).join(","));
const target = lit.find((n) => n.key === "complex-arithmetic");

// 2. 出题：该知识点题目按相关度排序且不含答案。
const qs = await fetch(`${BASE}/api/students/1/knowledge/${target.id}/questions`).then(j);
check("出题：直接关联 3 题排在最前且场次有上限", qs.questions.length <= 10 && qs.questions.slice(0,3).every((q) => q.key.startsWith("q-complex-arith")), qs.questions.length + "题/场次上限10");
check("出题：答案解析不下发", qs.questions.every((q) => q.content.answer === undefined && q.content.analysis === undefined));
check("出题：直接关联 relevance=1 优先", qs.questions[0].relevance === 1 && qs.questions[0].relevanceSource === "direct");

// 3. 答对一题：判分正确+建设度+1+晋级。
const q1 = qs.questions[0];
const correctAnswer = q1.key === "q-complex-arith-1" ? "A" : "B";
const r1 = await fetch(`${BASE}/api/students/1/answer`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ questionId: q1.questionId, answer: correctAnswer, knowledgeId: target.id }),
}).then(j);
check("答对：correct=true", r1.correct === true);
check("答对：buildLevel=1 且晋级 developing", r1.buildLevel === 1 && r1.state === "developing", `state=${r1.state}`);
check("答对：解析随判分下发", typeof r1.analysis === "string" && r1.analysis.length > 5);

// 4. 刷新（重拉地图）：建设度持久化。
const map2 = await fetch(`${BASE}/api/students/1/map`).then(j);
const node2 = map2.nodes.find((n) => n.id === target.id);
check("持久化：重拉地图 buildLevel=1/developing", node2.buildLevel === 1 && node2.state === "developing");

// 5. 答错一题：不加建设度、进错题本。
const r2 = await fetch(`${BASE}/api/students/1/answer`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ questionId: q1.questionId, answer: "Z", knowledgeId: target.id }),
}).then(j);
check("答错：correct=false 且建设度不变", r2.correct === false && r2.buildLevel === 1);
check("答错：recordedToWrongBook=true", r2.recordedToWrongBook === true);

// 6. 错题本：unresolved。
const wrong1 = await fetch(`${BASE}/api/students/1/wrong-questions`).then(j);
check("错题本：包含未解决错题", wrong1.entries.some((e) => e.questionId === q1.questionId && e.unresolved));

// 7. 再答对：错题转已解决。
await fetch(`${BASE}/api/students/1/answer`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ questionId: q1.questionId, answer: correctAnswer, knowledgeId: target.id }),
});
const wrong2 = await fetch(`${BASE}/api/students/1/wrong-questions`).then(j);
const entry = wrong2.entries.find((e) => e.questionId === q1.questionId);
check("错题本：答对后转已解决(resolved)", entry && entry.unresolved === false);

// 8. 填空题判分。
const fillQ = qs.questions.find((q) => q.content.type === "fill");
if (fillQ) {
  const rf = await fetch(`${BASE}/api/students/1/answer`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ questionId: fillQ.questionId, answer: " i ", knowledgeId: target.id }),
  }).then(j);
  check("填空：带空白答案 ' i ' 判对", rf.correct === true);
}

// 9. 清理：回到干净的演示起点（不留验收痕迹）。
if (pg) {
  const c = new pg.Client({ connectionString: "postgres://mars@localhost/who" });
  await c.connect();
  await c.query("DELETE FROM student_answer WHERE student_id = 1");
  await c.query("UPDATE student_exploration SET build_level = 0, state = 'explored' WHERE student_id = 1 AND state = 'developing'");
  await c.end();
  console.log("🧹 验收痕迹已清理，demo 学生回到开局状态");
}

const failed = results.filter((r) => !r.ok);
console.log(`\n══ 验收结果：${results.length - failed.length}/${results.length} 通过 ══`);
process.exit(failed.length > 0 ? 1 : 0);
