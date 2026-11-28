/**
 * test/helpers.ts —— 集成测试共享工具（里程碑 6：身份基建）。
 *
 * 里程碑 6 之后几乎所有路由都需要登录态，每个用例都走一遍
 * 「注册→登录」会拖慢测试且稀释意图。这里提供两条捷径：
 *
 *   seedUser   直接 SQL 插入用户行（密码用真实 hashPassword——
 *              登录集成测试必须能走通完整 verifyPassword 链路）；
 *   asUser     手工签发 token 构造 cookie（绕过登录接口本身——
 *              登录接口由 auth.test.ts 专门验证，其他测试不重复建设）。
 *
 * 注意 secret 的一致性：buildApp 缺省走 AUTH_SECRET 环境变量或
 * DEV_FALLBACK_SECRET，测试不设置 AUTH_SECRET，因此这里用同一个
 * 兜底密钥签名——两件事用的是同一份真源（token.ts 导出）。
 */
import type pg from "pg";
import { hashPassword } from "../src/auth/password.js";
import { DEV_FALLBACK_SECRET, signToken } from "../src/auth/token.js";
import type { UserRole } from "@teacher/shared";

/** 插入一个用户并返回其 id。密码明文仅用于测试（统一 'test-pass'）。 */
export async function seedUser(
  client: pg.Client,
  opts: { username: string; role: UserRole; displayName?: string; password?: string },
): Promise<number> {
  const passwordHash = await hashPassword(opts.password ?? "test-pass");
  const result = await client.query<{ id: number }>(
    `INSERT INTO "user" (username, password_hash, role, display_name)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [opts.username, passwordHash, opts.role, opts.displayName ?? opts.username],
  );
  return result.rows[0]!.id;
}

/** 以指定用户身份发请求：light-my-request 的 cookies 选项。 */
export function asUser(uid: number, role: UserRole): { cookies: Record<string, string> } {
  return { cookies: { who_token: signToken(uid, role, DEV_FALLBACK_SECRET) } };
}
