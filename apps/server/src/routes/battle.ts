/**
 * routes/battle.ts —— 习题/战斗流程 API（里程碑 4）。
 *
 * 三条路由：
 *   - GET  /api/students/:id/knowledge/:knowledgeId/questions —— 出题（读模型）
 *   - POST /api/students/:id/answer                          —— 判分+记录+建设（写模型）
 *   - GET  /api/students/:id/wrong-questions                 —— 错题本（派生查询，里程碑 5 铺垫）
 *
 * 规则全部在 battle/service.ts，路由只做 HTTP 翻译与错误码映射：
 *   404 资源不存在；422 业务规则不满足；其余异常冒泡给 Fastify 默认 500。
 *
 * ── 权限（里程碑 6）───────────────────────────────────────────
 *   全部路由统一走 checkStudentAccess（唯一实现见 auth/access.ts）：
 *   admin 全通 / 学生本人 / 名下教师，其余 401/403/404。
 */
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { answerInputSchema, reviewInputSchema } from "@teacher/shared";
import {
  BattleError,
  listQuestionsForKnowledge,
  listWrongQuestions,
  reviewWrongQuestion,
  submitAnswer,
  summarizeWrongQuestions,
} from "../battle/service.js";
import { checkStudentAccess } from "../auth/access.js";

const studentParamsSchema = z.object({ id: z.coerce.number().int().positive() });
const knowledgeParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
  knowledgeId: z.coerce.number().int().positive(),
});
const wrongQuerySchema = z.object({
  knowledgeId: z.coerce.number().int().positive().optional(),
});

function battleErrorStatus(err: BattleError): number {
  switch (err.code) {
    case "STUDENT_NOT_FOUND":
    case "QUESTION_NOT_FOUND":
    case "KNOWLEDGE_NOT_FOUND":
      return 404;
    default:
      return 422;
  }
}

export async function battleRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  // 出题：按相关度降序返回该知识点关联的习题。
  // 学生视角不要求节点已点亮（是否限制「只能在已点亮节点开战」待确认——
  // 最小实现不限制，教师自测/调试场景也用得上）。
  app.get(
    "/api/students/:id/knowledge/:knowledgeId/questions",
    { schema: { params: knowledgeParamsSchema }, preHandler: [fastify.authenticate] },
    async (request, reply) => {
      const access = await checkStudentAccess(fastify.db, request.currentUser, request.params.id);
      if (!access.ok) {
        return reply.code(access.status).send({ error: { code: access.code, message: access.message } });
      }
      const point = await fastify.db
        .selectFrom("knowledge_point")
        .select("id")
        .where("id", "=", request.params.knowledgeId)
        .executeTakeFirst();
      if (!point) {
        return reply.code(404).send({ error: { code: "KNOWLEDGE_NOT_FOUND", message: "知识点不存在" } });
      }
      const questions = await listQuestionsForKnowledge(fastify.db, request.params.knowledgeId);
      return { knowledgeId: request.params.knowledgeId, questions };
    },
  );

  // 判分：记录作答事实，答对推进建设度。响应立即给出标准答案与解析
  // （练习场景的即时反馈是核心学习闭环，不做答案隐藏）。
  app.post(
    "/api/students/:id/answer",
    { schema: { params: studentParamsSchema, body: answerInputSchema }, preHandler: [fastify.authenticate] },
    async (request, reply) => {
      const access = await checkStudentAccess(fastify.db, request.currentUser, request.params.id);
      if (!access.ok) {
        return reply.code(access.status).send({ error: { code: access.code, message: access.message } });
      }
      try {
        return await submitAnswer(fastify.db, request.params.id, request.body);
      } catch (err) {
        if (err instanceof BattleError) {
          return reply.code(battleErrorStatus(err)).send({ error: { code: err.code, message: err.message } });
        }
        throw err;
      }
    },
  );

  // 错题本：全局视图（默认）或知识点局部视图（?knowledgeId=）。
  // unresolved=true 仍在错题本，false 为「已解决」——spec 要求分开列清，
  // 前端按该字段分组展示即可，后端一次下发。
  app.get(
    "/api/students/:id/wrong-questions",
    { schema: { params: studentParamsSchema, querystring: wrongQuerySchema }, preHandler: [fastify.authenticate] },
    async (request, reply) => {
      const access = await checkStudentAccess(fastify.db, request.currentUser, request.params.id);
      if (!access.ok) {
        return reply.code(access.status).send({ error: { code: access.code, message: access.message } });
      }
      const entries = await listWrongQuestions(fastify.db, request.params.id, request.query.knowledgeId);
      // 统计与列表同源派生（summarizeWrongQuestions 是纯折叠，见 service 注释）。
      // 注意：按知识点过滤时统计也只反映该过滤切片——前端全局徽标用无过滤的请求。
      return { studentId: request.params.id, entries, stats: summarizeWrongQuestions(entries) };
    },
  );

  // 错题重练：判分逻辑与 /answer 相同；计分规则 v1 起答对按同规则推进
  // build_level（资格阈值 × R_eff × 重复衰减——防刷由衰减规则本身承担，
  // 见 service.ts 函数头注释与 documents/scoring-rules-v1.md）。
  app.post(
    "/api/students/:id/wrong-questions/review",
    { schema: { params: studentParamsSchema, body: reviewInputSchema }, preHandler: [fastify.authenticate] },
    async (request, reply) => {
      const access = await checkStudentAccess(fastify.db, request.currentUser, request.params.id);
      if (!access.ok) {
        return reply.code(access.status).send({ error: { code: access.code, message: access.message } });
      }
      try {
        return await reviewWrongQuestion(fastify.db, request.params.id, request.body);
      } catch (err) {
        if (err instanceof BattleError) {
          return reply.code(battleErrorStatus(err)).send({ error: { code: err.code, message: err.message } });
        }
        throw err;
      }
    },
  );
}
