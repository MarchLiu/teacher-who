/**
 * @teacher/shared —— 前后端共享的 zod schema 与 TS 类型。
 *
 * 为什么用 zod 而不是手写 interface？
 *   - zod schema 既是「运行时校验器」又是「类型来源」：
 *     `z.infer<typeof Schema>` 推导出 TS 类型，一处定义、两端使用。
 *   - 外部输入（HTTP body / query）是不可信的，必须经过运行时校验；
 *     编译期类型在运行时荡然无存，接口边界上必须有一道真实的闸门。
 *
 * 这里只放跨端共享、稳定的「信息模型」schema；
 * 各端私有的内部类型请留在各自的包里。
 */
import { z } from "zod";

// ────────────────────────────────────────────────────────────────
// 基础知识图谱模型（对齐 db/migrations/0001_init.sql 的表结构）
// ────────────────────────────────────────────────────────────────

/**
 * 边权约定（spec 已确认）：
 *   - 取值范围 [0, 1]，默认 1；
 *   - w = 0 视为「不相干/无边」；
 *   - 必须是强类型列（不进 JSONB），所以 schema 里也单独建模。
 */
export const weightSchema = z.number().min(0).max(1);

/** 知识点节点。业务唯一 key 是给教师/内容作者看的稳定标识。 */
export const knowledgePointSchema = z.object({
  id: z.number().int().positive(),
  key: z.string().min(1),
  /** JSONB meta 只放展示/扩展属性（name、tags 等），权重与状态不进这里。 */
  meta: z.record(z.unknown()).default({}),
  start: z.string().datetime({ offset: true }).nullable(),
  end: z.string().datetime({ offset: true }).nullable(),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
});
export type KnowledgePoint = z.infer<typeof knowledgePointSchema>;

/** 知识点之间的有向关联边，身份是 (graphId, src, dst) 三元组。 */
export const knowledgeEdgeSchema = z.object({
  graphId: z.number().int().positive(),
  src: z.number().int().positive(),
  dst: z.number().int().positive(),
  weight: weightSchema,
  meta: z.record(z.unknown()).default({}),
  start: z.string().datetime({ offset: true }).nullable(),
  end: z.string().datetime({ offset: true }).nullable(),
});
export type KnowledgeEdge = z.infer<typeof knowledgeEdgeSchema>;

/** 习题。content 是 JSONB：题干/选项/答案结构尚未冻结，先保持开放。 */
export const questionSchema = z.object({
  id: z.number().int().positive(),
  key: z.string().min(1),
  content: z.record(z.unknown()).default({}),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
});
export type Question = z.infer<typeof questionSchema>;

/** 习题—知识点的直接关联，weight 表示「这道题有多直接考查这个知识点」。 */
export const questionKnowledgeSchema = z.object({
  questionId: z.number().int().positive(),
  knowledgeId: z.number().int().positive(),
  weight: weightSchema,
});
export type QuestionKnowledge = z.infer<typeof questionKnowledgeSchema>;

// ────────────────────────────────────────────────────────────────
// 相关度（spec「相关度定义（已确认）」）
//   边距离 d = 1/w；路径距离 D = Σ 1/wᵢ；相关度 R = 1/D_min
//   w = 0 视为无边；不连通 R = 0；自身 R = 1。
// ────────────────────────────────────────────────────────────────

/** 一条「习题 ↔ 知识点」的物化相关度结果（对应 question_knowledge_relevance 表）。 */
export const relevanceResultSchema = z.object({
  questionId: z.number().int().positive(),
  knowledgeId: z.number().int().positive(),
  relevance: z.number().min(0).max(1),
  computedAt: z.string().datetime({ offset: true }),
  graphVersion: z.number().int().positive(),
});
export type RelevanceResult = z.infer<typeof relevanceResultSchema>;

// ────────────────────────────────────────────────────────────────
// API 输入/输出 schema（fastify-type-provider-zod 直接使用）
// ────────────────────────────────────────────────────────────────

export const createKnowledgePointInputSchema = z.object({
  key: z.string().min(1),
  meta: z.record(z.unknown()).optional(),
});
export type CreateKnowledgePointInput = z.infer<typeof createKnowledgePointInputSchema>;

export const createKnowledgeEdgeInputSchema = z.object({
  src: z.number().int().positive(),
  dst: z.number().int().positive(),
  weight: weightSchema.optional(),
  meta: z.record(z.unknown()).optional(),
});
export type CreateKnowledgeEdgeInput = z.infer<typeof createKnowledgeEdgeInputSchema>;

export const graphKeyParamsSchema = z.object({
  graphKey: z.string().min(1),
});

/** 通用 API 响应包装：成功时 data 承载 payload，失败时 error 给出机器可读码与消息。 */
export const apiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

export const publishGraphResultSchema = z.object({
  graphKey: z.string(),
  version: z.number().int().positive(),
});
export type PublishGraphResult = z.infer<typeof publishGraphResultSchema>;

// ────────────────────────────────────────────────────────────────
// 学生探索（里程碑 3：探索/点亮核心循环）
//
// 状态机语义（对应 db/migrations/0002_students.sql 的注释）：
//   unexplored  战争迷雾——与已探索区域不相邻，地图上看不到名字
//   explorable  可探索——与任意已探索节点相邻，可执行「探索」动作
//   explored    已点亮——学生已占领这个知识点
//   developing  建设中（待确认：里程碑 4 习题答对后推进）
//   mastered    已掌握（待确认：终态规则未冻结）
// ────────────────────────────────────────────────────────────────

export const explorationStateSchema = z.enum([
  "unexplored",
  "explorable",
  "explored",
  "developing",
  "mastered",
]);
export type ExplorationState = z.infer<typeof explorationStateSchema>;

/** 学生（业务 key + JSONB meta，对齐 student 表）。 */
export const studentSchema = z.object({
  id: z.number().int().positive(),
  key: z.string().min(1),
  meta: z.record(z.unknown()).default({}),
});
export type Student = z.infer<typeof studentSchema>;

/**
 * 学生个人地图中的一个节点：知识点本身 + 该学生的探索状态。
 * buildLevel（建设度）数值规则待确认，当前只是持久化占位。
 */
export const studentMapNodeSchema = z.object({
  id: z.number().int().positive(),
  key: z.string().min(1),
  meta: z.record(z.unknown()).default({}),
  state: explorationStateSchema,
  exploredAt: z.string().datetime({ offset: true }).nullable(),
  buildLevel: z.number().int().min(0),
});
export type StudentMapNode = z.infer<typeof studentMapNodeSchema>;

/** GET /api/students/:id/map 的响应：个人视角的完整地图切片。 */
export const studentMapSchema = z.object({
  studentId: z.number().int().positive(),
  graphKey: z.string(),
  nodes: z.array(studentMapNodeSchema),
  edges: z.array(knowledgeEdgeSchema),
});
export type StudentMap = z.infer<typeof studentMapSchema>;

/** POST /api/students/:id/explore 的输入。 */
export const exploreInputSchema = z.object({
  knowledgeId: z.number().int().positive(),
});
export type ExploreInput = z.infer<typeof exploreInputSchema>;

/** POST /api/students/:id/explore 的响应：探索结果 + 新解锁的可探索节点。 */
export const exploreResultSchema = z.object({
  node: studentMapNodeSchema,
  /** 本次探索后新变为 explorable 的知识点 id（前端用它做「迷雾散开」动画）。 */
  newlyExplorableIds: z.array(z.number().int().positive()),
});
export type ExploreResult = z.infer<typeof exploreResultSchema>;

// 游戏层 ↔ UI 层事件契约（见 game-events.ts 顶部说明）。
export * from "./game-events.js";
