-- 0002_students.sql —— 学生与学生探索进度（里程碑 3：探索/点亮核心循环）
--
-- 设计要点（详见 AGENTS.md §4「数据与图存储约定」）：
--   * 学生业务数据是高频 OLTP，使用普通关系表，不塞进边表/JSONB；
--   * 表结构按「多学生」设计，尽管当前里程碑只种子一个 demo 学生——
--     主键用 (student_id, knowledge_id) 复合键，天然支持任意多学生互不干扰；
--   * 探索状态持久化而不是每次由图推导：未来「建设度提升」「掌握度衰减」
--     都要写状态机（developing/mastered），推导式实现无法承载时间维度。
--
-- 状态机（state 列，最小实现见路由层注释）：
--   unexplored  —— 战争迷雾：与已探索区域不相邻（或根本不在可及范围内）
--   explorable  —— 可探索：与任意已探索节点相邻（边是双向通行的）
--   explored    —— 已点亮：学生已「占领」这个知识点
--   developing  —— 建设中（待确认：里程碑 4 习题答对后推进）
--   mastered    —— 已掌握（待确认：建设度满/掌握度达标后的终态）
--
-- 待确认业务规则（已在代码中标注）：
--   * 探索是否需要消耗「行动力」或其他资源——当前免费；
--   * build_level（建设度）的分级上限与每级收益——当前 int 占位，默认 0；
--   * 探索是否要求先完成前置知识点的习题——当前只要求相邻。

BEGIN;

-- 学生：key 是业务唯一标识（学号/用户名），meta 放展示属性（姓名、头像等）。
-- 沿用 knowledge_point 的「强类型主键 + 业务 key + JSONB meta」模式。
CREATE TABLE IF NOT EXISTS student (
  id         bigserial PRIMARY KEY,
  key        text UNIQUE NOT NULL,
  meta       jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 学生探索进度：每个学生在自己的地图上有独立的迷雾状态。
-- 没有记录 ≠ unexplored：为了节省行数，「从未触及」的节点不落行，
-- 读取时缺省即 unexplored；只有 explorable/explored/... 才落行。
CREATE TABLE IF NOT EXISTS student_exploration (
  student_id   bigint NOT NULL REFERENCES student(id) ON DELETE CASCADE,
  knowledge_id bigint NOT NULL REFERENCES knowledge_point(id) ON DELETE CASCADE,
  state        text NOT NULL CHECK (state IN ('unexplored', 'explorable', 'explored', 'developing', 'mastered')),
  explored_at  timestamptz,
  build_level  integer NOT NULL DEFAULT 0 CHECK (build_level >= 0),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (student_id, knowledge_id)
);

-- 「某知识点的探索/掌握情况」是教师侧热点查询（哪些学生点亮了这个点）。
CREATE INDEX IF NOT EXISTS idx_student_exploration_knowledge ON student_exploration (knowledge_id);

COMMIT;
