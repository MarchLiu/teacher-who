/**
 * routes/deeplink.ts —— RESTful 深链资源端点（里程碑 9）。
 *
 * 两条只读资源路由：
 *   - GET /api/knowledge/:key  —— 知识点公开轮廓 + 访问学生的探索状态；
 *   - GET /api/questions/:id   —— 习题公开轮廓（剥离答案/解析）+ 直接关联知识点。
 *
 * 为什么需要它们：
 *   客户端深链 /knowledge/:key 与 /questions/:id 需要「按业务标识解析资源」
 *   的入口。个人地图全量切片（/api/students/:id/map）不含「按 key 寻址」语义，
 *   习题更是从未有过单题资源端点——深链第一季必须把这两个 REST 资源补上。
 *
 * 保密纪律（与出题列表同规则）：
 *   习题的答案与解析绝不出现在 GET 响应里——作答前答案不下发，
 *   判分结果（POST /answer）里才揭晓。content 走 publicQuestionContentSchema
 *   的剥离形状（服务端在 SQL 层剥离，不依赖前端自觉）。
 *
 * 权限：登录即可读（preHandler authenticate）。知识点/习题是全图共享的
 * 教学内容，不属于某个学生的私有数据；学生的「探索状态」只回填本人视角
 * （教师/管理员没有个人进度，state/buildLevel 为 null）。
 */
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { KnowledgeDetail, QuestionContent, QuestionDetail } from "@teacher/shared";

const knowledgeKeyParamsSchema = z.object({ key: z.string().min(1) });
const questionIdParamsSchema = z.object({ id: z.coerce.number().int().positive() });

export async function deeplinkRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  // 知识点公开轮廓。name 从 meta 提升（meta.name 缺失时回退 key，与前端展示同规则）。
  // 学生的探索状态只查询「访问者本人」的进度行——绝不因 :key 相同而串号。
  app.get(
    "/api/knowledge/:key",
    { schema: { params: knowledgeKeyParamsSchema }, preHandler: [fastify.authenticate] },
    async (request, reply) => {
      const point = await fastify.db
        .selectFrom("knowledge_point")
        .select(["id", "key", "meta"])
        .where("key", "=", request.params.key)
        .where("end", "is", null)
        .executeTakeFirst();
      if (!point) {
        return reply.code(404).send({ error: { code: "KNOWLEDGE_NOT_FOUND", message: "知识点不存在或已失效" } });
      }

      let state: KnowledgeDetail["state"] = null;
      let buildLevel: KnowledgeDetail["buildLevel"] = null;
      if (request.currentUser?.role === "student") {
        const exploration = await fastify.db
          .selectFrom("student_exploration")
          .select(["state", "build_level"])
          .where("student_id", "=", request.currentUser.id)
          .where("knowledge_id", "=", point.id)
          .executeTakeFirst();
        if (exploration) {
          state = exploration.state;
          buildLevel = Number(exploration.build_level);
        } else {
          state = "unexplored";
          buildLevel = 0;
        }
      }

      const metaName = (point.meta as { name?: unknown }).name;
      return {
        id: point.id,
        key: point.key,
        name: typeof metaName === "string" && metaName.length > 0 ? metaName : point.key,
        state,
        buildLevel,
      } satisfies KnowledgeDetail;
    },
  );

  // 习题公开轮廓 + 直接关联知识点（weight 降序，并列按 id 升序保稳定）。
  // 答案/解析在 SQL 层剥离：content 只取 type/stem/options/difficulty 四个公开字段。
  app.get(
    "/api/questions/:id",
    { schema: { params: questionIdParamsSchema }, preHandler: [fastify.authenticate] },
    async (request, reply) => {
      const question = await fastify.db
        .selectFrom("question")
        .select(["id", "key", "content"])
        .where("id", "=", request.params.id)
        .executeTakeFirst();
      if (!question) {
        return reply.code(404).send({ error: { code: "QUESTION_NOT_FOUND", message: "习题不存在" } });
      }

      const links = await fastify.db
        .selectFrom("question_knowledge as qk")
        .innerJoin("knowledge_point as kp", "kp.id", "qk.knowledge_id")
        .select(["qk.knowledge_id as knowledgeId", "kp.key as knowledgeKey", "qk.weight"])
        .where("qk.question_id", "=", question.id)
        .where("kp.end", "is", null)
        .execute();

      const full = question.content as unknown as QuestionContent;
      const { answer: _answer, analysis: _analysis, ...publicContent } = full;
      return {
        questionId: question.id,
        key: question.key,
        content: publicContent,
        knowledgeLinks: links
          .map((row) => ({
            knowledgeId: row.knowledgeId,
            knowledgeKey: row.knowledgeKey,
            weight: Number(row.weight),
          }))
          .sort((a, b) => b.weight - a.weight || a.knowledgeId - b.knowledgeId),
      } satisfies QuestionDetail;
    },
  );
}
