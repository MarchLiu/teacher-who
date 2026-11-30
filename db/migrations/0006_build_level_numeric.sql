-- 0006_build_level_numeric.sql —— 建设度小数化（间接题计分规则 v1，里程碑 8）
--
-- 规则背景（详见 documents/scoring-rules-v1.md，用户已冻结）：
--   答对题的建设度增量 = 基础增量(1) × 有效相关度 R_eff × 重复作答衰减系数，
--   增量 ∈ (0, 1]，因此 build_level 必须是小数而不是整数。
--
-- 变更内容：
--   student_exploration.build_level  integer → numeric(6,3)
--   * numeric(6,3)：最大 999.999，千分位精度——
--     最小非零增量理论下界：R_eff 最小约 0.001（极弱间接）× 衰减 0.25 = 0.00025，
--     千分位足以表达实际战斗中的收益（物化表 relevance 本身也只有约三位有效数字）；
--   * CHECK 上界 5 入库：cap 规则（BUILD_LEVEL_CAP = 5）从应用层下沉为数据库约束——
--     应用层仍然 LEAST 原子封顶（防并发越顶），CHECK 是纵深防御的最后一道；
--   * USING 转换：integer → numeric 是无损 widening，历史数据原样保留
--     （整数 3 变 numeric 3.000，语义不变）。
--
-- 幂等说明：迁移只增不改（AGENTS.md §5），本文件一次性执行；
--   若列已是 numeric 重复执行会报错——迁移器的 _migrations 登记表保证不会重跑。

BEGIN;

ALTER TABLE student_exploration
  ALTER COLUMN build_level TYPE numeric(6,3) USING build_level::numeric(6,3);

-- 重建 CHECK：原约束是 build_level >= 0（0002 迁移内联定义，匿名约束由 PG 自动命名）。
-- 先按 PG 自动命名规则 drop，再补显式命名的完整约束（0 ≤ build_level ≤ 5）。
ALTER TABLE student_exploration
  DROP CONSTRAINT IF EXISTS student_exploration_build_level_check;

ALTER TABLE student_exploration
  ADD CONSTRAINT student_exploration_build_level_range
  CHECK (build_level >= 0 AND build_level <= 5);

COMMIT;
