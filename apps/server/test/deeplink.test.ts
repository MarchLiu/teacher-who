/**
 * 深链资源端点 + 成就聚合 —— 连真实 PostgreSQL 的集成测试（里程碑 9）。
 *
 * 覆盖：
 *   1. GET /api/knowledge/:key —— 公开轮廓 + 访问学生本人的探索状态回填；
 *      不存在/已失效 404；未登录 401；教师/管理员视角 state=null。
 *   2. GET /api/questions/:id —— 公开轮廓（无答案/解析）+ 直接关联知识点降序；
 *      答案保密是安全纪律：响应体的任何字段都不得含 answer/analysis。
 *   3. 成就聚合（GET /api/students/:id/map 的 practiceCorrect/practiceTotal）：
 *      只计「question_knowledge 直接关联」且作答语境等于该知识点的题；
 *      做对口径 = 每题「最近一次作答为对」（DISTINCT ON 取最新一条），
 *      间接相关（仅物化表）不计；别个学生的作答不串号。
 *
 * SQL 聚合必须连真实库（DISTINCT ON/count distinct/filter 是 PG 语义），跑法：
 *   export TEST_DATABASE_URL="postgres://user@host:5432/teacher_who_test"
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { buildApp } from "../src/app.js";
import type { FastifyInstance } from "fastify";
import { asUser, seedUser } from "./helpers.js";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "../../..");

describe.skipIf(!TEST_DATABASE_URL)("深链端点与成就聚合集成测试", () => {
  let client: pg.Client;
  let app: FastifyInstance;

  beforeAll(async () => {
    client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();

    const env = { ...process.env, DATABASE_URL: TEST_DATABASE_URL };
    const migrateScript = join(repoRoot, "db/migrations/migrate.ts");
    const tsxBin = join(repoRoot, "node_modules/.bin/tsx");
    for (let round = 0; round < 2; round++) {
      execFileSync(tsxBin, [migrateScript], { env, stdio: "pipe" });
    }

    app = await buildApp({ databaseUrl: TEST_DATABASE_URL! });
  }, 60_000);

  beforeEach(async () => {
    // 最小战场：
    //   kp-a(1) ── kp-b(2)（边权 1，连通）
    //   q1/q2 直接关联 kp-a；q3 直接关联 kp-b；
    //   q-indirect 只经物化表与 kp-a 相关（无直接关联）——验证「间接不计」。
    await client.query(
      "TRUNCATE student_answer, student_exploration, teacher_student, \"user\", question_knowledge_relevance, question_knowledge, question, knowledge_edge, knowledge_point, graph RESTART IDENTITY CASCADE",
    );
    await client.query("INSERT INTO graph (key, meta) VALUES ('g1', '{\"role\":\"primary\"}')");
    await client.query(
      "INSERT INTO knowledge_point (key, meta) VALUES ('kp-a', '{\"name\":\"知识点甲\"}'), ('kp-b', '{\"name\":\"知识点乙\"}')",
    );
    await client.query("INSERT INTO knowledge_edge (graph_id, src, dst, weight) VALUES (1, 1, 2, 1)");
    await seedUser(client, { username: "stu1", role: "student", displayName: "学生一" });
    await seedUser(client, { username: "tea1", role: "teacher", displayName: "教师一" });
    await client.query(
      "INSERT INTO student_exploration (student_id, knowledge_id, state, explored_at) VALUES (1, 1, 'explored', now())",
    );
    await client.query(
      `INSERT INTO question (key, content) VALUES
        ('q1', '{"type":"choice","stem":"1+1=?","options":{"A":"2","B":"3"},"answer":"A","analysis":"显然"}'),
        ('q2', '{"type":"fill","stem":"1/2+1/4=?","answer":"3/4","analysis":"通分"}'),
        ('q3', '{"type":"fill","stem":"2*3=?","answer":"6","analysis":"乘法"}'),
        ('q-indirect', '{"type":"fill","stem":"间接题","answer":"x","analysis":"x"}')`,
    );
    await client.query(
      "INSERT INTO question_knowledge (question_id, knowledge_id, weight) VALUES (1, 1, 1.0), (2, 1, 0.8), (3, 2, 1.0)",
    );
    // q-indirect 不直接关联任何知识点；仅物化表传播到 kp-a（relevance 0.5）。
    await client.query(
      "INSERT INTO question_knowledge_relevance (question_id, knowledge_id, relevance, graph_version) VALUES (4, 1, 0.5, 1)",
    );
  });

  afterAll(async () => {
    await app.close();
    await client.end();
  });

  // ── GET /api/knowledge/:key ──────────────────────────────────

  it("知识点深链：返回公开轮廓 + 学生本人的探索状态", async () => {
    const response = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/knowledge/kp-a" });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { id: number; key: string; name: string; state: string; buildLevel: number };
    expect(body.key).toBe("kp-a");
    expect(body.name).toBe("知识点甲");
    expect(body.state).toBe("explored");
  });

  it("知识点深链：无进度行的学生看到 unexplored", async () => {
    const response = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/knowledge/kp-b" });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { state: string; buildLevel: number };
    expect(body.state).toBe("unexplored");
    expect(body.buildLevel).toBe(0);
  });

  it("知识点深链：教师视角 state 为 null（教师无个人进度）", async () => {
    const response = await app.inject({ ...asUser(2, "teacher"), method: "GET", url: "/api/knowledge/kp-a" });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { state: string | null; buildLevel: number | null };
    expect(body.state).toBeNull();
    expect(body.buildLevel).toBeNull();
  });

  it("知识点深链：不存在的 key 返回 404", async () => {
    const response = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/knowledge/no-such-key" });
    expect(response.statusCode).toBe(404);
    expect(response.json() as { error: { code: string } }).toMatchObject({ error: { code: "KNOWLEDGE_NOT_FOUND" } });
  });

  it("知识点深链：未登录返回 401", async () => {
    const response = await app.inject({ method: "GET", url: "/api/knowledge/kp-a" });
    expect(response.statusCode).toBe(401);
  });

  // ── GET /api/questions/:id ───────────────────────────────────

  it("习题深链：返回公开轮廓 + 直接关联知识点（weight 降序），不含答案", async () => {
    // q1 只关联 kp-a；为验证排序，给 q1 加一条到 kp-b 的低权关联。
    await client.query("INSERT INTO question_knowledge (question_id, knowledge_id, weight) VALUES (1, 2, 0.3)");
    const response = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/questions/1" });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      questionId: number;
      key: string;
      content: Record<string, unknown>;
      knowledgeLinks: Array<{ knowledgeId: number; weight: number }>;
    };
    expect(body.questionId).toBe(1);
    expect(body.content.stem).toBe("1+1=?");
    // 保密纪律：答案与解析绝不出现在 GET 响应里。
    expect(body.content).not.toHaveProperty("answer");
    expect(body.content).not.toHaveProperty("analysis");
    expect(JSON.stringify(body)).not.toContain("显然");
    // 关联知识点按 weight 降序：kp-a(1.0) 在 kp-b(0.3) 前。
    expect(body.knowledgeLinks.map((link) => link.knowledgeId)).toEqual([1, 2]);
    expect(body.knowledgeLinks[0]!.weight).toBeCloseTo(1.0);
  });

  it("习题深链：不存在的 id 返回 404", async () => {
    const response = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/questions/999" });
    expect(response.statusCode).toBe(404);
  });

  it("习题深链：未关联知识点的题返回空 links（前端据此提示无法进入）", async () => {
    const response = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/questions/4" });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { knowledgeLinks: unknown[] };
    expect(body.knowledgeLinks).toEqual([]);
  });

  // ── 成就聚合（practiceCorrect/practiceTotal）─────────────────

  it("成就：做对/练习按「直接关联 + 本知识点语境」去重统计（最近一次作答口径）", async () => {
    // 学生 1 在 kp-a 语境作答：q1 对、q2 错、q1 再对（重复作答去重，
    // q1 最近一次为对，仍计入）。
    await client.query(
      `INSERT INTO student_answer (student_id, question_id, knowledge_id, correct, answer_text) VALUES
        (1, 1, 1, true, 'A'),
        (1, 2, 1, false, '1/4'),
        (1, 1, 1, true, 'A')`,
    );
    const response = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/map" });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      nodes: Array<{ id: number; practiceCorrect: number; practiceTotal: number }>;
    };
    const kpA = body.nodes.find((n) => n.id === 1)!;
    // 练习过 q1+q2 两题（q1 重复作答只计一次）；做对只有 q1。
    expect(kpA.practiceTotal).toBe(2);
    expect(kpA.practiceCorrect).toBe(1);
    // kp-b 没有任何作答：0/0。
    const kpB = body.nodes.find((n) => n.id === 2)!;
    expect(kpB.practiceTotal).toBe(0);
    expect(kpB.practiceCorrect).toBe(0);
  });

  it("成就：先对后错不计入（最近一次作答为错，即使曾经答对也不算做对）", async () => {
    // q1 先答对、后答错——「最近一次作答为对」口径下不计入 practiceCorrect，
    // 但题目仍在练习数里（practiceTotal 不变）。
    // answered_at 显式递增，消除同时刻作答的次序歧义（id 兜底）。
    await client.query(
      `INSERT INTO student_answer (student_id, question_id, knowledge_id, correct, answer_text, answered_at) VALUES
        (1, 1, 1, true,  'A',   '2026-01-01T10:00:00Z'),
        (1, 1, 1, false, 'B',   '2026-01-01T11:00:00Z'),
        (1, 2, 1, true,  '3/4', '2026-01-01T12:00:00Z')`,
    );
    const response = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/map" });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      nodes: Array<{ id: number; practiceCorrect: number; practiceTotal: number }>;
    };
    const kpA = body.nodes.find((n) => n.id === 1)!;
    // q1 最近一次为错不计入；q2 最近一次为对计入。
    expect(kpA.practiceTotal).toBe(2);
    expect(kpA.practiceCorrect).toBe(1);
  });

  it("成就：先错后对计入（最近一次作答为对即可翻盘）", async () => {
    await client.query(
      `INSERT INTO student_answer (student_id, question_id, knowledge_id, correct, answer_text, answered_at) VALUES
        (1, 1, 1, false, 'B', '2026-01-01T10:00:00Z'),
        (1, 1, 1, true,  'A', '2026-01-01T11:00:00Z')`,
    );
    const response = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/map" });
    const body = response.json() as {
      nodes: Array<{ id: number; practiceCorrect: number; practiceTotal: number }>;
    };
    const kpA = body.nodes.find((n) => n.id === 1)!;
    expect(kpA.practiceTotal).toBe(1);
    expect(kpA.practiceCorrect).toBe(1);
  });

  it("成就：间接相关题不计入（仅物化表传播的 q-indirect 作答不影响计数）", async () => {
    // q-indirect 在 kp-a 语境作答（间接题战斗场景）——它不是直接关联题，不计入成就。
    await client.query(
      "INSERT INTO student_answer (student_id, question_id, knowledge_id, correct, answer_text) VALUES (1, 4, 1, true, 'x')",
    );
    const response = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/map" });
    const body = response.json() as {
      nodes: Array<{ id: number; practiceCorrect: number; practiceTotal: number }>;
    };
    const kpA = body.nodes.find((n) => n.id === 1)!;
    expect(kpA.practiceTotal).toBe(0);
    expect(kpA.practiceCorrect).toBe(0);
  });

  it("成就：跨知识点语境的作答不串账（在 kp-b 语境作答 q3 只计 kp-b）", async () => {
    // q3 直接关联 kp-b；学生在 kp-b 语境作答正确。
    // kp-a 的计数必须保持 0——作答语境知识点不等于该知识点时不计入。
    await client.query(
      "INSERT INTO student_answer (student_id, question_id, knowledge_id, correct, answer_text) VALUES (1, 3, 2, true, '6')",
    );
    const response = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/map" });
    const body = response.json() as {
      nodes: Array<{ id: number; practiceCorrect: number; practiceTotal: number }>;
    };
    expect(body.nodes.find((n) => n.id === 1)!.practiceTotal).toBe(0);
    const kpB = body.nodes.find((n) => n.id === 2)!;
    expect(kpB.practiceTotal).toBe(1);
    expect(kpB.practiceCorrect).toBe(1);
  });

  it("成就：学生之间不串号（学生 2 的作答不出现在学生 1 的地图上）", async () => {
    await seedUser(client, { username: "stu2", role: "student", displayName: "学生二" });
    await client.query(
      "INSERT INTO student_answer (student_id, question_id, knowledge_id, correct, answer_text) VALUES (2, 1, 1, true, 'A')",
    );
    const response = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/map" });
    const body = response.json() as {
      nodes: Array<{ id: number; practiceCorrect: number; practiceTotal: number }>;
    };
    expect(body.nodes.find((n) => n.id === 1)!.practiceTotal).toBe(0);
  });
});
