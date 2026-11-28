/**
 * auth/token.ts —— 会话令牌的签发与验证（HMAC 签名 token，零新依赖）。
 *
 * ── 为什么自实现而不是引入 JWT 库？─────────────────────────────
 *   本项目的会话载体只需要三件事：
 *     1. 携带极少字段（uid/role/过期时间）；
 *     2. 服务端可验证「没被篡改」（完整性）；
 *     3. 能过期。
 *   HMAC-SHA256 签名 + JSON payload 正好覆盖，约 60 行可全部读懂——
 *   对一个学习型项目，透明比功能全更重要。JWT 库的价值在 alg 协商、
 *   公钥体系、key rotation 等复杂场景，本项目用不到；
 *   且 JWT 历史上最大的安全事故恰恰来自 alg 协商的滥用（alg:none 攻击），
 *   自实现根本没有这个攻击面。
 *
 * ── 令牌格式 ────────────────────────────────────────────────────
 *   <base64url(payload)>.<base64url(hmac-sha256(payload, secret))>
 *   payload = { uid, role, exp }（exp 为 Unix 秒）。
 *   注意：签名只保证完整性，**不提供机密性**——payload 对客户端可读。
 *   绝不要把密码哈希等机密放进 token。
 *
 * ── secret 从哪来？──────────────────────────────────────────────
 *   环境变量 AUTH_SECRET。开发缺省时使用内置的公开开发密钥并打印警告；
 *   生产部署必须注入随机长密钥，否则任何人都能伪造任意用户身份！
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { UserRole } from "@teacher/shared";

/** 会话有效期：7 天。学习应用重登录成本低，不宜过长（待确认业务要求）。 */
export const SESSION_TTL_SECONDS = 7 * 24 * 3600;

/** 开发兜底密钥——公开在仓库里，意味着任何读源码的人都能伪造身份。
 *  生产必须通过 AUTH_SECRET 环境变量注入随机密钥（生产前必须加强项）。 */
export const DEV_FALLBACK_SECRET = "dev-only-insecure-secret-change-me-in-production";

export interface TokenPayload {
  uid: number;
  role: UserRole;
  exp: number;
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

/** 签发一个签名 token。 */
export function signToken(uid: number, role: UserRole, secret: string, ttlSeconds = SESSION_TTL_SECONDS): string {
  const payload: TokenPayload = {
    uid,
    role,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const body = base64url(JSON.stringify(payload));
  const signature = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${signature}`;
}

/**
 * 验证 token：签名匹配且未过期则返回 payload，否则返回 null。
 *
 * 三关检验，顺序有讲究：
 *   1. 结构（两段式）——快速丢弃畸形输入；
 *   2. 签名（恒定时间比较）——防伪造+防计时侧信道；
 *   3. 过期——签名合法但已失效的 token 同样拒绝。
 */
export function verifyToken(token: string, secret: string): TokenPayload | null {
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const body = token.slice(0, dot);
  const signature = token.slice(dot + 1);

  const expected = createHmac("sha256", secret).update(body).digest("base64url");
  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) return null;

  let payload: TokenPayload;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as TokenPayload;
  } catch {
    return null;
  }
  if (typeof payload.uid !== "number" || typeof payload.exp !== "number") return null;
  if (payload.exp < Math.floor(Date.now() / 1000)) return null;
  return payload;
}
