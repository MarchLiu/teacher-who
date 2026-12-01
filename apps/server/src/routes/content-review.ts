/**
 * routes/content-review.ts —— 教师端知识点讲解正文审核 API（里程碑 11）。
 *
 * 端点矩阵：
 *   GET   /api/graphs/:graphKey/content-review              审核列表（状态过滤/分页/模块/搜索）
 *   GET   /api/graphs/:graphKey/content-review/:knowledgeId 完整正文 + 图谱语境详情
 *   PATCH /api/graphs/:graphKey/content-review/:knowledgeId approve / return / edit
 *
 * 权限矩阵：
 *   teacher/admin 可读写（requireRole 在每条路由显式声明）；
 *   student        一律 403；
 *   未登录          一律 401。
 *
 * 为什么挂在 /api/graphs/:graphKey 下而不是 /api/teachers/:id 下？
 *   正文资产属于知识点/图谱内容体系，不属于某位教师的私有名单；
 *   现有教师鉴权语义是「teacher/admin 可管理内容」，与图谱编辑器一致。
 *   graphKey 支持 "primary" 别名（与学生默认地图同规则）。
 */
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  contentReviewListQuerySchema,
  graphKeyParamsSchema,
  patchKnowledgeContentInputSchema,
} from "@teacher/shared";
import {
  ContentReviewError,
  getKnowledgeContentForReview,
  listKnowledgeContentForReview,
  patchKnowledgeContentForReview,
} from "../content/review-service.js";

const contentParamsSchema = z.object({
  graphKey: z.string().min(1),
  knowledgeId: z.coerce.number().int().positive(),
});

function reviewErrorStatus(err: ContentReviewError): number {
  return err.code === "GRAPH_NOT_FOUND" || err.code === "CONTENT_NOT_FOUND" ? 404 : 422;
}

function sendReviewError(
  err: unknown,
  reply: { code: (n: number) => { send: (body: unknown) => unknown } },
): boolean {
  if (err instanceof ContentReviewError) {
    reply.code(reviewErrorStatus(err)).send({ error: { code: err.code, message: err.message } });
    return true;
  }
  return false;
}

export async function contentReviewRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  const reviewerOnly = [fastify.requireRole("teacher", "admin")];

  app.get(
    "/api/graphs/:graphKey/content-review",
    {
      schema: { params: graphKeyParamsSchema, querystring: contentReviewListQuerySchema },
      preHandler: reviewerOnly,
    },
    async (request, reply) => {
      try {
        return await listKnowledgeContentForReview(fastify.db, request.params.graphKey, request.query);
      } catch (err) {
        if (sendReviewError(err, reply)) return;
        throw err;
      }
    },
  );

  app.get(
    "/api/graphs/:graphKey/content-review/:knowledgeId",
    { schema: { params: contentParamsSchema }, preHandler: reviewerOnly },
    async (request, reply) => {
      try {
        return await getKnowledgeContentForReview(fastify.db, request.params.graphKey, request.params.knowledgeId);
      } catch (err) {
        if (sendReviewError(err, reply)) return;
        throw err;
      }
    },
  );

  app.patch(
    "/api/graphs/:graphKey/content-review/:knowledgeId",
    { schema: { params: contentParamsSchema, body: patchKnowledgeContentInputSchema }, preHandler: reviewerOnly },
    async (request, reply) => {
      try {
        return await patchKnowledgeContentForReview(
          fastify.db,
          request.params.graphKey,
          request.params.knowledgeId,
          request.body,
        );
      } catch (err) {
        if (sendReviewError(err, reply)) return;
        throw err;
      }
    },
  );
}
