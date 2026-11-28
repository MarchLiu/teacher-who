/**
 * routes/admin.ts —— 管理员 API（里程碑 7：完整后台）。
 *
 * 端点矩阵（全部 requireRole("admin")——教师/学生一律 403，未登录 401）：
 *   GET   /api/admin/users                     用户列表（含 disabledAt）
 *   PATCH /api/admin/users/:id                 改角色 / 停用·启用
 *   POST  /api/admin/users/:id/password        重置密码
 *   GET   /api/admin/stats                     仪表盘统计
 *
 * ── 安全边界 ──────────────────────────────────────────────────
 *   1. admin 不能停用自己：自助锁死意味着系统无人可管，
 *      恢复只能手工 SQL——把这类事故挡在 API 层。
 *   2. admin 不能把自己降为非 admin（同理由：最后一个管理员不能自废武功。
 *      严格说「最后一个 admin」判定需要全表扫描，这里简化为「不能改自己」——
 *      多 admin 场景下互相降级仍可完成，自降却永远不会发生）。
 *   3. password_hash 绝不进任何响应体（列表/详情/操作结果）。
 *   4. 停用立即生效：auth 插件每请求校准 disabled_at（见 plugins/auth.ts），
 *      旧 token 立刻失效，无需会话表。
 */
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { sql } from "kysely";
import { z } from "zod";
import { adminResetPasswordInputSchema, adminUpdateUserInputSchema } from "@teacher/shared";
import { hashPassword } from "../auth/password.js";

const userIdParamsSchema = z.object({ id: z.coerce.number().int().positive() });

export async function adminRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  const adminOnly = [fastify.requireRole("admin")];

  // 用户列表：全量（量级小——学校级用户规模，分页是过度设计）。
  app.get("/api/admin/users", { preHandler: adminOnly }, async () => {
    const users = await fastify.db
      .selectFrom("user")
      .select(["id", "username", "role", "display_name", "disabled_at", "created_at"])
      .orderBy("id")
      .execute();
    return {
      users: users.map((u) => ({
        id: u.id,
        username: u.username,
        role: u.role,
        displayName: u.display_name,
        disabledAt: u.disabled_at ? u.disabled_at.toISOString() : null,
        createdAt: u.created_at.toISOString(),
      })),
    };
  });

  // 改角色 / 停用·启用。PATCH 语义：给什么改什么。
  app.patch(
    "/api/admin/users/:id",
    { schema: { params: userIdParamsSchema, body: adminUpdateUserInputSchema }, preHandler: adminOnly },
    async (request, reply) => {
      const me = request.currentUser!;
      const targetId = request.params.id;

      const target = await fastify.db
        .selectFrom("user")
        .select(["id", "username", "role"])
        .where("id", "=", targetId)
        .executeTakeFirst();
      if (!target) {
        return reply.code(404).send({ error: { code: "USER_NOT_FOUND", message: "用户不存在" } });
      }

      // 自残保护：停用/降权自己在操作上是事故，在语义上不是业务需求。
      if (targetId === me.id) {
        if (request.body.disabled === true) {
          return reply
            .code(422)
            .send({ error: { code: "SELF_DISABLE", message: "不能停用自己的账户——这会锁死最后一个管理员" } });
        }
        if (request.body.role !== undefined && request.body.role !== me.role) {
          return reply
            .code(422)
            .send({ error: { code: "SELF_DEMOTE", message: "不能修改自己的角色——请让另一位管理员操作" } });
        }
      }

      const updates: { role?: "student" | "teacher" | "admin"; disabled_at?: Date | null } = {};
      if (request.body.role !== undefined) {
        updates.role = request.body.role;
      }
      if (request.body.disabled !== undefined) {
        updates.disabled_at = request.body.disabled ? new Date() : null;
      }
      await fastify.db
        .updateTable("user")
        .set({ ...updates, updated_at: new Date() })
        .where("id", "=", targetId)
        .execute();

      const fresh = await fastify.db
        .selectFrom("user")
        .select(["id", "username", "role", "display_name", "disabled_at", "created_at"])
        .where("id", "=", targetId)
        .executeTakeFirstOrThrow();
      return {
        user: {
          id: fresh.id,
          username: fresh.username,
          role: fresh.role,
          displayName: fresh.display_name,
          disabledAt: fresh.disabled_at ? fresh.disabled_at.toISOString() : null,
          createdAt: fresh.created_at.toISOString(),
        },
      };
    },
  );

  // 重置密码：管理员直接设置新密码（无「邮件找回」通道——本系统没有邮件基建）。
  // 响应不返回密码本体——密码只存在于管理员的剪贴板/口头传达中。
  app.post(
    "/api/admin/users/:id/password",
    { schema: { params: userIdParamsSchema, body: adminResetPasswordInputSchema }, preHandler: adminOnly },
    async (request, reply) => {
      const targetId = request.params.id;
      const target = await fastify.db.selectFrom("user").select("id").where("id", "=", targetId).executeTakeFirst();
      if (!target) {
        return reply.code(404).send({ error: { code: "USER_NOT_FOUND", message: "用户不存在" } });
      }
      const passwordHash = await hashPassword(request.body.password);
      await fastify.db
        .updateTable("user")
        .set({ password_hash: passwordHash, updated_at: new Date() })
        .where("id", "=", targetId)
        .execute();
      return { ok: true as const, userId: targetId };
    },
  );

  // 仪表盘统计：一次多路聚合（每路都是 count(*) 级别，成本可忽略）。
  app.get("/api/admin/stats", { preHandler: adminOnly }, async () => {
    const row = await sql<{
      user_total: number;
      student_count: number;
      teacher_count: number;
      admin_count: number;
      disabled_count: number;
    }>`
      SELECT count(*)::int AS user_total,
             count(*) FILTER (WHERE role = 'student')::int AS student_count,
             count(*) FILTER (WHERE role = 'teacher')::int AS teacher_count,
             count(*) FILTER (WHERE role = 'admin')::int AS admin_count,
             count(*) FILTER (WHERE disabled_at IS NOT NULL)::int AS disabled_count
      FROM "user"
    `.execute(fastify.db);

    const questionCount = Number(
      (await fastify.db.selectFrom("question").select(sql<number>`count(*)`.as("n")).executeTakeFirstOrThrow()).n,
    );
    const answerCount = Number(
      (await fastify.db.selectFrom("student_answer").select(sql<number>`count(*)`.as("n")).executeTakeFirstOrThrow()).n,
    );
    const knowledgePointCount = Number(
      (
        await fastify.db
          .selectFrom("knowledge_point")
          .select(sql<number>`count(*)`.as("n"))
          .where("end", "is", null)
          .executeTakeFirstOrThrow()
      ).n,
    );
    const edgeCount = Number(
      (
        await fastify.db
          .selectFrom("knowledge_edge")
          .select(sql<number>`count(*)`.as("n"))
          .where("end", "is", null)
          .executeTakeFirstOrThrow()
      ).n,
    );

    const u = row.rows[0]!;
    return {
      userTotal: Number(u.user_total),
      studentCount: Number(u.student_count),
      teacherCount: Number(u.teacher_count),
      adminCount: Number(u.admin_count),
      disabledCount: Number(u.disabled_count),
      questionCount,
      answerCount,
      knowledgePointCount,
      edgeCount,
    };
  });
}
