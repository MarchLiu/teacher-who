/**
 * e2e-wrongbook.mjs —— 错题本的端到端验收脚本（里程碑 5）。
 *
 * 与 vitest 集成测试的分工（同 e2e-battle.mjs 的纪律）：
 *   vitest 连「专用测试库」验证逻辑正确性；
 *   本脚本连「开发库 + 运行中的真实服务」（127.0.0.1:3000），完全按前端
 *   store 的调用序列走一遍错题本闭环——
 *     答错进错题本 → 分组统计 → 知识点局部过滤 → 重练答错（仍在）
 *     → 重练答对（销账）→ 重练不推进建设度 → 重拉持久化。
 *   最后自动清理验收痕迹，把 demo 学生还原到开局状态。
 *
 * 跑法（需要 who-server 已在运行）：
 *   node e2e-wrongbook.mjs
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
const { default: pg } = await import("pg").then((m) => m).catch(() => ({ default: null }));
async function cleanup() {
  if (!pg) return;
  const c = new pg.Client({ connectionString: "postgres://mars@localhost/who" });
  await c.connect();
  await c.query("DELETE FROM student_answer WHERE student_id = 1");
  await c.query("UPDATE student_exploration SET build_level = 0, state = 'explored' WHERE student_id = 1 AND state = 'developing'");
  await c.end();
}
await cleanup();

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "✅" : "❌"} ${name}${detail ? " —— " + detail : ""}`);
}

// 1. 找到已点亮且有题的复数知识点（与 e2e-battle 同一战场）。
const map = await fetch(`${BASE}/api/students/1/map`).then(j);
const target = map.nodes.find((n) => n.key === "complex-arithmetic");
const trig = map.nodes.find((n) => n.key === "trig-same-angle");
check("地图加载：复数/同角三角知识点存在", Boolean(target) && Boolean(trig));

const qs = await fetch(`${BASE}/api/students/1/knowledge/${target.id}/questions`).then(j);
const choiceQ = qs.questions.find((q) => q.key === "q-complex-arith-1"); // 答案 A
const fillQ = qs.questions.find((q) => q.key === "q-complex-arith-3"); // 答案 i
const trigQs = await fetch(`${BASE}/api/students/1/knowledge/${trig.id}/questions`).then(j);
const trigQ = trigQs.questions.find((q) => q.key === "q-trig-same-1"); // 答案 A
check("出题：拿到复数选择/填空与同角三角题", Boolean(choiceQ && fillQ && trigQ));

async function answer(questionId, answerText, knowledgeId) {
  return fetch(`${BASE}/api/students/1/answer`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ questionId, answer: answerText, knowledgeId }),
  }).then(j);
}
async function review(questionId, answerText, knowledgeId) {
  return fetch(`${BASE}/api/students/1/wrong-questions/review`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ questionId, answer: answerText, knowledgeId }),
  }).then(j);
}

// 2. 制造错题：choice 错（未解决）；fill 先错后对（已销账）；trig 错（第二知识点分组）。
await answer(choiceQ.questionId, "B", target.id); // 错
await answer(fillQ.questionId, "-i", target.id); // 错
await answer(fillQ.questionId, "i", target.id); // 对 → 销账
await answer(trigQ.questionId, "B", trig.id); // 错

// 3. 全局错题本：统计与列表同源。
const wrong1 = await fetch(`${BASE}/api/students/1/wrong-questions`).then(j);
check(
  "错题本：entries 携题干/答案/解析/错误次数/最近错答/知识点名",
  wrong1.entries.every(
    (e) =>
      typeof e.content.stem === "string" &&
      typeof e.content.answer === "string" &&
      typeof e.content.analysis === "string" &&
      e.wrongCount >= 1 &&
      typeof e.lastAnsweredAt === "string" &&
      typeof e.knowledgeName === "string" &&
      typeof e.lastAnswer === "string",
  ),
);
check(
  "统计：total=3 unresolved=2 resolved=1（销账不混入未解决）",
  wrong1.stats.total === 3 && wrong1.stats.unresolved === 2 && wrong1.stats.resolved === 1,
  JSON.stringify({ total: wrong1.stats.total, unresolved: wrong1.stats.unresolved, resolved: wrong1.stats.resolved }),
);
check(
  "统计：按知识点分布——复数(1未解决+1已销账)、同角三角(1未解决)",
  wrong1.stats.byKnowledge.some((k) => k.knowledgeId === target.id && k.unresolved === 1 && k.resolved === 1) &&
    wrong1.stats.byKnowledge.some((k) => k.knowledgeId === trig.id && k.unresolved === 1 && k.resolved === 0),
);
const fillEntry = wrong1.entries.find((e) => e.questionId === fillQ.questionId);
check("已销账条目标记 unresolved=false（单独成组可识别）", fillEntry && fillEntry.unresolved === false);

// 4. 知识点局部错题本：?knowledgeId= 过滤。
const local = await fetch(`${BASE}/api/students/1/wrong-questions?knowledgeId=${trig.id}`).then(j);
check(
  "局部错题本：同角三角仅 1 条且统计只反映该切片",
  local.entries.length === 1 && local.entries[0].knowledgeId === trig.id && local.stats.total === 1,
);

// 5. 重练答错：仍在错题本，错误次数累计。
const reviewWrong = await review(choiceQ.questionId, "B", target.id);
check("重练答错：correct=false 且 resolved=false", reviewWrong.correct === false && reviewWrong.resolved === false);
const wrong2 = await fetch(`${BASE}/api/students/1/wrong-questions`).then(j);
const choiceEntry1 = wrong2.entries.find((e) => e.questionId === choiceQ.questionId);
check("重练答错：错误次数累计为 2 且仍未解决", choiceEntry1.wrongCount === 2 && choiceEntry1.unresolved === true);

// 6. 重练答对：销账，且不推进建设度（最小实现，待确认）。
const buildBefore = (await fetch(`${BASE}/api/students/1/map`).then(j)).nodes.find((n) => n.id === target.id);
const reviewRight = await review(choiceQ.questionId, "a", target.id); // 小写也判对——复用同一判分
check("重练答对：correct=true 且 resolved=true（销账）", reviewRight.correct === true && reviewRight.resolved === true);
check("重练答对：buildLevelAdvanced=false（防刷分，待确认）", reviewRight.buildLevelAdvanced === false);
check("重练答对：解析随判分下发", typeof reviewRight.analysis === "string" && reviewRight.analysis.length > 5);

const wrong3 = await fetch(`${BASE}/api/students/1/wrong-questions`).then(j);
const choiceEntry2 = wrong3.entries.find((e) => e.questionId === choiceQ.questionId);
check("销账后：条目标记已解决，统计未解决数降为 1", choiceEntry2.unresolved === false && wrong3.stats.unresolved === 1);

// 7. 持久化验证：重拉地图，建设度与重练前完全一致（重练不推进）。
const buildAfter = (await fetch(`${BASE}/api/students/1/map`).then(j)).nodes.find((n) => n.id === target.id);
check(
  "持久化：重练答对后建设度不变（不刷分）",
  buildAfter.buildLevel === buildBefore.buildLevel && buildAfter.state === buildBefore.state,
  `buildLevel ${buildBefore.buildLevel} → ${buildAfter.buildLevel}`,
);

// 8. 持久化验证：错题本重拉仍在（派生自 student_answer，天然持久）。
const wrong4 = await fetch(`${BASE}/api/students/1/wrong-questions`).then(j);
check("持久化：重拉错题本条目一致", wrong4.stats.total === wrong3.stats.total && wrong4.stats.unresolved === wrong3.stats.unresolved);

// 9. 清理：回到干净的演示起点（不留验收痕迹）。
await cleanup();
console.log("🧹 验收痕迹已清理，demo 学生回到开局状态");

const failed = results.filter((r) => !r.ok);
console.log(`\n══ 验收结果：${results.length - failed.length}/${results.length} 通过 ══`);
process.exit(failed.length > 0 ? 1 : 0);
