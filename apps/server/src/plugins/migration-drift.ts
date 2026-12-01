/**
 * plugins/migration-drift.ts —— 启动时的「迁移漂移」防御性检查。
 *
 * 背景：本项目的迁移模型是「版本化 SQL 文件 + _migrations 登记表」
 * （见 db/migrations/migrate.ts）。如果部署/手工运维漏跑迁移，
 * 应用仍然能启动，但业务接口会在运行时才以 missing table/column 爆炸——
 * 故障现场离真正原因很远。启动时做一次只读对比，把漂移尽早、大声地
 * 打到日志里。
 *
 * 纪律：
 *   - 纯防御性运维提示：只 log.warn，绝不阻断启动、绝不改业务行为；
 *   - 数据库连不上/查询失败时同样只警告「无法检查」——否则这个检查本身
 *     会变成新的启动故障源；
 *   - 只比较「目录里有、登记表里没有」的缺失方向；登记表里多出来的
 *     历史文件不影响当前代码运行，不纳入警告。
 */
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import fp from "fastify-plugin";
import type { FastifyInstance, FastifyBaseLogger } from "fastify";
import { sql, type Kysely } from "kysely";
import type { Database } from "../db/types.js";

// 迁移文件命名约定与 migrate.ts 保持一致：0001_init.sql 这种四数字前缀。
const MIGRATION_FILE_PATTERN = /^\d{4}_.*\.sql$/;

/**
 * 仓库内迁移目录。用模块位置推导而不是 process.cwd()：
 *   tsx src/index.ts 与 node dist/index.js 的目录深度相同
 *   （src/plugins 与 dist/plugins 到仓库根都是四级），两种启动方式都稳定。
 */
export const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../../..", "db/migrations");

export type MigrationDriftReport =
  | { status: "ok"; missing: [] }
  | { status: "drift"; missing: string[] }
  | { status: "unavailable"; missing: []; reason: string };

/** 目录中按执行顺序排列的版本化迁移文件。 */
export function listMigrationFiles(migrationsDir: string = MIGRATIONS_DIR): string[] {
  return readdirSync(migrationsDir)
    .filter((file) => MIGRATION_FILE_PATTERN.test(file))
    .sort();
}

/** 缺失方向差集：files - applied。纯函数抽出便于单测覆盖缺失/齐全两态。 */
export function findMissingMigrations(files: string[], applied: ReadonlySet<string>): string[] {
  return files.filter((file) => !applied.has(file));
}

function errorCodeOf(err: unknown): string | null {
  if (typeof err !== "object" || err === null || !("code" in err)) return null;
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

function errorMessageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * 漂移检查核心（依赖注入 readApplied，单测不需要真实数据库）。
 * 读取失败不向调用方抛错：_migrations 不存在可归约为「全部缺失」，
 * 其余连接/权限/查询异常归约为 unavailable 报告。
 */
export async function inspectMigrationDrift(
  files: string[],
  readApplied: () => Promise<ReadonlySet<string>>,
): Promise<MigrationDriftReport> {
  try {
    const applied = await readApplied();
    const missing = findMissingMigrations(files, applied);
    return missing.length === 0 ? { status: "ok", missing: [] } : { status: "drift", missing };
  } catch (err) {
    // 42P01 = undefined_table：多半是全新数据库还没跑过任何迁移。
    // 迁移器本身会先 CREATE TABLE _migrations；表不存在即「没有任何文件登记过」，
    // 因此可以直接给出全部缺失的漂移报告，而不是含糊的 unavailable。
    if (errorCodeOf(err) === "42P01") {
      return files.length === 0 ? { status: "ok", missing: [] } : { status: "drift", missing: [...files] };
    }
    return { status: "unavailable", missing: [], reason: `无法查询 _migrations：${errorMessageOf(err)}` };
  }
}

/** 从应用已有的 Kysely 连接读取迁移登记表（复用连接池，不新建连接）。 */
export async function readAppliedMigrations(db: Kysely<Database>): Promise<Set<string>> {
  const rows = await sql<{ name: string }>`SELECT name FROM _migrations`.execute(db);
  return new Set(rows.rows.map((row) => row.name));
}

function warnMigrationDrift(log: FastifyBaseLogger, report: MigrationDriftReport): void {
  if (report.status === "drift") {
    log.warn(
      { missingMigrations: report.missing },
      `检测到迁移漂移：db/migrations 中有 ${report.missing.length} 个迁移文件未登记执行：${report.missing.join(", ")}。` +
        "请执行 npx tsx db/migrations/migrate.ts（或 pnpm migrate）后再确认服务状态。",
    );
    return;
  }
  if (report.status === "unavailable") {
    log.warn(
      `迁移漂移检查未完成：${report.reason}。服务仍会继续启动；` +
        "请确认数据库连通性，并按需执行 npx tsx db/migrations/migrate.ts（或 pnpm migrate）。",
    );
  }
}

/**
 * 执行一次检查。返回报告便于测试与将来接运维接口；日志副作用只发生在这里。
 * 本函数按设计不抛错：文件系统与数据库异常都会被折叠成警告/报告。
 */
export async function checkMigrationDrift(
  db: Kysely<Database>,
  log: FastifyBaseLogger,
  migrationsDir: string = MIGRATIONS_DIR,
): Promise<MigrationDriftReport> {
  let files: string[];
  try {
    files = listMigrationFiles(migrationsDir);
  } catch (err) {
    const report: MigrationDriftReport = {
      status: "unavailable",
      missing: [],
      reason: `无法读取迁移目录 ${migrationsDir}：${errorMessageOf(err)}`,
    };
    warnMigrationDrift(log, report);
    return report;
  }

  const report = await inspectMigrationDrift(files, () => readAppliedMigrations(db));
  warnMigrationDrift(log, report);
  return report;
}

async function migrationDriftPlugin(fastify: FastifyInstance): Promise<void> {
  // onReady：连接池/插件都已装配，但 listen 尚未开始接受流量。
  // 检查是 fire-and-diagnose：await 它完成，但实现内部绝不抛错。
  fastify.addHook("onReady", async () => {
    await checkMigrationDrift(fastify.db, fastify.log);
  });
}

export default fp(migrationDriftPlugin, { name: "migration-drift", dependencies: ["db"] });
