/**
 * routes/admin.ts —— 管理员 API（里程碑 6：占位管理后台的只读数据）。
 *
 * 当前只有 GET /api/admin/users（全量用户列表）——
 * 完整的管理后台（改角色/重置密码/停用账户）是后续里程碑，
 * 这里的最小实现只验证「admin 角色能访问专有数据」这条权限链路。
 */
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";

export async function adminRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get("/api/admin/users", { preHandler: [fastify.requireRole("admin")] }, async () => {
    const users = await fastify.db
      .selectFrom("user")
      .select(["id", "username", "role", "display_name", "created_at"])
      .orderBy("id")
      .execute();
    return {
      users: users.map((u) => ({
        id: u.id,
        username: u.username,
        role: u.role,
        displayName: u.display_name,
        createdAt: u.created_at.toISOString(),
      })),
    };
  });
}
