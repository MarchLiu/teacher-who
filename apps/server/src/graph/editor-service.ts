/**
 * graph/editor-service.ts —— 图谱编辑器的领域逻辑（里程碑 7）。
 *
 * 设计边界：
 *   - 路由只做 HTTP/权限/错误码翻译；编辑语义集中在这里；
 *   - 「删除」采用时间有效性软删（end=now），而不是物理 DELETE：
 *     knowledge_point 被 student_exploration/student_answer/question_knowledge
 *     多张学生事实表引用，物理删除会级联抹掉学习历史。
 *     软删后节点从编辑器与学生地图视野消失，但历史数据仍可追溯。
 *     （待确认：教师若需要彻底清理内容，可另做「归档/硬删除」管理动作。）
 *   - 每次编辑保存：graph.version +1，并同步触发 recomputeRelevance。
 *     本系统图谱规模小（百级节点/题），同步重算毫秒级；
 *     规模化后应改任务队列异步重算（见 relevance.ts 注释）。
 */
import { sql, type Kysely } from "kysely";
import type {
  EditorEdge,
  EditorNode,
  GraphComponent,
  GraphEditorState,
  UpsertKnowledgeEdgeInput,
  UpsertKnowledgeNodeInput,
  UpdateKnowledgeEdgeInput,
  UpdateKnowledgeNodeInput,
} from "@teacher/shared";
import type { Database } from "../db/types.js";
import { recomputeRelevance } from "./recompute.js";
import { connectedComponents } from "./components.js";

/** 编辑失败的业务错误：路由层按 code 映射 HTTP 状态码。 */
export class GraphEditError extends Error {
  constructor(
    public readonly code:
      | "GRAPH_NOT_FOUND"
      | "NODE_NOT_FOUND"
      | "EDGE_NOT_FOUND"
      | "DUPLICATE_KEY"
      | "DUPLICATE_EDGE"
      | "INVALID_ENDPOINT"
      | "SELF_EDGE",
    message: string,
  ) {
    super(message);
    this.name = "GraphEditError";
  }
}

interface KnowledgePointRow {
  id: number;
  key: string;
  meta: Record<string, unknown>;
  created_at: Date;
  updated_at: Date;
}

function stringMeta(meta: Record<string, unknown>, key: string): string {
  const value = meta[key];
  return typeof value === "string" ? value : "";
}

function frequencyCountOf(meta: Record<string, unknown>): number | null {
  const frequency = meta.frequency;
  if (!frequency || typeof frequency !== "object") return null;
  const count = (frequency as { count?: unknown }).count;
  return typeof count === "number" && Number.isInteger(count) && count >= 0 ? count : null;
}

function toEditorNode(row: KnowledgePointRow, edgeCount: number): EditorNode {
  const name = stringMeta(row.meta, "name");
  const moduleName = stringMeta(row.meta, "moduleName");
  return {
    id: row.id,
    key: row.key,
    name: name || row.key,
    module: stringMeta(row.meta, "module"),
    moduleName: moduleName || stringMeta(row.meta, "module"),
    description: stringMeta(row.meta, "description"),
    frequencyCount: frequencyCountOf(row.meta),
    meta: row.meta,
    edgeCount,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function toEditorEdge(row: {
  src: number;
  dst: number;
  weight: string | number;
  meta: Record<string, unknown>;
  srcKey: string;
  dstKey: string;
  srcName: string;
  dstName: string;
}): EditorEdge {
  const relation = row.meta.relation === "prerequisite" ? "prerequisite" : "related";
  return {
    src: row.src,
    dst: row.dst,
    srcKey: row.srcKey,
    dstKey: row.dstKey,
    srcName: row.srcName,
    dstName: row.dstName,
    weight: Number(row.weight),
    relation,
    rationale: stringMeta(row.meta, "rationale"),
  };
}

/**
 * 解析图谱；不存在时抛业务 404。
 * 特例：graphKey = "primary" 解析为「meta.role=primary 优先、否则 id 最小」的图谱——
 * 与学生端 loadStudentMap 的默认图谱同一条规则。教师打开编辑器不需要
 * 先知道图谱 key（系统当前只有一份正式图谱）；将来多课程并存时，
 * 前端可以从图谱列表里选具体 key 再进编辑器（编辑器 URL 不变）。
 */
async function requireGraph(db: Kysely<Database>, graphKey: string): Promise<{ id: number; key: string; version: number }> {
  if (graphKey === "primary") {
    const primary = await db
      .selectFrom("graph")
      .select(["id", "key", "version"])
      .orderBy(sql`COALESCE((meta->>'role') = 'primary', false)`, "desc")
      .orderBy("id")
      .limit(1)
      .executeTakeFirst();
    if (!primary) throw new GraphEditError("GRAPH_NOT_FOUND", "系统中还没有知识图谱");
    return { id: primary.id, key: primary.key, version: Number(primary.version) };
  }
  const graph = await db
    .selectFrom("graph")
    .select(["id", "key", "version"])
    .where("key", "=", graphKey)
    .executeTakeFirst();
  if (!graph) throw new GraphEditError("GRAPH_NOT_FOUND", "图谱不存在");
  return { id: graph.id, key: graph.key, version: Number(graph.version) };
}

/**
 * 编辑后统一收尾：版本 +1 → 同步重算物化相关度 → 返回可审计结果。
 * graphKey 支持 "primary" 解析（与 requireGraph 同规则）——编辑入口用别名时
 * 版本递增与响应里的 graphKey 都必须落在真实图谱上，否则版本号静默失败。
 */
export async function finalizeGraphEdit(db: Kysely<Database>, graphKey: string) {
  const resolved = await requireGraph(db, graphKey);
  const bumped = await db
    .updateTable("graph")
    .set((eb) => ({ version: eb("version", "+", 1) }))
    .where("id", "=", resolved.id)
    .returning(["id", "version"])
    .executeTakeFirst();
  if (!bumped) throw new GraphEditError("GRAPH_NOT_FOUND", "图谱不存在");
  const recomputedRows = await recomputeRelevance(db, bumped.id);
  return { ok: true as const, graphKey: resolved.key, version: Number(bumped.version), recomputedRows };
}

/**
 * 加载编辑器全量状态：节点、边、连通分量一次下发。
 * 编辑器是低频管理工具，一次拿全量比多轮往返更简单可靠（百级节点无压力）。
 */
export async function loadGraphEditorState(db: Kysely<Database>, graphKey: string): Promise<GraphEditorState> {
  const graph = await requireGraph(db, graphKey);
  const [pointRows, edgeRows] = await Promise.all([
    db.selectFrom("knowledge_point").selectAll().where("end", "is", null).orderBy("id").execute(),
    db
      .selectFrom("knowledge_edge as ke")
      .innerJoin("knowledge_point as sp", "sp.id", "ke.src")
      .innerJoin("knowledge_point as dp", "dp.id", "ke.dst")
      .select([
        "ke.src",
        "ke.dst",
        "ke.weight",
        "ke.meta",
        "sp.key as srcKey",
        "dp.key as dstKey",
        "sp.meta as srcMeta",
        "dp.meta as dstMeta",
      ])
      .where("ke.graph_id", "=", graph.id)
      .where("ke.end", "is", null)
      .execute(),
  ]);

  const edgeCount = new Map<number, number>();
  for (const edge of edgeRows) {
    edgeCount.set(edge.src, (edgeCount.get(edge.src) ?? 0) + 1);
    edgeCount.set(edge.dst, (edgeCount.get(edge.dst) ?? 0) + 1);
  }
  const nodes = pointRows.map((row) => toEditorNode(row, edgeCount.get(row.id) ?? 0));
  const edges = edgeRows.map((row) =>
    toEditorEdge({
      ...row,
      srcName: stringMeta(row.srcMeta as Record<string, unknown>, "name") || row.srcKey,
      dstName: stringMeta(row.dstMeta as Record<string, unknown>, "name") || row.dstKey,
    }),
  );

  const components: GraphComponent[] = connectedComponents(
    nodes.map((node) => ({ id: node.id, key: node.key, name: node.name, moduleName: node.moduleName })),
    edges.map((edge) => ({ src: edge.src, dst: edge.dst, weight: edge.weight })),
  );

  return { graph, nodes, edges, components };
}

/** 把编辑器输入合并进知识点 meta（保留 position/tags/provenance 等未编辑字段）。 */
function mergeNodeMeta(
  existing: Record<string, unknown>,
  input: UpdateKnowledgeNodeInput,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...existing };
  if (input.name !== undefined) next.name = input.name;
  if (input.module !== undefined) next.module = input.module;
  if (input.moduleName !== undefined) next.moduleName = input.moduleName;
  if (input.description !== undefined) next.description = input.description;
  if (input.frequencyCount !== undefined) {
    const oldFrequency =
      existing.frequency && typeof existing.frequency === "object"
        ? (existing.frequency as Record<string, unknown>)
        : {};
    next.frequency = input.frequencyCount === null ? null : { ...oldFrequency, count: input.frequencyCount };
  }
  // 兼容既有分类标记：导入器使用 category=knowledge-point，新节点也补上。
  next.category = next.category ?? "knowledge-point";
  return next;
}

/** 新建知识点（软删视野外的 key 仍占用唯一约束——待确认是否允许硬清理后复用）。 */
export async function createEditorNode(
  db: Kysely<Database>,
  graphKey: string,
  input: UpsertKnowledgeNodeInput,
) {
  await requireGraph(db, graphKey);
  const meta = mergeNodeMeta({}, input);
  try {
    await db.insertInto("knowledge_point").values({ key: input.key, meta }).execute();
  } catch (err) {
    if ((err as { code?: string }).code === "23505") {
      throw new GraphEditError("DUPLICATE_KEY", `key '${input.key}' 已存在（含已删除知识点）`);
    }
    throw err;
  }
  return finalizeGraphEdit(db, graphKey);
}

/** 编辑知识点：key 与常用 meta 字段都可改；key 冲突返回业务 409。 */
export async function updateEditorNode(
  db: Kysely<Database>,
  graphKey: string,
  nodeId: number,
  input: UpdateKnowledgeNodeInput,
) {
  await requireGraph(db, graphKey);
  const existing = await db
    .selectFrom("knowledge_point")
    .selectAll()
    .where("id", "=", nodeId)
    .where("end", "is", null)
    .executeTakeFirst();
  if (!existing) throw new GraphEditError("NODE_NOT_FOUND", "知识点不存在或已删除");
  const meta = mergeNodeMeta(existing.meta, input);
  try {
    await db
      .updateTable("knowledge_point")
      .set({ key: input.key ?? existing.key, meta, updated_at: new Date() })
      .where("id", "=", nodeId)
      .execute();
  } catch (err) {
    if ((err as { code?: string }).code === "23505") {
      throw new GraphEditError("DUPLICATE_KEY", `key '${input.key}' 已存在`);
    }
    throw err;
  }
  return finalizeGraphEdit(db, graphKey);
}

/**
 * 删除知识点（软删）：节点 end=now，同时该图内所有未过期关联边 end=now。
 * 返回受影响边数，供前端二次确认后展示「级联影响已执行」。
 */
export async function deleteEditorNode(db: Kysely<Database>, graphKey: string, nodeId: number) {
  const graph = await requireGraph(db, graphKey);
  const existing = await db
    .selectFrom("knowledge_point")
    .select("id")
    .where("id", "=", nodeId)
    .where("end", "is", null)
    .executeTakeFirst();
  if (!existing) throw new GraphEditError("NODE_NOT_FOUND", "知识点不存在或已删除");
  const now = new Date();
  await db.transaction().execute(async (trx) => {
    await trx.updateTable("knowledge_point").set({ end: now, updated_at: now }).where("id", "=", nodeId).execute();
    await trx
      .updateTable("knowledge_edge")
      .set({ end: now })
      .where("graph_id", "=", graph.id)
      .where("end", "is", null)
      .where((eb) => eb.or([eb("src", "=", nodeId), eb("dst", "=", nodeId)]))
      .execute();
  });
  return finalizeGraphEdit(db, graphKey);
}

function validateEndpoints(src: number, dst: number) {
  if (src === dst) throw new GraphEditError("SELF_EDGE", "不允许创建从自身到自身的边");
}

/** 创建边；若同一三元组曾被软删，则复活并覆盖权重/语义（唯一约束下的正确姿势）。 */
export async function createEditorEdge(
  db: Kysely<Database>,
  graphKey: string,
  input: UpsertKnowledgeEdgeInput,
) {
  const graph = await requireGraph(db, graphKey);
  validateEndpoints(input.src, input.dst);
  const endpoints = await db
    .selectFrom("knowledge_point")
    .select("id")
    .where("id", "in", [input.src, input.dst])
    .where("end", "is", null)
    .execute();
  if (endpoints.length !== 2) throw new GraphEditError("INVALID_ENDPOINT", "src 或 dst 知识点不存在/已删除");

  const existing = await db
    .selectFrom("knowledge_edge")
    .selectAll()
    .where("graph_id", "=", graph.id)
    .where("src", "=", input.src)
    .where("dst", "=", input.dst)
    .executeTakeFirst();
  if (existing && existing.end === null) {
    throw new GraphEditError("DUPLICATE_EDGE", "该边已存在，请直接编辑权重/类型");
  }

  const meta = { ...(existing?.meta ?? {}), relation: input.relation, rationale: input.rationale };
  if (existing) {
    await db
      .updateTable("knowledge_edge")
      .set({ weight: String(input.weight), meta, end: null, start: null })
      .where("graph_id", "=", graph.id)
      .where("src", "=", input.src)
      .where("dst", "=", input.dst)
      .execute();
  } else {
    await db
      .insertInto("knowledge_edge")
      .values({ graph_id: graph.id, src: input.src, dst: input.dst, weight: String(input.weight), meta })
      .execute();
  }
  return finalizeGraphEdit(db, graphKey);
}

/** 更新边的权重/类型/依据。 */
export async function updateEditorEdge(
  db: Kysely<Database>,
  graphKey: string,
  src: number,
  dst: number,
  input: UpdateKnowledgeEdgeInput,
) {
  const graph = await requireGraph(db, graphKey);
  const existing = await db
    .selectFrom("knowledge_edge")
    .selectAll()
    .where("graph_id", "=", graph.id)
    .where("src", "=", src)
    .where("dst", "=", dst)
    .where("end", "is", null)
    .executeTakeFirst();
  if (!existing) throw new GraphEditError("EDGE_NOT_FOUND", "边不存在或已删除");
  const meta = { ...existing.meta, relation: input.relation, rationale: input.rationale };
  await db
    .updateTable("knowledge_edge")
    .set({ weight: String(input.weight), meta })
    .where("graph_id", "=", graph.id)
    .where("src", "=", src)
    .where("dst", "=", dst)
    .execute();
  return finalizeGraphEdit(db, graphKey);
}

/** 删除边（软删）：end=now，保留创作/审计痕迹。 */
export async function deleteEditorEdge(db: Kysely<Database>, graphKey: string, src: number, dst: number) {
  const graph = await requireGraph(db, graphKey);
  const result = await db
    .updateTable("knowledge_edge")
    .set({ end: new Date() })
    .where("graph_id", "=", graph.id)
    .where("src", "=", src)
    .where("dst", "=", dst)
    .where("end", "is", null)
    .executeTakeFirst();
  if (Number(result.numUpdatedRows) === 0) throw new GraphEditError("EDGE_NOT_FOUND", "边不存在或已删除");
  return finalizeGraphEdit(db, graphKey);
}
