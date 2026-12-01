/**
 * db/types.ts —— Kysely 的数据库类型地图。
 *
 * 为什么手写这张表而不是从数据库反向生成？
 *   - Kysely 不是 ORM：它没有实体类、没有迁移同步魔法，
 *     它只做一件事——让 SQL 的每个表名、列名、返回类型都在编译期可检查。
 *   - 代价是我们要维护这份「表名 → 行类型」的映射。好消息是本项目 schema 小，
 *     且手写一遍本身就是对数据模型的一次梳理。
 *
 * 几个关键类型技巧：
 *   - Generated<T>：该列由数据库生成（自增 id、DEFAULT now() 时间戳）。
 *     效果：SELECT 时类型为 T（一定有值）；INSERT 时该列可省略；
 *     UPDATE 时不允许写。这正是 bigserial / default 列的语义。
 *   - JSONB 列在 PG 驱动里以 unknown 回来，这里用 Record<string, unknown> 收敛；
 *   - numeric/bigint 列 node-postgres 默认以 string 返回（避免精度丢失），
 *     读取时注意用 Number() 转换（见 recompute.ts）。
 */
import type { Generated } from "kysely";

export interface KnowledgePointTable {
  id: Generated<number>;
  key: string;
  meta: Record<string, unknown>;
  start: Generated<Date | null>;
  end: Generated<Date | null>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** 知识点讲解正文（0007）：一个知识点一份当前生效正文。 */
export type KnowledgeContentSourceLiteral = "teacher" | "ai";
export type KnowledgeContentReviewStatusLiteral = "pending" | "approved";

export interface KnowledgeContentTable {
  knowledge_id: number;
  body_md: string;
  source: KnowledgeContentSourceLiteral;
  review_status: Generated<KnowledgeContentReviewStatusLiteral>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface KnowledgeEdgeTable {
  graph_id: number;
  src: number;
  dst: number;
  weight: Generated<string>; // numeric → node-postgres 返回字符串；DEFAULT 1 故可省略
  meta: Record<string, unknown>;
  start: Generated<Date | null>;
  end: Generated<Date | null>;
}

export interface GraphTable {
  id: Generated<number>;
  key: string;
  version: Generated<number>; // bigint；db 插件已配置 int8 → number 解析
  meta: Generated<Record<string, unknown>>;
}

export interface QuestionTable {
  id: Generated<number>;
  key: string;
  content: Generated<Record<string, unknown>>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface QuestionKnowledgeTable {
  question_id: number;
  knowledge_id: number;
  weight: Generated<string>;
}

export interface QuestionKnowledgeRelevanceTable {
  question_id: number;
  knowledge_id: number;
  relevance: string;
  computed_at: Generated<Date>;
  graph_version: number;
}

/**
 * 统一用户表（里程碑 6）：学生/教师/管理员同一张身份表，role 区分。
 * 表名是 PostgreSQL 保留字 "user"——Kysely 默认给所有标识符加双引号，
 * 所以 query builder 里写 "user" 字符串即可，天然安全。
 * password_hash 存格式自描述字符串（见 auth/password.ts），绝不进任何 API 响应。
 */
export type UserRoleLiteral = "student" | "teacher" | "admin";

export interface UserTable {
  id: Generated<number>;
  username: string;
  password_hash: string;
  role: UserRoleLiteral;
  display_name: Generated<string>;
  /** 停用时间（里程碑 7）：NULL = 启用；非空 = 禁止登录/会话失效。 */
  disabled_at: Generated<Date | null>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** 师生关系（m:n）：教师管理哪些学生。身份 = 复合主键二元组。 */
export interface TeacherStudentTable {
  teacher_id: number;
  student_id: number;
  created_at: Generated<Date>;
}

/**
 * 学生探索进度。state 在数据库里是 text + CHECK 约束，
 * TS 侧收敛为字面量联合——与 shared 的 explorationStateSchema 保持一致。
 */
export type ExplorationStateLiteral =
  | "unexplored"
  | "explorable"
  | "explored"
  | "developing"
  | "mastered";

export interface StudentExplorationTable {
  student_id: number;
  knowledge_id: number;
  state: ExplorationStateLiteral;
  explored_at: Date | null;
  /**
   * 建设度（numeric(6,3)，0006 迁移起小数化）：node-postgres 以 string 返回 numeric，
   * 读取端统一 Number() 转换（见 battle/service.ts 与 exploration/service.ts）。
   * INSERT 时可省略（DEFAULT 0）或直接写 number——Kysely 会序列化为文本参数。
   */
  build_level: Generated<string>;
  updated_at: Generated<Date>;
}

/**
 * 作答记录（append-only 事实表，里程碑 4）。
 * 错题本由本表派生查询，不建物化表——理由见 0003_student_answer.sql 头部注释。
 */
export interface StudentAnswerTable {
  id: Generated<number>;
  student_id: number;
  question_id: number;
  knowledge_id: number;
  correct: boolean;
  answer_text: Generated<string>;
  answered_at: Generated<Date>;
}

/** Kysely 的数据库句柄类型：`Kysely<Database>` 之后所有 query builder 都有类型检查。 */
export interface Database {
  graph: GraphTable;
  knowledge_point: KnowledgePointTable;
  knowledge_content: KnowledgeContentTable;
  knowledge_edge: KnowledgeEdgeTable;
  question: QuestionTable;
  question_knowledge: QuestionKnowledgeTable;
  question_knowledge_relevance: QuestionKnowledgeRelevanceTable;
  user: UserTable;
  teacher_student: TeacherStudentTable;
  student_exploration: StudentExplorationTable;
  student_answer: StudentAnswerTable;
}
