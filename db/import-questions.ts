/**
 * import-questions.ts —— 把习题种子 JSON 幂等导入 PostgreSQL（里程碑 4）。
 *
 * ── 为什么是 TS 导入器而不是 .sql seed？──────────────────────────
 *   习题 content 是结构丰富的 JSONB（题干/选项/答案/解析/难度），
 *   手写 SQL 字符串转义既难读又容易出错；而且导入器可以做三件 seed.sql
 *   做不到的事：
 *     1. 校验——每道题必须有 answer/analysis，choice 题的 answer 必须在
 *        options 里，关联的知识点 key 必须存在于库中（数据闸门，垃圾进垃圾出
 *        在这里拦住）；
 *     2. 幂等 upsert——按业务 key 覆盖 content 与关联，教师修订题目后
 *        重跑即可同步，不会产生重复行；
 *     3. 导入后自动触发相关度重算（recomputeRelevance）——题库的
 *        「习题→知识点」物化相关度依赖 question_knowledge，导入新题后
 *        不重算的话 GET questions 接口只能吃到直接关联兜底。
 *
 * ── 与知识地图导入器的关系 ───────────────────────────────────────
 *   本脚本只写 question / question_knowledge，不碰图谱与探索进度。
 *   知识点必须已由 import-knowledge-map.ts 导入（按 key 关联），
 *   找不到 key 直接报错退出——宁可失败也不静默丢关联。
 *
 * 用法：
 *   DATABASE_URL=postgres://user@host/who tsx db/import-questions.ts [json 路径]
 * 环境变量：
 *   GRAPH_KEY  用于重算相关度的图谱（默认 gaokao-math-v1）
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";
import type { Database } from "../apps/server/src/db/types.js";
import { recomputeRelevance } from "../apps/server/src/graph/recompute.js";

pg.types.setTypeParser(20, (val) => (val === null ? null : Number(val)));

const GRAPH_KEY = process.env.GRAPH_KEY ?? "gaokao-math-v1";

interface SeedLink {
  key: string;
  weight: number;
}

interface SeedQuestion {
  key: string;
  knowledge: SeedLink[];
  content: {
    type: "choice" | "fill";
    stem: string;
    options?: Record<string, string>;
    answer: string;
    analysis: string;
    difficulty?: number;
  };
}

interface SeedFile {
  schemaVersion: number;
  questions: SeedQuestion[];
}

/** 数据闸门：逐题校验，任何一道不合格就整体拒绝（宁缺毋滥——这是给中学生用的）。 */
function validateSeed(seed: SeedFile): void {
  if (!Array.isArray(seed.questions)) throw new Error("种子文件缺少 questions 数组");
  const keys = new Set<string>();
  for (const q of seed.questions) {
    if (!q.key) throw new Error("存在缺少 key 的习题");
    if (keys.has(q.key)) throw new Error(`习题 key 重复：${q.key}`);
    keys.add(q.key);
    const c = q.content;
    if (!c?.stem || typeof c.stem !== "string") throw new Error(`${q.key} 缺少题干 stem`);
    if (!c?.answer || typeof c.answer !== "string") throw new Error(`${q.key} 缺少答案 answer`);
    if (!c?.analysis || typeof c.analysis !== "string") throw new Error(`${q.key} 缺少解析 analysis`);
    if (c.type === "choice") {
      if (!c.options || Object.keys(c.options).length < 2) {
        throw new Error(`${q.key} 选择题缺少 options`);
      }
      if (!(c.answer in c.options)) {
        throw new Error(`${q.key} 选择题答案「${c.answer}」不在选项 ${Object.keys(c.options).join("/")} 中`);
      }
    } else if (c.type !== "fill") {
      throw new Error(`${q.key} 未知题型 type=${String(c.type)}（仅支持 choice/fill）`);
    }
    if (!Array.isArray(q.knowledge) || q.knowledge.length === 0) {
      throw new Error(`${q.key} 必须至少关联一个知识点`);
    }
    for (const link of q.knowledge) {
      if (typeof link.weight !== "number" || link.weight <= 0 || link.weight > 1) {
        throw new Error(`${q.key} 关联权重越界 (0,1]：${link.key} w=${link.weight}`);
      }
    }
  }
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("错误：缺少环境变量 DATABASE_URL");
    process.exit(1);
  }

  const here = dirname(fileURLToPath(import.meta.url));
  const seedPath = resolve(process.argv[2] ?? join(here, "questions-gaokao-starter.json"));
  const seed = JSON.parse(readFileSync(seedPath, "utf8")) as SeedFile;
  validateSeed(seed);

  const db = new Kysely<Database>({
    dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: databaseUrl, max: 4 }) }),
  });

  try {
    // 知识点 key → id；缺失即失败，不静默跳过。
    const points = await db.selectFrom("knowledge_point").select(["id", "key"]).execute();
    const idByKey = new Map(points.map((p) => [p.key, p.id]));

    let inserted = 0;
    let updated = 0;
    let links = 0;

    await db.transaction().execute(async (trx) => {
      for (const q of seed.questions) {
        for (const link of q.knowledge) {
          if (!idByKey.has(link.key)) {
            throw new Error(`知识点不存在：${link.key}（${q.key} 要求关联；请先跑 import-knowledge-map）`);
          }
        }

        const existing = await trx
          .selectFrom("question")
          .select("id")
          .where("key", "=", q.key)
          .executeTakeFirst();

        let questionId: number;
        if (existing) {
          await trx
            .updateTable("question")
            .set({ content: q.content as unknown as Record<string, unknown>, updated_at: new Date() })
            .where("id", "=", existing.id)
            .execute();
          questionId = existing.id;
          updated++;
        } else {
          const row = await trx
            .insertInto("question")
            .values({ key: q.key, content: q.content as unknown as Record<string, unknown> })
            .returning("id")
            .executeTakeFirstOrThrow();
          questionId = row.id;
          inserted++;
        }

        // 关联 upsert：种子声明的关联按最新权重写；
        // 种子没声明的旧关联不自动删除（可能是教师手工加的），只报告。
        for (const link of q.knowledge) {
          const knowledgeId = idByKey.get(link.key)!;
          await trx
            .insertInto("question_knowledge")
            .values({ question_id: questionId, knowledge_id: knowledgeId, weight: String(link.weight) })
            .onConflict((oc) =>
              oc.columns(["question_id", "knowledge_id"]).doUpdateSet({ weight: String(link.weight) }),
            )
            .execute();
          links++;
        }
      }
    });

    // 导入后按当前图谱重算物化相关度——题库变化即失效。
    const graph = await db
      .selectFrom("graph")
      .select("id")
      .where("key", "=", GRAPH_KEY)
      .executeTakeFirst();

    let relevanceRows: number | null = null;
    if (graph) {
      relevanceRows = await recomputeRelevance(db, graph.id);
    }

    console.log("── 习题导入完成 ──────────────────────────");
    console.log(`习题：新增 ${inserted}，更新 ${updated}，关联写入 ${links} 条`);
    if (relevanceRows !== null) {
      console.log(`相关度已重算：物化 ${relevanceRows} 行（图谱 ${GRAPH_KEY}）`);
    } else {
      console.warn(`⚠️  未找到图谱 ${GRAPH_KEY}，跳过相关度重算（题库接口将退回直接关联排序）`);
    }
  } finally {
    await db.destroy();
  }
}

main().catch((err) => {
  console.error("导入失败：", err instanceof Error ? err.message : err);
  process.exit(1);
});
