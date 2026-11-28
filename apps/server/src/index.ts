/**
 * index.ts —— 进程入口：只负责「读配置 + 启动监听」。
 *
 * 配置一律走环境变量（12-Factor），本机开发可用 apps/server/.env，
 * 生产由容器/编排注入。.env 已在 .gitignore 中，绝不提交。
 *
 * ── .env 加载约定 ────────────────────────────────────────────
 *   用 Node 内置的 process.loadEnvFile（Node ≥20.12，零依赖，不引 dotenv）：
 *   - 文件存在才加载；不存在（生产注入场景）静默跳过；
 *   - 不覆盖 shell 中已存在的同名变量——显式 export 永远优先于 .env；
 *   - 工作目录即 apps/server（pnpm --filter 的语义），因此相对路径 .env
 *     正好指向 apps/server/.env。
 */
import { existsSync } from "node:fs";
import { buildApp } from "./app.js";

if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("错误：缺少环境变量 DATABASE_URL。参考 apps/server/.env.example");
  process.exit(1);
}

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 3000);

const app = await buildApp({ databaseUrl, logger: true });

try {
  await app.listen({ host, port });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
