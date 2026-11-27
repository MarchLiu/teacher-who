/**
 * index.ts —— 进程入口：只负责「读配置 + 启动监听」。
 *
 * 配置一律走环境变量（12-Factor），本机开发可用 .env（tsx --env-file），
 * 生产由容器/编排注入。.env 已在 .gitignore 中，绝不提交。
 */
import { buildApp } from "./app.js";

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
