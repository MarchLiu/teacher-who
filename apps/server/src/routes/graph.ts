/**
 * routes/graph.ts —— 知识图谱 CRUD 最小集。
 *
 * ── fastify-type-provider-zod 是怎么工作的？──────────────────
 *   普通 Fastify 用 JSON Schema 校验输入；这个桥接库让我们直接写 zod schema：
 *     1. 请求进来时按 schema 校验（不合规自动 400）；
 *     2. handler 里 request.body / request.params 的类型就是 z.infer 的结果，
 *        编译期与运行时一致，不存在「类型说谎」。
 *   这些 schema 定义在 @teacher/shared 里——未来前端校验表单时复用同一份。
 *
 * ── 为什么用事务的地方很少？──────────────────────────────────
 *   这里的写入都是单表单行，PG 单语句天然原子。
 *   真正需要事务的是「发布 + 失效重算」这类多步操作（见 recompute.ts）。
 */
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  createKnowledgeEdgeInputSchema,
  createKnowledgePointInputSchema,
  graphKeyParamsSchema,
  knowledgeEdgeSchema,
  knowledgePointSchema,
} from "@teacher/shared";

const idParamsSchema = z.object({ id: z.coerce.number().int().positive() });

/** 把数据库行（snake_case + Date + numeric 字符串）转成 API 形状（camelCase + ISO 字符串）。 */
function toKnowledgePointApi(row: {
  id: number;
  key: string;
  meta: Record<string, unknown>;
  start: Date | null;
  end: Date | null;
  created_at: Date;
  updated_at: Date;
}): z.infer<typeof knowledgePointSchema> {
  return {
    id: row.id,
    key: row.key,
    meta: row.meta,
    start: row.start?.toISOString() ?? null,
    end: row.end?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function graphRoutes(fastify: FastifyInstance): Promise<void> {
  // withTypeProvider 是「类型层面」的桥接：它不改变运行时行为，
  // 只告诉 TS「这个实例的路由 schema 用 zod 解读」，
  // 之后 handler 里的 request.body/params 才有推导类型。
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  // ── 知识点 ──────────────────────────────────────────────────

  // 创建知识点。业务 key 唯一，冲突时返回 409 而不是 500。
  app.post(
    "/api/knowledge-points",
    { schema: { body: createKnowledgePointInputSchema } },
    async (request, reply) => {
      const { key, meta } = request.body;
      try {
        const row = await fastify.db
          .insertInto("knowledge_point")
          .values({ key, meta: meta ?? {} })
          .returningAll()
          .executeTakeFirstOrThrow();
        return reply.code(201).send(toKnowledgePointApi(row));
      } catch (err) {
        // PG 唯一约束冲突错误码 23505。靠错误码而不是消息文本判断，稳定可靠。
        if (typeof err === "object" && err !== null && (err as { code?: string }).code === "23505") {
          return reply.code(409).send({ error: { code: "DUPLICATE_KEY", message: `key '${key}' 已存在` } });
        }
        throw err;
      }
    },
  );

  // 读取单个知识点。
  app.get(
    "/api/knowledge-points/:id",
    { schema: { params: idParamsSchema } },
    async (request, reply) => {
      const row = await fastify.db
        .selectFrom("knowledge_point")
        .selectAll()
        .where("id", "=", request.params.id)
        .executeTakeFirst();
      if (!row) {
        return reply.code(404).send({ error: { code: "NOT_FOUND", message: "知识点不存在" } });
      }
      return toKnowledgePointApi(row);
    },
  );

  // 列出知识点（简单全量，后续加分页/过滤）。
  app.get("/api/knowledge-points", async () => {
    const rows = await fastify.db.selectFrom("knowledge_point").selectAll().orderBy("id").execute();
    return rows.map(toKnowledgePointApi);
  });

  // ── 边 ─────────────────────────────────────────────────────

  // 在指定图谱中创建边。weight 缺省 1（spec 默认值）。
  app.post(
    "/api/graphs/:graphKey/edges",
    { schema: { params: graphKeyParamsSchema, body: createKnowledgeEdgeInputSchema } },
    async (request, reply) => {
      const graph = await fastify.db
        .selectFrom("graph")
        .select("id")
        .where("key", "=", request.params.graphKey)
        .executeTakeFirst();
      if (!graph) {
        return reply.code(404).send({ error: { code: "GRAPH_NOT_FOUND", message: "图谱不存在" } });
      }
      const { src, dst, weight, meta } = request.body;
      try {
        await fastify.db
          .insertInto("knowledge_edge")
          .values({
            graph_id: graph.id,
            src,
            dst,
            weight: String(weight ?? 1),
            meta: meta ?? {},
          })
          .execute();
        return reply.code(201).send({ ok: true });
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code === "23505") {
          return reply.code(409).send({ error: { code: "DUPLICATE_EDGE", message: "该边已存在" } });
        }
        if (code === "23503") {
          return reply.code(400).send({ error: { code: "INVALID_ENDPOINT", message: "src 或 dst 知识点不存在" } });
        }
        throw err;
      }
    },
  );

  // 读取图谱的全部未过期边（邻接表——正是 Dijkstra 的输入形状）。
  app.get(
    "/api/graphs/:graphKey/edges",
    { schema: { params: graphKeyParamsSchema } },
    async (request, reply) => {
      const graph = await fastify.db
        .selectFrom("graph")
        .select("id")
        .where("key", "=", request.params.graphKey)
        .executeTakeFirst();
      if (!graph) {
        return reply.code(404).send({ error: { code: "GRAPH_NOT_FOUND", message: "图谱不存在" } });
      }
      const rows = await fastify.db
        .selectFrom("knowledge_edge")
        .selectAll()
        .where("graph_id", "=", graph.id)
        .where("end", "is", null)
        .execute();
      return rows.map(
        (row): z.infer<typeof knowledgeEdgeSchema> => ({
          graphId: row.graph_id,
          src: row.src,
          dst: row.dst,
          weight: Number(row.weight),
          meta: row.meta,
          start: row.start?.toISOString() ?? null,
          end: row.end?.toISOString() ?? null,
        }),
      );
    },
  );

  // 创建图谱（如果不存在）。幂等：重复创建返回已存在的图谱。
  app.post(
    "/api/graphs",
    { schema: { body: z.object({ key: z.string().min(1), meta: z.record(z.unknown()).optional() }) } },
    async (request, reply) => {
      const { key, meta } = request.body;
      const existing = await fastify.db
        .selectFrom("graph")
        .selectAll()
        .where("key", "=", key)
        .executeTakeFirst();
      if (existing) {
        return { id: existing.id, key: existing.key, version: Number(existing.version) };
      }
      const row = await fastify.db
        .insertInto("graph")
        .values({ key, meta: meta ?? {} })
        .returningAll()
        .executeTakeFirstOrThrow();
      return reply.code(201).send({ id: row.id, key: row.key, version: Number(row.version) });
    },
  );

  // ── 发布 ───────────────────────────────────────────────────
  // 「发布」= version +1。物化相关度按 graph_version 失效，
  // 发布动作本身只动一行，重算由 /api/graphs/:graphKey/relevance/recompute 触发。
  app.post(
    "/api/graphs/:graphKey/publish",
    { schema: { params: graphKeyParamsSchema } },
    async (request, reply) => {
      // 原子自增：单条 UPDATE 自带原子性，无需事务。
      const row = await fastify.db
        .updateTable("graph")
        .set((eb) => ({ version: eb("version", "+", 1) }))
        .where("key", "=", request.params.graphKey)
        .returning(["version"])
        .executeTakeFirst();
      if (!row) {
        return reply.code(404).send({ error: { code: "GRAPH_NOT_FOUND", message: "图谱不存在" } });
      }
      return { graphKey: request.params.graphKey, version: Number(row.version) };
    },
  );
}
