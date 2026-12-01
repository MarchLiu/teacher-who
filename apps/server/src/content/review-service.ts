/**
 * content/review-service.ts —— 教师端知识点讲解正文审核的领域逻辑（里程碑 11）。
 *
 * 设计边界：
 *   - 路由只做 HTTP/权限/错误码翻译；列表过滤、图谱语境统计与状态迁移集中在这里；
 *   - 正文资产挂在知识点上，不按教师切分——任何 teacher/admin 都能审核同一套内容；
 *   - graphKey 的语义与图谱编辑器一致："primary" 解析为当前正式图谱。
 *     knowledge_point 目前是全局表（无 graph_id 列），因此列表内容本身不按图拆分；
 *     graphKey 用于计算该图谱语境下的未过期关联边数，并保持 URL/入口语义一致。
 *
 * 学生端联动（与 routes/students.ts 的现行为保持一致）：
 *   学生端当前可见所有已入库正文；source=ai 且 review_status=pending 时
 *   前端展示「AI 补充 · 待教师审核」角标，审核通过后角标消失。
 *   也就是说审核是质量背书，不是上线闸门——教学不中断，教师审核逐步消化存量。
 */
import { sql, type Kysely } from "kysely";
import type {
  ContentReviewDetail,
  ContentReviewItem,
  ContentReviewListQuery,
  ContentReviewListResult,
  ContentReviewModuleStat,
  PatchKnowledgeContentInput,
} from "@teacher/shared";
import type { Database } from "../db/types.js";
import type { KnowledgeContentReviewStatusLiteral, KnowledgeContentSourceLiteral } from "../db/types.js";

/** 审核失败的业务错误：路由层按 code 映射 HTTP 状态码。 */
export class ContentReviewError extends Error {
  constructor(
    public readonly code: "GRAPH_NOT_FOUND" | "CONTENT_NOT_FOUND",
    message: string,
  ) {
    super(message);
    this.name = "ContentReviewError";
  }
}

interface GraphRow {
  id: number;
  key: string;
  version: number;
}

/**
 * 解析图谱；不存在时抛业务 404。
 * 特例：graphKey = "primary" 解析为「meta.role=primary 优先、否则 id 最小」的图谱——
 * 与学生端默认地图、图谱编辑器同一条规则。教师从工作台进入审核页不需要
 * 先知道图谱 key；将来多课程并存时，前端可以传具体 key。
 */
async function requireGraph(db: Kysely<Database>, graphKey: string): Promise<GraphRow> {
  if (graphKey === "primary") {
    const primary = await db
      .selectFrom("graph")
      .select(["id", "key", "version"])
      .orderBy(sql`COALESCE((meta->>'role') = 'primary', false)`, "desc")
      .orderBy("id")
      .limit(1)
      .executeTakeFirst();
    if (!primary) throw new ContentReviewError("GRAPH_NOT_FOUND", "系统中还没有知识图谱");
    return { id: primary.id, key: primary.key, version: Number(primary.version) };
  }
  const graph = await db
    .selectFrom("graph")
    .select(["id", "key", "version"])
    .where("key", "=", graphKey)
    .executeTakeFirst();
  if (!graph) throw new ContentReviewError("GRAPH_NOT_FOUND", "图谱不存在");
  return { id: graph.id, key: graph.key, version: Number(graph.version) };
}

function stringMeta(meta: Record<string, unknown>, key: string): string {
  const value = meta[key];
  return typeof value === "string" ? value : "";
}

function moduleOf(meta: Record<string, unknown>): { module: string; moduleName: string } {
  const module = stringMeta(meta, "module");
  const moduleName = stringMeta(meta, "moduleName") || module;
  return { module, moduleName };
}

interface ContentRow {
  knowledgeId: number;
  key: string;
  meta: Record<string, unknown>;
  source: KnowledgeContentSourceLiteral;
  review_status: KnowledgeContentReviewStatusLiteral;
  bodyLength: number;
  excerpt: string;
  edgeCount: number;
  createdAt: Date;
  updatedAt: Date;
}

/** 列表摘要给学生/教师看的是内容预览，不是 Markdown 源码；去掉常见标记噪声。 */
function excerptText(raw: string): string {
  const plain = raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^>\s*/gm, "")
    .replace(/^[-*+]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > 160 ? `${plain.slice(0, 160)}…` : plain;
}

function toReviewItem(row: ContentRow): ContentReviewItem {
  const { module, moduleName } = moduleOf(row.meta);
  const name = stringMeta(row.meta, "name") || row.key;
  return {
    knowledgeId: Number(row.knowledgeId),
    key: row.key,
    name,
    module,
    moduleName,
    description: stringMeta(row.meta, "description"),
    source: row.source,
    review_status: row.review_status,
    bodyLength: Number(row.bodyLength),
    excerpt: excerptText(row.excerpt),
    edgeCount: Number(row.edgeCount),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toReviewDetail(row: ContentRow): ContentReviewDetail {
  return {
    ...toReviewItem(row),
    body_md: "", // 由调用方覆盖——列表查询不拉完整正文，详情查询才拉。
    createdAt: row.createdAt.toISOString(),
    studentVisibilityNote:
      "学生端当前可见所有已入库正文；AI 且待审核时显示「AI 补充 · 待教师审核」角标，审核通过后角标消失。",
  };
}

interface DetailRow extends ContentRow {
  body_md: string;
}

/**
 * 列表/详情的 SELECT 列保持一致。
 * 关联边数是图谱语境统计，必须用参数化子查询绑定 graphId；
 * count(*) 显式 cast int，避免 node-postgres 把 int8 以字符串返回。
 */
function contentSelectColumns(graphId: number) {
  return [
    "kp.id as knowledgeId",
    "kp.key as key",
    "kp.meta as meta",
    "kc.source as source",
    "kc.review_status as review_status",
    sql<number>`char_length(kc.body_md)`.as("bodyLength"),
    sql<string>`left(kc.body_md, 260)`.as("excerpt"),
    sql<number>`(
      SELECT count(*)::int
      FROM knowledge_edge AS ke
      WHERE ke.graph_id = ${graphId}
        AND ke."end" IS NULL
        AND (ke.src = kp.id OR ke.dst = kp.id)
    )`.as("edgeCount"),
    "kc.created_at as createdAt",
    "kc.updated_at as updatedAt",
  ] as const;
}

/**
 * 过滤条件在 list 与 count 两条查询中各写一遍：
 * Kysely 的 SelectQueryBuilder 泛型不方便把「select 列不同但 where 相同」
 * 抽象成类型安全 helper。重复的是同一组静态 SQL 片段；用户输入全部绑定参数。
 */

export async function listKnowledgeContentForReview(
  db: Kysely<Database>,
  graphKey: string,
  queryInput: ContentReviewListQuery,
): Promise<ContentReviewListResult> {
  const graph = await requireGraph(db, graphKey);
  const { status, page, pageSize, search, module } = queryInput;
  const offset = (page - 1) * pageSize;

  let base = db
    .selectFrom("knowledge_point as kp")
    .innerJoin("knowledge_content as kc", "kc.knowledge_id", "kp.id")
    .where("kp.end", "is", null);

  if (status !== "all") {
    base = base.where("kc.review_status", "=", status);
  }
  if (module) {
    base = base.where(sql<boolean>`COALESCE(NULLIF(kp.meta->>'moduleName', ''), kp.meta->>'module', '') = ${module}`);
  }
  if (search) {
    const pattern = `%${search}%`;
    base = base.where(
      sql<boolean>`(
        kp.key ILIKE ${pattern}
        OR kp.meta->>'name' ILIKE ${pattern}
        OR kp.meta->>'moduleName' ILIKE ${pattern}
        OR kp.meta->>'module' ILIKE ${pattern}
        OR kc.body_md ILIKE ${pattern}
      )`,
    );
  }

  const rows = await base
    .select(contentSelectColumns(graph.id))
    .orderBy(sql`COALESCE(NULLIF(kp.meta->>'moduleName', ''), kp.meta->>'module', '')`)
    .orderBy("kp.id")
    .limit(pageSize)
    .offset(offset)
    .execute();

  // count 查询必须与列表使用同一套过滤。Kysely 的 SelectQueryBuilder 泛型
  // 不方便把「select 列不同的两条查询」抽象成一个类型安全的 helper，
  // 因此这里重复同一组 where——每个条件仍然是参数绑定，无字符串拼接用户输入。
  let countBase = db
    .selectFrom("knowledge_point as kp")
    .innerJoin("knowledge_content as kc", "kc.knowledge_id", "kp.id")
    .where("kp.end", "is", null);
  if (status !== "all") {
    countBase = countBase.where("kc.review_status", "=", status);
  }
  if (module) {
    countBase = countBase.where(
      sql<boolean>`COALESCE(NULLIF(kp.meta->>'moduleName', ''), kp.meta->>'module', '') = ${module}`,
    );
  }
  if (search) {
    const pattern = `%${search}%`;
    countBase = countBase.where(
      sql<boolean>`(
        kp.key ILIKE ${pattern}
        OR kp.meta->>'name' ILIKE ${pattern}
        OR kp.meta->>'moduleName' ILIKE ${pattern}
        OR kp.meta->>'module' ILIKE ${pattern}
        OR kc.body_md ILIKE ${pattern}
      )`,
    );
  }
  const totalRow = await countBase.select(sql<number>`count(*)::int`.as("n")).executeTakeFirstOrThrow();

  const statusRows = await db
    .selectFrom("knowledge_point as kp")
    .innerJoin("knowledge_content as kc", "kc.knowledge_id", "kp.id")
    .select(["kc.review_status as status", sql<number>`count(*)::int`.as("n")])
    .where("kp.end", "is", null)
    .groupBy("kc.review_status")
    .execute();
  const pending = Number(statusRows.find((row) => row.status === "pending")?.n ?? 0);
  const approved = Number(statusRows.find((row) => row.status === "approved")?.n ?? 0);

  const moduleRows = await sql<{
    module: string;
    module_name: string;
    total: number;
    pending: number;
    approved: number;
  }>`
    SELECT min(COALESCE(kp.meta->>'module', '')) AS module,
           COALESCE(NULLIF(kp.meta->>'moduleName', ''), kp.meta->>'module', '') AS module_name,
           count(*)::int AS total,
           count(*) FILTER (WHERE kc.review_status = 'pending')::int AS pending,
           count(*) FILTER (WHERE kc.review_status = 'approved')::int AS approved
    FROM knowledge_point AS kp
    INNER JOIN knowledge_content AS kc ON kc.knowledge_id = kp.id
    WHERE kp."end" IS NULL
    GROUP BY 2
    ORDER BY 2
  `.execute(db);

  const modules: ContentReviewModuleStat[] = moduleRows.rows.map((row) => ({
    module: row.module,
    moduleName: row.module_name,
    total: Number(row.total),
    pending: Number(row.pending),
    approved: Number(row.approved),
  }));

  return {
    graph,
    items: rows.map((row) => toReviewItem(row as ContentRow)),
    page,
    pageSize,
    total: Number(totalRow.n),
    counts: { pending, approved, total: pending + approved },
    modules,
  };
}

async function loadContentRow(
  db: Kysely<Database>,
  graphId: number,
  knowledgeId: number,
): Promise<DetailRow> {
  const row = await db
    .selectFrom("knowledge_point as kp")
    .innerJoin("knowledge_content as kc", "kc.knowledge_id", "kp.id")
    .select([...contentSelectColumns(graphId), "kc.body_md as body_md"])
    .where("kp.id", "=", knowledgeId)
    .where("kp.end", "is", null)
    .executeTakeFirst();
  if (!row) throw new ContentReviewError("CONTENT_NOT_FOUND", "该知识点没有讲解正文（或知识点不存在）");
  return row as DetailRow;
}

export async function getKnowledgeContentForReview(
  db: Kysely<Database>,
  graphKey: string,
  knowledgeId: number,
): Promise<ContentReviewDetail> {
  const graph = await requireGraph(db, graphKey);
  const row = await loadContentRow(db, graph.id, knowledgeId);
  return { ...toReviewDetail(row), body_md: row.body_md };
}

/**
 * 审核写操作：
 *   approve 通过（幂等；重复通过仍是 approved）；
 *   return  退回待审核（数据库枚举只有 pending/approved，没有 rejected——
 *           「退回」语义回到待办队列，而不是新增终态）；
 *   edit    保存正文并直接置为 approved（用户裁决的更简单闭环）。
 * source 保持原始出处不变：AI 起草经教师修订后仍记录 ai provenance，
 * 学生端角标是否消失只由 review_status 决定。
 */
export async function patchKnowledgeContentForReview(
  db: Kysely<Database>,
  graphKey: string,
  knowledgeId: number,
  input: PatchKnowledgeContentInput,
): Promise<ContentReviewDetail> {
  const graph = await requireGraph(db, graphKey);
  // 先确认正文存在，让 404 与「更新行数为 0」分开；同一请求内单条 UPDATE
  // 是原子操作，审核界面低频写入不需要引入锁/版本列。
  await loadContentRow(db, graph.id, knowledgeId);

  const now = new Date();
  if (input.action === "approve") {
    await db
      .updateTable("knowledge_content")
      .set({ review_status: "approved", updated_at: now })
      .where("knowledge_id", "=", knowledgeId)
      .execute();
  } else if (input.action === "return") {
    await db
      .updateTable("knowledge_content")
      .set({ review_status: "pending", updated_at: now })
      .where("knowledge_id", "=", knowledgeId)
      .execute();
  } else {
    await db
      .updateTable("knowledge_content")
      .set({ body_md: input.body_md, review_status: "approved", updated_at: now })
      .where("knowledge_id", "=", knowledgeId)
      .execute();
  }

  const row = await loadContentRow(db, graph.id, knowledgeId);
  return { ...toReviewDetail(row), body_md: row.body_md };
}
