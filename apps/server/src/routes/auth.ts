/**
 * routes/auth.ts —— 认证 API（里程碑 6）。
 *
 * 四条路由：
 *   POST /api/auth/register 注册（仅 student/teacher——admin 不能公开注册）
 *   POST /api/auth/login    登录（验证后写签名 token cookie）
 *   POST /api/auth/logout   退出（清除 cookie）
 *   GET  /api/auth/me       当前用户（前端启动时恢复会话用）
 *
 * ── 密码规则的诚实声明（生产前必须加强）────────────────────────
 *   注册只要求密码 ≥4 位——这是开发环境刻意弱化的规则：
 *   demo 账户 admin123/teacher123/student123 全都不符合生产强度。
 *   生产部署前必须：提高最小长度（≥10）、加复杂度要求、加注册频率限制、
 *   评估邮箱/手机验证流程。这些在报告中列为安全注意事项。
 *
 * ── 错误消息的「不泄漏」原则 ────────────────────────────────────
 *   登录失败统一返回「用户名或密码错误」——绝不区分「用户不存在」与
 *   「密码错误」，否则等于给攻击者一个用户名枚举器。
 *   注册时用户名已占用可以明说（注册场景无法避免这个信号——
 *   攻击者反正可以通过尝试注册来枚举，但生产环境应加频率限制）。
 */
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { loginInputSchema, registerInputSchema } from "@teacher/shared";
import { hashPassword, verifyPassword } from "../auth/password.js";

export async function authRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  // 注册：仅 student/teacher（schema 已枚举限制，双保险再查一次）。
  // admin 账户只能由种子脚本创建——公开注册管理员等于开门揖盗。
  app.post("/api/auth/register", { schema: { body: registerInputSchema } }, async (request, reply) => {
    const { username, password, role, displayName } = request.body;
    if (role !== "student" && role !== "teacher") {
      return reply.code(422).send({ error: { code: "ROLE_NOT_ALLOWED", message: "该角色不能公开注册" } });
    }
    const existing = await fastify.db
      .selectFrom("user")
      .select("id")
      .where("username", "=", username)
      .executeTakeFirst();
    if (existing) {
      return reply.code(409).send({ error: { code: "USERNAME_TAKEN", message: "用户名已被占用" } });
    }
    const passwordHash = await hashPassword(password);
    const inserted = await fastify.db
      .insertInto("user")
      .values({ username, password_hash: passwordHash, role, display_name: displayName })
      .returning(["id", "username", "role", "display_name", "created_at"])
      .executeTakeFirstOrThrow();
    fastify.issueSession(reply, inserted.id, inserted.role);
    return {
      user: {
        id: inserted.id,
        username: inserted.username,
        role: inserted.role,
        displayName: inserted.display_name,
        createdAt: inserted.created_at.toISOString(),
      },
    };
  });

  // 登录：scrypt 验证 → 签发会话 cookie。
  app.post("/api/auth/login", { schema: { body: loginInputSchema } }, async (request, reply) => {
    const { username, password } = request.body;
    const user = await fastify.db
      .selectFrom("user")
      .select(["id", "username", "role", "display_name", "password_hash", "disabled_at", "created_at"])
      .where("username", "=", username)
      .executeTakeFirst();
    // 统一错误消息，不区分「用户不存在」与「密码错误」（防用户名枚举）。
    if (!user) {
      return reply.code(401).send({ error: { code: "BAD_CREDENTIALS", message: "用户名或密码错误" } });
    }
    // 停用账户：即使密码正确也不能登录。消息不暴露「停用」细节？
    // 这里选择明说——停用是管理行为，合法用户需要知道该找管理员，
    // 而不是反复怀疑自己记错密码。用户名枚举风险由登录频率限制（待确认）兜底。
    if (user.disabled_at !== null) {
      return reply.code(403).send({ error: { code: "USER_DISABLED", message: "账户已停用，请联系管理员" } });
    }
    const ok = await verifyPassword(password, user.password_hash);
    if (!ok) {
      return reply.code(401).send({ error: { code: "BAD_CREDENTIALS", message: "用户名或密码错误" } });
    }
    fastify.issueSession(reply, user.id, user.role);
    return {
      user: {
        id: user.id,
        username: user.username,
        role: user.role,
        displayName: user.display_name,
        createdAt: user.created_at.toISOString(),
      },
    };
  });

  // 退出：清 cookie。无状态 token 设计下服务端没有「会话表」可删——
  // token 在过期前理论上仍有效，但客户端已丢弃载体。这是签名 token
  // 方案的标准权衡（待确认：生产如需「立即踢人」要引入 token 黑名单或会话表）。
  app.post("/api/auth/logout", async (_request, reply) => {
    fastify.clearSession(reply);
    return { ok: true };
  });

  // 当前用户：前端启动时调用，恢复会话。未登录 401——前端据此跳登录页。
  app.get("/api/auth/me", { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const user = await fastify.db
      .selectFrom("user")
      .select(["id", "username", "role", "display_name", "created_at"])
      .where("id", "=", request.currentUser!.id)
      .executeTakeFirst();
    if (!user) {
      // token 有效但用户已被删除：会话事实上失效。
      fastify.clearSession(reply);
      return reply.code(401).send({ error: { code: "USER_GONE", message: "账户不存在或已删除" } });
    }
    return {
      user: {
        id: user.id,
        username: user.username,
        role: user.role,
        displayName: user.display_name,
        createdAt: user.created_at.toISOString(),
      },
    };
  });
}
