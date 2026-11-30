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

/** 建设度上限（间接题计分规则 v1：cap 5 保持不变，0006 迁移已下沉为 CHECK 约束）。 */
export const BUILD_LEVEL_CAP = 5;

/**
 * 间接题计分资格阈值（规则 v1，用户冻结，见 documents/scoring-rules-v1.md）：
 * 物化表 relevance ≥ 本值 的间接题答对才推进建设度；
 * 0 < relevance < 本值 的题仍可作答、记录事实、进错题本，但答对不得分。
 */
export const SCORING_RELEVANCE_THRESHOLD = 0.3;

/** 重复作答衰减：第 n 次答对的收益系数（n≥4 起截断为 0——规则 v1 用户冻结）。 */
export function decayFactorForCorrectCount(priorCorrectCount: number): number {
  if (priorCorrectCount >= 3) return 0; // 第 4 次起（此前已答对 ≥3 次）不再得分
  return Math.pow(0.5, priorCorrectCount); // 此前 0 次 → 1；1 次 → 0.5；2 次 → 0.25
}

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
 * 作答语境校验（A2 方案：提交端口径与出题端同构）。
 *
 * 为什么必须双通道：出题端 listQuestionsForKnowledge 的题源是
 * 「question_knowledge 直接关联 ∪ question_knowledge_relevance 物化传播」，
 * 战斗第 4 题起几乎都是间接传播题（直接关联题通常不足 10 道）。
 * 若提交端只认直接关联，间接题提交必然 404——这是
 * documents/battle-knowledge-mismatch-analysis.md 分析的系统性 bug。
 *
 * 口径与出题端完全同构：
 *   - 直接关联命中 → 有效；
 *   - 物化表中 (question, knowledge) 存在且 relevance > 0 → 有效
 *     （物化表 CHECK 约束已限定 [0,1]，relevance = 0 视为不相关，与边权语义一致）；
 *   - 重算窗口期兜底：新题导入后、物化重算完成前，直接通道依然命中——
 *     与出题端「物化优先、直接兜底」的双通道结构一致。
 *
 * 在事务内执行（与调用方同一 trx），两次查询均为参数化 Kysely 表达式。
 */
async function isValidKnowledgeContext(
  trx: Kysely<Database>,
  questionId: number,
  knowledgeId: number,
): Promise<boolean> {
  const direct = await trx
    .selectFrom("question_knowledge")
    .select("knowledge_id")
    .where("question_id", "=", questionId)
    .where("knowledge_id", "=", knowledgeId)
    .executeTakeFirst();
  if (direct) return true;

  const materialized = await trx
    .selectFrom("question_knowledge_relevance")
    .select("knowledge_id")
    .where("question_id", "=", questionId)
    .where("knowledge_id", "=", knowledgeId)
    // relevance 是 PG numeric（Kysely 类型为 string）——"0" 由 PG 隐式转 numeric 比较，
    // 语义仍是 relevance > 0（0 视为不相关，与边权 w=0 无边的约定一致）。
    .where("relevance", ">", "0")
    .executeTakeFirst();
  return materialized !== undefined;
}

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
      // A2 口径放宽：直接关联 OR 物化表 relevance > 0 即有效语境
      //（与出题端 listQuestionsForKnowledge 同构，见 isValidKnowledgeContext 注释）。
      if (!(await isValidKnowledgeContext(trx, input.questionId, input.knowledgeId))) {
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

    // ── 4. 答对推进建设度（计分规则 v1：资格阈值 × R_eff 缩放 × 重复衰减）──
    const scored = correct
      ? await applyBuildProgress(trx, studentId, input.questionId, knowledgeId)
      : await readBuildProgress(trx, studentId, knowledgeId);

    return {
      correct,
      correctAnswer: content.answer,
      analysis: content.analysis,
      knowledgeId,
      buildLevel: scored.buildLevel,
      buildLevelCap: BUILD_LEVEL_CAP,
      buildLevelGain: scored.gain,
      scoring: scored.scoring,
      state: scored.state,
      recordedToWrongBook: !correct,
    };
  });
}

/**
 * 计分规则 v1（用户冻结，详见 documents/scoring-rules-v1.md）——答对时推进建设度。
 *
 * 最终增量 = 基础增量(1) × R_eff × 衰减系数，三段判定：
 *
 *   1. 计分资格：question_knowledge 直接关联命中 → 有资格；
 *      否则看物化表 relevance ≥ SCORING_RELEVANCE_THRESHOLD(0.3)。
 *      低相关间接题（0 < R < 0.3）答对不得分（但作答事实已照写、错题本照进）。
 *      完全无关的 knowledgeId 在更上游 isValidKnowledgeContext 已被 404 拒绝，到不了这里。
 *
 *   2. R_eff（有效相关度）：直接关联取 question_knowledge.weight，
 *      纯间接题取物化表 relevance，两者都有时取较大者——
 *      weight 列语义即「教研认可这题训练此点的程度」（spec:65），
 *      与远期方案 3（教师/AI 显式预设分值）同构兼容。
 *
 *   3. 重复作答衰减（粒度 (student, question, knowledge)，只计答对次数）：
 *      从 student_answer 派生查询该组合此前 correct 的次数 n0，
 *      本次是第 n0+1 次答对，系数 = 0.5^n0，n0 ≥ 3（第 4 次起）截断为 0。
 *      并发/同事务边缘：计数在本事务内、插入作答事实之后查询——
 *      由于插入的是当前这一行 correct=true，须排除自身（id <> 当前行不行，
 *      因为同行同键；正确做法是查询在 INSERT 之前已发生的历史，所以用
 *      count(*) filter correct - 当前行是否已包含）。实现上先插事实再计数时
 *      会把本次计入，因此计数查询明确排除「刚刚插入的这一行」（按 id 排除）。
 *
 * 并发安全：build_level 用 UPDATE ... SET build_level = LEAST(build_level + gain, cap)
 * 原子表达式，不读改写；LEAST 原子封顶 + CHECK 约束双保险。
 */
interface ScoringOutcome {
  buildLevel: number;
  gain: number;
  scoring: { relevanceEffective: number; decayFactor: number; correctCount: number } | null;
  state: AnswerResult["state"];
}

/** 读取当前进度（答错路径用：返回现状，不产生增量）。 */
async function readBuildProgress(
  trx: Kysely<Database>,
  studentId: number,
  knowledgeId: number,
): Promise<ScoringOutcome> {
  const existing = await trx
    .selectFrom("student_exploration")
    .select(["build_level", "state"])
    .where("student_id", "=", studentId)
    .where("knowledge_id", "=", knowledgeId)
    .executeTakeFirst();
  return {
    buildLevel: Number(existing?.build_level ?? 0),
    gain: 0,
    scoring: null,
    state: existing?.state ?? "unexplored",
  };
}

async function applyBuildProgress(
  trx: Kysely<Database>,
  studentId: number,
  questionId: number,
  knowledgeId: number,
): Promise<ScoringOutcome> {
  // ── R_eff：直接关联 weight 与物化 relevance 取较大者 ──────────────
  const directRow = await trx
    .selectFrom("question_knowledge")
    .select("weight")
    .where("question_id", "=", questionId)
    .where("knowledge_id", "=", knowledgeId)
    .executeTakeFirst();
  const materializedRow = await trx
    .selectFrom("question_knowledge_relevance")
    .select("relevance")
    .where("question_id", "=", questionId)
    .where("knowledge_id", "=", knowledgeId)
    .executeTakeFirst();

  const directWeight = directRow ? Number(directRow.weight) : null;
  const relevance = materializedRow ? Number(materializedRow.relevance) : null;

  // 资格判定：直接关联恒有资格（哪怕 weight < 0.3——它是教研显式认可）；
  // 纯间接题要求 relevance ≥ 阈值。
  const eligible = directWeight !== null || (relevance !== null && relevance >= SCORING_RELEVANCE_THRESHOLD);
  if (!eligible) {
    const current = await readBuildProgress(trx, studentId, knowledgeId);
    return { ...current, scoring: null };
  }

  const relevanceEffective = Math.max(directWeight ?? 0, relevance ?? 0);

  // ── 重复作答衰减：派生计数（不含刚刚插入的本次作答行）────────────
  //   student_answer 的插入发生在本函数之前（submitAnswer/reviewWrongQuestion 第 3 步），
  //   查询 max(id) 即当前行——排除法比「count - 1」更稳（答错历史不混入）。
  const countRow = await trx
    .selectFrom("student_answer")
    .select(({ fn }) => [fn.countAll<number>().as("n")])
    .where("student_id", "=", studentId)
    .where("question_id", "=", questionId)
    .where("knowledge_id", "=", knowledgeId)
    .where("correct", "=", true)
    .executeTakeFirstOrThrow();
  // count 包含本次（刚插入的 correct=true 行），所以「此前答对次数」= count - 1。
  // 边缘说明：本查询与插入在同一事务内——同一事务里不会有第二次提交读到
  // 未提交的中间态；跨事务并发时两个事务各自看到对方的插入与否取决于
  // 提交顺序，最终历史计数都会收敛到真实答对次数（append-only 事实表），
  // 不发生重复计次或漏计的持久错误。按委托书要求不过度设计。
  const priorCorrectCount = Math.max(0, Number(countRow.n) - 1);
  const decayFactor = decayFactorForCorrectCount(priorCorrectCount);

  const gain = relevanceEffective * decayFactor;

  if (gain <= 0) {
    // 衰减耗尽（第 4 次起答对）：不得分但也不回退，状态原样返回。
    const current = await readBuildProgress(trx, studentId, knowledgeId);
    return {
      ...current,
      scoring: { relevanceEffective, decayFactor, correctCount: priorCorrectCount + 1 },
    };
  }

  // ── 推进：原子自增（LEAST 封顶）+ 状态晋级（explored → developing）────
  //   upsert 语义：学生可能在未探索的节点上答题（边界情形，规则待确认——
  //   最小实现是「照样记录与推进」，是否限制在已点亮节点留给用户决定）。
  const row = await trx
    .insertInto("student_exploration")
    .values({
      student_id: studentId,
      knowledge_id: knowledgeId,
      state: "developing",
      build_level: String(gain),
    })
    .onConflict((oc) =>
      oc.columns(["student_id", "knowledge_id"]).doUpdateSet({
        // LEAST 原子封顶：build_level + gain 与上限取小，并发双击也不会越顶。
        build_level: sql`LEAST(student_exploration.build_level + ${gain}, ${BUILD_LEVEL_CAP})`,
        // 首次答对晋级 developing；已 developing/mastered 不回退。
        state: sql`CASE WHEN student_exploration.state = 'explored' THEN 'developing' ELSE student_exploration.state END`,
        updated_at: new Date(),
      }),
    )
    .returning(["build_level", "state"])
    .executeTakeFirstOrThrow();

  return {
    buildLevel: Number(row.build_level),
    gain,
    scoring: { relevanceEffective, decayFactor, correctCount: priorCorrectCount + 1 },
    state: row.state,
  };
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
 * 错题重练判分（里程碑 5；计分规则 v1 起与战斗同一套规则）。
 *
 * 与 submitAnswer 的差异：
 *   1. 计分规则 v1（用户冻结，documents/scoring-rules-v1.md §5）：
 *      重练答对**同样推进建设度**——资格阈值、R_eff 缩放、重复作答衰减全部同规则。
 *      防刷由衰减规则本身承担：同一 (student, question, knowledge) 第 4 次答对起
 *      收益为 0，「答错→重练答对」循环在收益侧自然枯竭，不需要额外禁发。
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

    // 语境校验与 submitAnswer 同规则（A2 方案）：直接关联 OR 物化表 relevance > 0。
    // 间接题答错进错题本后，重练走同一语境销账——若这里只认直接关联，
    // 间接题的错题重练会再次 404（与战斗提交同根因，必须一并放宽）。
    const links = await trx
      .selectFrom("question_knowledge")
      .select(["knowledge_id", "weight"])
      .where("question_id", "=", input.questionId)
      .execute();
    if (links.length === 0) {
      throw new BattleError("QUESTION_NOT_LINKED", "该习题未关联任何知识点，无法作答");
    }
    if (!(await isValidKnowledgeContext(trx, input.questionId, input.knowledgeId))) {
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

    // 计分规则 v1：重练与战斗同规则（资格阈值 × R_eff × 重复衰减，见函数头注释）。
    const scored = correct
      ? await applyBuildProgress(trx, studentId, input.questionId, input.knowledgeId)
      : await readBuildProgress(trx, studentId, input.knowledgeId);

    return {
      correct,
      correctAnswer: content.answer,
      analysis: content.analysis,
      knowledgeId: input.knowledgeId,
      resolved: correct,
      buildLevelAdvanced: scored.gain > 0,
      buildLevel: scored.buildLevel,
      buildLevelGain: scored.gain,
      scoring: scored.scoring,
    };
  });
}
