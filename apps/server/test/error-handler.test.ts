/**
 * 全局错误处理测试：PostgreSQL SQLSTATE 透出 pgCode。
 *
 * 使用内存 HTTP（app.inject）构造完整接口响应；数据库 URL 指向不可达地址，
 * 但测试路由不触碰数据库，且关闭迁移漂移检查——用例本身是纯后端接口测试。
 */
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";

let app: FastifyInstance | null = null;

async function makeApp(): Promise<FastifyInstance> {
  app = await buildApp({
    databaseUrl: "postgres://127.0.0.1:1/unused",
    migrationDrift: false,
  });

  app.get("/__test/pg-error", async () => {
    const err = new Error('invalid input syntax for type integer: "abc"') as Error & { code: string };
    err.code = "22P02";
    throw err;
  });
  app.get("/__test/pg-unique", async () => {
    const err = new Error("duplicate key value violates unique constraint") as Error & { code: string };
    err.code = "23505";
    throw err;
  });
  app.get("/__test/plain-error", async () => {
    throw new Error("plain boom");
  });
  return app;
}

afterEach(async () => {
  await app?.close();
  app = null;
});

describe("全局错误处理 pgCode 透出", () => {
  it("PG SQLSTATE 错误的 5xx 响应保留默认字段并增加 pgCode", async () => {
    const instance = await makeApp();
    const response = await instance.inject({ method: "GET", url: "/__test/pg-error" });

    expect(response.statusCode).toBe(500);
    const body = response.json() as Record<string, unknown>;
    expect(body).toMatchObject({
      statusCode: 500,
      code: "22P02",
      error: "Internal Server Error",
      pgCode: "22P02",
    });
    expect(typeof body.message).toBe("string");
  });

  it("唯一约束 PG 错误同样透出五位 SQLSTATE", async () => {
    const instance = await makeApp();
    const response = await instance.inject({ method: "GET", url: "/__test/pg-unique" });

    expect(response.statusCode).toBe(500);
    expect((response.json() as { pgCode?: string }).pgCode).toBe("23505");
  });

  it("非 PG 错误保持 Fastify 默认响应形状，不增加 pgCode", async () => {
    const instance = await makeApp();
    const response = await instance.inject({ method: "GET", url: "/__test/plain-error" });

    expect(response.statusCode).toBe(500);
    const body = response.json() as Record<string, unknown>;
    expect(body).toMatchObject({
      statusCode: 500,
      error: "Internal Server Error",
      message: "plain boom",
    });
    expect(body).not.toHaveProperty("pgCode");
    expect(body).not.toHaveProperty("code");
  });
});
