/**
 * content-review.test.ts —— 教师端知识点讲解正文审核 API 集成测试（里程碑 11）。
 *
 * 覆盖：
 *   1. 权限矩阵：未登录 401 / student 403 / teacher 200；
 *   2. 列表：pending/approved/all 过滤、分页、模块过滤、搜索、状态计数与模块分布；
 *   3. 详情：完整 body_md + 知识点 meta + 图谱语境 edgeCount + 学生端可见性说明；
 *   4. PATCH：approve 幂等通过、return 退回 pending、edit 保存正文并自动 approved；
 *   5. SQL 语义：列表只含「有正文且未软删」的知识点。
 *
 * 跑法：export TEST_DATABASE_URL="postgres://user@host:5432/teacher_who_test"
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { asUser, seedUser } from "./helpers.js";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "../../..");

interface ReviewListBody {
  items: Array<{
    knowledgeId: number;
    key: string;
    name: string;
    moduleName: string;
    review_status: string;
    edgeCount: number;
  }>;
  total: number;
  counts: { pending: number; approved: number; total: number };
  modules: Array<{ moduleName: string; total: number; pending: number; approved: number }>;
}

describe.skipIf(!TEST_DATABASE_URL)("教师端讲解正文审核 API", () => {
  let client: pg.Client;
  let app: FastifyInstance;
  let teacherId: number;
  let studentId: number;

  beforeAll(async () => {
    client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    const env = { ...process.env, DATABASE_URL: TEST_DATABASE_URL };
    execFileSync(join(repoRoot, "node_modules/.bin/tsx"), [join(repoRoot, "db/migrations/migrate.ts")], {
      env,
      stdio: "pipe",
    });
    app = await buildApp({ databaseUrl: TEST_DATABASE_URL! });
  }, 60_000);

  beforeEach(async () => {
    await client.query(
      'TRUNCATE student_answer, student_exploration, teacher_student, "user", question_knowledge_relevance, question_knowledge, question, knowledge_edge, knowledge_point, graph RESTART IDENTITY CASCADE',
    );
    await client.query("INSERT INTO graph (key, meta) VALUES ('g1', '{\"role\":\"primary\"}')");
    await client.query(
      `INSERT INTO knowledge_point (key, meta) VALUES
        ('kp-a', '{"name":"集合的交并补运算","module":"sets","moduleName":"集合模块","description":"交集、并集、补集"}'),
        ('kp-b', '{"name":"复数四则运算","module":"complex","moduleName":"复数模块","description":"复数加减乘除"}'),
        ('kp-c', '{"name":"充分条件","module":"logic","moduleName":"集合模块","description":"条件关系"}'),
        ('kp-d', '{"name":"无正文节点","module":"misc","moduleName":"其他","description":"不应进入审核列表"}')`,
    );
    // 图谱语境：kp-a 有一条未过期边；kp-b 的边已过期，不计入 edgeCount。
    await client.query("INSERT INTO knowledge_edge (graph_id, src, dst, weight) VALUES (1, 1, 2, 1), (1, 2, 3, 1)");
    await client.query("UPDATE knowledge_edge SET \"end\" = now() WHERE graph_id = 1 AND src = 2 AND dst = 3");
    await client.query(
      `INSERT INTO knowledge_content (knowledge_id, body_md, source, review_status) VALUES
        (1, '## 集合讲解\n\n交集取公共部分。', 'ai', 'pending'),
        (2, '## 复数讲解\n\ni^2 = -1。', 'teacher', 'approved'),
        (3, '## 条件讲解\n\n充分条件能推出结论。', 'ai', 'pending')`,
    );
    teacherId = await seedUser(client, { username: "teacher1", role: "teacher" });
    studentId = await seedUser(client, { username: "student1", role: "student" });
  });

  afterAll(async () => {
    await app.close();
    await client.end();
  });

  it("权限矩阵：未登录 401 / student 403 / teacher 200", async () => {
    const anonymous = await app.inject({ method: "GET", url: "/api/graphs/primary/content-review" });
    expect(anonymous.statusCode).toBe(401);

    const asStudent = await app.inject({
      ...asUser(studentId, "student"),
      method: "GET",
      url: "/api/graphs/primary/content-review",
    });
    expect(asStudent.statusCode).toBe(403);

    const asTeacher = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "GET",
      url: "/api/graphs/primary/content-review",
    });
    expect(asTeacher.statusCode).toBe(200);
  });

  it("列表默认 pending，返回状态计数、模块分布与图谱语境 edgeCount", async () => {
    const response = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "GET",
      url: "/api/graphs/primary/content-review",
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as ReviewListBody;
    expect(body.total).toBe(2);
    expect(body.items.map((item) => item.key).sort()).toEqual(["kp-a", "kp-c"]);
    expect(body.counts).toEqual({ pending: 2, approved: 1, total: 3 });
    // kp-a 的未过期边计入；kp-c 只有一条已过期边，不计入。
    expect(body.items.find((item) => item.key === "kp-a")?.edgeCount).toBe(1);
    expect(body.items.find((item) => item.key === "kp-c")?.edgeCount).toBe(0);
    const setsModule = body.modules.find((module) => module.moduleName === "集合模块");
    expect(setsModule).toMatchObject({ total: 2, pending: 2, approved: 0 });
  });

  it("列表支持 status=all、分页、模块过滤与搜索", async () => {
    const all = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "GET",
      url: "/api/graphs/primary/content-review?status=all&page=2&pageSize=2",
    });
    expect(all.statusCode).toBe(200);
    const allBody = all.json() as ReviewListBody;
    expect(allBody.total).toBe(3);
    expect(allBody.items).toHaveLength(1);

    const moduleFiltered = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "GET",
      url: `/api/graphs/primary/content-review?status=all&module=${encodeURIComponent("集合模块")}`,
    });
    const moduleBody = moduleFiltered.json() as ReviewListBody;
    expect(moduleBody.total).toBe(2);
    expect(moduleBody.items.every((item) => item.moduleName === "集合模块")).toBe(true);

    const searched = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "GET",
      url: `/api/graphs/primary/content-review?status=all&search=${encodeURIComponent("复数")}`,
    });
    const searchBody = searched.json() as ReviewListBody;
    expect(searchBody.total).toBe(1);
    expect(searchBody.items[0]?.key).toBe("kp-b");
  });

  it("详情返回完整正文、meta 与学生端可见性说明；无正文知识点 404", async () => {
    const response = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "GET",
      url: "/api/graphs/primary/content-review/1",
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      body_md: string;
      name: string;
      moduleName: string;
      edgeCount: number;
      review_status: string;
      studentVisibilityNote: string;
    };
    expect(body.body_md).toContain("集合讲解");
    expect(body.name).toBe("集合的交并补运算");
    expect(body.moduleName).toBe("集合模块");
    expect(body.edgeCount).toBe(1);
    expect(body.review_status).toBe("pending");
    expect(body.studentVisibilityNote).toContain("学生端当前可见所有已入库正文");

    const missing = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "GET",
      url: "/api/graphs/primary/content-review/4",
    });
    expect(missing.statusCode).toBe(404);
    expect((missing.json() as { error: { code: string } }).error.code).toBe("CONTENT_NOT_FOUND");
  });

  it("PATCH：approve 通过、return 退回、edit 保存并自动 approved", async () => {
    const approve = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "PATCH",
      url: "/api/graphs/primary/content-review/1",
      payload: { action: "approve" },
    });
    expect(approve.statusCode).toBe(200);
    expect((approve.json() as { review_status: string }).review_status).toBe("approved");

    // 重复通过幂等，仍是 200/approved。
    const approveAgain = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "PATCH",
      url: "/api/graphs/primary/content-review/1",
      payload: { action: "approve" },
    });
    expect(approveAgain.statusCode).toBe(200);
    expect((approveAgain.json() as { review_status: string }).review_status).toBe("approved");

    const edited = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "PATCH",
      url: "/api/graphs/primary/content-review/3",
      payload: { action: "edit", body_md: "## 条件讲解（教师修订）\n\n充分条件与必要条件要分清。" },
    });
    expect(edited.statusCode).toBe(200);
    const editedBody = edited.json() as { body_md: string; review_status: string; source: string };
    expect(editedBody.body_md).toContain("教师修订");
    expect(editedBody.review_status).toBe("approved");
    // source 保留原始 provenance：AI 起草经教师修订仍记录 ai。
    expect(editedBody.source).toBe("ai");

    const returned = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "PATCH",
      url: "/api/graphs/primary/content-review/2",
      payload: { action: "return" },
    });
    expect(returned.statusCode).toBe(200);
    expect((returned.json() as { review_status: string }).review_status).toBe("pending");

    const dbRow = await client.query("SELECT review_status FROM knowledge_content WHERE knowledge_id = 2");
    expect(dbRow.rows[0]).toEqual({ review_status: "pending" });
  });
});
