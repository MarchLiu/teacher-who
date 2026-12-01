/**
 * knowledge-content-lib.ts —— 知识点讲解正文种子文件的读取与幂等入库。
 *
 * 为什么内容独立成一份 draft，而不是塞进 knowledge-map-draft.json 的节点 meta？
 *   - 知识地图草案表达的是「图结构」：节点、边、权重、考频、位置；
 *   - 讲解正文是「内容资产」：长文本、来源、审核状态，修订节奏与图结构不同；
 *   - 合在一起会让地图草案膨胀数倍，教师审阅边权时被迫拖着几万字正文 diff。
 * 因此采用 documents/knowledge-content-draft.json：
 *   key → body_md/source/review_status，导入器与地图导入共用同一套业务 key。
 */
import { readFileSync } from "node:fs";
import type { Kysely, Transaction } from "kysely";
import type { Database, KnowledgeContentReviewStatusLiteral, KnowledgeContentSourceLiteral } from "../apps/server/src/db/types.js";

export interface KnowledgeContentDraftEntry {
  key: string;
  body_md: string;
  source: KnowledgeContentSourceLiteral;
  review_status: KnowledgeContentReviewStatusLiteral;
  /** 可选溯源说明：来自哪份教案/整理规则；不入库，便于审阅种子文件。 */
  provenance?: string;
}

export interface KnowledgeContentDraft {
  schemaVersion: number;
  contents: KnowledgeContentDraftEntry[];
}

type DbLike = Kysely<Database> | Transaction<Database>;

function isSource(value: unknown): value is KnowledgeContentSourceLiteral {
  return value === "teacher" || value === "ai";
}

function isReviewStatus(value: unknown): value is KnowledgeContentReviewStatusLiteral {
  return value === "pending" || value === "approved";
}

/** 读取并校验内容种子。导入器是数据闸门：格式错误必须在这里大声失败。 */
export function loadKnowledgeContentDraft(path: string): KnowledgeContentDraft {
  const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<KnowledgeContentDraft>;
  if (raw.schemaVersion !== 1 || !Array.isArray(raw.contents)) {
    throw new Error("内容种子格式错误：应为 { schemaVersion: 1, contents: [...] }");
  }
  const seen = new Set<string>();
  for (const entry of raw.contents) {
    if (!entry || typeof entry.key !== "string" || entry.key.length === 0) {
      throw new Error("内容种子条目缺少 key");
    }
    if (seen.has(entry.key)) throw new Error(`内容种子 key 重复：${entry.key}`);
    seen.add(entry.key);
    if (typeof entry.body_md !== "string" || entry.body_md.trim().length < 80) {
      throw new Error(`内容种子正文过短或缺失：${entry.key}`);
    }
    if (!isSource(entry.source)) throw new Error(`内容种子 source 非法：${entry.key}`);
    if (!isReviewStatus(entry.review_status)) throw new Error(`内容种子 review_status 非法：${entry.key}`);
  }
  return raw as KnowledgeContentDraft;
}

export interface KnowledgeContentUpsertReport {
  upserted: number;
  unmatchedKeys: string[];
}

/**
 * 幂等 upsert 内容正文。
 * 不删除库中多余内容：审阅场景下删除是教师决策，导入器只报告 unmatched。
 */
export async function upsertKnowledgeContents(db: DbLike, draft: KnowledgeContentDraft): Promise<KnowledgeContentUpsertReport> {
  const points = await db.selectFrom("knowledge_point").select(["id", "key"]).execute();
  const idByKey = new Map(points.map((point) => [point.key, point.id]));
  const unmatchedKeys: string[] = [];
  let upserted = 0;

  for (const entry of draft.contents) {
    const knowledgeId = idByKey.get(entry.key);
    if (!knowledgeId) {
      unmatchedKeys.push(entry.key);
      continue;
    }
    await db
      .insertInto("knowledge_content")
      .values({
        knowledge_id: knowledgeId,
        body_md: entry.body_md,
        source: entry.source,
        review_status: entry.review_status,
      })
      .onConflict((oc) =>
        oc.column("knowledge_id").doUpdateSet({
          body_md: entry.body_md,
          source: entry.source,
          review_status: entry.review_status,
          updated_at: new Date(),
        }),
      )
      .execute();
    upserted += 1;
  }

  return { upserted, unmatchedKeys };
}
