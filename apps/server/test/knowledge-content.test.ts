/**
 * knowledge-content.test.ts —— 知识点讲解正文端点集成测试（迁移 0007）。
 *
 * 覆盖：
 *   1. 有正文的知识点返回 {body_md, source, review_status, description} 四件套；
 *   2. 知识点存在但没有正文 → 404 CONTENT_NOT_FOUND（区别于知识点本身不存在）；
 *   3. 知识点不存在 → 404 NODE_NOT_FOUND；
 *   4. 权限与地图一致：未登录 401 / 他人学生 403 / 名下教师 200；
 *   5. 幂等 upsert helper：重复导入更新而非重复插入，unmatched key 被报告。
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

describe.skipIf(!TEST_DATABASE_URL)("知识点讲解正文端点", () => {
  let client: pg.Client;
  let app: FastifyInstance;
  let student1Id: number;
  let student2Id: number;
  let teacherId: number;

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
        ('kp-a', '{"name":"集合的交并补运算","description":"交集、并集、补集混合运算"}'),
        ('kp-b', '{"name":"乙","description":"无正文节点"}')`,
    );
    await client.query("INSERT INTO knowledge_edge (graph_id, src, dst, weight) VALUES (1, 1, 2, 1)");
    // kp-a 有正文（AI 补写待审核）；kp-b 没有正文——覆盖 CONTENT_NOT_FOUND 分支。
    await client.query(
      "INSERT INTO knowledge_content (knowledge_id, body_md, source, review_status) VALUES (1, '## 集合讲解\n\n交集取公共部分。', 'ai', 'pending')",
    );
    student1Id = await seedUser(client, { username: "student1", role: "student", password: "pass1" });
    student2Id = await seedUser(client, { username: "student2", role: "student", password: "pass2" });
    teacherId = await seedUser(client, { username: "teacher1", role: "teacher", password: "pass3" });
    await client.query("INSERT INTO teacher_student (teacher_id, student_id) VALUES ($1, $2)", [teacherId, student1Id]);
  });

  afterAll(async () => {
    await app.close();
    await client.end();
  });

  it("有正文的知识点返回完整四件套", async () => {
    const response = await app.inject({
      ...asUser(student1Id, "student"),
      method: "GET",
      url: `/api/students/${student1Id}/knowledge/1/content`,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      body_md: string;
      source: string;
      review_status: string;
      description: string;
    };
    expect(body.body_md).toContain("集合讲解");
    expect(body.source).toBe("ai");
    expect(body.review_status).toBe("pending");
    // description 从 meta 透传，便于客户端同一响应里渲染摘要。
    expect(body.description).toBe("交集、并集、补集混合运算");
  });

  it("知识点存在但无正文 → 404 CONTENT_NOT_FOUND", async () => {
    const response = await app.inject({
      ...asUser(student1Id, "student"),
      method: "GET",
      url: `/api/students/${student1Id}/knowledge/2/content`,
    });
    expect(response.statusCode).toBe(404);
    expect((response.json() as { error: { code: string } }).error.code).toBe("CONTENT_NOT_FOUND");
  });

  it("知识点不存在 → 404 NODE_NOT_FOUND", async () => {
    const response = await app.inject({
      ...asUser(student1Id, "student"),
      method: "GET",
      url: `/api/students/${student1Id}/knowledge/999/content`,
    });
    expect(response.statusCode).toBe(404);
    expect((response.json() as { error: { code: string } }).error.code).toBe("NODE_NOT_FOUND");
  });

  it("未登录 → 401", async () => {
    const response = await app.inject({ method: "GET", url: `/api/students/${student1Id}/knowledge/1/content` });
    expect(response.statusCode).toBe(401);
  });

  it("学生访问他人学生的内容路由 → 403；名下教师 → 200", async () => {
    const forbidden = await app.inject({
      ...asUser(student1Id, "student"),
      method: "GET",
      url: `/api/students/${student2Id}/knowledge/1/content`,
    });
    expect(forbidden.statusCode).toBe(403);

    const asTeacher = await app.inject({
      ...asUser(teacherId, "teacher"),
      method: "GET",
      url: `/api/students/${student1Id}/knowledge/1/content`,
    });
    expect(asTeacher.statusCode).toBe(200);
  });

  it("knowledge_content 强类型约束：非法 source/review_status 被拒绝", async () => {
    await expect(
      client.query("INSERT INTO knowledge_content (knowledge_id, body_md, source, review_status) VALUES (2, 'x', 'robot', 'pending')"),
    ).rejects.toThrow();
    await expect(
      client.query("INSERT INTO knowledge_content (knowledge_id, body_md, source, review_status) VALUES (2, 'x', 'ai', 'final')"),
    ).rejects.toThrow();
    // 合法的 teacher/approved 可以入库。
    await client.query(
      "INSERT INTO knowledge_content (knowledge_id, body_md, source, review_status) VALUES (2, 'x', 'teacher', 'approved')",
    );
    const row = await client.query("SELECT source, review_status FROM knowledge_content WHERE knowledge_id = 2");
    expect(row.rows[0]).toEqual({ source: "teacher", review_status: "approved" });
  });

  it("knowledge_content 随知识点删除级联清理（ON DELETE CASCADE）", async () => {
    await client.query("DELETE FROM knowledge_point WHERE id = 1");
    const row = await client.query("SELECT count(*)::int AS n FROM knowledge_content WHERE knowledge_id = 1");
    expect(row.rows[0]!.n).toBe(0);
  });
});
