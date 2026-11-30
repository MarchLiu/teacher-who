/**
 * routes/teachers.ts —— 教师侧 API（里程碑 6 起；里程碑 7 补齐后台数据面）。
 *
 * 端点矩阵：
 *   GET    /api/teachers/:id/students              名下学生列表 + 进度概览（丰富版）
 *   POST   /api/teachers/:id/students              按用户名把学生加入名下（幂等）
 *   DELETE /api/teachers/:id/students/:studentId   把学生移出名下（不删学生数据）
 *   GET    /api/teachers/:id/students/:studentId   学生详情：概览 + 错题分布 + 近期作答
 *
 * ── 权限矩阵（本路由文件）───────────────────────────────────────
 *   :id 指定的教师必须是教师本人或 admin——教师 A 不能管理教师 B 的学生。
 *   详情接口还要求「该学生确在 :id 名下」（admin 全通）——
 *   与 /api/students/:id/* 的 checkStudentAccess 同源语义，
 *   但这里教师 id 由路径给出，绕不开自我校验。
 *
 * ── 进度概览的指标出处 ─────────────────────────────────────────
 *   点亮数/状态分布/建设度分布  来自 student_exploration（按 state 分组聚合）；
 *   未解决错题数                从 student_answer 派生（与错题本同规则：
 *                              每 (question,knowledge) 取最近一次作答，为错则计数）；
 *   lastActiveAt               student_answer 的 max(answered_at)；
 *   totalNodes                 当前图谱未过期知识点总数（分母由后端给，
 *                              否则前端只能靠 map 长度猜——学生侧地图是裁剪视图）。
 *   单人单查询在学生量级（几十~几百）下完全够用；
 *   未来班级大了再评估物化（与 0003 迁移头部注释同一决策框架）。
 */
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { sql } from "kysely";
import { z } from "zod";
import {
  addStudentInputSchema,
  type TeacherStudentAnswer,
  type TeacherStudentOverview,
} from "@teacher/shared";
import type { Database } from "../db/types.js";
import type { Kysely } from "kysely";
import { listWrongQuestions, summarizeWrongQuestions } from "../battle/service.js";

const teacherParamsSchema = z.object({ id: z.coerce.number().int().positive() });
const teacherStudentParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
  studentId: z.coerce.number().int().positive(),
});

/** 校验「请求者可以操作 :id 这位教师的数据」：本人或 admin。 */
function assertTeacherSelfOrAdmin(
  fastify: FastifyInstance,
  request: { currentUser: { id: number; role: string } | null; params: unknown },
): { ok: true } | { ok: false; status: number; message: string } {
  const params = request.params as { id: number };
  const me = request.currentUser;
  if (!me) return { ok: false, status: 401, message: "请先登录" };
  if (me.role !== "admin" && me.id !== params.id) {
    return { ok: false, status: 403, message: "只能管理自己的学生名单" };
  }
  return { ok: true };
}

async function teacherExists(db: Kysely<Database>, teacherId: number): Promise<boolean> {
  const row = await db
    .selectFrom("user")
    .select("id")
    .where("id", "=", teacherId)
    .where("role", "=", "teacher")
    .executeTakeFirst();
  return row !== undefined;
}

async function isOwnStudent(db: Kysely<Database>, teacherId: number, studentId: number): Promise<boolean> {
  const row = await db
    .selectFrom("teacher_student")
    .select("student_id")
    .where("teacher_id", "=", teacherId)
    .where("student_id", "=", studentId)
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * 解析学生默认图谱 id（与 routes/students.ts 同规则——primary 优先，否则 id 最小）。
 * 概览的分母（totalNodes）必须与学生实际面对的图谱一致，
 * 否则「点亮 8/120」的分母是另一份图谱的节点数，统计毫无意义。
 */
async function resolveDefaultGraphId(db: Kysely<Database>): Promise<number | null> {
  const graph = await db
    .selectFrom("graph")
    .select("id")
    .orderBy(sql`COALESCE((meta->>'role') = 'primary', false)`, "desc")
    .orderBy("id")
    .limit(1)
    .executeTakeFirst();
  return graph?.id ?? null;
}

interface OverviewRow {
  student_id: number;
  username: string;
  display_name: string;
  lit_count: number;
  explored_count: number;
  developing_count: number;
  mastered_count: number;
  total_build_level: number;
  unresolved_wrong_count: number;
  last_active_at: Date | null;
}

function toOverview(
  row: OverviewRow,
  totalNodes: number,
  buildLevelDistribution: Record<string, number>,
): TeacherStudentOverview {
  return {
    studentId: Number(row.student_id),
    username: row.username,
    displayName: row.display_name,
    litCount: Number(row.lit_count),
    totalNodes,
    exploredCount: Number(row.explored_count),
    developingCount: Number(row.developing_count),
    masteredCount: Number(row.mastered_count),
    totalBuildLevel: Number(row.total_build_level),
    buildLevelDistribution,
    unresolvedWrongCount: Number(row.unresolved_wrong_count),
    lastActiveAt: row.last_active_at ? row.last_active_at.toISOString() : null,
  };
}

/** 批量查询名下学生的建设度分布（buildLevel → 节点数），返回 studentId 索引的 map。
 *  计分规则 v1 起 build_level 是小数（0006 迁移）：分布按 floor 整数分桶
 *  （3.7 计入 "3" 桶），教师看到的是「达到第几级」的分布而不是精确小数直方图——
 *  小数位本身就是连续进度的表达，逐值分桶会让分布稀释失去意义。 */
async function loadBuildLevelDistributions(
  db: Kysely<Database>,
  studentIds: number[],
): Promise<Map<number, Record<string, number>>> {
  const result = new Map<number, Record<string, number>>();
  if (studentIds.length === 0) return result;
  const rows = await db
    .selectFrom("student_exploration")
    .select(["student_id", sql<number>`floor(build_level)::int`.as("build_bucket"), sql<number>`count(*)`.as("n")])
    .where("student_id", "in", studentIds)
    .groupBy(["student_id", sql`floor(build_level)`])
    .execute();
  for (const row of rows) {
    const dist = result.get(row.student_id) ?? {};
    dist[String(row.build_bucket)] = Number(row.n);
    result.set(row.student_id, dist);
  }
  return result;
}

/** 教师名下学生的进度概览（GET 列表与详情复用同一聚合）。 */
export async function loadStudentOverviews(db: Kysely<Database>, teacherId: number): Promise<TeacherStudentOverview[]> {
  // Kysely 对多层嵌套聚合的表达力有限，这里用参数化 sql 片段写清意图——
  // 所有值都是绑定参数/列引用，无字符串拼接注入面。
  const rows = await sql<OverviewRow>`
    SELECT u.id AS student_id,
           u.username,
           u.display_name,
           COALESCE(ex.lit_count, 0)::int AS lit_count,
           COALESCE(ex.explored_count, 0)::int AS explored_count,
           COALESCE(ex.developing_count, 0)::int AS developing_count,
           COALESCE(ex.mastered_count, 0)::int AS mastered_count,
           COALESCE(ex.total_build_level, 0)::float8 AS total_build_level,
           COALESCE(wq.unresolved_wrong_count, 0)::int AS unresolved_wrong_count,
           act.last_active_at
    FROM teacher_student ts
    JOIN "user" u ON u.id = ts.student_id
    LEFT JOIN (
      SELECT student_id,
             count(*) FILTER (WHERE state IN ('explored', 'developing', 'mastered')) AS lit_count,
             count(*) FILTER (WHERE state = 'explored') AS explored_count,
             count(*) FILTER (WHERE state = 'developing') AS developing_count,
             count(*) FILTER (WHERE state = 'mastered') AS mastered_count,
             sum(build_level) AS total_build_level
      FROM student_exploration
      GROUP BY student_id
    ) ex ON ex.student_id = u.id
    LEFT JOIN (
      SELECT student_id, count(*) AS unresolved_wrong_count
      FROM (
        SELECT DISTINCT ON (student_id, question_id, knowledge_id)
               student_id, question_id, knowledge_id, correct
        FROM student_answer
        ORDER BY student_id, question_id, knowledge_id, answered_at DESC
      ) latest
      WHERE correct = false
      GROUP BY student_id
    ) wq ON wq.student_id = u.id
    LEFT JOIN (
      SELECT student_id, max(answered_at) AS last_active_at
      FROM student_answer
      GROUP BY student_id
    ) act ON act.student_id = u.id
    WHERE ts.teacher_id = ${teacherId}
    ORDER BY u.id
  `.execute(db);

  const graphId = await resolveDefaultGraphId(db);
  const totalNodes =
    graphId === null
      ? 0
      : Number(
          (
            await db
              .selectFrom("knowledge_point")
              .select(sql<number>`count(*)`.as("n"))
              .where("end", "is", null)
              .executeTakeFirstOrThrow()
          ).n,
        );
  // knowledge_point 当前是全局表（无 graph_id 列）——分母就是未过期节点总数。
  // 若未来分图建点（多课程地图并存），这里需要按 graph_id 过滤（待确认）。

  const distributions = await loadBuildLevelDistributions(
    db,
    rows.rows.map((row) => Number(row.student_id)),
  );
  return rows.rows.map((row) => toOverview(row, totalNodes, distributions.get(Number(row.student_id)) ?? {}));
}

export async function teacherRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  /** 共用的「教师本人或 admin」闸门 + 404 检查，返回 null 表示已通过。 */
  async function guard(
    request: { currentUser: { id: number; role: string } | null; params: unknown },
    reply: { code: (n: number) => { send: (body: unknown) => unknown } },
  ): Promise<boolean> {
    const g = assertTeacherSelfOrAdmin(fastify, request);
    if (!g.ok) {
      reply.code(g.status).send({ error: { code: g.status === 401 ? "UNAUTHORIZED" : "FORBIDDEN", message: g.message } });
      return false;
    }
    const params = request.params as { id: number };
    if (!(await teacherExists(fastify.db, params.id))) {
      reply.code(404).send({ error: { code: "TEACHER_NOT_FOUND", message: "教师不存在" } });
      return false;
    }
    return true;
  }

  // 名下学生列表+进度概览。
  app.get(
    "/api/teachers/:id/students",
    { schema: { params: teacherParamsSchema }, preHandler: [fastify.requireRole("teacher", "admin")] },
    async (request, reply) => {
      if (!(await guard(request, reply))) return;
      const students = await loadStudentOverviews(fastify.db, request.params.id);
      return { teacherId: request.params.id, students };
    },
  );

  // 添加学生到名下。幂等：重复添加返回 200 而非冲突错误——
  // 「已在我名下」与「刚加入名下」对教师的意图而言是同一终态。
  app.post(
    "/api/teachers/:id/students",
    { schema: { params: teacherParamsSchema, body: addStudentInputSchema }, preHandler: [fastify.requireRole("teacher", "admin")] },
    async (request, reply) => {
      if (!(await guard(request, reply))) return;
      const student = await fastify.db
        .selectFrom("user")
        .select(["id", "username", "display_name"])
        .where("username", "=", request.body.studentUsername)
        .where("role", "=", "student")
        .executeTakeFirst();
      if (!student) {
        return reply.code(404).send({ error: { code: "STUDENT_NOT_FOUND", message: "没有这个名字的学生账户" } });
      }
      await fastify.db
        .insertInto("teacher_student")
        .values({ teacher_id: request.params.id, student_id: student.id })
        .onConflict((oc) => oc.doNothing())
        .execute();
      const students = await loadStudentOverviews(fastify.db, request.params.id);
      return { teacherId: request.params.id, students };
    },
  );

  // 移出名下：只删关系行，不动学生的任何学习数据。
  // 幂等——「不在名下」与「刚移出」是同一终态；但 404 与否对教师 UI 有语义，
  // 这里选择幂等 200（前端按刷新后的列表渲染即可，无需区分）。
  app.delete(
    "/api/teachers/:id/students/:studentId",
    { schema: { params: teacherStudentParamsSchema }, preHandler: [fastify.requireRole("teacher", "admin")] },
    async (request, reply) => {
      if (!(await guard(request, reply))) return;
      await fastify.db
        .deleteFrom("teacher_student")
        .where("teacher_id", "=", request.params.id)
        .where("student_id", "=", request.params.studentId)
        .execute();
      const students = await loadStudentOverviews(fastify.db, request.params.id);
      return { teacherId: request.params.id, students };
    },
  );

  // 学生详情：概览 + 错题分布（与错题本同源派生） + 最近 20 条作答。
  // admin 全通；教师必须是本人且该学生在名下。
  app.get(
    "/api/teachers/:id/students/:studentId",
    { schema: { params: teacherStudentParamsSchema }, preHandler: [fastify.requireRole("teacher", "admin")] },
    async (request, reply) => {
      if (!(await guard(request, reply))) return;
      const me = request.currentUser!;
      if (me.role !== "admin" && !(await isOwnStudent(fastify.db, request.params.id, request.params.studentId))) {
        return reply.code(403).send({ error: { code: "FORBIDDEN", message: "该学生不在你的名下" } });
      }
      const student = await fastify.db
        .selectFrom("user")
        .select("id")
        .where("id", "=", request.params.studentId)
        .where("role", "=", "student")
        .executeTakeFirst();
      if (!student) {
        return reply.code(404).send({ error: { code: "STUDENT_NOT_FOUND", message: "学生不存在" } });
      }

      const studentId = request.params.studentId;
      const overviews = await loadStudentOverviews(fastify.db, request.params.id);
      const overview = overviews.find((o) => o.studentId === studentId);
      // admin 直查非名下学生时 overview 不存在——补一个零值概览，
      // 但字段必须真实：错题/作答照常查（数据本来就属于这个学生）。
      const fallbackOverview: TeacherStudentOverview = {
        studentId,
        username: "",
        displayName: "",
        litCount: 0,
        totalNodes: overview?.totalNodes ?? 0,
        exploredCount: 0,
        developingCount: 0,
        masteredCount: 0,
        totalBuildLevel: 0,
        buildLevelDistribution: {},
        unresolvedWrongCount: 0,
        lastActiveAt: null,
      };

      const wrongEntries = await listWrongQuestions(fastify.db, studentId);
      const wrongStats = summarizeWrongQuestions(wrongEntries);

      const answerRows = await fastify.db
        .selectFrom("student_answer as sa")
        .innerJoin("question as q", "q.id", "sa.question_id")
        .innerJoin("knowledge_point as kp", "kp.id", "sa.knowledge_id")
        .select([
          "sa.id as answerId",
          "sa.question_id as questionId",
          "q.key as questionKey",
          "q.content as content",
          "sa.knowledge_id as knowledgeId",
          "kp.key as knowledgeKey",
          "kp.meta as knowledgeMeta",
          "sa.correct",
          "sa.answer_text as answer",
          "sa.answered_at as answeredAt",
        ])
        .where("sa.student_id", "=", studentId)
        .orderBy("sa.answered_at", "desc")
        .orderBy("sa.id", "desc")
        .limit(20)
        .execute();

      const recentAnswers: TeacherStudentAnswer[] = answerRows.map((row) => {
        const stem = (row.content as { stem?: unknown }).stem;
        const metaName = (row.knowledgeMeta as { name?: unknown }).name;
        return {
          answerId: Number(row.answerId),
          questionId: row.questionId,
          questionKey: row.questionKey,
          stem: typeof stem === "string" ? stem : "",
          knowledgeId: row.knowledgeId,
          knowledgeKey: row.knowledgeKey,
          knowledgeName: typeof metaName === "string" && metaName.length > 0 ? metaName : row.knowledgeKey,
          correct: row.correct,
          answer: row.answer,
          answeredAt: row.answeredAt.toISOString(),
        };
      });

      return {
        overview: overview ?? fallbackOverview,
        wrongStats,
        recentAnswers,
      };
    },
  );
}
