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
    const exploration = await client.query<{ state: string; build_level: string }>(
      "SELECT state, build_level FROM student_exploration WHERE student_id = 1 AND knowledge_id = 1",
    );
    // numeric(6,3)（0006 迁移起）：node-postgres 返回字符串，断言转数值。
    expect(exploration.rows[0]!.state).toBe("developing");
    expect(Number(exploration.rows[0]!.build_level)).toBe(1);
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

  it("build_level 小数收益在 cap 5 处截断（LEAST 原子封顶 + CHECK 约束）", async () => {
    // 计分规则 v1 起答对收益是小数（基础 1 × R_eff × 衰减），cap 语义不变。
    // 种子 4.8 建设度后一次满分答对（weight 1 × 首次 100% = +1）——
    // LEAST(4.8 + 1, 5) 必须截断到 5 而不是 5.8。
    await client.query("UPDATE student_exploration SET build_level = 4.8 WHERE student_id = 1 AND knowledge_id = 1");
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "A", knowledgeId: 1 } });
    const exploration = await client.query<{ build_level: string }>(
      "SELECT build_level FROM student_exploration WHERE student_id = 1 AND knowledge_id = 1",
    );
    expect(Number(exploration.rows[0]!.build_level)).toBe(BUILD_LEVEL_CAP);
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

  it("重练答对：判分正确、销账（unresolved → 已解决）、按同规则推进 build_level（计分规则 v1）", async () => {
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
    expect(body.buildLevelAdvanced).toBe(true); // 计分规则 v1：重练与战斗同规则，首答满分推进
    expect(body.correctAnswer).toBe("A");
    expect(body.analysis).toBe("显然");
    expect(body.knowledgeId).toBe(1);

    // 销账：错题本里该题变已解决。
    const wrong = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/wrong-questions" });
    const entries = (wrong.json() as { entries: Array<{ questionId: number; unresolved: boolean }> }).entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ questionId: 1, unresolved: false });

    // 计分规则 v1 的铁证：重练答对按同规则推进——build_level 1（weight 1 × 首答 100%）、
    // state explored → developing。答错那次的记录不产生收益（衰减只计答对次数）。
    const exploration = await client.query<{ build_level: string; state: string }>(
      "SELECT build_level, state FROM student_exploration WHERE student_id = 1 AND knowledge_id = 1",
    );
    expect(Number(exploration.rows[0]!.build_level)).toBe(1);
    expect(exploration.rows[0]!.state).toBe("developing");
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

  // ── A2 方案：提交端口径放宽（间接传播题）────────────────────
  // 原 bug（documents/battle-knowledge-mismatch-analysis.md）：
  // 出题端「直接 ∪ 物化传播」、提交端只认直接关联，导致间接题提交必然 404。
  // 这里的 q-indirect 只直接关联 kp-b，通过物化表传播到 kp-a——
  // 正是「trig-sum-diff 的题出现在二倍角战斗」的最小复现。

  it("A2：仅物化表间接关联的题提交成功（原 bug 场景），答对推进该语境建设度", async () => {
    // q3 直接关联 kp-b(2)，物化表传播到 kp-a(1)（relevance 0.5）。
    await client.query(
      `INSERT INTO question (key, content) VALUES
        ('q3', '{"type":"fill","stem":"sin15° 的值为","answer":"(√6-√2)/4","analysis":"和差公式"}')`,
    );
    await client.query("INSERT INTO question_knowledge (question_id, knowledge_id, weight) VALUES (3, 2, 1.0)");
    await client.query(
      "INSERT INTO question_knowledge_relevance (question_id, knowledge_id, relevance, graph_version) VALUES (3, 1, 0.5, 1)",
    );

    const response = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/answer",
      payload: { questionId: 3, answer: "(√6-√2)/4", knowledgeId: 1 }, // 间接语境：kp-a
    });
    // 修复前这里 404（KNOWLEDGE_NOT_FOUND）；A2 后必须放行。
    expect(response.statusCode).toBe(200);
    const body = response.json() as { correct: boolean; knowledgeId: number; buildLevel: number };
    expect(body.correct).toBe(true);
    expect(body.knowledgeId).toBe(1);

    // 作答事实按 (question, knowledge) 语境落库——错题销账粒度本来就支持任意语境。
    const answers = await client.query(
      "SELECT knowledge_id, correct FROM student_answer WHERE student_id = 1 AND question_id = 3",
    );
    expect(answers.rows).toEqual([{ knowledge_id: 1, correct: true }]);
  });

  it("A2：物化表 relevance = 0 视为不相关，仍然拒绝（与边权语义一致）", async () => {
    await client.query(
      `INSERT INTO question (key, content) VALUES
        ('q3', '{"type":"fill","stem":"x","answer":"1","analysis":"x"}')`,
    );
    await client.query("INSERT INTO question_knowledge (question_id, knowledge_id, weight) VALUES (3, 2, 1.0)");
    await client.query(
      "INSERT INTO question_knowledge_relevance (question_id, knowledge_id, relevance, graph_version) VALUES (3, 1, 0, 1)",
    );

    const response = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/answer",
      payload: { questionId: 3, answer: "1", knowledgeId: 1 },
    });
    expect(response.statusCode).toBe(404);
  });

  it("A2：完全无关的 knowledgeId 仍然拒绝（404）", async () => {
    // q1 只直接关联 kp-a，物化表无任何行——kp-b 语境必须拒绝。
    const response = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/answer",
      payload: { questionId: 1, answer: "A", knowledgeId: 2 },
    });
    expect(response.statusCode).toBe(404);
    expect((response.json() as { error: { code: string } }).error.code).toBe("KNOWLEDGE_NOT_FOUND");
  });

  it("A2：错题重练对间接关联题不再 404（与 submitAnswer 同口径）", async () => {
    // q3 间接关联 kp-a：先在 kp-a 语境答错进错题本，再重练答对销账——
    // 修复前重练入口的只认直接关联校验会让这里再次 404。
    await client.query(
      `INSERT INTO question (key, content) VALUES
        ('q3', '{"type":"fill","stem":"sin15° 的值为","answer":"(√6-√2)/4","analysis":"和差公式"}')`,
    );
    await client.query("INSERT INTO question_knowledge (question_id, knowledge_id, weight) VALUES (3, 2, 1.0)");
    await client.query(
      "INSERT INTO question_knowledge_relevance (question_id, knowledge_id, relevance, graph_version) VALUES (3, 1, 0.5, 1)",
    );

    const wrong = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/answer",
      payload: { questionId: 3, answer: "错误答案", knowledgeId: 1 },
    });
    expect(wrong.statusCode).toBe(200);

    const review = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/wrong-questions/review",
      payload: { questionId: 3, knowledgeId: 1, answer: "(√6-√2)/4" },
    });
    expect(review.statusCode).toBe(200);
    const body = review.json() as { correct: boolean; resolved: boolean };
    expect(body.correct).toBe(true);
    expect(body.resolved).toBe(true);

    // 销账验证：错题本里该 (question, knowledge) 组已解决。
    const entries = (
      (await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/wrong-questions" })).json() as {
        entries: Array<{ questionId: number; knowledgeId: number; unresolved: boolean }>;
      }
    ).entries;
    const entry = entries.find((e) => e.questionId === 3 && e.knowledgeId === 1);
    expect(entry?.unresolved).toBe(false);
  });

  it("作答事实落库：重练也走 append-only 事实表（派生唯一事实源）", async () => {
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "B", knowledgeId: 1 } });
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/wrong-questions/review", payload: { questionId: 1, knowledgeId: 1, answer: "A" } });

    const rows = await client.query<{ correct: boolean }>(
      "SELECT correct FROM student_answer WHERE student_id = 1 AND question_id = 1 ORDER BY answered_at, id",
    );
    expect(rows.rows).toEqual([{ correct: false }, { correct: true }]);
  });

  // ── 计分规则 v1（documents/scoring-rules-v1.md，用户冻结）────────────
  // 覆盖验收标准 (a)-(g)：资格阈值 / R_eff 缩放 / 重复作答衰减 /
  // 答错不计衰减 / 小数累积与 cap / 重练同规则。

  /** 在 kp-b(2) 挂一道题，物化表传播到 kp-a(1) 指定 relevance，返回 questionId。 */
  async function seedIndirectQuestion(key: string, relevance: string, directWeight = "1.0"): Promise<number> {
    const inserted = await client.query<{ id: number }>(
      `INSERT INTO question (key, content) VALUES ($1, $2) RETURNING id`,
      [key, JSON.stringify({ type: "fill", stem: "x", answer: "1", analysis: "x" })],
    );
    const qid = inserted.rows[0]!.id;
    await client.query("INSERT INTO question_knowledge (question_id, knowledge_id, weight) VALUES ($1, 2, $2)", [qid, directWeight]);
    await client.query(
      "INSERT INTO question_knowledge_relevance (question_id, knowledge_id, relevance, graph_version) VALUES ($1, 1, $2, 1)",
      [qid, relevance],
    );
    return qid;
  }

  async function buildLevelOf(knowledgeId: number): Promise<number> {
    const row = await client.query<{ build_level: string }>(
      "SELECT build_level FROM student_exploration WHERE student_id = 1 AND knowledge_id = $1",
      [knowledgeId],
    );
    return Number(row.rows[0]?.build_level ?? 0);
  }

  it("规则v1-(a)：直接关联题首答满分（weight × 1 × 100%），weight < 1 按 weight 缩放", async () => {
    // q1 weight 1.0 首答 → +1.0；再把 q2 的 weight 改 0.6 验证缩放。
    await client.query("UPDATE question_knowledge SET weight = 0.6 WHERE question_id = 2 AND knowledge_id = 1");

    const r1 = await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "A", knowledgeId: 1 } });
    const b1 = r1.json() as { buildLevelGain: number; scoring: { relevanceEffective: number; decayFactor: number; correctCount: number } };
    expect(b1.buildLevelGain).toBe(1);
    expect(b1.scoring).toMatchObject({ relevanceEffective: 1, decayFactor: 1, correctCount: 1 });

    const r2 = await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 2, answer: "3/4", knowledgeId: 1 } });
    const b2 = r2.json() as { buildLevelGain: number; scoring: { relevanceEffective: number } | null };
    expect(b2.buildLevelGain).toBeCloseTo(0.6, 5);
    expect(b2.scoring?.relevanceEffective).toBeCloseTo(0.6, 5);
    // 小数累积：1 + 0.6 = 1.6
    expect(await buildLevelOf(1)).toBeCloseTo(1.6, 5);
  });

  it("规则v1-(b)：间接题 R≥0.3 首答按 R 缩放；与直接通道并存时取较大者", async () => {
    // q3 只直接挂 kp-b，物化表传播到 kp-a relevance 0.5 → kp-a 语境 +0.5
    const qid = await seedIndirectQuestion("q-ind-b", "0.5");
    const response = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/answer",
      payload: { questionId: qid, answer: "1", knowledgeId: 1 },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { buildLevelGain: number; scoring: { relevanceEffective: number } | null };
    expect(body.buildLevelGain).toBeCloseTo(0.5, 5);
    expect(body.scoring?.relevanceEffective).toBeCloseTo(0.5, 5);
    expect(await buildLevelOf(1)).toBeCloseTo(0.5, 5);
  });

  it("规则v1-(b2)：直接 weight 与物化 relevance 并存时 R_eff 取较大者", async () => {
    // q1 直接挂 kp-a weight 0.4，物化表 relevance 0.7 → R_eff = 0.7（取大）
    await client.query("UPDATE question_knowledge SET weight = 0.4 WHERE question_id = 1 AND knowledge_id = 1");
    await client.query(
      "INSERT INTO question_knowledge_relevance (question_id, knowledge_id, relevance, graph_version) VALUES (1, 1, 0.7, 1)",
    );
    const response = await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "A", knowledgeId: 1 } });
    const body = response.json() as { buildLevelGain: number };
    expect(body.buildLevelGain).toBeCloseTo(0.7, 5);
  });

  it("规则v1-(c)：间接题 0<R<0.3 答对不进建设度，但作答记录照写、不 404", async () => {
    const qid = await seedIndirectQuestion("q-ind-low", "0.2");
    const response = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/answer",
      payload: { questionId: qid, answer: "1", knowledgeId: 1 },
    });
    expect(response.statusCode).toBe(200); // 不 404：作答语境仍然有效
    const body = response.json() as { correct: boolean; buildLevelGain: number; buildLevel: number; scoring: null };
    expect(body.correct).toBe(true);
    expect(body.buildLevelGain).toBe(0); // 低于阈值不得分
    expect(body.scoring).toBeNull();
    expect(await buildLevelOf(1)).toBe(0); // 建设度不动
    // 作答事实照写（错题本/历史派生的唯一事实源）。
    const answers = await client.query("SELECT correct FROM student_answer WHERE student_id = 1 AND question_id = $1", [qid]);
    expect(answers.rows).toEqual([{ correct: true }]);
  });

  it("规则v1-(c2)：间接题 0<R<0.3 答错照进错题本", async () => {
    const qid = await seedIndirectQuestion("q-ind-low-w", "0.2");
    const response = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/answer",
      payload: { questionId: qid, answer: "错", knowledgeId: 1 },
    });
    expect(response.statusCode).toBe(200);
    expect((response.json() as { recordedToWrongBook: boolean }).recordedToWrongBook).toBe(true);
    const wrong = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/wrong-questions" });
    const entries = (wrong.json() as { entries: Array<{ questionId: number; unresolved: boolean }> }).entries;
    expect(entries.find((e) => e.questionId === qid)?.unresolved).toBe(true);
  });

  it("规则v1-(d)：重复答对衰减 100%/50%/25%，第 4 次起 0", async () => {
    // q1 直接 weight 1.0：连答 5 次，收益应为 1 / 0.5 / 0.25 / 0 / 0。
    const gains: number[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "A", knowledgeId: 1 } });
      gains.push((r.json() as { buildLevelGain: number }).buildLevelGain);
    }
    expect(gains[0]).toBeCloseTo(1, 5);
    expect(gains[1]).toBeCloseTo(0.5, 5);
    expect(gains[2]).toBeCloseTo(0.25, 5);
    expect(gains[3]).toBe(0); // 第 4 次起截断为 0（不是 0.125！）
    expect(gains[4]).toBe(0);
    // 累计建设度 = 1 + 0.5 + 0.25 = 1.75（小数正确累积）
    expect(await buildLevelOf(1)).toBeCloseTo(1.75, 5);
  });

  it("规则v1-(e)：答错不计入衰减次数（错后首对仍满分）", async () => {
    // 先答错 3 次，再答对——第 1 次答对仍应为满分 1.0。
    for (let i = 0; i < 3; i++) {
      await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "B", knowledgeId: 1 } });
    }
    const r = await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "A", knowledgeId: 1 } });
    const body = r.json() as { buildLevelGain: number; scoring: { correctCount: number; decayFactor: number } | null };
    expect(body.buildLevelGain).toBeCloseTo(1, 5);
    expect(body.scoring).toMatchObject({ correctCount: 1, decayFactor: 1 });
  });

  it("规则v1-(e2)：衰减粒度是 (student, question, knowledge)——换知识点语境重新计次", async () => {
    // q1 同时挂 kp-a(1.0) 与 kp-b(0.8)：kp-a 答对两次后，kp-b 语境首答仍是 100%。
    await client.query("INSERT INTO question_knowledge (question_id, knowledge_id, weight) VALUES (1, 2, 0.8) ON CONFLICT DO NOTHING");
    await client.query("INSERT INTO student_exploration (student_id, knowledge_id, state, explored_at) VALUES (1, 2, 'explored', now()) ON CONFLICT DO NOTHING");
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "A", knowledgeId: 1 } });
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "A", knowledgeId: 1 } });
    const r = await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "A", knowledgeId: 2 } });
    const body = r.json() as { buildLevelGain: number; scoring: { correctCount: number } | null };
    // kp-b 语境首次答对：weight 0.8 × 100% = 0.8（若错误地跨语境计次会衰减成 0.2）
    expect(body.buildLevelGain).toBeCloseTo(0.8, 5);
    expect(body.scoring?.correctCount).toBe(1);
  });

  it("规则v1-(f)：小数 build_level 正确累积（多次缩放收益求和）", async () => {
    // q1(weight 0.5) 首答 +0.5；q2(weight 0.3 改后) 首答 +0.3 → 累计 0.8
    await client.query("UPDATE question_knowledge SET weight = 0.5 WHERE question_id = 1 AND knowledge_id = 1");
    await client.query("UPDATE question_knowledge SET weight = 0.3 WHERE question_id = 2 AND knowledge_id = 1");
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "A", knowledgeId: 1 } });
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 2, answer: "3/4", knowledgeId: 1 } });
    expect(await buildLevelOf(1)).toBeCloseTo(0.8, 5);
  });

  it("规则v1-(g)：错题重练同规则——重练答对计入衰减序列（与战斗共享计数）", async () => {
    // 战斗答对 1 次（+1），答错 1 次进错题本，重练答对——这是该 (q,k) 第 2 次答对，
    // 衰减 50%：+0.5。再次重练答对是第 3 次：+0.25。
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "A", knowledgeId: 1 } });
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "B", knowledgeId: 1 } });

    const review1 = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/wrong-questions/review",
      payload: { questionId: 1, knowledgeId: 1, answer: "A" },
    });
    const b1 = review1.json() as { correct: boolean; buildLevelAdvanced: boolean; buildLevelGain: number; scoring: { correctCount: number } | null };
    expect(b1.correct).toBe(true);
    expect(b1.buildLevelAdvanced).toBe(true);
    expect(b1.buildLevelGain).toBeCloseTo(0.5, 5); // 第 2 次答对（战斗那次已计）
    expect(b1.scoring?.correctCount).toBe(2);

    const review2 = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/wrong-questions/review",
      payload: { questionId: 1, knowledgeId: 1, answer: "A" },
    });
    const b2 = review2.json() as { buildLevelGain: number };
    expect(b2.buildLevelGain).toBeCloseTo(0.25, 5); // 第 3 次答对 25%
    // 总累积：1 + 0.5 + 0.25 = 1.75
    expect(await buildLevelOf(1)).toBeCloseTo(1.75, 5);
  });

  it("规则v1-(g2)：重练第 4 次答对起收益为 0（衰减截断），buildLevelAdvanced=false", async () => {
    // 连答对 3 次耗尽几何衰减，第 4 次重练答对不得分但销账照常。
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/answer", payload: { questionId: 1, answer: "B", knowledgeId: 1 } });
    for (let i = 0; i < 3; i++) {
      await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/wrong-questions/review", payload: { questionId: 1, knowledgeId: 1, answer: "A" } });
    }
    const review4 = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/wrong-questions/review",
      payload: { questionId: 1, knowledgeId: 1, answer: "A" },
    });
    const b4 = review4.json() as { correct: boolean; resolved: boolean; buildLevelAdvanced: boolean; buildLevelGain: number };
    expect(b4.correct).toBe(true);
    expect(b4.resolved).toBe(true); // 销账语义不受计分影响
    expect(b4.buildLevelAdvanced).toBe(false); // 但收益已枯竭
    expect(b4.buildLevelGain).toBe(0);
    expect(await buildLevelOf(1)).toBeCloseTo(1.75, 5); // 累计停在 1.75
  });
});
