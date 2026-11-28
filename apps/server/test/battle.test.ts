/**
 * 习题/战斗流程测试（里程碑 4）。
 *
 * 两层覆盖：
 *   1. 纯逻辑单元测试（不需要数据库）：判分归一化 gradeAnswer/normalizeAnswer——
 *      choice 大小写、fill 空白、全角符号、空答案、多等价写法；
 *   2. 连真实 PostgreSQL 的集成测试：build_level 推进（+1、封顶、晋级 developing）、
 *      答错不加、错题派生（unresolved/resolved 迁移）、知识点局部错题过滤。
 *   建设度规则是「 UPDATE ... SET build_level = LEAST(...)」的数据库原子表达式，
 *   mock 永远测不到——必须真实库（AGENTS.md §5）。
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
import { gradeAnswer, normalizeAnswer, BUILD_LEVEL_CAP } from "../src/battle/service.js";
import type { QuestionContent } from "@teacher/shared";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "../../..");

function choice(answer: string): QuestionContent {
  return { type: "choice", stem: "s", options: { A: "a", B: "b" }, answer, analysis: "x" };
}

function fill(answer: string): QuestionContent {
  return { type: "fill", stem: "s", answer, analysis: "x" };
}

// ────────────────────────────────────────────────────────────────
// 纯逻辑单元测试：判分
// ────────────────────────────────────────────────────────────────
describe("gradeAnswer 判分（纯逻辑）", () => {
  it("选择题精确匹配选项字母", () => {
    expect(gradeAnswer(choice("A"), "A")).toBe(true);
    expect(gradeAnswer(choice("A"), "B")).toBe(false);
  });

  it("大小写与空白不敏感", () => {
    expect(gradeAnswer(choice("A"), "a")).toBe(true);
    expect(gradeAnswer(choice("A"), " A ")).toBe(true);
  });

  it("填空题精确匹配归一化文本", () => {
    expect(gradeAnswer(fill("-4/3"), "-4/3")).toBe(true);
    expect(gradeAnswer(fill("-4/3"), "- 4 / 3")).toBe(true); // 空白归一
    expect(gradeAnswer(fill("-4/3"), "4/3")).toBe(false); // 差符号即错——数学严格性
    expect(gradeAnswer(fill("[2, 6]"), "[2,6]")).toBe(true);
  });

  it("数学减号 U+2212 与全角减号归一为连字符", () => {
    expect(normalizeAnswer("−4/3")).toBe("-4/3"); // U+2212
    expect(normalizeAnswer("－4/3")).toBe("-4/3"); // 全角
    expect(gradeAnswer(fill("-4/3"), "−4/3")).toBe(true);
  });

  it("空答案永远判错", () => {
    expect(gradeAnswer(choice("A"), "")).toBe(false);
    expect(gradeAnswer(fill("i"), "   ")).toBe(false);
  });

  it("参考答案支持「|」分隔的等价写法通道（未来扩展）", () => {
    expect(gradeAnswer(fill("i|+i"), "i")).toBe(true);
    expect(gradeAnswer(fill("i|+i"), "+i")).toBe(true);
    expect(gradeAnswer(fill("i|+i"), "-i")).toBe(false);
  });
});

// ────────────────────────────────────────────────────────────────
// 集成测试：战斗 API 走完整 HTTP → 事务 → 数据库链路
// ────────────────────────────────────────────────────────────────
describe.skipIf(!TEST_DATABASE_URL)("战斗 API 集成测试", () => {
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
    // 最小战场：两个知识点（kp-a 已点亮），两道题：
    //   q1 直接关联 kp-a（choice，答案 A）；q2 直接关联 kp-a（fill，答案 3/4）。
    await client.query(
      "TRUNCATE student_answer, student_exploration, student, question_knowledge_relevance, question_knowledge, question, knowledge_edge, knowledge_point, graph RESTART IDENTITY CASCADE",
    );
    await client.query("INSERT INTO graph (key, meta) VALUES ('g1', '{\"role\":\"primary\"}')");
    await client.query(
      "INSERT INTO knowledge_point (key, meta) VALUES ('kp-a', '{\"name\":\"知识点甲\"}'), ('kp-b', '{\"name\":\"知识点乙\"}')",
    );
    await client.query("INSERT INTO knowledge_edge (graph_id, src, dst, weight) VALUES (1, 1, 2, 1)");
    await client.query("INSERT INTO student (key, meta) VALUES ('demo-student', '{\"name\":\"演示学生\"}')");
    await client.query(
      "INSERT INTO student_exploration (student_id, knowledge_id, state, explored_at) VALUES (1, 1, 'explored', now())",
    );
    await client.query(
      `INSERT INTO question (key, content) VALUES
        ('q1', '{"type":"choice","stem":"1+1=?","options":{"A":"2","B":"3"},"answer":"A","analysis":"显然"}'),
        ('q2', '{"type":"fill","stem":"1/2+1/4=?","answer":"3/4","analysis":"通分"}')`,
    );
    await client.query("INSERT INTO question_knowledge (question_id, knowledge_id, weight) VALUES (1, 1, 1.0), (2, 1, 1.0)");
  });

  afterAll(async () => {
    await app.close();
    await client.end();
  });

  it("出题接口按相关度返回该知识点的题，且不下发答案与解析", async () => {
    const response = await app.inject({ method: "GET", url: "/api/students/1/knowledge/1/questions" });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      knowledgeId: number;
      questions: Array<{ key: string; content: Record<string, unknown>; relevance: number; relevanceSource: string }>;
    };
    expect(body.questions).toHaveLength(2);
    // 直接关联优先：两题 relevance 都是 1（直接权重），直接通道兜底。
    expect(body.questions[0]!.relevance).toBe(1);
    expect(body.questions[0]!.relevanceSource).toBe("direct");
    // 答案与解析绝不出现在作答前的列表里（防作弊边界）。
    expect(body.questions[0]!.content.answer).toBeUndefined();
    expect(body.questions[0]!.content.analysis).toBeUndefined();
    expect(body.questions[0]!.content.stem).toBeTruthy();
  });

  it("不存在的知识点/学生返回 404", async () => {
    expect((await app.inject({ method: "GET", url: "/api/students/1/knowledge/999/questions" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/students/999/knowledge/1/questions" })).statusCode).toBe(404);
  });

  it("答对：判分正确、记录事实、build_level +1 且 explored 晋级 developing", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/students/1/answer",
      payload: { questionId: 1, answer: "a", knowledgeId: 1 }, // 小写也应判对
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      correct: boolean;
      buildLevel: number;
      state: string;
      correctAnswer: string;
      analysis: string;
      recordedToWrongBook: boolean;
    };
    expect(body.correct).toBe(true);
    expect(body.buildLevel).toBe(1);
    expect(body.state).toBe("developing"); // 首次答对晋级
    expect(body.correctAnswer).toBe("A"); // 判分后答案揭晓
    expect(body.analysis).toBe("显然");
    expect(body.recordedToWrongBook).toBe(false);

    // 数据库事实与进度都必须落行。
    const answers = await client.query("SELECT correct FROM student_answer WHERE student_id = 1 AND question_id = 1");
    expect(answers.rows).toEqual([{ correct: true }]);
    const exploration = await client.query<{ state: string; build_level: number }>(
      "SELECT state, build_level FROM student_exploration WHERE student_id = 1 AND knowledge_id = 1",
    );
    expect(exploration.rows[0]).toEqual({ state: "developing", build_level: 1 });
  });

  it("答错：不加建设度、状态不变、录入错题本（unresolved）", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/students/1/answer",
      payload: { questionId: 1, answer: "B", knowledgeId: 1 },
    });
    const body = response.json() as { correct: boolean; buildLevel: number; state: string; recordedToWrongBook: boolean };
    expect(body.correct).toBe(false);
    expect(body.buildLevel).toBe(0); // 答错不加
    expect(body.state).toBe("explored"); // 不晋级
    expect(body.recordedToWrongBook).toBe(true);

    const wrong = await app.inject({ method: "GET", url: "/api/students/1/wrong-questions" });
    const entries = (wrong.json() as { entries: Array<{ questionId: number; unresolved: boolean; wrongCount: number }> }).entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ questionId: 1, unresolved: true, wrongCount: 1 });
  });

  it("错题派生：先错后对 → unresolved 变 resolved（已解决）；解决后再错回到未解决", async () => {
    // 错 → 对 → 错，验证「最近一次作答」语义。
    await app.inject({ method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "B" } });
    await app.inject({ method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "A" } });

    let entries = (
      (await app.inject({ method: "GET", url: "/api/students/1/wrong-questions" })).json() as {
        entries: Array<{ unresolved: boolean }>;
      }
    ).entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]!.unresolved).toBe(false); // 最近一次对 → 已解决

    await app.inject({ method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "B" } });
    entries = (
      (await app.inject({ method: "GET", url: "/api/students/1/wrong-questions" })).json() as {
        entries: Array<{ unresolved: boolean; wrongCount: number }>;
      }
    ).entries;
    expect(entries[0]!.unresolved).toBe(true); // 再错 → 回到未解决
    expect(entries[0]!.wrongCount).toBe(2); // 累计答错次数保留历史
  });

  it("从未答错的题不出现在错题本", async () => {
    await app.inject({ method: "POST", url: "/api/students/1/answer", payload: { questionId: 2, answer: "3/4" } });
    const wrong = await app.inject({ method: "GET", url: "/api/students/1/wrong-questions" });
    expect((wrong.json() as { entries: unknown[] }).entries).toHaveLength(0);
  });

  it("知识点局部错题本按 knowledgeId 过滤", async () => {
    // q1 记在 kp-a(1)，再把同一题在 kp-b 语境下答错一次——
    // 需要先给 q1 加 kp-b 的关联，否则 404（语境校验）。
    await client.query("INSERT INTO question_knowledge (question_id, knowledge_id, weight) VALUES (1, 2, 0.5)");
    await app.inject({ method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "B", knowledgeId: 1 } });
    await app.inject({ method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "B", knowledgeId: 2 } });

    const global_ = await app.inject({ method: "GET", url: "/api/students/1/wrong-questions" });
    expect((global_.json() as { entries: unknown[] }).entries).toHaveLength(2);

    const local = await app.inject({ method: "GET", url: "/api/students/1/wrong-questions?knowledgeId=2" });
    const entries = (local.json() as { entries: Array<{ knowledgeId: number }> }).entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]!.knowledgeId).toBe(2);
  });

  it("未指定 knowledgeId 时取权重最高的直接关联知识点", async () => {
    await client.query("INSERT INTO question_knowledge (question_id, knowledge_id, weight) VALUES (1, 2, 0.5)");
    const response = await app.inject({
      method: "POST",
      url: "/api/students/1/answer",
      payload: { questionId: 1, answer: "A" }, // 不带 knowledgeId
    });
    const body = response.json() as { knowledgeId: number };
    // kp-a 的直接权重 1.0 > kp-b 的 0.5 → 记账在 kp-a。
    expect(body.knowledgeId).toBe(1);
  });

  it("习题与指定知识点无关联时拒绝（404）", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/students/1/answer",
      payload: { questionId: 1, answer: "A", knowledgeId: 2 }, // q1 未关联 kp-b
    });
    expect(response.statusCode).toBe(404);
    const body = response.json() as { error: { code: string } };
    expect(body.error.code).toBe("KNOWLEDGE_NOT_FOUND");
  });

  it("build_level 连续答对推进到上限后封顶", async () => {
    for (let i = 0; i < BUILD_LEVEL_CAP + 2; i++) {
      await app.inject({ method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "A", knowledgeId: 1 } });
    }
    const exploration = await client.query<{ build_level: number }>(
      "SELECT build_level FROM student_exploration WHERE student_id = 1 AND knowledge_id = 1",
    );
    expect(exploration.rows[0]!.build_level).toBe(BUILD_LEVEL_CAP);
  });

  it("填空题判分：归一化匹配 3/4，错误答案进错题本", async () => {
    const right = await app.inject({
      method: "POST",
      url: "/api/students/1/answer",
      payload: { questionId: 2, answer: " 3/4 " },
    });
    expect((right.json() as { correct: boolean }).correct).toBe(true);

    const wrongResponse = await app.inject({
      method: "POST",
      url: "/api/students/1/answer",
      payload: { questionId: 2, answer: "1/4" },
    });
    expect((wrongResponse.json() as { correct: boolean }).correct).toBe(false);
  });
});
