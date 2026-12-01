/**
 * error-handler.ts —— 全局错误处理：为 PostgreSQL 错误透出结构化 pgCode。
 *
 * 背景：node-postgres 的错误带有五位 SQLSTATE（err.code，如 22P02/23505）。
 * Fastify 默认序列化会把它混在通用 code 字段里，前端无法可靠区分
 * 「数据库已经明确报错」（重试通常无效）与「网络根本没有送达」（值得重试）。
 *
 * 兼容性纪律：
 *   - 非 PG 错误：仍然 reply.send(error)，走 Fastify 原有的错误序列化路径；
 *   - PG 错误：保留默认 payload 的 statusCode/code/error/message 字段，
 *     只额外增加 pgCode——不改字段语义、不删除任何既有字段；
 *   - err.message 沿用 Fastify 现有策略原样处理（本改动不扩大泄露面）。
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { STATUS_CODES } from "node:http";

/** PostgreSQL SQLSTATE 固定为五位字母数字（如 22P02、23505、22003）。 */
const PG_SQLSTATE_PATTERN = /^[0-9A-Z]{5}$/;

export function pgSqlStateOf(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && PG_SQLSTATE_PATTERN.test(code) ? code : null;
}

function statusCodeOf(error: unknown, reply: FastifyReply): number {
  // 对齐 Fastify 默认错误处理：已显式设置的非 200 状态优先；
  // 否则取 err.statusCode/status 中的合法 4xx/5xx；都没有则为 500。
  if (reply.statusCode !== 200) return reply.statusCode;
  if (typeof error === "object" && error !== null) {
    const candidate = (error as { statusCode?: unknown; status?: unknown });
    for (const value of [candidate.statusCode, candidate.status]) {
      if (typeof value === "number" && value >= 400 && value <= 599) return value;
    }
  }
  return 500;
}

function headersOf(error: unknown): Record<string, string> | null {
  if (typeof error !== "object" || error === null || !("headers" in error)) return null;
  const headers = (error as { headers?: unknown }).headers;
  return typeof headers === "object" && headers !== null
    ? (headers as Record<string, string>)
    : null;
}

function logHandledError(error: unknown, request: FastifyRequest, reply: FastifyReply): void {
  // 复刻 Fastify 默认错误处理的日志级别语义：5xx=error、4xx=info。
  // 自定义 setErrorHandler 会替换默认处理器；不显式记录会让 500 从日志里消失。
  const err = error instanceof Error ? error : new Error(String(error));
  if (reply.statusCode >= 500) {
    reply.log.error({ req: request, res: reply, err }, err.message);
  } else {
    reply.log.info({ res: reply, err }, err.message);
  }
}

/** 安装全局错误处理器。PG 分支只增 pgCode，其余分支保持默认序列化。 */
export function installErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    const pgCode = pgSqlStateOf(error);

    if (!pgCode) {
      // reply.send(Error) 会沿 Fastify 的错误处理继承链回落到默认处理器，
      // 状态码、headers、日志与 error-serializer 全部由原生路径负责——
      // 非 PG 错误因此保持逐字节级别的既有行为。
      reply.send(error);
      return;
    }

    // PG 分支需要手工序列化（默认 error-serializer 的字段白名单没有 pgCode），
    // 因此在这里复刻默认处理器的三件事：错误 headers、状态码、按级别记录日志。
    const statusCode = statusCodeOf(error, reply);
    const headers = headersOf(error);
    if (headers) reply.headers(headers);
    reply.code(statusCode);
    logHandledError(error, request, reply);

    // 与 Fastify 默认 error-serializer 对齐的字段全集，再追加 pgCode。
    // code 仍保留：旧客户端如果已经在读它，行为不变；新客户端应读 pgCode。
    reply.send({
      statusCode,
      ...(typeof (error as { code?: unknown }).code === "string"
        ? { code: (error as { code: string }).code }
        : {}),
      error: STATUS_CODES[String(statusCode)] ?? "Internal Server Error",
      message: error instanceof Error ? error.message : String(error),
      pgCode,
    });
  });
}
