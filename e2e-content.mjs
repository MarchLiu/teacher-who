// e2e 验收：知识点讲解正文端点（连开发库 + 运行中的真实服务）。
const BASE = "http://127.0.0.1:3000";
const loginResp = await fetch(`${BASE}/api/auth/login`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ username: "student1", password: "student123" }),
});
if (!loginResp.ok) { console.error("登录失败"); process.exit(1); }
const sessionCookie = (loginResp.headers.get("set-cookie") ?? "").split(";")[0];
const authed = (url) => fetch(url, { headers: { cookie: sessionCookie } });
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? " —— " + detail : ""}`); };

// 1. 匿名 401
const anon = await fetch(`${BASE}/api/students/1/knowledge/2/content`);
check("未登录 401", anon.status === 401);

// 2. 全量节点逐一验证：地图节点逐个取内容，统计有正文的数量
const map = await authed(`${BASE}/api/students/1/map`).then((r) => r.json());
let withContent = 0; const missing = [];
for (const node of map.nodes) {
  const resp = await authed(`${BASE}/api/students/1/knowledge/${node.id}/content`);
  if (resp.status === 200) {
    const body = await resp.json();
    if (body.body_md?.length >= 80 && body.source === "ai" && body.review_status === "approved" && typeof body.description === "string") {
      withContent++;
    } else {
      missing.push(node.key + "(shape)");
    }
  } else {
    missing.push(node.key);
  }
}
check(`地图全部 ${map.nodes.length} 个节点正文可取且形状合规`, withContent === map.nodes.length, `${withContent}/${map.nodes.length}${missing.length ? " 缺失: " + missing.slice(0,5).join(",") : ""}`);

// 3. 响应四件套抽查（trig-sum-diff）
const trig = map.nodes.find((n) => n.key === "trig-sum-diff");
const one = await authed(`${BASE}/api/students/1/knowledge/${trig.id}/content`).then((r) => r.json());
check("trig-sum-diff 正文含公式要点", one.body_md.includes("sin(α±β)"), one.description);

// 4. 不存在节点 404 NODE_NOT_FOUND
const nf = await authed(`${BASE}/api/students/1/knowledge/999999/content`);
check("不存在知识点 404 NODE_NOT_FOUND", nf.status === 404 && (await nf.json()).error.code === "NODE_NOT_FOUND");

// 5. 越权 403（student1 访问 student2 路由）
const forbidden = await authed(`${BASE}/api/students/4/knowledge/${trig.id}/content`);
check("越权访问他人内容路由 403/404", [403, 404].includes(forbidden.status), `status=${forbidden.status}`);

console.log(results.every(Boolean) ? "\n全部通过" : "\n存在失败");
process.exit(results.every(Boolean) ? 0 : 1);
