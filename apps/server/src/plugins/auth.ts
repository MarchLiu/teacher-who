/**
 * plugins/auth.ts —— 鉴权插件（里程碑 6）。
 *
 * ── Fastify 的「钩子（hook）+ 装饰器（decorator）」模式 ─────────────
 *   本插件是这两个核心机制配合的教科书案例：
 *
 *   1. 装饰器（decorate）：把「能力」挂到 fastify 实例上，供路由使用。
 *      - fastify.authenticate  —— 一个 preHandler/onRequest 函数，
 *        要求请求必须带有效身份，否则 401；
 *      - fastify.requireRole() —— 一个工厂，返回校验角色的 preHandler，
 *        角色不符 403。
 *      路由声明里写 { preHandler: [fastify.authenticate] } 即完成接线——
 *      「保护哪些路由」是路由自己的显式声明，一目了然。
 *
 *   2. 钩子（addHook）：在请求生命周期的固定点位插入横切逻辑。
 *      本插件注册全局 onRequest 钩子：**解析** cookie 中的签名 token，
 *      把解出的用户放到 request.currentUser（匿名请求为 null）。
 *      注意职责划分——这个钩子只「解析身份」不「强制身份」：
 *      强制是路由级 preHandler 的事（登录/注册接口本身就必须允许匿名）。
 *
 * ── 为什么是「解析与强制分离」？──────────────────────────────────
 *   如果全局钩子直接对无 token 请求 401，那 /api/auth/login 就永远无法
 *   匿名访问，鸡生蛋死锁。分层设计：
 *     onRequest（全局）  解析 token → request.currentUser（可能为 null）
 *     preHandler（路由级）断言 currentUser 存在/角色匹配，否则 401/403
 *
 * ── cookie 选型 ────────────────────────────────────────────────
 *   httpOnly + sameSite=lax + path=/：
 *     - httpOnly 让 XSS 偷不到 token（JS 读不到）；
 *     - sameSite=lax 挡掉大部分 CSRF（跨站 POST 不带 cookie）；
 *     - secure 仅生产（https）开启，开发环境 http 会被浏览器拒收。
 *   用 fastify 原生签名 API？不需要——我们的 token 自带 HMAC 签名，
 *   cookie 只是载体，直接用 @fastify/cookie 的读写即可。
 */
import fp from "fastify-plugin";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import fastifyCookie from "@fastify/cookie";
import type { UserRole } from "@teacher/shared";
import { DEV_FALLBACK_SECRET, signToken, verifyToken, SESSION_TTL_SECONDS } from "../auth/token.js";

export const AUTH_COOKIE_NAME = "who_token";

/** 当前请求的身份（token 解析结果）。匿名请求为 null。 */
export interface CurrentUser {
  id: number;
  role: UserRole;
}

declare module "fastify" {
  interface FastifyInstance {
    /** preHandler：要求已登录（任意角色），否则 401。 */
    authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** preHandler 工厂：要求已登录且角色在允许列表内，否则 401/403。 */
    requireRole: (...roles: UserRole[]) => (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** 签发 token 并写入响应 cookie（登录/注册成功时调用）。 */
    issueSession: (reply: FastifyReply, userId: number, role: UserRole) => void;
    /** 清除会话 cookie（退出登录）。 */
    clearSession: (reply: FastifyReply) => void;
    authSecret: string;
  }
  interface FastifyRequest {
    /** 全局 onRequest 钩子解析出的当前用户；匿名请求为 null。 */
    currentUser: CurrentUser | null;
  }
}

export interface AuthPluginOptions {
  /** 缺省时读 AUTH_SECRET 环境变量，再缺省用公开开发密钥（仅开发！）。 */
  secret?: string;
  /** 生产（https）传 true，cookie 加 secure 标记。 */
  secureCookies?: boolean;
}

async function authPlugin(fastify: FastifyInstance, opts: AuthPluginOptions): Promise<void> {
  await fastify.register(fastifyCookie);

  const secret = opts.secret ?? process.env.AUTH_SECRET ?? DEV_FALLBACK_SECRET;
  if (secret === DEV_FALLBACK_SECRET) {
    fastify.log.warn("AUTH_SECRET 未设置：正在使用公开开发密钥，任何人都能伪造身份。生产部署前必须注入随机密钥！");
  }
  fastify.decorate("authSecret", secret);

  // ── 全局 onRequest 钩子：解析身份（不强制）────────────────────
  // 每个请求进来第一件事：尝试解 cookie 里的 token。
  // 失败/缺失都是匿名（currentUser=null），由路由级 preHandler 决定是否拒绝。
  fastify.decorateRequest("currentUser", null);
  fastify.addHook("onRequest", async (request) => {
    const raw = request.cookies[AUTH_COOKIE_NAME];
    if (!raw) {
      request.currentUser = null;
      return;
    }
    const payload = verifyToken(raw, secret);
    if (!payload) {
      request.currentUser = null;
      return;
    }
    // 里程碑 7：token 只是「曾经登录过」的证据，不是永久通行证。
    // 每个请求都用用户表校准一次身份：
    //   - 用户被删除/停用 → 立即视为匿名（停用即踢下线）；
    //   - 角色被管理员调整 → 以数据库当前角色为准（token 里的 role 是签发时快照）。
    // 这是每请求一次主键查询的固定成本；本系统量级下可忽略。
    // 若未来成为热点，可演进为短 TTL 的身份缓存或会话表。
    const row = await fastify.db
      .selectFrom("user")
      .select(["role", "disabled_at"])
      .where("id", "=", payload.uid)
      .executeTakeFirst();
    request.currentUser = row && row.disabled_at === null ? { id: payload.uid, role: row.role } : null;
  });

  // ── 装饰器：authenticate / requireRole ───────────────────────
  fastify.decorate("authenticate", async (request: FastifyRequest, reply: FastifyReply) => {
    if (!request.currentUser) {
      await reply.code(401).send({ error: { code: "UNAUTHORIZED", message: "请先登录" } });
    }
  });

  fastify.decorate("requireRole", (...roles: UserRole[]) => {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      if (!request.currentUser) {
        await reply.code(401).send({ error: { code: "UNAUTHORIZED", message: "请先登录" } });
        return;
      }
      if (!roles.includes(request.currentUser.role)) {
        await reply.code(403).send({ error: { code: "FORBIDDEN", message: "没有权限执行此操作" } });
      }
    };
  });

  fastify.decorate("issueSession", (reply: FastifyReply, userId: number, role: UserRole) => {
    const token = signToken(userId, role, secret);
    reply.setCookie(AUTH_COOKIE_NAME, token, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: opts.secureCookies ?? process.env.NODE_ENV === "production",
      maxAge: SESSION_TTL_SECONDS,
    });
  });

  fastify.decorate("clearSession", (reply: FastifyReply) => {
    reply.clearCookie(AUTH_COOKIE_NAME, { path: "/" });
  });
}

export default fp(authPlugin, { name: "auth" });
