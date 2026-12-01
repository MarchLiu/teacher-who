/**
 * app.ts —— Fastify 应用装配（与「启动监听」分离）。
 *
 * 为什么把 buildApp() 和 index.ts 分开？
 *   - index.ts 只做一件事：读环境变量、buildApp()、listen()；
 *   - buildApp() 返回的是还没监听的 app 实例，测试可以直接用
 *     app.inject() 发「内存里的 HTTP 请求」——不占用端口、速度极快、
 *     还能精确控制数据库连接的生命周期。
 *   这是 Fastify 社区的标准测试姿势。
 *
 * ── serializerCompiler / validatorCompiler 是什么？────────────
 *   Fastify 原生只懂 JSON Schema。fastify-type-provider-zod 提供
 *   两个编译器把 zod schema 桥接进 Fastify 的校验/序列化管线：
 *   装配上之后，所有路由 schema 都可以直接写 zod。
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import dbPlugin from "./plugins/db.js";
import authPlugin from "./plugins/auth.js";
import wsPlugin from "./plugins/ws.js";
import migrationDriftPlugin from "./plugins/migration-drift.js";
import { installErrorHandler } from "./error-handler.js";
import { graphRoutes } from "./routes/graph.js";
import { relevanceRoutes } from "./routes/relevance.js";
import { studentRoutes } from "./routes/students.js";
import { battleRoutes } from "./routes/battle.js";
import { authRoutes } from "./routes/auth.js";
import { teacherRoutes } from "./routes/teachers.js";
import { adminRoutes } from "./routes/admin.js";
import { graphEditorRoutes } from "./routes/graph-editor.js";
import { contentReviewRoutes } from "./routes/content-review.js";
import { deeplinkRoutes } from "./routes/deeplink.js";

export interface BuildAppOptions {
  databaseUrl: string;
  /** 测试时静默日志；开发时打开。 */
  logger?: boolean;
  /** 会话签名密钥；缺省走 AUTH_SECRET 环境变量/开发兜底（见 plugins/auth.ts）。 */
  authSecret?: string;
  /**
   * 启动迁移漂移检查（默认开启）。测试构造「不连数据库的 app」时可关闭，
   * 避免一次无谓的连接失败警告拖慢用例；生产入口不传此项。
   */
  migrationDrift?: boolean;
}

export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? false }).withTypeProvider<ZodTypeProvider>();

  // 装配 zod 桥接：必须先于注册任何带 schema 的路由。
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  // 全局错误处理：PG SQLSTATE 额外透出 pgCode（非 PG 错误走 Fastify 默认序列化）。
  installErrorHandler(app);

  // 插件注册顺序：基础设施（db）→ 启动自检 → 协议（ws）→ 业务路由。
  // await 保证 db 装饰完成后再挂路由（否则路由里 fastify.db 是 undefined）。
  await app.register(dbPlugin, { databaseUrl: opts.databaseUrl });
  if (opts.migrationDrift ?? true) {
    await app.register(migrationDriftPlugin);
  }
  // 鉴权插件必须在所有受保护路由之前注册（路由声明引用 fastify.authenticate 装饰器）。
  await app.register(authPlugin, { secret: opts.authSecret });
  await app.register(wsPlugin);
  await app.register(graphRoutes);
  await app.register(relevanceRoutes);
  await app.register(studentRoutes);
  await app.register(battleRoutes);
  await app.register(authRoutes);
  await app.register(teacherRoutes);
  await app.register(adminRoutes);
  await app.register(graphEditorRoutes);
  await app.register(contentReviewRoutes);
  await app.register(deeplinkRoutes);

  // 健康检查：编排/监控/开发自检用。
  app.get("/healthz", async () => ({ ok: true }));

  // ── SPA 静态托管 + 深链回退（里程碑 9）────────────────────────────
  // 生产形态：后端同源托管前端构建产物（apps/client/dist）。
  // 深链 /knowledge/:key、/questions/:id 是客户端路由，服务端没有对应
  // 资源——直接刷新/分享链接时必须回退到 index.html，由前端路由接管。
  // 规则：
  //   1. /api/* 与 /ws 绝不回退（它们是真实 API/WS 通道，404 就是 404）；
  //   2. 带扩展名的路径（/assets/x.js）按静态资源处理，缺失即 404；
  //   3. 其余 GET 一律回退 index.html（客户端路由的合法入口集合是开放的，
  //      前端路由自己决定匹配与否——这正是不事先枚举路由白名单的原因）。
  // 目录不存在（开发形态：前端跑在 vite 5173）时整体跳过——
  // 后端仍是纯 API 服务，深链回退由 vite dev server 的 history fallback 承担。
  const clientDist = join(dirname(fileURLToPath(import.meta.url)), "../../client/dist");
  if (existsSync(join(clientDist, "index.html"))) {
    await app.register(fastifyStatic, {
      root: clientDist,
      // 不通配路由注册：静态命中由 @fastify/static 的通配处理器承担，
      // 未命中走下方 setNotFoundHandler 的回退分支。
      wildcard: true,
    });
    app.setNotFoundHandler((request, reply) => {
      const url = request.raw.url ?? "";
      const isApi = url.startsWith("/api/") || url === "/api" || url.startsWith("/ws");
      const isGet = request.method === "GET" || request.method === "HEAD";
      // 非 GET、API/WS 通道、或明显是静态资源（含扩展名）的未命中：如实 404。
      const looksLikeAsset = /\.[a-zA-Z0-9]{1,8}(\?|$)/.test(url);
      if (!isGet || isApi || looksLikeAsset) {
        return reply.code(404).send({ error: { code: "NOT_FOUND", message: "资源不存在" } });
      }
      return reply.sendFile("index.html");
    });
  }

  return app;
}
