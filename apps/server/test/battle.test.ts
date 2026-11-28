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
import { asUser, seedUser } from "./helpers.js";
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
      "TRUNCATE student_answer, student_exploration, teacher_student, \"user\", question_knowledge_relevance, question_knowledge, question, knowledge_edge, knowledge_point, graph RESTART IDENTITY CASCADE",
    );
    await client.query("INSERT INTO graph (key, meta) VALUES ('g1', '{\"role\":\"primary\"}')");
    await client.query(
      "INSERT INTO knowledge_point (key, meta) VALUES ('kp-a', '{\"name\":\"知识点甲\"}'), ('kp-b', '{\"name\":\"知识点乙\"}')",
    );
    await client.query("INSERT INTO knowledge_edge (graph_id, src, dst, weight) VALUES (1, 1, 2, 1)");
    await seedUser(client, { username: "demo-student", role: "student", displayName: "演示学生" });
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
    const response = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/knowledge/1/questions" });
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
    expect((await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/knowledge/999/questions" })).statusCode).toBe(404);
    expect((await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/999/knowledge/1/questions" })).statusCode).toBe(404);
  });

  it("答对：判分正确、记录事实、build_level +1 且 explored 晋级 developing", async () => {
    const response = await app.inject({ ...asUser(1, "student"),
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
    const response = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/answer",
      payload: { questionId: 1, answer: "B", knowledgeId: 1 },
    });
    const body = response.json() as { correct: boolean; buildLevel: number; state: string; recordedToWrongBook: boolean };
    expect(body.correct).toBe(false);
    expect(body.buildLevel).toBe(0); // 答错不加
    expect(body.state).toBe("explored"); // 不晋级
    expect(body.recordedToWrongBook).toBe(true);

    const wrong = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/wrong-questions" });
    const entries = (wrong.json() as { entries: Array<{ questionId: number; unresolved: boolean; wrongCount: number }> }).entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ questionId: 1, unresolved: true, wrongCount: 1 });
  });

  it("错题派生：先错后对 → unresolved 变 resolved（已解决）；解决后再错回到未解决", async () => {
    // 错 → 对 → 错，验证「最近一次作答」语义。
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "B" } });
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "A" } });

    let entries = (
      (await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/wrong-questions" })).json() as {
        entries: Array<{ unresolved: boolean }>;
      }
    ).entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]!.unresolved).toBe(false); // 最近一次对 → 已解决

    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "B" } });
    entries = (
      (await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/wrong-questions" })).json() as {
        entries: Array<{ unresolved: boolean; wrongCount: number }>;
      }
    ).entries;
    expect(entries[0]!.unresolved).toBe(true); // 再错 → 回到未解决
    expect(entries[0]!.wrongCount).toBe(2); // 累计答错次数保留历史
  });

  it("从未答错的题不出现在错题本", async () => {
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 2, answer: "3/4" } });
    const wrong = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/wrong-questions" });
    expect((wrong.json() as { entries: unknown[] }).entries).toHaveLength(0);
  });

  it("知识点局部错题本按 knowledgeId 过滤", async () => {
    // q1 记在 kp-a(1)，再把同一题在 kp-b 语境下答错一次——
    // 需要先给 q1 加 kp-b 的关联，否则 404（语境校验）。
    await client.query("INSERT INTO question_knowledge (question_id, knowledge_id, weight) VALUES (1, 2, 0.5)");
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "B", knowledgeId: 1 } });
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "B", knowledgeId: 2 } });

    const global_ = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/wrong-questions" });
    expect((global_.json() as { entries: unknown[] }).entries).toHaveLength(2);

    const local = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/wrong-questions?knowledgeId=2" });
    const entries = (local.json() as { entries: Array<{ knowledgeId: number }> }).entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]!.knowledgeId).toBe(2);
  });

  it("未指定 knowledgeId 时取权重最高的直接关联知识点", async () => {
    await client.query("INSERT INTO question_knowledge (question_id, knowledge_id, weight) VALUES (1, 2, 0.5)");
    const response = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/answer",
      payload: { questionId: 1, answer: "A" }, // 不带 knowledgeId
    });
    const body = response.json() as { knowledgeId: number };
    // kp-a 的直接权重 1.0 > kp-b 的 0.5 → 记账在 kp-a。
    expect(body.knowledgeId).toBe(1);
  });

  it("习题与指定知识点无关联时拒绝（404）", async () => {
    const response = await app.inject({ ...asUser(1, "student"),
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
      await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "A", knowledgeId: 1 } });
    }
    const exploration = await client.query<{ build_level: number }>(
      "SELECT build_level FROM student_exploration WHERE student_id = 1 AND knowledge_id = 1",
    );
    expect(exploration.rows[0]!.build_level).toBe(BUILD_LEVEL_CAP);
  });

  it("填空题判分：归一化匹配 3/4，错误答案进错题本", async () => {
    const right = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/answer",
      payload: { questionId: 2, answer: " 3/4 " },
    });
    expect((right.json() as { correct: boolean }).correct).toBe(true);

    const wrongResponse = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/answer",
      payload: { questionId: 2, answer: "1/4" },
    });
    expect((wrongResponse.json() as { correct: boolean }).correct).toBe(false);
  });

  // ── 里程碑 5：错题本统计 + 重练销账 ────────────────────────────

  it("错题本响应携带统计：总数/未解决/按知识点分布，且与列表同源一致", async () => {
    // q1 在 kp-a 错两次后对一次（已解决）；q2 在 kp-a 错一次（未解决）。
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "B", knowledgeId: 1 } });
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "B", knowledgeId: 1 } });
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "A", knowledgeId: 1 } });
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 2, answer: "1/4", knowledgeId: 1 } });

    const response = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/wrong-questions" });
    const body = response.json() as {
      entries: Array<{ unresolved: boolean }>;
      stats: {
        total: number;
        unresolved: number;
        resolved: number;
        byKnowledge: Array<{ knowledgeId: number; unresolved: number; resolved: number; knowledgeName: string }>;
      };
    };
    // q1 最近一次对 → 已解决；q2 错 → 未解决。共 2 条（按 (question,knowledge) 分组）。
    expect(body.stats.total).toBe(2);
    expect(body.stats.unresolved).toBe(1);
    expect(body.stats.resolved).toBe(1);
    // 同源一致：统计折叠必须与 entries 逐条相符。
    expect(body.stats.total).toBe(body.entries.length);
    expect(body.stats.unresolved).toBe(body.entries.filter((e) => e.unresolved).length);
    expect(body.stats.byKnowledge).toHaveLength(1);
    expect(body.stats.byKnowledge[0]).toMatchObject({ knowledgeId: 1, unresolved: 1, resolved: 1, knowledgeName: "知识点甲" });
  });

  it("多知识点过滤时统计只反映过滤切片", async () => {
    await client.query("INSERT INTO question_knowledge (question_id, knowledge_id, weight) VALUES (1, 2, 0.5)");
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "B", knowledgeId: 1 } });
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "B", knowledgeId: 2 } });

    const response = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/wrong-questions?knowledgeId=2" });
    const body = response.json() as {
      entries: unknown[];
      stats: { total: number; byKnowledge: Array<{ knowledgeId: number }> };
    };
    expect(body.stats.total).toBe(1);
    expect(body.stats.total).toBe(body.entries.length);
    expect(body.stats.byKnowledge[0]!.knowledgeId).toBe(2);
  });

  it("重练答对：判分正确、销账（unresolved → 已解决）、不推进 build_level", async () => {
    // 先答错进错题本。
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "B", knowledgeId: 1 } });

    const review = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/wrong-questions/review",
      payload: { questionId: 1, knowledgeId: 1, answer: "a" }, // 小写也判对（复用同一判分逻辑）
    });
    expect(review.statusCode).toBe(200);
    const body = review.json() as {
      correct: boolean;
      resolved: boolean;
      buildLevelAdvanced: boolean;
      correctAnswer: string;
      analysis: string;
      knowledgeId: number;
    };
    expect(body.correct).toBe(true);
    expect(body.resolved).toBe(true);
    expect(body.buildLevelAdvanced).toBe(false); // 最小实现：重练不加建设度（待确认）
    expect(body.correctAnswer).toBe("A");
    expect(body.analysis).toBe("显然");
    expect(body.knowledgeId).toBe(1);

    // 销账：错题本里该题变已解决。
    const wrong = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/wrong-questions" });
    const entries = (wrong.json() as { entries: Array<{ questionId: number; unresolved: boolean }> }).entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ questionId: 1, unresolved: false });

    // 不推进建设度的铁证：student_exploration 里 build_level 仍是 0、状态仍是 explored
    //（beforeEach 种子行本身存在；关键是答错与重练答对都没有推进它——
    // 若重练误加建设度，这里会变成 1/developing）。
    const exploration = await client.query<{ build_level: number; state: string }>(
      "SELECT build_level, state FROM student_exploration WHERE student_id = 1 AND knowledge_id = 1",
    );
    expect(exploration.rows[0]).toEqual({ build_level: 0, state: "explored" });
  });

  it("重练答错：仍在错题本（未解决），错误次数累计", async () => {
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "B", knowledgeId: 1 } });

    const review = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/wrong-questions/review",
      payload: { questionId: 1, knowledgeId: 1, answer: "B" },
    });
    const body = review.json() as { correct: boolean; resolved: boolean };
    expect(body.correct).toBe(false);
    expect(body.resolved).toBe(false);

    const wrong = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/wrong-questions" });
    const entries = (wrong.json() as { entries: Array<{ unresolved: boolean; wrongCount: number }> }).entries;
    expect(entries[0]!.unresolved).toBe(true);
    expect(entries[0]!.wrongCount).toBe(2); // 首次答错 + 重练再错
  });

  it("重练完整闭环：错→重练错→重练对→销账→再答错回到未解决", async () => {
    const post = (answer: string) =>
      app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/wrong-questions/review", payload: { questionId: 1, knowledgeId: 1, answer } });

    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "B", knowledgeId: 1 } });
    await post("B"); // 重练又错
    await post("A"); // 重练答对 → 销账

    let entries = ((await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/wrong-questions" })).json() as {
      entries: Array<{ unresolved: boolean; wrongCount: number }>;
    }).entries;
    expect(entries[0]!.unresolved).toBe(false);
    expect(entries[0]!.wrongCount).toBe(2); // 累计错误历史保留

    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "B", knowledgeId: 1 } });
    entries = ((await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/wrong-questions" })).json() as {
      entries: Array<{ unresolved: boolean }>;
    }).entries;
    expect(entries[0]!.unresolved).toBe(true);
  });

  it("重练校验：习题与知识点无关联 404；学生/习题不存在 404；空答案判错", async () => {
    const badKnowledge = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/wrong-questions/review",
      payload: { questionId: 1, knowledgeId: 2, answer: "A" }, // q1 未关联 kp-b
    });
    expect(badKnowledge.statusCode).toBe(404);

    expect(
      (await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/999/wrong-questions/review", payload: { questionId: 1, knowledgeId: 1, answer: "A" } }))
        .statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/wrong-questions/review", payload: { questionId: 999, knowledgeId: 1, answer: "A" } }))
        .statusCode,
    ).toBe(404);

    const empty = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/wrong-questions/review",
      payload: { questionId: 1, knowledgeId: 1, answer: "   " },
    });
    expect((empty.json() as { correct: boolean }).correct).toBe(false);
  });

  it("作答事实落库：重练也走 append-only 事实表（派生唯一事实源）", async () => {
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "B", knowledgeId: 1 } });
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/wrong-questions/review", payload: { questionId: 1, knowledgeId: 1, answer: "A" } });

    const rows = await client.query<{ correct: boolean }>(
      "SELECT correct FROM student_answer WHERE student_id = 1 AND question_id = 1 ORDER BY answered_at, id",
    );
    expect(rows.rows).toEqual([{ correct: false }, { correct: true }]);
  });
});
