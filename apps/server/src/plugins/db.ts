/**
 * plugins/db.ts —— 数据库插件：把 Kysely 实例挂到 Fastify 上。
 *
 * ── 为什么用「插件」？（Fastify 核心机制）────────────────────────
 * Fastify 的插件系统借用了「封装上下文（encapsulation context）」：
 *   - 每个插件有自己的作用域；但用 fastify-plugin 包装的插件会
 *     「突破封装」，把它装饰（decorate）的东西暴露给所有路由。
 *   - 数据库连接是全应用共享的基础设施，正适合放在这种根级插件里。
 *
 * ── 什么是「装饰器」模式？──────────────────────────────────────
 * fastify.decorate('db', db) 把 db 实例挂到 fastify 实例上，
 * 之后任何路由 handler 里都能直接写 fastify.db / request.server.db，
 * 不需要手工传参（依赖注入的简易版）。
 *
 * ── Kysely + node-postgres 是怎么接起来的？──────────────────────
 * Kysely 自己不做网络 IO，它需要一个「方言（dialect）」。
 * PostgresDialect 底层就是我们传入的 pg.Pool（连接池）：
 *   - 连接池复用 TCP 连接，避免每个请求都新建连接的开销；
 *   - 事务用 db.transaction() 或 pool 的专用 client，见 recompute.ts。
 *
 * ── 生命周期 ──────────────────────────────────────────────────
 * onClose 钩子在 fastify.close() 时触发：这里销毁连接池。
 * 这让测试可以反复 buildApp()/close() 而不泄漏连接。
 */
import fp from "fastify-plugin";
import type { FastifyInstance } from "fastify";
import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";
import type { Database } from "../db/types.js";

// TypeScript 不认识我们运行时装饰上去的 fastify.db，
// 用「模块增补（declaration merging）」告诉编译器它的存在。
declare module "fastify" {
  interface FastifyInstance {
    db: Kysely<Database>;
  }
}

export interface DbPluginOptions {
  databaseUrl: string;
}

// node-postgres 默认把 bigint（OID 20）返回为字符串，以防超过 2^53 丢精度。
// 本项目的 id/version 都远小于 2^53，统一转成 number 更顺手——
// 否则「字符串 '1' 与数字 1 在 Map 里是两个键」这类 bug 会潜伏进来
// （本里程碑重算重复键的真实案例，值得记住）。
pg.types.setTypeParser(20, (val) => (val === null ? null : Number(val)));

async function dbPlugin(fastify: FastifyInstance, opts: DbPluginOptions): Promise<void> {
  const pool = new pg.Pool({
    connectionString: opts.databaseUrl,
    // 开发库很小，默认 10 个连接足够；后续按负载调。
    max: 10,
  });

  const db = new Kysely<Database>({
    dialect: new PostgresDialect({ pool }),
  });

  fastify.decorate("db", db);

  fastify.addHook("onClose", async () => {
    // destroy() 会同时关闭底层 pool，无需再 pool.end()。
    await db.destroy();
  });
}

// fastify-plugin 的作用：取消封装，让 decorate 的结果对兄弟插件/路由可见。
export default fp(dbPlugin, { name: "db" });
