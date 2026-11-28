/**
 * auth/password.ts —— 密码哈希与验证（node:crypto scrypt，零新依赖）。
 *
 * ── 为什么是 scrypt 而不是 MD5/SHA256？───────────────────────────
 *   通用哈希（MD5/SHA 系列）的设计目标是「快」，这对密码恰恰是缺点：
 *   攻击者拿到数据库后可以每秒尝试数十亿个候选密码。
 *   scrypt 是专为密码设计的「记忆困难型」哈希：
 *     - 计算慢（单次 ~50ms），暴力破解成本被放大几个数量级；
 *     - 需要大内存，GPU/ASIC 并行加速的收益被内存带宽限制压平。
 *   Node 内置 crypto.scrypt，不需要引入 bcryptjs/argon2 等依赖。
 *
 * ── 存储格式（PHC string 的简化版）────────────────────────────────
 *   scrypt$<N>$<r>$<p>$<salt-b64>$<hash-b64>
 *   算法与参数全部自描述在字符串里：
 *     - 盐随机生成，每个密码独立——彩虹表攻击彻底失效；
 *     - 未来提高参数（N 翻倍）或换算法时，新旧哈希可以共存验证，
 *       用户下次登录再静默升级，不需要改表结构。
 *
 * ── 参数选择 ────────────────────────────────────────────────────
 *   N=16384 (2^14), r=8, p=1 是 OWASP 对 scrypt 的最低推荐档，
 *   单次约 50ms/16MB 内存——登录是低频操作，这个成本完全可接受。
 */
import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scryptCallback) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number },
) => Promise<Buffer>;

const DEFAULT_PARAMS = { N: 16384, r: 8, p: 1 } as const;
const KEYLEN = 32;

/**
 * 对明文密码生成自描述哈希字符串。
 * 每次调用产生随机盐，因此同一密码每次的哈希都不同——这是特性不是 bug。
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await scryptAsync(password, salt, KEYLEN, DEFAULT_PARAMS);
  return [
    "scrypt",
    DEFAULT_PARAMS.N,
    DEFAULT_PARAMS.r,
    DEFAULT_PARAMS.p,
    salt.toString("base64"),
    derived.toString("base64"),
  ].join("$");
}

/**
 * 验证明文密码与存储哈希是否匹配。
 *
 * 安全性细节：
 *   - 用 timingSafeEqual 做恒定时间比较，防止计时侧信道
 *     （逐字节提前返回的比较会泄漏「前多少个字符正确」）；
 *   - 解析失败/格式不符一律返回 false，不抛错——
 *     攻击者无法从错误类型区分「用户不存在」与「哈希格式错误」。
 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
  let salt: Buffer;
  let expected: Buffer;
  try {
    salt = Buffer.from(parts[4]!, "base64");
    expected = Buffer.from(parts[5]!, "base64");
  } catch {
    return false;
  }
  if (salt.length === 0 || expected.length === 0) return false;
  // 参数上限护栏：数据库被篡改写入超大 N 时，防止 DoS 自己的服务器。
  if (n > 1_048_576 || r > 32 || p > 16) return false;
  const derived = await scryptAsync(password, salt, expected.length, { N: n, r, p });
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}
