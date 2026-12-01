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
 * buildLevel（建设度）自间接题计分规则 v1（0006 迁移）起为 decimal：
 *   增量 = 基础增量(1) × R_eff × 衰减系数 ∈ (0,1]，cap 5——见 documents/scoring-rules-v1.md。
 */
export const studentMapNodeSchema = z.object({
  id: z.number().int().positive(),
  key: z.string().min(1),
  meta: z.record(z.unknown()).default({}),
  state: explorationStateSchema,
  exploredAt: z.string().datetime({ offset: true }).nullable(),
  buildLevel: z.number().min(0).max(5),
  /**
   * 成就计数（里程碑 9）：与该知识点「直接相关」（question_knowledge 直连，
   * 不含间接相关度）的题目中——
   *   practiceTotal   学生练习过（至少作答一次，无论对错）的去重题数；
   *   practiceCorrect 其中「最近一次作答为对」的去重题数（用户裁决口径：
   *                   先对后错不计入，先错后对计入，DISTINCT ON 取每题最新一条）。
   * 展示格式「做对/练习」（如 7/12）。分子分母同口径去重（按题目计）。
   */
  practiceCorrect: z.number().int().min(0),
  practiceTotal: z.number().int().min(0),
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

// ────────────────────────────────────────────────────────────────
// 知识点讲解正文（0007 knowledge_content）
//
// 与 meta.description 的分工：
//   description 是地图/面板上一句话摘要，随地图切片下发；
//   body_md 是完整讲解，内容长、按需懒加载，因此走独立端点。
// 响应字段保留数据库/接口契约的 snake_case（body_md、review_status），
// 这是内容资源对外契约定稿时的显式选择，避免客户端再做一次命名翻译。
// ────────────────────────────────────────────────────────────────

export const knowledgeContentSourceSchema = z.enum(["teacher", "ai"]);
export type KnowledgeContentSource = z.infer<typeof knowledgeContentSourceSchema>;

export const knowledgeContentReviewStatusSchema = z.enum(["pending", "approved"]);
export type KnowledgeContentReviewStatus = z.infer<typeof knowledgeContentReviewStatusSchema>;

/** GET /api/students/:id/knowledge/:knowledgeId/content 的响应。 */
export const knowledgeContentResultSchema = z.object({
  body_md: z.string().min(1),
  source: knowledgeContentSourceSchema,
  review_status: knowledgeContentReviewStatusSchema,
  description: z.string(),
});
export type KnowledgeContentResult = z.infer<typeof knowledgeContentResultSchema>;

// ────────────────────────────────────────────────────────────────
// 习题/战斗流程（里程碑 4）
//
// 题目 content 的结构在本里程碑冻结：
//   type: "choice" 单选——answer 为选项字母（如 "A"），options 必须有该键；
//   type: "fill"   填空——answer 为参考答案文本，判分走归一化精确匹配
//                  （数学等价判分待确认，见 server battle/service.ts）。
// ────────────────────────────────────────────────────────────────

export const questionDifficultySchema = z.number().int().min(1).max(5);

export const questionContentSchema = z.object({
  type: z.enum(["choice", "fill"]),
  stem: z.string().min(1),
  options: z.record(z.string()).optional(),
  answer: z.string().min(1),
  analysis: z.string().min(1),
  difficulty: questionDifficultySchema.optional(),
});
export type QuestionContent = z.infer<typeof questionContentSchema>;

/**
 * 出题列表中的题目内容：剥离答案与解析——
 * 练习列表在作答前下发，答案只能随判分结果揭晓（POST /answer 响应）。
 * 判分在服务端做，前端自始至终不需要预知的答案。
 */
export const publicQuestionContentSchema = questionContentSchema.omit({ answer: true, analysis: true });
export type PublicQuestionContent = z.infer<typeof publicQuestionContentSchema>;

/** GET /api/students/:id/knowledge/:knowledgeId/questions 的单题视图。 */
export const battleQuestionSchema = z.object({
  questionId: z.number().int().positive(),
  key: z.string(),
  content: publicQuestionContentSchema,
  /** 与本知识点的相关度（物化表优先，直接关联兜底），降序排序依据。 */
  relevance: z.number().min(0).max(1),
  /** 排序来源：materialized=物化相关度表；direct=直接关联权重兜底。 */
  relevanceSource: z.enum(["materialized", "direct"]),
});
export type BattleQuestion = z.infer<typeof battleQuestionSchema>;

export const knowledgeQuestionsResultSchema = z.object({
  knowledgeId: z.number().int().positive(),
  questions: z.array(battleQuestionSchema),
});
export type KnowledgeQuestionsResult = z.infer<typeof knowledgeQuestionsResultSchema>;

/**
 * 战斗错误形态分类（B 方案：前端容错降级）。
 *
 * 战斗状态机横跨两端（后端错误码 → 前端降级策略），分类语义必须在共享层冻结：
 *   fatal       不可恢复——战斗资源本身缺失（拉题失败、无题可战），只能结束战斗；
 *   recoverable 可恢复——提交途中的网络错误/5xx/超时，题目与进度仍在，
 *               学生可以「重试 / 跳过本题 / 结束战斗」。
 * 业务拒绝（404/422）不进入 error 态：前端直接将本题标记 skipped 并自动推进，
 * 不中断战斗流程（见 documents/battle-knowledge-mismatch-analysis.md §B）。
 */
export const battleErrorKindSchema = z.enum(["fatal", "recoverable"]);
export type BattleErrorKind = z.infer<typeof battleErrorKindSchema>;

/** POST /api/students/:id/answer 的输入。knowledgeId 缺省时后端取权重最高的直接关联知识点。 */
export const answerInputSchema = z.object({
  questionId: z.number().int().positive(),
  answer: z.string().max(200),
  knowledgeId: z.number().int().positive().optional(),
});
export type AnswerInput = z.infer<typeof answerInputSchema>;

export const answerResultSchema = z.object({
  correct: z.boolean(),
  /** 标准答案与解析：判分后立即下发（练习场景即时反馈，不做「答案隐藏」）。 */
  correctAnswer: z.string(),
  analysis: z.string(),
  /** 作答记账的知识点及其建设度变化。 */
  knowledgeId: z.number().int().positive(),
  buildLevel: z.number().min(0).max(5),
  buildLevelCap: z.number().int().positive(),
  /**
   * 本次作答实际推进的建设度增量（0 = 未推进）：
   *   答错、低相关（间接题 0<R<0.3）或衰减耗尽（第 4 次起答对）时为 0。
   *   前端用它区分「答对但不得分」与「答对得分」，而不是只能看到总分变化。
   */
  buildLevelGain: z.number().min(0),
  /** 计分依据的有效相关度（R_eff）与重复作答衰减系数，未计分（答错/低相关）时为 null。 */
  scoring: z
    .object({
      relevanceEffective: z.number().min(0).max(1),
      decayFactor: z.number().min(0).max(1),
      correctCount: z.number().int().min(0),
    })
    .nullable(),
  state: explorationStateSchema,
  /** correct=false 时提示已进错题本（未解决）。 */
  recordedToWrongBook: z.boolean(),
});
export type AnswerResult = z.infer<typeof answerResultSchema>;

/** 错题本条目（由 student_answer 派生，非物化表——见 0003 迁移注释）。 */
export const wrongQuestionEntrySchema = z.object({
  questionId: z.number().int().positive(),
  key: z.string(),
  content: questionContentSchema,
  knowledgeId: z.number().int().positive(),
  knowledgeKey: z.string(),
  knowledgeName: z.string(),
  /** 最近一次作答时间与答案。 */
  lastAnsweredAt: z.string().datetime({ offset: true }),
  lastAnswer: z.string(),
  /** 累计答错次数。 */
  wrongCount: z.number().int().positive(),
  /** 最近一次是否为答错（false = 已解决：曾经错过但后来答对了）。 */
  unresolved: z.boolean(),
});
export type WrongQuestionEntry = z.infer<typeof wrongQuestionEntrySchema>;

/** 错题本统计：总数/未解决数 + 按知识点分布（用于前端分组展示与徽标）。 */
export const wrongQuestionKnowledgeStatSchema = z.object({
  knowledgeId: z.number().int().positive(),
  knowledgeKey: z.string(),
  knowledgeName: z.string(),
  /** 未解决数（最近一次作答仍为错）。 */
  unresolved: z.number().int().min(0),
  /** 已解决数（曾答错但最近一次已答对）。 */
  resolved: z.number().int().min(0),
});
export type WrongQuestionKnowledgeStat = z.infer<typeof wrongQuestionKnowledgeStatSchema>;

export const wrongQuestionStatsSchema = z.object({
  /** 错题本条目总数（含已解决）。 */
  total: z.number().int().min(0),
  /** 未解决总数。 */
  unresolved: z.number().int().min(0),
  /** 已解决总数。 */
  resolved: z.number().int().min(0),
  /** 按知识点分布（按未解决数降序、知识点 id 升序）。 */
  byKnowledge: z.array(wrongQuestionKnowledgeStatSchema),
});
export type WrongQuestionStats = z.infer<typeof wrongQuestionStatsSchema>;

export const wrongQuestionsResultSchema = z.object({
  studentId: z.number().int().positive(),
  entries: z.array(wrongQuestionEntrySchema),
  /** 统计跟随列表一次下发——分组/徽标不需要第二轮请求。 */
  stats: wrongQuestionStatsSchema,
});
export type WrongQuestionsResult = z.infer<typeof wrongQuestionsResultSchema>;

/**
 * POST /api/students/:id/wrong-questions/review 的输入。
 * 错题重练：判分逻辑与 POST /answer 相同；knowledgeId 必须提供——
 * 重练是针对「某知识点语境下的某道错题」的精准挑战，没有语境就无法销账。
 */
export const reviewInputSchema = z.object({
  questionId: z.number().int().positive(),
  knowledgeId: z.number().int().positive(),
  answer: z.string().max(200),
});
export type ReviewInput = z.infer<typeof reviewInputSchema>;

export const reviewResultSchema = z.object({
  correct: z.boolean(),
  correctAnswer: z.string(),
  analysis: z.string(),
  knowledgeId: z.number().int().positive(),
  /** 答对即销账（resolved=true）；答错仍在错题本。 */
  resolved: z.boolean(),
  /**
   * 本次重练是否推进了建设度：间接题计分规则 v1 起重练与战斗同规则
   * （受 R 缩放与重复作答衰减约束），true = 本次有非零增量。
   */
  buildLevelAdvanced: z.boolean(),
  /** 推进后的最新建设度与本次增量（与 answerResult 同语义，供前端统一渲染）。 */
  buildLevel: z.number().min(0).max(5),
  buildLevelGain: z.number().min(0),
  scoring: z
    .object({
      relevanceEffective: z.number().min(0).max(1),
      decayFactor: z.number().min(0).max(1),
      correctCount: z.number().int().min(0),
    })
    .nullable(),
});
export type ReviewResult = z.infer<typeof reviewResultSchema>;

// ────────────────────────────────────────────────────────────────
// 用户身份系统（里程碑 6：学生/教师/管理员）
//
// 角色语义（spec + 用户决策）：
//   student 学生——拥有自己的知识地图/错题本，只能访问自己的数据；
//   teacher 教师——管理名下学生（teacher_student 关系表），可查看名下学生进度；
//   admin   管理员——全通，但不能公开注册（仅种子脚本创建初始账号）。
// ────────────────────────────────────────────────────────────────

export const userRoleSchema = z.enum(["student", "teacher", "admin"]);
export type UserRole = z.infer<typeof userRoleSchema>;

/** 公开的用户信息视图——绝不包含 password_hash（它永远不离开服务端）。 */
export const publicUserSchema = z.object({
  id: z.number().int().positive(),
  username: z.string().min(1),
  role: userRoleSchema,
  displayName: z.string(),
  createdAt: z.string().datetime({ offset: true }),
});
export type PublicUser = z.infer<typeof publicUserSchema>;

/**
 * POST /api/auth/register 的输入。
 * role 只允许 student/teacher——admin 不能公开注册（仅种子脚本创建）。
 * 密码规则是开发环境弱化的最小约束（生产前必须加强，见 server auth/routes.ts 注释）。
 */
export const registerInputSchema = z.object({
  username: z
    .string()
    .min(3, "用户名至少 3 个字符")
    .max(32, "用户名最多 32 个字符")
    .regex(/^[a-zA-Z0-9_-]+$/, "用户名只能包含字母、数字、下划线、连字符"),
  password: z.string().min(4, "密码至少 4 个字符（开发环境弱化规则）").max(128),
  role: z.enum(["student", "teacher"]),
  displayName: z.string().min(1, "请填写显示名").max(64),
});
export type RegisterInput = z.infer<typeof registerInputSchema>;

/** POST /api/auth/login 的输入。 */
export const loginInputSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});
export type LoginInput = z.infer<typeof loginInputSchema>;

/** 登录/注册/GET /me 的响应：当前用户的公开视图。 */
export const authResultSchema = z.object({
  user: publicUserSchema,
});
export type AuthResult = z.infer<typeof authResultSchema>;

/** POST /api/teachers/:id/students 的输入：按用户名添加名下学生。 */
export const addStudentInputSchema = z.object({
  studentUsername: z.string().min(1),
});
export type AddStudentInput = z.infer<typeof addStudentInputSchema>;

/** 教师名下学生的进度概览条目（教师管理后台的数据基础）。 */
export const teacherStudentOverviewSchema = z.object({
  studentId: z.number().int().positive(),
  username: z.string(),
  displayName: z.string(),
  /** 已点亮（explored+developing+mastered）的知识点数。 */
  litCount: z.number().int().min(0),
  /** 当前图谱中的知识点总数（分母——点亮率的分母不能靠前端猜）。 */
  totalNodes: z.number().int().min(0),
  /** 状态分布：explored/developing/mastered 分开列，教师能看出「点亮」与「深耕」的差异。 */
  exploredCount: z.number().int().min(0),
  developingCount: z.number().int().min(0),
  masteredCount: z.number().int().min(0),
  /** 累计建设度（所有节点 build_level 之和）。 */
  totalBuildLevel: z.number().min(0),
  /** 建设度分布：键是 buildLevel（0..5），值是节点数。 */
  buildLevelDistribution: z.record(z.number().int().min(0)),
  /** 未解决错题数。 */
  unresolvedWrongCount: z.number().int().min(0),
  /** 最近一次作答时间；从未作答为 null。 */
  lastActiveAt: z.string().datetime({ offset: true }).nullable(),
});
export type TeacherStudentOverview = z.infer<typeof teacherStudentOverviewSchema>;

export const teacherStudentsResultSchema = z.object({
  teacherId: z.number().int().positive(),
  students: z.array(teacherStudentOverviewSchema),
});
export type TeacherStudentsResult = z.infer<typeof teacherStudentsResultSchema>;

/** GET /api/admin/users 的响应（占位管理页，只读）。 */
export const adminUsersResultSchema = z.object({
  users: z.array(publicUserSchema),
});
export type AdminUsersResult = z.infer<typeof adminUsersResultSchema>;

// ────────────────────────────────────────────────────────────────
// 教师工作台：知识点讲解正文审核（里程碑 11）
//
// 内容审核是「图谱级管理视图」而不是某位教师的私有数据：
// 正文资产挂在知识点上（knowledge_content.knowledge_id 兼主键），
// 任何 teacher/admin 都可以审核；graphKey 只用于确定「关联边数」等
// 图谱语境统计，与支持 "primary" 别名的图谱编辑器保持一致。
// ────────────────────────────────────────────────────────────────

export const contentReviewStatusFilterSchema = z.enum(["pending", "approved", "all"]);
export type ContentReviewStatusFilter = z.infer<typeof contentReviewStatusFilterSchema>;

/** GET /api/graphs/:graphKey/content-review 的 query。 */
export const contentReviewListQuerySchema = z.object({
  status: contentReviewStatusFilterSchema.default("pending"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  /** 搜索知识点 key/中文名/模块名/正文片段。 */
  search: z.string().trim().max(120).optional(),
  /** 按模块过滤；传模块中文名（moduleName，缺失时回退 module）。 */
  module: z.string().trim().max(120).optional(),
});
export type ContentReviewListQuery = z.infer<typeof contentReviewListQuerySchema>;

/** 审核列表行：正文只给摘要与长度，完整 Markdown 走详情端点。 */
export const contentReviewItemSchema = z.object({
  knowledgeId: z.number().int().positive(),
  key: z.string(),
  name: z.string(),
  module: z.string(),
  moduleName: z.string(),
  description: z.string(),
  source: knowledgeContentSourceSchema,
  review_status: knowledgeContentReviewStatusSchema,
  bodyLength: z.number().int().min(0),
  excerpt: z.string(),
  /** 当前图谱语境下未过期关联边数（无向计数：src 或 dst 命中都算）。 */
  edgeCount: z.number().int().min(0),
  updatedAt: z.string().datetime({ offset: true }),
});
export type ContentReviewItem = z.infer<typeof contentReviewItemSchema>;

export const contentReviewModuleStatSchema = z.object({
  module: z.string(),
  moduleName: z.string(),
  total: z.number().int().min(0),
  pending: z.number().int().min(0),
  approved: z.number().int().min(0),
});
export type ContentReviewModuleStat = z.infer<typeof contentReviewModuleStatSchema>;

export const contentReviewListResultSchema = z.object({
  graph: z.object({ id: z.number().int().positive(), key: z.string(), version: z.number().int().positive() }),
  items: z.array(contentReviewItemSchema),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
  total: z.number().int().min(0),
  /** 状态计数（不按当前搜索/模块过滤），供筛选标签展示。 */
  counts: z.object({
    pending: z.number().int().min(0),
    approved: z.number().int().min(0),
    total: z.number().int().min(0),
  }),
  /** 模块分布（不按当前搜索/模块过滤），供模块筛选与分组导航。 */
  modules: z.array(contentReviewModuleStatSchema),
});
export type ContentReviewListResult = z.infer<typeof contentReviewListResultSchema>;

/** 审核详情：完整正文 + 知识点图谱语境 + 学生端可见性说明。 */
export const contentReviewDetailSchema = contentReviewItemSchema.extend({
  body_md: z.string(),
  createdAt: z.string().datetime({ offset: true }),
  /** 学生端联动规则的显式说明：避免教师误以为「待审核=学生不可见」。 */
  studentVisibilityNote: z.string(),
});
export type ContentReviewDetail = z.infer<typeof contentReviewDetailSchema>;

/**
 * PATCH /api/graphs/:graphKey/content-review/:knowledgeId 的输入。
 *   approve 通过审核（pending → approved；重复操作幂等）；
 *   return  退回待审核（approved → pending；枚举没有 rejected，退回即回到待办队列）；
 *   edit    保存教师修订后的正文，保存即视为 approved（简化闭环：无需编辑后再点一次通过）。
 */
export const patchKnowledgeContentInputSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve") }),
  z.object({ action: z.literal("return") }),
  z.object({ action: z.literal("edit"), body_md: z.string().min(1, "正文不能为空").max(50_000, "正文过长") }),
]);
export type PatchKnowledgeContentInput = z.infer<typeof patchKnowledgeContentInputSchema>;

// ────────────────────────────────────────────────────────────────
// 教师工作台：学生详情（里程碑 7）
// ────────────────────────────────────────────────────────────────

/** 教师视角的一条作答记录（详情页时间线）。 */
export const teacherStudentAnswerSchema = z.object({
  answerId: z.number().int().positive(),
  questionId: z.number().int().positive(),
  questionKey: z.string(),
  stem: z.string(),
  knowledgeId: z.number().int().positive(),
  knowledgeKey: z.string(),
  knowledgeName: z.string(),
  correct: z.boolean(),
  answer: z.string(),
  answeredAt: z.string().datetime({ offset: true }),
});
export type TeacherStudentAnswer = z.infer<typeof teacherStudentAnswerSchema>;

/** GET /api/teachers/:id/students/:studentId 的响应。 */
export const teacherStudentDetailSchema = z.object({
  overview: teacherStudentOverviewSchema,
  /** 错题分布（与错题本同源的派生统计）。 */
  wrongStats: wrongQuestionStatsSchema,
  /** 最近作答记录（默认 20 条，倒序）。 */
  recentAnswers: z.array(teacherStudentAnswerSchema),
});
export type TeacherStudentDetail = z.infer<typeof teacherStudentDetailSchema>;

// ────────────────────────────────────────────────────────────────
// 图谱编辑器（里程碑 7）
//
// 元数据约定（与导入器灌库的形状保持一致）：
//   knowledge_point.meta.name/module/moduleName/description/frequency.count/position
//   knowledge_edge.meta.relation/rationale
// 权重仍然是强类型列；类型/依据是展示与创作语义，沿用现有 meta 通道。
// ────────────────────────────────────────────────────────────────

export const edgeRelationSchema = z.enum(["prerequisite", "related"]);
export type EdgeRelation = z.infer<typeof edgeRelationSchema>;

/** 编辑器中的节点视图：常用 meta 字段提升为一等字段，原始 meta 仍保留。 */
export const editorNodeSchema = z.object({
  id: z.number().int().positive(),
  key: z.string(),
  name: z.string(),
  module: z.string(),
  moduleName: z.string(),
  description: z.string(),
  frequencyCount: z.number().int().min(0).nullable(),
  meta: z.record(z.unknown()),
  /** 未过期边引用数（删除节点的级联影响提示）。 */
  edgeCount: z.number().int().min(0),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
});
export type EditorNode = z.infer<typeof editorNodeSchema>;

/** 编辑器中的边视图：端点 id + 便于表格展示的名称快照。 */
export const editorEdgeSchema = z.object({
  src: z.number().int().positive(),
  dst: z.number().int().positive(),
  srcKey: z.string(),
  dstKey: z.string(),
  srcName: z.string(),
  dstName: z.string(),
  weight: weightSchema,
  relation: edgeRelationSchema,
  rationale: z.string(),
});
export type EditorEdge = z.infer<typeof editorEdgeSchema>;

/** 孤岛检测中的一个连通分量（无向、w>0 才连通；单点也是分量）。 */
export const graphComponentSchema = z.object({
  /** 1-based 展示序号（按大小降序）。 */
  index: z.number().int().positive(),
  size: z.number().int().positive(),
  nodes: z.array(
    z.object({
      id: z.number().int().positive(),
      key: z.string(),
      name: z.string(),
      moduleName: z.string(),
    }),
  ),
});
export type GraphComponent = z.infer<typeof graphComponentSchema>;

/** GET /api/graphs/:graphKey/editor 的响应。 */
export const graphEditorStateSchema = z.object({
  graph: z.object({ id: z.number().int().positive(), key: z.string(), version: z.number().int().positive() }),
  nodes: z.array(editorNodeSchema),
  edges: z.array(editorEdgeSchema),
  components: z.array(graphComponentSchema),
});
export type GraphEditorState = z.infer<typeof graphEditorStateSchema>;

/** 新建/编辑知识点的输入（编辑时全部可选——PATCH 语义）。 */
export const upsertKnowledgeNodeInputSchema = z.object({
  key: z.string().min(1, "知识点 key 不能为空").max(120),
  name: z.string().min(1, "中文名不能为空").max(120),
  module: z.string().max(120).default(""),
  moduleName: z.string().max(120).default(""),
  description: z.string().max(2000).default(""),
  frequencyCount: z.number().int().min(0).nullable().optional(),
});
export type UpsertKnowledgeNodeInput = z.infer<typeof upsertKnowledgeNodeInputSchema>;

export const updateKnowledgeNodeInputSchema = upsertKnowledgeNodeInputSchema.partial();
export type UpdateKnowledgeNodeInput = z.infer<typeof updateKnowledgeNodeInputSchema>;

/** 创建边：身份是 (src,dst)，权重/类型/依据都可编辑。 */
export const upsertKnowledgeEdgeInputSchema = z.object({
  src: z.number().int().positive(),
  dst: z.number().int().positive(),
  weight: weightSchema,
  relation: edgeRelationSchema,
  rationale: z.string().max(2000).default(""),
});
export type UpsertKnowledgeEdgeInput = z.infer<typeof upsertKnowledgeEdgeInputSchema>;

export const updateKnowledgeEdgeInputSchema = z.object({
  weight: weightSchema,
  relation: edgeRelationSchema,
  rationale: z.string().max(2000).default(""),
});
export type UpdateKnowledgeEdgeInput = z.infer<typeof updateKnowledgeEdgeInputSchema>;

/** 编辑写操作的统一响应：最新版本号 + 重算行数（便于 UI 反馈与测试断言）。 */
export const graphEditResultSchema = z.object({
  ok: z.literal(true),
  graphKey: z.string(),
  version: z.number().int().positive(),
  recomputedRows: z.number().int().min(0),
});
export type GraphEditResult = z.infer<typeof graphEditResultSchema>;

// ────────────────────────────────────────────────────────────────
// 管理员后台（里程碑 7）
// ────────────────────────────────────────────────────────────────

/** 管理员用户列表条目：在公开视图基础上增加停用时间。 */
export const adminUserSchema = publicUserSchema.extend({
  disabledAt: z.string().datetime({ offset: true }).nullable(),
});
export type AdminUser = z.infer<typeof adminUserSchema>;

export const adminUsersResultSchemaV2 = z.object({
  users: z.array(adminUserSchema),
});
export type AdminUsersResultV2 = z.infer<typeof adminUsersResultSchemaV2>;

/** PATCH /api/admin/users/:id 的输入：至少给一个字段（空 PATCH 无意义）。 */
export const adminUpdateUserInputSchema = z
  .object({
    role: userRoleSchema.optional(),
    disabled: z.boolean().optional(),
  })
  .refine((input) => input.role !== undefined || input.disabled !== undefined, {
    message: "至少提供 role 或 disabled 之一",
  });
export type AdminUpdateUserInput = z.infer<typeof adminUpdateUserInputSchema>;

export const adminResetPasswordInputSchema = z.object({
  password: z.string().min(4, "密码至少 4 个字符（开发环境弱化规则）").max(128),
});
export type AdminResetPasswordInput = z.infer<typeof adminResetPasswordInputSchema>;

/** 管理仪表盘统计。 */
export const adminStatsSchema = z.object({
  userTotal: z.number().int().min(0),
  studentCount: z.number().int().min(0),
  teacherCount: z.number().int().min(0),
  adminCount: z.number().int().min(0),
  disabledCount: z.number().int().min(0),
  questionCount: z.number().int().min(0),
  answerCount: z.number().int().min(0),
  knowledgePointCount: z.number().int().min(0),
  edgeCount: z.number().int().min(0),
});
export type AdminStats = z.infer<typeof adminStatsSchema>;

// ────────────────────────────────────────────────────────────────
// RESTful 深链资源端点（里程碑 9：/knowledge/:key 与 /questions/:id）
//
// 深链两季语义：
//   - 后端资源端点只暴露「公开轮廓」——习题答案/解析绝不出现在 GET 响应里
//     （与出题列表同一纪律：答案只能随判分结果揭晓）；
//   - 客户端路由按业务 key/ id 寻址，浏览器地址栏可直接分享/收藏。
// ────────────────────────────────────────────────────────────────

/** GET /api/knowledge/:key 的响应：知识点公开轮廓 + 访问者（学生）的探索状态。 */
export const knowledgeDetailSchema = z.object({
  id: z.number().int().positive(),
  key: z.string(),
  name: z.string(),
  /** 访问学生的探索状态；教师/管理员视角恒为 null（他们不持有个人地图进度）。 */
  state: explorationStateSchema.nullable(),
  buildLevel: z.number().min(0).max(5).nullable(),
});
export type KnowledgeDetail = z.infer<typeof knowledgeDetailSchema>;

/** GET /api/questions/:id 的响应：习题公开轮廓（无答案）+ 直接关联知识点列表。 */
export const questionDetailSchema = z.object({
  questionId: z.number().int().positive(),
  key: z.string(),
  content: publicQuestionContentSchema,
  /** 直接关联的知识点（question_knowledge，weight 降序）——深链进入战斗时按此选语境。 */
  knowledgeLinks: z.array(
    z.object({
      knowledgeId: z.number().int().positive(),
      knowledgeKey: z.string(),
      weight: weightSchema,
    }),
  ),
});
export type QuestionDetail = z.infer<typeof questionDetailSchema>;

// 游戏层 ↔ UI 层事件契约（见 game-events.ts 顶部说明）。
export * from "./game-events.js";

