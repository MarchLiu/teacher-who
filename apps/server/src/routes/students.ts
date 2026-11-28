/**
 * routes/students.ts —— 学生个人地图 API（里程碑 3）。
 *
 * 两条路由构成「探索/点亮核心循环」的读写两侧：
 *   - GET  /api/students/:id/map    —— 个人地图切片（读模型：节点+边+每个节点的探索状态）
 *   - POST /api/students/:id/explore —— 探索一个知识点（写模型：状态机迁移，事务）
 *
 * ── 图谱的选择（待确认）──────────────────────────────────────
 *   当前没有「课程地图/学生选课」概念，所有学生默认看数据库里
 *   第一份（id 最小的）图谱。后续里程碑引入课程后，这里应改为
 *   按学生-课程关系或请求参数定位图谱。
 *
 * ── 用户系统占位 ─────────────────────────────────────────────
 *   :id 就是 student 表主键。当前没有鉴权，任何客户端都能以任何学生身份
 *   读写——原型阶段的刻意简化，接用户系统时必须在这里加身份校验。
 */
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { exploreInputSchema } from "@teacher/shared";
import { ExploreError, exploreKnowledge, loadStudentMap } from "../exploration/service.js";

const studentParamsSchema = z.object({ id: z.coerce.number().int().positive() });

/** 解析学生默认图谱：当前约定为 id 最小的一份（见文件头注释）。 */
async function resolveDefaultGraphId(db: FastifyInstance["db"]): Promise<number | null> {
  const graph = await db.selectFrom("graph").select("id").orderBy("id").limit(1).executeTakeFirst();
  return graph?.id ?? null;
}

export async function studentRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  // 学生个人地图：节点+边+每个节点的探索状态。
  // 未探索（unexplored）节点也在响应里——前端要用它们的轮廓画战争迷雾；
  // 「只暴露已探索+可探索」的裁剪是展示层的职责，不是数据层的。
  app.get(
    "/api/students/:id/map",
    { schema: { params: studentParamsSchema } },
    async (request, reply) => {
      const student = await fastify.db
        .selectFrom("student")
        .select("id")
        .where("id", "=", request.params.id)
        .executeTakeFirst();
      if (!student) {
        return reply.code(404).send({ error: { code: "STUDENT_NOT_FOUND", message: "学生不存在" } });
      }
      const graphId = await resolveDefaultGraphId(fastify.db);
      if (graphId === null) {
        return reply.code(404).send({ error: { code: "GRAPH_NOT_FOUND", message: "系统中还没有知识图谱" } });
      }
      return loadStudentMap(fastify.db, request.params.id, graphId);
    },
  );

  // 探索一个知识点。错误码语义：
  //   404 资源不存在（学生/知识点）——客户端应视为数据过期，重新拉地图；
  //   409 状态冲突（已探索）——幂等语义，客户端可直接当成功处理；
  //   422 规则不满足（不可探索）——学生作弊/数据漂移，提示并回滚乐观更新。
  app.post(
    "/api/students/:id/explore",
    { schema: { params: studentParamsSchema, body: exploreInputSchema } },
    async (request, reply) => {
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
