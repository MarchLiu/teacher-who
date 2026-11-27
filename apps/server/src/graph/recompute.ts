/**
 * graph/recompute.ts —— 相关度的物化（持久化）重算。
 *
 * ── 为什么要「物化」？────────────────────────────────────────
 *   Dijkstra 是一次全图计算，代价远高于一次索引查询。
 *   学生的练习流（出题、错题本、推荐）每分钟都在查相关度，
 *   但图本身只在教师发布时变化。典型的「写少读多」：
 *   发布时重算一次落表，之后所有查询走普通索引。
 *
 * ── 失效模型 ────────────────────────────────────────────────
 *   graph.version 单调递增（教师每次「发布」+1）。
 *   question_knowledge_relevance.graph_version 记录这批结果是按哪个版本算的，
 *   重算时整批替换（先删后插）。旧版本数据直接删除——
 *   因为相关度没有历史分析需求，保留只会膨胀。
 *
 * ── 事务的必要性 ────────────────────────────────────────────
 *   「删除旧值 + 写入新值」必须原子完成：
 *   否则中途崩溃会让相关度表处于「半更新」状态，学生端看到错误推荐。
 *   Kysely 的 db.transaction() 把整段包进 BEGIN/COMMIT。
 *
 * ── 计算策略 ────────────────────────────────────────────────
 *   习题通过 question_knowledge 直接关联若干知识点（weight 为直接权重）。
 *   对每个直接关联知识点做一次单源 Dijkstra，得到它到全图各点的相关度，
 *   再乘以直接权重——「这道题对一个间接知识点的相关度」=
 *   直接入口权重 × 图上的传播衰减。多入口时取最大值。
 */
import type { Kysely } from "kysely";
import type { Database } from "../db/types.js";
import { buildGraph, singleSourceDistances, relevanceFromDistance, type EdgeInput } from "./dijkstra.js";

/**
 * 重算指定图谱下所有习题的相关度并物化。
 * 返回写入的行数（供 API 响应与日志用）。
 */
export async function recomputeRelevance(db: Kysely<Database>, graphId: number): Promise<number> {
  // 1. 读图当前版本——物化结果要打上版本戳。
  const graph = await db
    .selectFrom("graph")
    .select(["id", "version"])
    .where("id", "=", graphId)
    .executeTakeFirst();
  if (!graph) {
    throw new Error(`graph id=${graphId} 不存在`);
  }
  const graphVersion = Number(graph.version);

  // 2. 一次加载整份邻接表（只取未过期边）。
  //    numeric 列经 node-postgres 返回字符串，这里转成 number。
  const edgeRows = await db
    .selectFrom("knowledge_edge")
    .select(["src", "dst", "weight"])
    .where("graph_id", "=", graphId)
    .where("end", "is", null)
    .execute();
  const edges: EdgeInput[] = edgeRows.map((row) => ({
    src: row.src,
    dst: row.dst,
    weight: Number(row.weight),
  }));
  const built = buildGraph(edges);

  // 3. 找出所有「习题 → 直接知识点」入口（question_knowledge）。
  const directRows = await db
    .selectFrom("question_knowledge")
    .select(["question_id", "knowledge_id", "weight"])
    .execute();

  // 4. 按习题聚合：对每个直接入口跑单源 Dijkstra，多入口取最大相关度。
  //    Map<questionId, Map<knowledgeId, relevance>>
  const perQuestion = new Map<number, Map<number, number>>();
  for (const row of directRows) {
    const directWeight = Number(row.weight);
    if (directWeight <= 0) continue;
    const distances = singleSourceDistances(built, row.knowledge_id);
    let acc = perQuestion.get(row.question_id);
    if (!acc) {
      acc = new Map();
      perQuestion.set(row.question_id, acc);
    }
    for (const [knowledgeId, distance] of distances) {
      const propagated = directWeight * relevanceFromDistance(distance);
      const prev = acc.get(knowledgeId) ?? 0;
      if (propagated > prev) acc.set(knowledgeId, propagated);
    }
  }

  // 5. 事务内整批替换：先删旧值，再写入新值。
  return await db.transaction().execute(async (trx) => {
    // 简单起见整表重算：本里程碑习题量小；规模化后按 question 分片或增量失效。
    await trx.deleteFrom("question_knowledge_relevance").execute();

    let written = 0;
    for (const [questionId, relevances] of perQuestion) {
      for (const [knowledgeId, relevance] of relevances) {
        await trx
          .insertInto("question_knowledge_relevance")
          .values({
            question_id: questionId,
            knowledge_id: knowledgeId,
            relevance: String(relevance),
            graph_version: graphVersion,
          })
          .execute();
        written += 1;
      }
    }
    return written;
  });
}

/** 查询某道习题的全部物化相关度（按相关度降序）。 */
export async function listRelevanceForQuestion(
  db: Kysely<Database>,
  questionId: number,
): Promise<Array<{ knowledgeId: number; relevance: number; graphVersion: number }>> {
  const rows = await db
    .selectFrom("question_knowledge_relevance")
    .select(["knowledge_id", "relevance", "graph_version"])
    .where("question_id", "=", questionId)
    .orderBy("relevance", "desc")
    .execute();
  return rows.map((row) => ({
    knowledgeId: row.knowledge_id,
    relevance: Number(row.relevance),
    graphVersion: Number(row.graph_version),
  }));
}
