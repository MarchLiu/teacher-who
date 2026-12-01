/**
 * routes/students.ts —— 学生个人地图 API（里程碑 3 起；里程碑 6 加权限）。
 *
 * 两条路由构成「探索/点亮核心循环」的读写两侧：
 *   - GET  /api/students/:id/map    —— 个人地图切片（读模型：节点+边+每个节点的探索状态）
 *   - POST /api/students/:id/explore —— 探索一个知识点（写模型：状态机迁移，事务）
 *
 * ── 权限（里程碑 6）───────────────────────────────────────────
 *   里程碑 3 时代任何客户端都能以任何学生身份读写（原型期刻意简化）；
 *   现在所有 /api/students/:id/* 路由统一走 checkStudentAccess：
 *   admin 全通 / 学生本人 / 名下教师，其余 401/403/404。
 *   矩阵的唯一实现在 auth/access.ts，路由只做 HTTP 翻译。
 *
 * ── 图谱的选择（待确认）──────────────────────────────────────
 *   当前没有「课程地图/学生选课」概念，所有学生默认看数据库里
 *   第一份（meta.role=primary 优先，否则 id 最小的）图谱。
 */
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { sql } from "kysely";
import { z } from "zod";
import { exploreInputSchema } from "@teacher/shared";
import { ExploreError, exploreKnowledge, loadStudentMap } from "../exploration/service.js";
import { checkStudentAccess } from "../auth/access.js";

const studentParamsSchema = z.object({ id: z.coerce.number().int().positive() });
const knowledgeContentParamsSchema = studentParamsSchema.extend({
  knowledgeId: z.coerce.number().int().positive(),
});

/**
 * 解析学生默认图谱。
 * 优先取 meta->>'role' = 'primary' 的图谱（导入器灌入的正式知识地图，
 * 如 gaokao-math-v1）；没有 primary 时回退到 id 最小的一份（demo-graph
 * 时代的旧行为）。多份 primary 取 id 最小——导入器只建一份，手工建多份
 * 属于数据错误，但行为仍可预测。
 */
async function resolveDefaultGraphId(db: FastifyInstance["db"]): Promise<number | null> {
  // 注意 NULL 陷阱：meta->>'role' 为 NULL 时 (NULL) = 'primary' 结果是 NULL，
  // 而 PostgreSQL 的 DESC 默认 NULLS FIRST——必须用 COALESCE 把 NULL 收敛为 false，
  // 否则没有 role 的图谱（demo-graph）会排到 primary 前面。
  const graph = await db
    .selectFrom("graph")
    .select("id")
    .orderBy(sql`COALESCE((meta->>'role') = 'primary', false)`, "desc")
    .orderBy("id")
    .limit(1)
    .executeTakeFirst();
  return graph?.id ?? null;
}

export async function studentRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  // 学生个人地图：节点+边+每个节点的探索状态。
  // 未探索（unexplored）节点也在响应里——前端要用它们的轮廓画战争迷雾；
  // 「只暴露已探索+可探索」的裁剪是展示层的职责，不是数据层的。
  app.get(
    "/api/students/:id/map",
    { schema: { params: studentParamsSchema }, preHandler: [fastify.authenticate] },
    async (request, reply) => {
      const access = await checkStudentAccess(fastify.db, request.currentUser, request.params.id);
      if (!access.ok) {
        return reply.code(access.status).send({ error: { code: access.code, message: access.message } });
      }
      const graphId = await resolveDefaultGraphId(fastify.db);
      if (graphId === null) {
        return reply.code(404).send({ error: { code: "GRAPH_NOT_FOUND", message: "系统中还没有知识图谱" } });
      }
      return loadStudentMap(fastify.db, request.params.id, graphId);
    },
  );

  // 知识点讲解正文：长文本不随地图切片下发，按需单点懒加载。
  // 权限与地图一致（学生本人/名下教师/admin）；内容不存在与知识点不存在区分错误码，
  // 便于客户端判断「还没补写」与「地址错了」。
  app.get(
    "/api/students/:id/knowledge/:knowledgeId/content",
    { schema: { params: knowledgeContentParamsSchema }, preHandler: [fastify.authenticate] },
    async (request, reply) => {
      const access = await checkStudentAccess(fastify.db, request.currentUser, request.params.id);
      if (!access.ok) {
        return reply.code(access.status).send({ error: { code: access.code, message: access.message } });
      }

      const row = await fastify.db
        .selectFrom("knowledge_point as kp")
        .leftJoin("knowledge_content as kc", "kc.knowledge_id", "kp.id")
        .select([
          "kp.id",
          "kp.meta",
          "kc.body_md",
          "kc.source",
          "kc.review_status",
        ])
        .where("kp.id", "=", request.params.knowledgeId)
        .where("kp.end", "is", null)
        .executeTakeFirst();

      if (!row) {
        return reply.code(404).send({ error: { code: "NODE_NOT_FOUND", message: "知识点不存在" } });
      }
      if (!row.body_md || !row.source || !row.review_status) {
        return reply.code(404).send({ error: { code: "CONTENT_NOT_FOUND", message: "该知识点还没有讲解正文" } });
      }

      const description = typeof row.meta.description === "string" ? row.meta.description : "";
      return {
        body_md: row.body_md,
        source: row.source,
        review_status: row.review_status,
        description,
      };
    },
  );

  // 探索一个知识点。错误码语义：
  //   401 未登录 / 403 越权 / 404 资源不存在 / 409 状态冲突（已探索，幂等）/ 422 规则不满足。
  app.post(
    "/api/students/:id/explore",
    { schema: { params: studentParamsSchema, body: exploreInputSchema }, preHandler: [fastify.authenticate] },
    async (request, reply) => {
      const access = await checkStudentAccess(fastify.db, request.currentUser, request.params.id);
      if (!access.ok) {
        return reply.code(access.status).send({ error: { code: access.code, message: access.message } });
      }
      const graphId = await resolveDefaultGraphId(fastify.db);
      if (graphId === null) {
        return reply.code(404).send({ error: { code: "GRAPH_NOT_FOUND", message: "系统中还没有知识图谱" } });
      }
      try {
        const result = await exploreKnowledge(fastify.db, request.params.id, graphId, request.body.knowledgeId);
        return result;
      } catch (err) {
        if (err instanceof ExploreError) {
          const status = err.code === "STUDENT_NOT_FOUND" || err.code === "NODE_NOT_FOUND" ? 404
            : err.code === "ALREADY_EXPLORED" ? 409
            : 422;
          return reply.code(status).send({ error: { code: err.code, message: err.message } });
        }
        throw err;
      }
    },
  );
}
