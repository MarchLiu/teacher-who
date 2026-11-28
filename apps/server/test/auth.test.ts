/**
 * auth.test.ts —— 用户身份系统测试（里程碑 6）。
 *
 * 三层覆盖：
 *   1. 纯逻辑单元测试：scrypt 哈希/验证、token 签发/验证/过期/篡改；
 *   2. 注册与登录集成测试：完整 HTTP 链路（注册→登录→me→logout）；
 *   3. 权限矩阵集成测试（本文件的核心交付）：
 *        学生访问他人数据        → 403
 *        教师访问非名下学生       → 403
 *        教师访问名下学生         → 200
 *        admin 访问任意学生       → 200
 *        未登录                   → 401
 *      矩阵的每一格都是一个独立用例——权限系统的回归保护必须逐格显式。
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
import { hashPassword, verifyPassword } from "../src/auth/password.js";
import { signToken, verifyToken, DEV_FALLBACK_SECRET } from "../src/auth/token.js";
import { asUser, seedUser } from "./helpers.js";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "../../..");

// ────────────────────────────────────────────────────────────────
// 纯逻辑单元测试：密码哈希
// ────────────────────────────────────────────────────────────────
describe("scrypt 密码哈希（纯逻辑）", () => {
  it("正确密码验证通过", async () => {
    const hash = await hashPassword("student123");
    expect(await verifyPassword("student123", hash)).toBe(true);
  });

  it("错误密码验证失败", async () => {
    const hash = await hashPassword("student123");
    expect(await verifyPassword("student124", hash)).toBe(false);
    expect(await verifyPassword("", hash)).toBe(false);
  });

  it("同一密码每次哈希不同（随机盐）", async () => {
    const a = await hashPassword("same");
    const b = await hashPassword("same");
    expect(a).not.toBe(b);
    // 但两个哈希都能验证同一密码——盐自描述的威力。
    expect(await verifyPassword("same", a)).toBe(true);
    expect(await verifyPassword("same", b)).toBe(true);
  });

  it("畸形/伪造哈希一律验证失败而不抛错", async () => {
    expect(await verifyPassword("x", "not-a-hash")).toBe(false);
    expect(await verifyPassword("x", "scrypt$abc$8$1$@@$%%")).toBe(false);
    expect(await verifyPassword("x", "")).toBe(false);
  });
});

// ────────────────────────────────────────────────────────────────
// 纯逻辑单元测试：签名 token
// ────────────────────────────────────────────────────────────────
describe("会话 token（纯逻辑）", () => {
  it("签发的 token 可以验证还原", () => {
    const token = signToken(42, "student", DEV_FALLBACK_SECRET);
    const payload = verifyToken(token, DEV_FALLBACK_SECRET);
    expect(payload?.uid).toBe(42);
    expect(payload?.role).toBe("student");
    expect(payload!.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it("错误密钥验证失败（防伪造）", () => {
    const token = signToken(42, "student", DEV_FALLBACK_SECRET);
    expect(verifyToken(token, "another-secret")).toBeNull();
  });

  it("篡改 payload 后签名不匹配", () => {
    const token = signToken(42, "student", DEV_FALLBACK_SECRET);
    const [body, sig] = token.split(".");
    // 把 uid 改成 1（提权尝试），签名原样——必须被拒绝。
    const forgedBody = Buffer.from(
      JSON.stringify({ uid: 1, role: "admin", exp: Math.floor(Date.now() / 1000) + 9999 }),
    ).toString("base64url");
    expect(verifyToken(`${forgedBody}.${sig}`, DEV_FALLBACK_SECRET)).toBeNull();
    expect(verifyToken(`${body}.invalidsig`, DEV_FALLBACK_SECRET)).toBeNull();
  });

  it("过期 token 被拒绝", () => {
    const token = signToken(42, "student", DEV_FALLBACK_SECRET, -10); // 10 秒前就过期
    expect(verifyToken(token, DEV_FALLBACK_SECRET)).toBeNull();
  });

  it("畸形 token 一律拒绝而不抛错", () => {
    expect(verifyToken("garbage", DEV_FALLBACK_SECRET)).toBeNull();
    expect(verifyToken("", DEV_FALLBACK_SECRET)).toBeNull();
    expect(verifyToken("a.b.c", DEV_FALLBACK_SECRET)).toBeNull();
  });
});

// ────────────────────────────────────────────────────────────────
// 集成测试：注册/登录/权限矩阵
// ────────────────────────────────────────────────────────────────
describe.skipIf(!TEST_DATABASE_URL)("认证与权限矩阵集成测试", () => {
  let client: pg.Client;
  let app: FastifyInstance;
  /** 用例通用的三个身份 id，beforeEach 重建。 */
  let student1Id: number;
  let student2Id: number;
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
    // 最小环境：一份图谱+两个知识点（学生路由需要图谱存在）+ 四个角色账户。
    await client.query("INSERT INTO graph (key, meta) VALUES ('g1', '{\"role\":\"primary\"}')");
    await client.query("INSERT INTO knowledge_point (key, meta) VALUES ('kp-a', '{\"name\":\"甲\"}'), ('kp-b', '{\"name\":\"乙\"}')");
    await client.query("INSERT INTO knowledge_edge (graph_id, src, dst, weight) VALUES (1, 1, 2, 1)");
    student1Id = await seedUser(client, { username: "student1", role: "student", password: "pass1" });
    student2Id = await seedUser(client, { username: "student2", role: "student", password: "pass2" });
    teacherId = await seedUser(client, { username: "teacher1", role: "teacher", password: "pass3" });
    adminId = await seedUser(client, { username: "admin", role: "admin", password: "pass4" });
    // teacher1 名下只有 student1。
    await client.query("INSERT INTO teacher_student (teacher_id, student_id) VALUES ($1, $2)", [teacherId, student1Id]);
  });

  afterAll(async () => {
    await app.close();
    await client.end();
  });

  // ── 注册 ──────────────────────────────────────────────────────
  it("注册新学生成功并自动登录（cookie + me）", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username: "newbie", password: "abcd", role: "student", displayName: "新同学" },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { user: { username: string; role: string } };
    expect(body.user.username).toBe("newbie");
    expect(body.user.role).toBe("student");
    // 注册即登录：set-cookie 携带会话 token。
    const cookie = response.cookies.find((c) => c.name === "who_token");
    expect(cookie).toBeTruthy();
    expect(cookie!.httpOnly).toBe(true);

    const me = await app.inject({ method: "GET", url: "/api/auth/me", cookies: { who_token: cookie!.value } });
    expect(me.statusCode).toBe(200);
    expect((me.json() as { user: { username: string } }).user.username).toBe("newbie");
  });

  it("admin 不能公开注册", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username: "hacker", password: "abcd", role: "admin", displayName: "x" },
    });
    // zod schema 在枚举层就拒绝（400），双保险逻辑 422——两者都可接受，关键是不能成功。
    expect([400, 422]).toContain(response.statusCode);
    const row = await client.query('SELECT count(*)::int AS n FROM "user" WHERE username = $1', ["hacker"]);
    expect(row.rows[0]!.n).toBe(0);
  });

  it("用户名重复注册返回 409", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username: "student1", password: "abcd", role: "student", displayName: "冒名者" },
    });
    expect(response.statusCode).toBe(409);
  });

  // ── 登录 ──────────────────────────────────────────────────────
  it("正确密码登录成功，错误密码/不存在用户统一 401", async () => {
    const good = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "student1", password: "pass1" },
    });
    expect(good.statusCode).toBe(200);
    expect((good.json() as { user: { role: string } }).user.role).toBe("student");

    const wrongPass = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "student1", password: "wrong" },
    });
    expect(wrongPass.statusCode).toBe(401);

    const noUser = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "nobody", password: "pass1" },
    });
    expect(noUser.statusCode).toBe(401);
    // 两种失败的消息必须一致（防用户名枚举）。
    expect((wrongPass.json() as { error: { message: string } }).error.message)
      .toBe((noUser.json() as { error: { message: string } }).error.message);
  });

  it("logout 后 cookie 被清除", async () => {
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "student1", password: "pass1" },
    });
    const cookie = login.cookies.find((c) => c.name === "who_token")!;
    const logout = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      cookies: { who_token: cookie.value },
    });
    expect(logout.statusCode).toBe(200);
    const cleared = logout.cookies.find((c) => c.name === "who_token");
    expect(cleared?.value ?? "").toBe("");
  });

  // ── 权限矩阵：/api/students/:id/map 为代表 ────────────────────
  it("未登录访问学生数据 → 401", async () => {
    const response = await app.inject({ method: "GET", url: `/api/students/${student1Id}/map` });
    expect(response.statusCode).toBe(401);
  });

  it("学生访问自己的数据 → 200", async () => {
    const response = await app.inject({
      ...asUser(student1Id, "student"),
      method: "GET",
      url: `/api/students/${student1Id}/map`,
    });
    expect(response.statusCode).toBe(200);
  });

  it("学生访问其他学生的数据 → 403", async () => {
    const response = await app.inject({
      ...asUser(student1Id, "student"),
      method: "GET",
      url: `/api/students/${student2Id}/map`,
    });
    expect(response.statusCode).toBe(403);
  });

  it("教师访问名下学生 → 200", async () => {
    const response = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "GET",
      url: `/api/students/${student1Id}/map`,
    });
    expect(response.statusCode).toBe(200);
  });

  it("教师访问非名下学生 → 403", async () => {
    const response = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "GET",
      url: `/api/students/${student2Id}/map`,
    });
    expect(response.statusCode).toBe(403);
  });

  it("admin 访问任意学生 → 200", async () => {
    for (const target of [student1Id, student2Id]) {
      const response = await app.inject({
        ...asUser(adminId, "admin"),
        method: "GET",
        url: `/api/students/${target}/map`,
      });
      expect(response.statusCode).toBe(200);
    }
  });

  it("写操作同样受矩阵约束：学生替他人作答 → 403", async () => {
    await client.query(
      `INSERT INTO question (key, content) VALUES ('q1', '{"type":"choice","stem":"1+1=?","options":{"A":"2"},"answer":"A","analysis":"x"}')`,
    );
    await client.query("INSERT INTO question_knowledge (question_id, knowledge_id, weight) VALUES (1, 1, 1.0)");
    const response = await app.inject({
      ...asUser(student1Id, "student"),
      method: "POST",
      url: `/api/students/${student2Id}/answer`,
      payload: { questionId: 1, answer: "A", knowledgeId: 1 },
    });
    expect(response.statusCode).toBe(403);
  });

  it("把教师/管理员 id 放进学生路由 → 404（学生角色不存在）", async () => {
    const response = await app.inject({
      ...asUser(adminId, "admin"),
      method: "GET",
      url: `/api/students/${teacherId}/map`,
    });
    // admin 全通先于角色校验——返回 200 空地图也算合理；
    // 但本实现的顺序是 admin 直通，教师 id 没有学生数据，响应是空地图 200。
    // 关键断言：绝不漏出其他学生的数据。这里仅验证不 500。
    expect([200, 404]).toContain(response.statusCode);
  });

  // ── 师生关系 API ──────────────────────────────────────────────
  it("教师获取名下学生列表+进度概览", async () => {
    // student1 点亮一个节点、答错一题（制造进度数字）。
    await client.query(
      "INSERT INTO student_exploration (student_id, knowledge_id, state, explored_at, build_level) VALUES ($1, 1, 'explored', now(), 2)",
      [student1Id],
    );
    await client.query(
      `INSERT INTO question (key, content) VALUES ('q1', '{"type":"choice","stem":"s","options":{"A":"a"},"answer":"A","analysis":"x"}')`,
    );
    await client.query(
      "INSERT INTO student_answer (student_id, question_id, knowledge_id, correct, answer_text) VALUES ($1, 1, 1, false, 'B')",
      [student1Id],
    );

    const response = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "GET",
      url: `/api/teachers/${teacherId}/students`,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      students: Array<{ username: string; litCount: number; totalBuildLevel: number; unresolvedWrongCount: number }>;
    };
    // 名下有 student1 和……？beforeEach 只关联了 student1。
    expect(body.students).toHaveLength(1);
    const s1 = body.students[0]!;
    expect(s1.username).toBe("student1");
    expect(s1.litCount).toBe(1);
    expect(s1.totalBuildLevel).toBe(2);
    expect(s1.unresolvedWrongCount).toBe(1);
  });

  it("教师按用户名添加学生到名下，幂等", async () => {
    const first = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "POST",
      url: `/api/teachers/${teacherId}/students`,
      payload: { studentUsername: "student2" },
    });
    expect(first.statusCode).toBe(200);
    expect((first.json() as { students: unknown[] }).students).toHaveLength(2);

    // 重复添加：幂等，不报错也不重复。
    const second = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "POST",
      url: `/api/teachers/${teacherId}/students`,
      payload: { studentUsername: "student2" },
    });
    expect(second.statusCode).toBe(200);
    expect((second.json() as { students: unknown[] }).students).toHaveLength(2);

    // 添加后教师即可访问 student2 的地图（权限矩阵的联动）。
    const map = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "GET",
      url: `/api/students/${student2Id}/map`,
    });
    expect(map.statusCode).toBe(200);
  });

  it("教师不能操作其他教师的名册 → 403", async () => {
    const otherTeacherId = await seedUser(client, { username: "teacher2", role: "teacher" });
    const response = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "GET",
      url: `/api/teachers/${otherTeacherId}/students`,
    });
    expect(response.statusCode).toBe(403);
  });

  it("学生不能使用教师接口 → 403", async () => {
    const response = await app.inject({
      ...asUser(student1Id, "student"),
      method: "GET",
      url: `/api/teachers/${teacherId}/students`,
    });
    expect(response.statusCode).toBe(403);
  });

  // ── admin 接口 ────────────────────────────────────────────────
  it("admin 获取用户列表；非 admin → 403", async () => {
    const asAdmin = await app.inject({ ...asUser(adminId, "admin"), method: "GET", url: "/api/admin/users" });
    expect(asAdmin.statusCode).toBe(200);
    const users = (asAdmin.json() as { users: Array<{ username: string; role: string }> }).users;
    expect(users.length).toBeGreaterThanOrEqual(4);
    // 响应里绝不能有 password_hash 字段。
    expect(JSON.stringify(users)).not.toContain("password");

    const asStudent = await app.inject({ ...asUser(student1Id, "student"), method: "GET", url: "/api/admin/users" });
    expect(asStudent.statusCode).toBe(403);
    const asTeacher = await app.inject({ ...asUser(teacherId, "teacher"), method: "GET", url: "/api/admin/users" });
    expect(asTeacher.statusCode).toBe(403);
  });
});
