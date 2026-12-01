/**
 * import-knowledge-content.ts —— 只导入知识点讲解正文（不动图结构）。
 *
 * 使用场景：当前开发库的图谱已经灌好，只需要补齐/更新正文；
 * 全量种子场景则由 import-knowledge-map.ts 在导入图结构后自动调用同一套 helper。
 *
 * 用法：
 *   DATABASE_URL=postgres://user@host/who tsx db/import-knowledge-content.ts [content-draft.json]
 */
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";
import type { Database } from "../apps/server/src/db/types.js";
import { loadKnowledgeContentDraft, upsertKnowledgeContents } from "./knowledge-content-lib.js";

pg.types.setTypeParser(20, (val) => (val === null ? null : Number(val)));

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("错误：缺少环境变量 DATABASE_URL（例：postgres://user@host:5432/dbname）");
    process.exit(1);
  }

  const here = dirname(fileURLToPath(import.meta.url));
  const draftPath = resolve(process.argv[2] ?? join(here, "../documents/knowledge-content-draft.json"));
  const draft = loadKnowledgeContentDraft(draftPath);

  const db = new Kysely<Database>({
    dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: databaseUrl, max: 2 }) }),
  });
  try {
    const report = await upsertKnowledgeContents(db, draft);
    console.log("── 知识点正文导入完成 ──────────────────");
    console.log(`种子条目：${draft.contents.length}；入库/更新：${report.upserted}`);
    if (report.unmatchedKeys.length > 0) {
      console.warn(`⚠️  未匹配到知识点的 key（未导入）：${report.unmatchedKeys.join(", ")}`);
    }
  } finally {
    await db.destroy();
  }
}

main().catch((err) => {
  console.error("正文导入失败：", err instanceof Error ? err.message : err);
  process.exit(1);
});
