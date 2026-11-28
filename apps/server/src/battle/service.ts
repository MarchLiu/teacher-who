/**
 * battle/service.ts —— 习题/战斗流程的领域逻辑（里程碑 4）。
 *
 * spec 对应：做习题相当于采集/战斗，做对推进建设与探索，做错进入错题本。
 *
 * ── 最小合理实现与「待确认」标注 ─────────────────────────────────
 *   1. 判分（gradeAnswer）：
 *      choice 题：归一化后精确匹配选项字母（大小写/空白不敏感）；
 *      fill 题：归一化后精确匹配参考答案文本（去空白、统一全半角常见符号）。
 *      待确认：数学等价判分（1/2 与 2/4、√2 与 2^0.5、多解无序等）
 *      需要符号计算库支持，本里程碑只实现文本归一——种子题的答案设计
 *      已按「唯一规范写法」出题以规避此限制。
 *   2. 建设度推进：答对 build_level +1，上限 BUILD_LEVEL_CAP = 5（待确认：
 *      上限数值与每级收益均未冻结）；首次答对时 state explored → developing；
 *      mastered 终态规则未冻结，本里程碑不实现。答错不加不减。
 *   3. 作答语境 knowledgeId：一道题可关联多个知识点，战斗按知识点发起。
 *      前端未指定时取「权重最高的直接关联知识点」（并列取 id 最小者）。
 *   4. 错题本：从 student_answer 派生（不建物化表，理由见 0003 迁移注释）。
 *      「未解决」= 对该题最近一次作答为错；「已解决」= 曾答错但最近一次已对。
 *
 * ── 出题排序（spec 相关度已确认）─────────────────────────────────
 *   GET questions 按与该知识点的相关度降序：
 *     物化表 question_knowledge_relevance 的值优先（R = 1/D_min 经直接权重传播），
 *     无物化行时退回 question_knowledge 直接权重兜底——
 *     导入新题后未重算的窗口期接口仍可用（导入器会自动重算，兜底是双保险）。
 *   直接关联优先体现在物化值本身：直接入口 relevance ≈ w_direct × 1（自身 R=1），
 *   间接传播严格衰减，自然排在直接关联之后。
 */
import type { Kysely } from "kysely";
import { sql } from "kysely";
import type { Database } from "../db/types.js";
import type {
  AnswerResult,
  BattleQuestion,
  QuestionContent,
  ReviewResult,
  WrongQuestionEntry,
  WrongQuestionStats,
} from "@teacher/shared";

/** 建设度上限（待确认：数值规则未冻结，最小实现取 5 级）。 */
export const BUILD_LEVEL_CAP = 5;

/** 战斗失败的业务错误：路由层按 code 映射 HTTP 状态码。 */
export class BattleError extends Error {
  constructor(
    public readonly code: "STUDENT_NOT_FOUND" | "QUESTION_NOT_FOUND" | "KNOWLEDGE_NOT_FOUND" | "QUESTION_NOT_LINKED",
    message: string,
  ) {
    super(message);
    this.name = "BattleError";
  }
}

/**
 * 答案文本归一化：判分前的唯一变换，集中在这里便于审计。
 *   - 去除所有空白字符（"3/4 " 与 "3 / 4" 同判）；
 *   - 大小写不敏感（choice 字母、x 与 X）；
 *   - 常见全角符号转半角（，。（）等不影响数学内容，但全角正负号/减号统一）。
 * 不做数学等价变换（待确认，见文件头注释）。
 */
export function normalizeAnswer(raw: string): string {
  return raw
    .replace(/\s+/g, "")
    .toLowerCase()
    .replace(/−/g, "-") // U+2212 数学减号 → 连字符
    .replace(/－/g, "-") // 全角连字符
    .replace(/＼/g, "/")
    .replace(/√/g, "√"); // 根号保持原字符，显式列出为后续扩展锚点
}

/**
 * 判分（纯函数，单独抽出便于单元测试）。
 * choice：answer 必须是选项字母（大小写不敏感）；
 * fill：归一化精确匹配参考答案。支持参考答案用「|」分隔多个等价写法
 * （种子题当前均为唯一写法，此通道为未来多解/等价写法预留）。
 */
export function gradeAnswer(content: QuestionContent, answer: string): boolean {
  const normalized = normalizeAnswer(answer);
  if (normalized.length === 0) return false;
  const accepted = content.answer
    .split("|")
    .map((variant) => normalizeAnswer(variant))
    .filter((variant) => variant.length > 0);
  return accepted.includes(normalized);
}

/**
 * 按相关度降序取某知识点的习题。
 *
 * SQL 结构：以 question_knowledge_relevance（物化，knowledge_id 命中）为主体，
 * 再并入「有直接关联但物化表没覆盖」的题（如重算前的窗口期）。
 * 一行一题：物化优先、直接兜底，用 max 聚合防重。
 */
export async function listQuestionsForKnowledge(
  db: Kysely<Database>,
  knowledgeId: number,
): Promise<BattleQuestion[]> {
  // 物化相关度通道：question_knowledge_relevance 中 knowledge_id = 本知识点的行。
  const materialized = await db
    .selectFrom("question_knowledge_relevance as qkr")
    .innerJoin("question as q", "q.id", "qkr.question_id")
    .select(["q.id as questionId", "q.key", "q.content", "qkr.relevance"])
    .where("qkr.knowledge_id", "=", knowledgeId)
    .execute();

  // 直接关联通道：question_knowledge 中 knowledge_id = 本知识点的行。
  const direct = await db
    .selectFrom("question_knowledge as qk")
    .innerJoin("question as q", "q.id", "qk.question_id")
    .select(["q.id as questionId", "q.key", "q.content", "qk.weight"])
    .where("qk.knowledge_id", "=", knowledgeId)
    .execute();

  // 合并：同一题若两通道都命中，取相关度较高者（直接关联通常即最大值）。
  // 出题列表剥离答案与解析（shared/publicQuestionContentSchema）——
  // 作答前答案不下发，判分结果里再揭晓。
  const stripSecret = (content: unknown): BattleQuestion["content"] => {
    const full = content as unknown as QuestionContent;
    const { answer: _answer, analysis: _analysis, ...publicContent } = full;
    return publicContent;
  };
  const byQuestion = new Map<number, BattleQuestion>();
  for (const row of direct) {
    byQuestion.set(row.questionId, {
      questionId: row.questionId,
      key: row.key,
      content: stripSecret(row.content),
      relevance: Number(row.weight),
      relevanceSource: "direct",
    });
  }
  for (const row of materialized) {
    const existing = byQuestion.get(row.questionId);
    const relevance = Number(row.relevance);
    if (!existing || relevance > existing.relevance) {
      byQuestion.set(row.questionId, {
        questionId: row.questionId,
        key: row.key,
        content: stripSecret(row.content),
        relevance: Math.max(relevance, existing?.relevance ?? 0),
        relevanceSource: "materialized",
      });
    }
  }

  // 场次上限：连通的图谱会把全题库都传播出非零相关度（物化表覆盖所有连通题），
  // 一场战斗不可能也不应该做完整个题库。取相关度最高的前 BATTLE_QUESTION_CAP 题——
  // 直接关联（relevance ≈ 1）永远排在最前，间接题按传播衰减自然递补。
  // 待确认：场次题量规则未冻结，是否需要「只出直接关联题」留给用户决定。
  return [...byQuestion.values()]
    .sort((a, b) => b.relevance - a.relevance || a.questionId - b.questionId)
    .slice(0, BATTLE_QUESTION_CAP);
}

/** 单场战斗的题量上限（待确认：最小实现取 10——一场战斗的节奏参考战棋遭遇战）。 */
export const BATTLE_QUESTION_CAP = 10;

/**
 * 判分 + 记录 + 推进建设度（写模型，事务内执行）。
 *
 * 事务四步：存在性校验 → 语境解析 → 插入作答事实 → 答对推进 build_level。
 * 并发安全：build_level 用 UPDATE ... SET build_level = LEAST(build_level + 1, cap)
 * 的原子自增表达式，不读改写，天然防并发丢失更新。
 */
export async function submitAnswer(
  db: Kysely<Database>,
  studentId: number,
  input: { questionId: number; answer: string; knowledgeId?: number },
): Promise<AnswerResult> {
  return db.transaction().execute(async (trx) => {
    // ── 1. 存在性校验 ──────────────────────────────────────────
    const student = await trx
      .selectFrom("user")
      .select("id")
      .where("role", "=", "student")
      .where("id", "=", studentId)
      .executeTakeFirst();
    if (!student) throw new BattleError("STUDENT_NOT_FOUND", "学生不存在");

    const question = await trx
      .selectFrom("question")
      .select(["id", "content"])
      .where("id", "=", input.questionId)
      .executeTakeFirst();
    if (!question) throw new BattleError("QUESTION_NOT_FOUND", "习题不存在");
    const content = question.content as unknown as QuestionContent;

    // ── 2. 作答语境：显式指定优先；否则取权重最高的直接关联知识点 ──
    const links = await trx
      .selectFrom("question_knowledge")
      .select(["knowledge_id", "weight"])
      .where("question_id", "=", input.questionId)
      .execute();
    if (links.length === 0) {
      throw new BattleError("QUESTION_NOT_LINKED", "该习题未关联任何知识点，无法作答");
    }

    let knowledgeId: number;
    if (input.knowledgeId !== undefined) {
      if (!links.some((link) => link.knowledge_id === input.knowledgeId)) {
        throw new BattleError("KNOWLEDGE_NOT_FOUND", "该习题与指定知识点无关联");
      }
      knowledgeId = input.knowledgeId;
    } else {
      const best = links.slice().sort((a, b) => Number(b.weight) - Number(a.weight) || a.knowledge_id - b.knowledge_id)[0]!;
      knowledgeId = best.knowledge_id;
    }

    // ── 3. 判分 + 事实记录 ─────────────────────────────────────
    const correct = gradeAnswer(content, input.answer);
    await trx
      .insertInto("student_answer")
      .values({
        student_id: studentId,
        question_id: input.questionId,
        knowledge_id: knowledgeId,
        correct,
        answer_text: input.answer,
      })
      .execute();

    // ── 4. 答对推进建设度（原子自增 + 上限 + 状态晋级）──────────
    //    upsert 语义：学生可能在未探索的节点上答题（边界情形，规则待确认——
    //    最小实现是「照样记录与推进」，是否限制在已点亮节点留给用户决定）。
    let buildLevel = 0;
    let state: AnswerResult["state"] = "explored";
    if (correct) {
      const row = await trx
        .insertInto("student_exploration")
        .values({
          student_id: studentId,
          knowledge_id: knowledgeId,
          state: "developing",
          build_level: 1,
        })
        .onConflict((oc) =>
          oc.columns(["student_id", "knowledge_id"]).doUpdateSet({
            // LEAST 原子封顶：build_level + 1 与上限取小，并发双击也不会越顶。
            build_level: sql`LEAST(student_exploration.build_level + 1, ${BUILD_LEVEL_CAP})`,
            // 首次答对晋级 developing；已 developing/mastered 不回退。
            state: sql`CASE WHEN student_exploration.state = 'explored' THEN 'developing' ELSE student_exploration.state END`,
            updated_at: new Date(),
          }),
        )
        .returning(["build_level", "state"])
        .executeTakeFirstOrThrow();
      buildLevel = row.build_level;
      state = row.state;
    } else {
      const existing = await trx
        .selectFrom("student_exploration")
        .select(["build_level", "state"])
        .where("student_id", "=", studentId)
        .where("knowledge_id", "=", knowledgeId)
        .executeTakeFirst();
      buildLevel = existing?.build_level ?? 0;
      state = existing?.state ?? "unexplored";
    }

    return {
      correct,
      correctAnswer: content.answer,
      analysis: content.analysis,
      knowledgeId,
      buildLevel,
      buildLevelCap: BUILD_LEVEL_CAP,
      state,
      recordedToWrongBook: !correct,
    };
  });
}

/**
 * 错题本派生查询（不建物化表——理由见 0003 迁移头部注释）。
 *
 * 派生逻辑（纯 SQL 一次聚合）：
 *   以 (question_id, knowledge_id) 为分组取最近一次作答（max answered_at），
 *   最近一次为错 = unresolved（仍在错题本）；
 *   最近一次为对但曾经错过 = 已解决（spec：错题本和已解决习题分开列清）。
 *   从未答错的题不出现在任何一组。
 * knowledgeId 可选过滤即「知识点局部错题本」。
 */
export async function listWrongQuestions(
  db: Kysely<Database>,
  studentId: number,
  knowledgeId?: number,
): Promise<WrongQuestionEntry[]> {
  let query = db
    .selectFrom("student_answer as sa")
    .innerJoin("question as q", "q.id", "sa.question_id")
    .innerJoin("knowledge_point as kp", "kp.id", "sa.knowledge_id")
    .select([
      "sa.question_id as questionId",
      "q.key",
      "q.content",
      "sa.knowledge_id as knowledgeId",
      "kp.key as knowledgeKey",
      "kp.meta as knowledgeMeta",
      sql<Date>`max(sa.answered_at)`.as("lastAnsweredAt"),
      sql<number>`count(*) filter (where sa.correct = false)`.as("wrongCount"),
      // 最近一次作答的正确性与答案：PG 的 (array_agg(x ORDER BY t DESC))[1]
      // 惯用法取「最新一行」的值。
      sql<boolean>`(array_agg(sa.correct ORDER BY sa.answered_at DESC, sa.id DESC))[1]`.as("lastCorrect"),
      sql<string>`(array_agg(sa.answer_text ORDER BY sa.answered_at DESC, sa.id DESC))[1]`.as("lastAnswer"),
    ])
    .where("sa.student_id", "=", studentId)
    .groupBy(["sa.question_id", "sa.knowledge_id", "q.key", "q.content", "kp.key", "kp.meta"])
    // 只保留「曾经答错过」的组：从未答错不属于错题本语义。
    .having(sql`count(*) filter (where sa.correct = false)`, ">", 0);

  if (knowledgeId !== undefined) {
    query = query.where("sa.knowledge_id", "=", knowledgeId);
  }

  const rows = await query.execute();

  return rows
    .map((row) => {
      const metaName = (row.knowledgeMeta as { name?: unknown }).name;
      return {
        questionId: row.questionId,
        key: row.key,
        content: row.content as unknown as QuestionContent,
        knowledgeId: row.knowledgeId,
        knowledgeKey: row.knowledgeKey,
        knowledgeName: typeof metaName === "string" && metaName.length > 0 ? metaName : row.knowledgeKey,
        lastAnsweredAt: row.lastAnsweredAt.toISOString(),
        lastAnswer: row.lastAnswer,
        wrongCount: Number(row.wrongCount),
        unresolved: !row.lastCorrect,
      } satisfies WrongQuestionEntry;
    })
    .sort((a, b) => b.lastAnsweredAt.localeCompare(a.lastAnsweredAt));
}

/**
 * 错题本统计（从已派生的 entries 汇总——不再发第二轮 SQL）。
 *
 * 为什么从 entries 派生而不是独立聚合查询？
 *   统计必须与列表严格同源：如果各查各的，并发写入的窗口里会出现
 *   「列表 5 条但统计说 4 条」的不一致。入口查询本来就是一次聚合，
 *   统计只是它的纯函数折叠，零额外数据库成本。
 */
export function summarizeWrongQuestions(entries: WrongQuestionEntry[]): WrongQuestionStats {
  const byKnowledgeMap = new Map<number, { knowledgeKey: string; knowledgeName: string; unresolved: number; resolved: number }>();
  let unresolved = 0;
  let resolved = 0;
  for (const entry of entries) {
    const bucket = byKnowledgeMap.get(entry.knowledgeId) ?? {
      knowledgeKey: entry.knowledgeKey,
      knowledgeName: entry.knowledgeName,
      unresolved: 0,
      resolved: 0,
    };
    if (entry.unresolved) {
      bucket.unresolved += 1;
      unresolved += 1;
    } else {
      bucket.resolved += 1;
      resolved += 1;
    }
    byKnowledgeMap.set(entry.knowledgeId, bucket);
  }
  return {
    total: entries.length,
    unresolved,
    resolved,
    byKnowledge: [...byKnowledgeMap.entries()]
      .map(([knowledgeId, bucket]) => ({ knowledgeId, ...bucket }))
      // 未解决数降序（最需要关注的排最前），并列按 id 升序保稳定。
      .sort((a, b) => b.unresolved - a.unresolved || a.knowledgeId - b.knowledgeId),
  };
}

/**
 * 错题重练判分（里程碑 5）。
 *
 * 与 submitAnswer 的差异（为什么不能简单复用）：
 *   1. 答对不推进 build_level——重练是对既有错题的补偿练习，
 *      若也加建设度，学生可以对同一道题反复刷分（答错→重练答对→再答错…）。
 *      待确认：教师可能希望重练也有奖励；规则冻结前走防刷的最小实现，
 *      本注释即标注点。
 *   2. 必须显式带 knowledgeId——销账粒度是 (question, knowledge) 语境，
 *      错题本条目本身就带这个语境，重练必须原样打回去才能精准销账。
 *   3. 不要求该题当前处于未解决状态——已解决的题也允许再练（巩固），
 *      只是结果里 resolved 如实反映最新状态。
 *
 * 事实记录仍然进 student_answer（append-only）——销账是派生查询的自然结果：
 * 最近一次作答变对，unresolved 即翻转为 false。这就是「不建物化表」的红利：
 * 销账不需要任何额外的状态机写入。
 */
export async function reviewWrongQuestion(
  db: Kysely<Database>,
  studentId: number,
  input: { questionId: number; knowledgeId: number; answer: string },
): Promise<ReviewResult> {
  return db.transaction().execute(async (trx) => {
    const student = await trx
      .selectFrom("user")
      .select("id")
      .where("role", "=", "student")
      .where("id", "=", studentId)
      .executeTakeFirst();
    if (!student) throw new BattleError("STUDENT_NOT_FOUND", "学生不存在");

    const question = await trx
      .selectFrom("question")
      .select(["id", "content"])
      .where("id", "=", input.questionId)
      .executeTakeFirst();
    if (!question) throw new BattleError("QUESTION_NOT_FOUND", "习题不存在");
    const content = question.content as unknown as QuestionContent;

    // 语境校验与 submitAnswer 同规则：习题必须与指定知识点有直接关联。
    const links = await trx
      .selectFrom("question_knowledge")
      .select(["knowledge_id", "weight"])
      .where("question_id", "=", input.questionId)
      .execute();
    if (links.length === 0) {
      throw new BattleError("QUESTION_NOT_LINKED", "该习题未关联任何知识点，无法作答");
    }
    if (!links.some((link) => link.knowledge_id === input.knowledgeId)) {
      throw new BattleError("KNOWLEDGE_NOT_FOUND", "该习题与指定知识点无关联");
    }

    const correct = gradeAnswer(content, input.answer);
    await trx
      .insertInto("student_answer")
      .values({
        student_id: studentId,
        question_id: input.questionId,
        knowledge_id: input.knowledgeId,
        correct,
        answer_text: input.answer,
      })
      .execute();

    return {
      correct,
      correctAnswer: content.answer,
      analysis: content.analysis,
      knowledgeId: input.knowledgeId,
      resolved: correct,
      // 待确认：重练答对不推进建设度（防刷分，见函数头注释）。
      buildLevelAdvanced: false,
    };
  });
}
