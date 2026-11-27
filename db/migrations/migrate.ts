/**
 * migrate.ts —— 极简手写 SQL 迁移器。
 *
 * 为什么手写而不是用框架（drizzle-kit / node-pg-migrate）？
 *   - 本项目迁移是「版本化 SQL 文件入库」的简单模型（AGENTS.md §5）：
 *     每次 schema 变更新增一个 NNNN_name.sql，生产只执行迁移、禁止 push 同步。
 *   - 迁移器本身只有三件事要做：
 *       1. 建一张 _migrations 表记录「哪些迁移已经跑过」；
 *       2. 按文件名顺序扫出未执行的 .sql 文件；
 *       3. 在事务里逐个执行并登记。
 *     逻辑不到一百行，自己写比引入框架更透明、更方便学习。
 *
 * 用法：
 *   DATABASE_URL=postgres://... pnpm migrate
 * 幂等：已登记的迁移自动跳过，可反复执行。
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const { Client } = pg;

const MIGRATIONS_DIR = dirname(fileURLToPath(import.meta.url));

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("错误：缺少环境变量 DATABASE_URL（例：postgres://user@host:5432/dbname）");
    process.exit(1);
  }

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    // 迁移登记表自身不入版本文件——它是迁移器的内部状态。
    await client.query(`
      CREATE TABLE IF NOT EXISTS _migrations (
        name       text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const applied = new Set(
      (await client.query<{ name: string }>("SELECT name FROM _migrations")).rows.map((r) => r.name),
    );

    // 文件名即版本号：0001_init.sql、0002_xxx.sql …… 字典序即执行顺序。
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => /^\d{4}_.*\.sql$/.test(f))
      .sort();

    let ran = 0;
    for (const file of files) {
      if (applied.has(file)) {
        console.log(`跳过（已执行）：${file}`);
        continue;
      }
      const sqlText = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
      console.log(`执行迁移：${file}`);
      // 每个迁移文件内部自己管事务（BEGIN/COMMIT），这里直接整体执行；
      // 失败时抛错退出，已成功的前序迁移不受影响，修复后可安全重跑。
      await client.query(sqlText);
      await client.query("INSERT INTO _migrations (name) VALUES ($1)", [file]);
      ran += 1;
    }

    console.log(ran === 0 ? "没有待执行的迁移，数据库已是最新。" : `完成：本次执行了 ${ran} 个迁移。`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("迁移失败：", err instanceof Error ? err.message : err);
  process.exit(1);
});
