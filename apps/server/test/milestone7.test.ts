/**
 * milestone7.test.ts —— 里程碑 7 集成与单元测试。
 *
 * 覆盖三块：
 *   1. 孤岛检测纯函数（connectedComponents）：
 *      环、自环、w=0、多分量、单节点分量、稳定排序；
 *   2. 图谱编辑器 CRUD 集成测试（真实 PostgreSQL）：
 *      节点/边增删改、软删级联、复活边、版本递增、相关度重算行数、权限矩阵；
 *   3. 教师详情/移除学生 + 管理员后台（角色/密码/停用/统计）权限与语义。
 *
 * 跑法：export TEST_DATABASE_URL="postgres://user@host:5432/teacher_who_test"
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { buildApp } from "../src/app.js";
import type { FastifyInstance } from "fastify";
import { asUser, seedUser } from "./helpers.js";
import { connectedComponents } from "../src/graph/components.js";
import { verifyPassword } from "../src/auth/password.js";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "../../..");

// ────────────────────────────────────────────────────────────────
// 纯函数：连通分量（孤岛检测）
// ────────────────────────────────────────────────────────────────
describe("connectedComponents 孤岛检测（纯函数）", () => {
  const node = (id: number) => ({ id, key: `k${id}`, name: `n${id}`, moduleName: "m" });

  it("空图没有分量", () => {
    expect(connectedComponents([], [])).toEqual([]);
  });

  it("单节点自成大小为 1 的孤岛", () => {
    const result = connectedComponents([node(1)], []);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ index: 1, size: 1 });
  });

  it("无向连通：反向边也连通", () => {
    // 边只存 1→2，但连通性按无向理解。
    const result = connectedComponents([node(1), node(2)], [{ src: 1, dst: 2, weight: 0.5 }]);
    expect(result).toHaveLength(1);
    expect(result[0]!.size).toBe(2);
  });

  it("w=0 视为无边：不连通", () => {
    const result = connectedComponents([node(1), node(2)], [{ src: 1, dst: 2, weight: 0 }]);
    expect(result).toHaveLength(2);
    expect(result.every((c) => c.size === 1)).toBe(true);
  });

  it("自环不产生连通效果", () => {
    const result = connectedComponents([node(1), node(2)], [{ src: 1, dst: 1, weight: 1 }]);
    expect(result).toHaveLength(2);
  });

  it("环图合并为单一分量", () => {
    const nodes = [node(1), node(2), node(3)];
    const edges = [
      { src: 1, dst: 2, weight: 1 },
      { src: 2, dst: 3, weight: 1 },
      { src: 3, dst: 1, weight: 1 },
    ];
    const result = connectedComponents(nodes, edges);
    expect(result).toHaveLength(1);
    expect(result[0]!.size).toBe(3);
  });

  it("多分量按大小降序、index 连续编号、分量内节点按 id 升序", () => {
    // 分量 A：{3,4,5}；分量 B：{1,2}；分量 C：{6}（孤岛）。
    const nodes = [node(1), node(2), node(3), node(4), node(5), node(6)];
    const edges = [
      { src: 1, dst: 2, weight: 1 },
      { src: 3, dst: 4, weight: 1 },
      { src: 4, dst: 5, weight: 1 },
    ];
    const result = connectedComponents(nodes, edges);
    expect(result.map((c) => [c.index, c.size])).toEqual([
      [1, 3],
      [2, 2],
      [3, 1],
    ]);
    expect(result[0]!.nodes.map((n) => n.id)).toEqual([3, 4, 5]);
    expect(result[2]!.nodes[0]!.id).toBe(6);
  });

  it("引用不存在节点的边被忽略而不抛错（脏数据防御）", () => {
    const result = connectedComponents([node(1)], [{ src: 1, dst: 999, weight: 1 }]);
    expect(result).toHaveLength(1);
    expect(result[0]!.size).toBe(1);
  });
});

// ────────────────────────────────────────────────────────────────
// 集成测试：编辑器 CRUD / 教师详情 / 管理员后台
// ────────────────────────────────────────────────────────────────
describe.skipIf(!TEST_DATABASE_URL)("里程碑 7 集成测试", () => {
  let client: pg.Client;
  let app: FastifyInstance;
  let student1Id: number;
  let teacherId: number;
  let adminId: number;

  beforeAll(async () => {
    client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    const env = { ...process.env, DATABASE_URL: TEST_DATABASE_URL };
    const migrateScript = join(repoRoot, "db/migrations/migrate.ts");
    const tsxBin = join(repoRoot, "node_modules/.bin/tsx");
    execFileSync(tsxBin, [migrateScript], { env, stdio: "pipe" });
    app = await buildApp({ databaseUrl: TEST_DATABASE_URL! });
  }, 60_000);

  beforeEach(async () => {
    await client.query(
      'TRUNCATE student_answer, student_exploration, teacher_student, "user", question_knowledge_relevance, question_knowledge, question, knowledge_edge, knowledge_point, graph RESTART IDENTITY CASCADE',
    );
    // 最小图谱：4 点 2 边——{1,2} 连通、{3} 孤岛（4 只有 w=0 边，也是孤岛）。
    await client.query("INSERT INTO graph (key, meta) VALUES ('g1', '{\"role\":\"primary\"}')");
    await client.query(
      "INSERT INTO knowledge_point (key, meta) VALUES ('kp-a', '{\"name\":\"甲\",\"module\":\"m1\",\"moduleName\":\"模块一\"}'), ('kp-b', '{\"name\":\"乙\"}'), ('kp-c', '{\"name\":\"丙\"}'), ('kp-d', '{\"name\":\"丁\"}')",
    );
    await client.query("INSERT INTO knowledge_edge (graph_id, src, dst, weight) VALUES (1, 1, 2, 0.8), (1, 3, 4, 0)");
    // 一道题挂在知识点 1 上——编辑后重算行数应非零。
    await client.query(
      `INSERT INTO question (key, content) VALUES ('q1', '{"type":"choice","stem":"1+1=?","options":{"A":"2"},"answer":"A","analysis":"x"}')`,
    );
    await client.query("INSERT INTO question_knowledge (question_id, knowledge_id, weight) VALUES (1, 1, 1.0)");
    student1Id = await seedUser(client, { username: "student1", role: "student", password: "pass1" });
    teacherId = await seedUser(client, { username: "teacher1", role: "teacher", password: "pass3" });
    adminId = await seedUser(client, { username: "admin", role: "admin", password: "pass4" });
    await client.query("INSERT INTO teacher_student (teacher_id, student_id) VALUES ($1, $2)", [teacherId, student1Id]);
  });

  afterAll(async () => {
    await app.close();
    await client.end();
  });

  // ── 编辑器读取 + 孤岛视图 ─────────────────────────────────────
  it("教师读取编辑器状态：节点/边/连通分量齐全", async () => {
    const response = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "GET",
      url: "/api/graphs/g1/editor",
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      graph: { version: number };
      nodes: Array<{ key: string; edgeCount: number }>;
      edges: Array<{ weight: number }>;
      components: Array<{ size: number }>;
    };
    expect(body.nodes).toHaveLength(4);
    expect(body.edges).toHaveLength(2);
    // 分量：{1,2} 大小 2；3 与 4 各自孤岛（w=0 不连通）。
    expect(body.components.map((c) => c.size).sort((a, b) => b - a)).toEqual([2, 1, 1]);
    // 孤岛端点与编辑器共享同一套连通性数据。
    const islands = await app.inject({ ...asUser(teacherId, "teacher"), method: "GET", url: "/api/graphs/g1/islands" });
    expect(islands.statusCode).toBe(200);
    expect((islands.json() as { components: unknown[] }).components).toHaveLength(3);
  });

  it("编辑器权限矩阵：学生 403 / 未登录 401 / admin 200", async () => {
    const asStudent = await app.inject({ ...asUser(student1Id, "student"), method: "GET", url: "/api/graphs/g1/editor" });
    expect(asStudent.statusCode).toBe(403);
    const anonymous = await app.inject({ method: "GET", url: "/api/graphs/g1/editor" });
    expect(anonymous.statusCode).toBe(401);
    const asAdmin = await app.inject({ ...asUser(adminId, "admin"), method: "GET", url: "/api/graphs/g1/editor" });
    expect(asAdmin.statusCode).toBe(200);
  });

  // ── 节点 CRUD ─────────────────────────────────────────────────
  it("新建节点 → version+1 且触发相关度重算", async () => {
    const before = await client.query("SELECT version FROM graph WHERE key = 'g1'");
    const response = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "POST",
      url: "/api/graphs/g1/nodes",
      payload: { key: "kp-new", name: "新考点", module: "m2", moduleName: "模块二", description: "说明", frequencyCount: 3 },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { version: number; recomputedRows: number };
    expect(body.version).toBe(Number(before.rows[0]!.version) + 1);
    expect(body.recomputedRows).toBeGreaterThan(0);
    const row = await client.query("SELECT key, meta FROM knowledge_point WHERE key = 'kp-new'");
    expect(row.rows[0]!.meta.name).toBe("新考点");
    expect(row.rows[0]!.meta.frequency.count).toBe(3);
  });

  it("重复 key 新建 → 409；编辑不存在的节点 → 404", async () => {
    const dup = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "POST",
      url: "/api/graphs/g1/nodes",
      payload: { key: "kp-a", name: "撞名" },
    });
    expect(dup.statusCode).toBe(409);
    const missing = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "PATCH",
      url: "/api/graphs/g1/nodes/999",
      payload: { name: "x" },
    });
    expect(missing.statusCode).toBe(404);
  });

  it("编辑节点：PATCH 语义只改传入字段，其余 meta 保留", async () => {
    const response = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "PATCH",
      url: "/api/graphs/g1/nodes/1",
      payload: { name: "甲改", description: "新说明" },
    });
    expect(response.statusCode).toBe(200);
    const row = await client.query("SELECT meta FROM knowledge_point WHERE id = 1");
    expect(row.rows[0]!.meta.name).toBe("甲改");
    expect(row.rows[0]!.meta.description).toBe("新说明");
    expect(row.rows[0]!.meta.module).toBe("m1"); // 未传不动
  });

  it("删除节点是软删：节点 end 落时间戳、关联边级联软删、历史不动", async () => {
    const response = await app.inject({ ...asUser(teacherId, "teacher"), method: "DELETE", url: "/api/graphs/g1/nodes/1" });
    expect(response.statusCode).toBe(200);
    const point = await client.query('SELECT "end" FROM knowledge_point WHERE id = 1');
    expect(point.rows[0]!.end).not.toBeNull();
    // 边 1→2 级联软删；边 3→4 不受影响。
    const edges = await client.query('SELECT src, dst, "end" FROM knowledge_edge ORDER BY src');
    expect(edges.rows[0]!.end).not.toBeNull();
    expect(edges.rows[1]!.end).toBeNull();
    // 编辑器视野中节点消失。
    const state = await app.inject({ ...asUser(teacherId, "teacher"), method: "GET", url: "/api/graphs/g1/editor" });
    expect((state.json() as { nodes: unknown[] }).nodes).toHaveLength(3);
  });

  // ── 边 CRUD ───────────────────────────────────────────────────
  it("创建边：成功；重复创建 → 409；自环 → 422", async () => {
    const created = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "POST",
      url: "/api/graphs/g1/editor-edges",
      payload: { src: 2, dst: 3, weight: 0.6, relation: "prerequisite", rationale: "先修" },
    });
    expect(created.statusCode).toBe(200);
    const row = await client.query("SELECT weight, meta FROM knowledge_edge WHERE src = 2 AND dst = 3");
    expect(Number(row.rows[0]!.weight)).toBeCloseTo(0.6);
    expect(row.rows[0]!.meta.relation).toBe("prerequisite");

    const dup = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "POST",
      url: "/api/graphs/g1/editor-edges",
      payload: { src: 2, dst: 3, weight: 0.5, relation: "related", rationale: "" },
    });
    expect(dup.statusCode).toBe(409);

    const selfLoop = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "POST",
      url: "/api/graphs/g1/editor-edges",
      payload: { src: 2, dst: 2, weight: 0.5, relation: "related", rationale: "" },
    });
    expect(selfLoop.statusCode).toBe(422);
  });

  it("权重越界被 zod 拒绝（>1 或 <0 都 400）", async () => {
    for (const weight of [1.2, -0.1]) {
      const response = await app.inject({
        ...asUser(teacherId, "teacher"),
        method: "POST",
        url: "/api/graphs/g1/editor-edges",
        payload: { src: 2, dst: 3, weight, relation: "related", rationale: "" },
      });
      expect(response.statusCode).toBe(400);
    }
  });

  it("编辑边权重/类型；删除边软删后可复活重建", async () => {
    const updated = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "PATCH",
      url: "/api/graphs/g1/editor-edges/1/2",
      payload: { weight: 0.3, relation: "prerequisite", rationale: "更新依据" },
    });
    expect(updated.statusCode).toBe(200);
    let row = await client.query("SELECT weight, meta FROM knowledge_edge WHERE src = 1 AND dst = 2");
    expect(Number(row.rows[0]!.weight)).toBeCloseTo(0.3);

    const deleted = await app.inject({ ...asUser(teacherId, "teacher"), method: "DELETE", url: "/api/graphs/g1/editor-edges/1/2" });
    expect(deleted.statusCode).toBe(200);
    row = await client.query('SELECT "end" FROM knowledge_edge WHERE src = 1 AND dst = 2');
    expect(row.rows[0]!.end).not.toBeNull();

    // 同一三元组再次创建：复活旧行（唯一约束决定不能插新行）。
    const revived = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "POST",
      url: "/api/graphs/g1/editor-edges",
      payload: { src: 1, dst: 2, weight: 0.9, relation: "related", rationale: "复活" },
    });
    expect(revived.statusCode).toBe(200);
    row = await client.query('SELECT weight, "end" FROM knowledge_edge WHERE src = 1 AND dst = 2');
    expect(row.rows[0]!.end).toBeNull();
    expect(Number(row.rows[0]!.weight)).toBeCloseTo(0.9);
    const count = await client.query("SELECT count(*)::int AS n FROM knowledge_edge WHERE src = 1 AND dst = 2");
    expect(count.rows[0]!.n).toBe(1);
  });

  it("编辑不存在的图谱 → 404", async () => {
    const response = await app.inject({ ...asUser(teacherId, "teacher"), method: "GET", url: "/api/graphs/nope/editor" });
    expect(response.statusCode).toBe(404);
  });

  // ── 教师：详情 + 移除学生 ─────────────────────────────────────
  it("教师查看名下学生详情：概览/错题分布/近期作答", async () => {
    await client.query(
      "INSERT INTO student_exploration (student_id, knowledge_id, state, explored_at, build_level) VALUES ($1, 1, 'explored', now(), 2), ($1, 2, 'mastered', now(), 5)",
      [student1Id],
    );
    await client.query(
      "INSERT INTO student_answer (student_id, question_id, knowledge_id, correct, answer_text) VALUES ($1, 1, 1, false, 'B'), ($1, 1, 1, false, 'C')",
      [student1Id],
    );

    const response = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "GET",
      url: `/api/teachers/${teacherId}/students/${student1Id}`,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      overview: { litCount: number; masteredCount: number; totalNodes: number; unresolvedWrongCount: number; buildLevelDistribution: Record<string, number> };
      wrongStats: { total: number; unresolved: number };
      recentAnswers: Array<{ correct: boolean; answer: string }>;
    };
    expect(body.overview.litCount).toBe(2);
    expect(body.overview.masteredCount).toBe(1);
    expect(body.overview.totalNodes).toBe(4);
    expect(body.overview.unresolvedWrongCount).toBe(1); // 每 (question,knowledge) 一组
    expect(body.overview.buildLevelDistribution["5"]).toBe(1);
    expect(body.wrongStats.unresolved).toBe(1);
    expect(body.recentAnswers).toHaveLength(2);
    expect(body.recentAnswers[0]!.answer).toBe("C"); // 倒序最新在前
  });

  it("教师查看非名下学生详情 → 403；移除后详情也 403", async () => {
    const outsider = await seedUser(client, { username: "student2", role: "student" });
    const forbidden = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "GET",
      url: `/api/teachers/${teacherId}/students/${outsider}`,
    });
    expect(forbidden.statusCode).toBe(403);

    // 把 student1 移出名下：列表少一人，详情权限即刻丧失。
    const removed = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "DELETE",
      url: `/api/teachers/${teacherId}/students/${student1Id}`,
    });
    expect(removed.statusCode).toBe(200);
    expect((removed.json() as { students: unknown[] }).students).toHaveLength(0);
    const detail = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "GET",
      url: `/api/teachers/${teacherId}/students/${student1Id}`,
    });
    expect(detail.statusCode).toBe(403);
  });

  // ── 管理员后台 ────────────────────────────────────────────────
  it("admin 用户列表携带 disabledAt；学生/教师 403", async () => {
    const response = await app.inject({ ...asUser(adminId, "admin"), method: "GET", url: "/api/admin/users" });
    expect(response.statusCode).toBe(200);
    const users = (response.json() as { users: Array<{ username: string; disabledAt: string | null }> }).users;
    expect(users.find((u) => u.username === "student1")?.disabledAt).toBeNull();
    expect(JSON.stringify(users)).not.toContain("password");
    const asTeacher = await app.inject({ ...asUser(teacherId, "teacher"), method: "GET", url: "/api/admin/users" });
    expect(asTeacher.statusCode).toBe(403);
  });

  it("admin 改角色生效且即时反映到权限（token 旧角色失效）", async () => {
    // student1 被提升为 teacher 后，教师接口即刻可用——
    // 这是「每请求用数据库校准角色」的直接证据（token 里还是 student）。
    const patch = await app.inject({
      ...asUser(adminId, "admin"),
      method: "PATCH",
      url: `/api/admin/users/${student1Id}`,
      payload: { role: "teacher" },
    });
    expect(patch.statusCode).toBe(200);
    expect((patch.json() as { user: { role: string } }).user.role).toBe("teacher");

    // 用「student 身份签发的旧 token」访问编辑器——数据库说他是教师，应放行。
    const editor = await app.inject({ ...asUser(student1Id, "student"), method: "GET", url: "/api/graphs/g1/editor" });
    expect(editor.statusCode).toBe(200);
  });

  it("admin 停用用户：停用后无法登录、旧 token 立即失效；启用后恢复", async () => {
    const patch = await app.inject({
      ...asUser(adminId, "admin"),
      method: "PATCH",
      url: `/api/admin/users/${student1Id}`,
      payload: { disabled: true },
    });
    expect(patch.statusCode).toBe(200);
    expect((patch.json() as { user: { disabledAt: string | null } }).user.disabledAt).not.toBeNull();

    // 停用后正确密码也登不进。
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "student1", password: "pass1" },
    });
    expect(login.statusCode).toBe(403);

    // 旧 token 立即失效（每请求校准 disabled_at）。
    const map = await app.inject({ ...asUser(student1Id, "student"), method: "GET", url: `/api/students/${student1Id}/map` });
    expect(map.statusCode).toBe(401);

    // 启用恢复。
    await app.inject({
      ...asUser(adminId, "admin"),
      method: "PATCH",
      url: `/api/admin/users/${student1Id}`,
      payload: { disabled: false },
    });
    const relogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "student1", password: "pass1" },
    });
    expect(relogin.statusCode).toBe(200);
  });

  it("admin 不能停用/降权自己（防锁死）", async () => {
    const selfDisable = await app.inject({
      ...asUser(adminId, "admin"),
      method: "PATCH",
      url: `/api/admin/users/${adminId}`,
      payload: { disabled: true },
    });
    expect(selfDisable.statusCode).toBe(422);
    const selfDemote = await app.inject({
      ...asUser(adminId, "admin"),
      method: "PATCH",
      url: `/api/admin/users/${adminId}`,
      payload: { role: "teacher" },
    });
    expect(selfDemote.statusCode).toBe(422);
  });

  it("admin 重置密码后新密码可登录、旧密码失效", async () => {
    const reset = await app.inject({
      ...asUser(adminId, "admin"),
      method: "POST",
      url: `/api/admin/users/${student1Id}/password`,
      payload: { password: "newpass99" },
    });
    expect(reset.statusCode).toBe(200);
    // 响应不携带任何密码材料。
    expect(JSON.stringify(reset.json())).not.toContain("newpass99");

    const row = await client.query('SELECT password_hash FROM "user" WHERE id = $1', [student1Id]);
    expect(await verifyPassword("newpass99", row.rows[0]!.password_hash)).toBe(true);
    expect(await verifyPassword("pass1", row.rows[0]!.password_hash)).toBe(false);

    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "student1", password: "newpass99" },
    });
    expect(login.statusCode).toBe(200);
  });

  it("统计仪表盘数字与数据库一致", async () => {
    await client.query(
      "INSERT INTO student_answer (student_id, question_id, knowledge_id, correct, answer_text) VALUES ($1, 1, 1, true, 'A')",
      [student1Id],
    );
    const response = await app.inject({ ...asUser(adminId, "admin"), method: "GET", url: "/api/admin/stats" });
    expect(response.statusCode).toBe(200);
    const stats = response.json() as Record<string, number>;
    expect(stats.userTotal).toBe(3);
    expect(stats.studentCount).toBe(1);
    expect(stats.teacherCount).toBe(1);
    expect(stats.adminCount).toBe(1);
    expect(stats.questionCount).toBe(1);
    expect(stats.answerCount).toBe(1);
    expect(stats.knowledgePointCount).toBe(4);
    expect(stats.edgeCount).toBe(2);
    expect(stats.disabledCount).toBe(0);
  });

  it("空 PATCH 被 zod refine 拒绝", async () => {
    const response = await app.inject({
      ...asUser(adminId, "admin"),
      method: "PATCH",
      url: `/api/admin/users/${student1Id}`,
      payload: {},
    });
    expect(response.statusCode).toBe(400);
  });
});
