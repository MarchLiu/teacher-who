-- 0003_student_answer.sql —— 作答记录表（里程碑 4：习题/战斗流程）
--
-- 设计要点（详见 AGENTS.md §4「数据与图存储约定」）：
--   * 作答记录是高频 OLTP 学生业务数据，用普通关系表；
--   * 每次作答一行（append-only 事实表），不做覆盖更新——
--     「同一道题答错过又答对」正是错题本要表达的学习轨迹，覆盖会丢掉历史。
--
-- ── 为什么不建 wrong_question 物化表？（错题本派生方案的决定）────
--   候选方案：A) wrong_question 物化表；B) 从 student_answer 查询派生。
--   选 B（派生），理由：
--     1. 唯一事实源：错题状态 = 「最近一次作答为错，且其后没有对」。
--        派生查询永远与作答事实一致，不存在物化表与事实表漂移的窗口；
--     2. 写入路径简单：POST /answer 只插一行事实，不需要维护第二张表
--        的事务一致性（答对后要「销账」物化行，是额外的状态机）；
--     3. 数据量小：错题查询按 (student_id) 走索引，学生级数据量
--        （数百~数千行）派生成本可忽略；
--     4. 全局/知识点局部错题本、已解决/未解决分组都只是同一派生的
--        不同投影——物化表反而要为这些视图各存一份冗余。
--   若未来教师侧需要「全班级错题热力图」这类重聚合，再评估物化。
--
-- ── knowledge_id 列的语义 ────────────────────────────────────────
--   记录「这次作答发生/记账在哪个知识点战场」。一道题可关联多个知识点
--   （question_knowledge 多对多），战斗是按知识点发起的，所以必须记住
--   这次作答的语境——错题本的「知识点局部视图」靠它过滤。
--   答对推进的 build_level 也是这个知识点的。
--   待确认：未指定语境时取权重最高的直接关联知识点（路由层最小实现）。
--
-- ── build_level 推进规则（最小合理实现，数值待确认）────────────
--   答对：build_level +1，上限 5；首次答对时 state explored → developing；
--   答错：不加不减；mastered 终态规则未冻结，本轮不实现。
--   规则集中在 apps/server/src/battle/service.ts，此处注释只作索引。

BEGIN;

CREATE TABLE IF NOT EXISTS student_answer (
  id           bigserial PRIMARY KEY,
  student_id   bigint NOT NULL REFERENCES student(id) ON DELETE CASCADE,
  question_id  bigint NOT NULL REFERENCES question(id) ON DELETE CASCADE,
  knowledge_id bigint NOT NULL REFERENCES knowledge_point(id) ON DELETE CASCADE,
  correct      boolean NOT NULL,
  answer_text  text NOT NULL DEFAULT '',
  answered_at  timestamptz NOT NULL DEFAULT now()
);

-- 热点查询 1：某学生的错题派生（按学生过滤 + 按时间排序）。
CREATE INDEX IF NOT EXISTS idx_student_answer_student_time
  ON student_answer (student_id, answered_at);

-- 热点查询 2：知识点局部错题本（按学生 + 知识点过滤）。
CREATE INDEX IF NOT EXISTS idx_student_answer_student_knowledge
  ON student_answer (student_id, knowledge_id);

-- 热点查询 3：教师侧看某题的全员作答（里程碑 5+ 铺垫）。
CREATE INDEX IF NOT EXISTS idx_student_answer_question
  ON student_answer (question_id);

COMMIT;
