/**
 * routes/teachers.ts —— 教师侧 API（里程碑 6：师生关系与学生进度概览）。
 *
 * 两条路由构成教师管理后台的数据基础：
 *   POST /api/teachers/:id/students 把一名学生加入教师名下（按用户名）
 *   GET  /api/teachers/:id/students 名下学生列表 + 每人进度概览
 *
 * ── 权限矩阵（本路由文件）───────────────────────────────────────
 *   :id 指定的教师必须是教师本人或 admin——教师 A 不能管理教师 B 的学生。
 *
 * ── 进度概览为什么在这里聚合？──────────────────────────────────
 *   教师后台首屏需要「一眼看到全班谁掉队了」，三个指标各有出处：
 *     litCount             点亮数——student_exploration 中状态在
 *                          explored/developing/mastered 的节点数；
 *     totalBuildLevel      累计建设度——build_level 求和，
 *                          反映「点亮之后的深耕程度」；
 *     unresolvedWrongCount 未解决错题数——从 student_answer 派生
 *                          （与错题本同源的派生规则：每 (question,knowledge)
 *                          取最近一次作答，为错则计数）。
 *   单人单查询在学生量级（几十~几百）下完全够用；
 *   未来班级大了再评估物化（与 0003 迁移头部注释同一决策框架）。
 */
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { sql } from "kysely";
import { z } from "zod";
import { addStudentInputSchema } from "@teacher/shared";
import type { Database } from "../db/types.js";
import type { Kysely } from "kysely";

const teacherParamsSchema = z.object({ id: z.coerce.number().int().positive() });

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

/** 教师名下学生的进度概览（复用给 GET 列表）。 */
export async function loadStudentOverviews(db: Kysely<Database>, teacherId: number) {
  // 三个指标分三组聚合后按 student_id 汇总：
  //   点亮数/建设度 来自 student_exploration；
  //   未解决错题 来自 student_answer 的派生（每题每知识点取最近一次）。
  // Kysely 对多层嵌套聚合的表达力有限，这里用参数化 sql 片段写清意图——
  // 所有值都是绑定参数/列引用，无字符串拼接注入面。
  const rows = await sql<{
    student_id: number;
    username: string;
    display_name: string;
    lit_count: number;
    total_build_level: number;
    unresolved_wrong_count: number;
  }>`
    SELECT u.id AS student_id,
           u.username,
           u.display_name,
           COALESCE(ex.lit_count, 0)::int AS lit_count,
           COALESCE(ex.total_build_level, 0)::int AS total_build_level,
           COALESCE(wq.unresolved_wrong_count, 0)::int AS unresolved_wrong_count
    FROM teacher_student ts
    JOIN "user" u ON u.id = ts.student_id
    LEFT JOIN (
      SELECT student_id,
             count(*) FILTER (WHERE state IN ('explored', 'developing', 'mastered')) AS lit_count,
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
    WHERE ts.teacher_id = ${teacherId}
    ORDER BY u.id
  `.execute(db);
  return rows.rows.map((row) => ({
    studentId: Number(row.student_id),
    username: row.username,
    displayName: row.display_name,
    litCount: Number(row.lit_count),
    totalBuildLevel: Number(row.total_build_level),
    unresolvedWrongCount: Number(row.unresolved_wrong_count),
  }));
}

export async function teacherRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  // 名下学生列表+进度概览。
  app.get(
    "/api/teachers/:id/students",
    { schema: { params: teacherParamsSchema }, preHandler: [fastify.requireRole("teacher", "admin")] },
    async (request, reply) => {
      const guard = assertTeacherSelfOrAdmin(fastify, request);
      if (!guard.ok) {
        return reply.code(guard.status).send({ error: { code: guard.status === 401 ? "UNAUTHORIZED" : "FORBIDDEN", message: guard.message } });
      }
      const teacher = await fastify.db
        .selectFrom("user")
        .select("id")
        .where("id", "=", request.params.id)
        .where("role", "=", "teacher")
        .executeTakeFirst();
      if (!teacher) {
        return reply.code(404).send({ error: { code: "TEACHER_NOT_FOUND", message: "教师不存在" } });
      }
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
      const guard = assertTeacherSelfOrAdmin(fastify, request);
      if (!guard.ok) {
        return reply.code(guard.status).send({ error: { code: guard.status === 401 ? "UNAUTHORIZED" : "FORBIDDEN", message: guard.message } });
      }
      const teacher = await fastify.db
        .selectFrom("user")
        .select("id")
        .where("id", "=", request.params.id)
        .where("role", "=", "teacher")
        .executeTakeFirst();
      if (!teacher) {
        return reply.code(404).send({ error: { code: "TEACHER_NOT_FOUND", message: "教师不存在" } });
      }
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
}
