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
import Fastify, { type FastifyInstance } from "fastify";
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import dbPlugin from "./plugins/db.js";
import authPlugin from "./plugins/auth.js";
import wsPlugin from "./plugins/ws.js";
import { graphRoutes } from "./routes/graph.js";
import { relevanceRoutes } from "./routes/relevance.js";
import { studentRoutes } from "./routes/students.js";
import { battleRoutes } from "./routes/battle.js";
import { authRoutes } from "./routes/auth.js";
import { teacherRoutes } from "./routes/teachers.js";
import { adminRoutes } from "./routes/admin.js";
import { graphEditorRoutes } from "./routes/graph-editor.js";

export interface BuildAppOptions {
  databaseUrl: string;
  /** 测试时静默日志；开发时打开。 */
  logger?: boolean;
  /** 会话签名密钥；缺省走 AUTH_SECRET 环境变量/开发兜底（见 plugins/auth.ts）。 */
  authSecret?: string;
}

export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? false }).withTypeProvider<ZodTypeProvider>();

  // 装配 zod 桥接：必须先于注册任何带 schema 的路由。
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // 插件注册顺序：基础设施（db）→ 协议（ws）→ 业务路由。
  // await 保证 db 装饰完成后再挂路由（否则路由里 fastify.db 是 undefined）。
  await app.register(dbPlugin, { databaseUrl: opts.databaseUrl });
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

  // 健康检查：编排/监控/开发自检用。
  app.get("/healthz", async () => ({ ok: true }));

  return app;
}
