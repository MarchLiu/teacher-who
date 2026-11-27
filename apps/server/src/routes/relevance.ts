/**
 * routes/relevance.ts —— 相关度的重算与查询。
 *
 * 两条路由对应一个写模型、一个读模型：
 *   - POST /api/graphs/:graphKey/relevance/recompute —— 教师发布图后触发重算（写）
 *   - GET  /api/questions/:questionId/relevance      —— 学生端出题/错题本查询（读）
 *
 * 读路径绝不现场算图：只查物化表。这是「写少读多」系统的标准分工。
 */
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { graphKeyParamsSchema } from "@teacher/shared";
import { recomputeRelevance, listRelevanceForQuestion } from "../graph/recompute.js";

const questionParamsSchema = z.object({ questionId: z.coerce.number().int().positive() });

export async function relevanceRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  // 触发整图重算。同步执行——本里程碑图很小（数百节点毫秒内完成）；
  // 规模化后应改为任务队列异步执行，这里在注释中标注演进方向。
  app.post(
    "/api/graphs/:graphKey/relevance/recompute",
    { schema: { params: graphKeyParamsSchema } },
    async (request, reply) => {
      const graph = await fastify.db
        .selectFrom("graph")
        .select(["id", "version"])
        .where("key", "=", request.params.graphKey)
        .executeTakeFirst();
      if (!graph) {
        return reply.code(404).send({ error: { code: "GRAPH_NOT_FOUND", message: "图谱不存在" } });
      }
      const written = await recomputeRelevance(fastify.db, graph.id);
      return {
        graphKey: request.params.graphKey,
        graphVersion: Number(graph.version),
        rowsWritten: written,
      };
    },
  );

  // 查询习题的物化相关度（按相关度降序）。
  app.get(
    "/api/questions/:questionId/relevance",
    { schema: { params: questionParamsSchema } },
    async (request, reply) => {
      const question = await fastify.db
        .selectFrom("question")
        .select("id")
        .where("id", "=", request.params.questionId)
        .executeTakeFirst();
      if (!question) {
        return reply.code(404).send({ error: { code: "QUESTION_NOT_FOUND", message: "习题不存在" } });
      }
      const rows = await listRelevanceForQuestion(fastify.db, request.params.questionId);
      return { questionId: request.params.questionId, relevances: rows };
    },
  );
}
