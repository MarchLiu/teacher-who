-- seed.sql —— 开发用示例数据（可直接 psql -f 执行，可重复执行）
--
-- 示例图（对应 spec 相关度示例表，可用来手算验证 Dijkstra）：
--
--      w=1          w=1
--   加法 ────────▶ 减法 ────────┐
--     │                         │ w=0.5
--     │ w=0.5                   ▼
--     ▼                       乘法
--   数轴 ────────▶ 除法 ────────▶ 分数
--        w=0.5      w=0.1
--
-- 另有孤立点「几何初步」（无边，用来验证不连通 R=0）。
-- 两条习题：q-addition（直接关联「加法」）、q-fraction（直接关联「分数」）。

BEGIN;

INSERT INTO graph (key, meta) VALUES ('demo-graph', '{"name": "示例知识图谱"}')
ON CONFLICT (key) DO NOTHING;

INSERT INTO knowledge_point (key, meta) VALUES
  ('kp-addition',    '{"name": "加法"}'),
  ('kp-subtraction', '{"name": "减法"}'),
  ('kp-number-line', '{"name": "数轴"}'),
  ('kp-multiplication', '{"name": "乘法"}'),
  ('kp-division',    '{"name": "除法"}'),
  ('kp-fraction',    '{"name": "分数"}'),
  ('kp-geometry',    '{"name": "几何初步"}')
ON CONFLICT (key) DO NOTHING;

WITH g AS (SELECT id FROM graph WHERE key = 'demo-graph'),
     kp AS (SELECT id, key FROM knowledge_point)
INSERT INTO knowledge_edge (graph_id, src, dst, weight)
SELECT g.id, s.id, d.id, e.weight FROM g,
  (VALUES
    ('kp-addition',    'kp-subtraction',   1.0),
    ('kp-subtraction', 'kp-multiplication', 0.5),
    ('kp-addition',    'kp-number-line',   0.5),
    ('kp-number-line', 'kp-division',      0.5),
    ('kp-division',    'kp-fraction',      0.1),
    ('kp-multiplication', 'kp-fraction',   0.5)
  ) AS e(src_key, dst_key, weight)
JOIN kp s ON s.key = e.src_key
JOIN kp d ON d.key = e.dst_key
ON CONFLICT (graph_id, src, dst) DO NOTHING;

INSERT INTO question (key, content) VALUES
  ('q-addition', '{"stem": "3 + 5 = ?", "answer": "8"}'),
  ('q-fraction', '{"stem": "1/2 + 1/4 = ?", "answer": "3/4"}')
ON CONFLICT (key) DO NOTHING;

INSERT INTO question_knowledge (question_id, knowledge_id, weight)
SELECT q.id, kp.id, 1.0
FROM question q JOIN knowledge_point kp ON kp.key = 'kp-addition'
WHERE q.key = 'q-addition'
ON CONFLICT (question_id, knowledge_id) DO NOTHING;

INSERT INTO question_knowledge (question_id, knowledge_id, weight)
SELECT q.id, kp.id, 1.0
FROM question q JOIN knowledge_point kp ON kp.key = 'kp-fraction'
WHERE q.key = 'q-fraction'
ON CONFLICT (question_id, knowledge_id) DO NOTHING;

-- ── 里程碑 3：demo 学生与初始探索状态 ─────────────────────────────
-- 单学生占位（用户系统未建）：固定一个 demo 学生，前端默认以 ta 的视角打开地图。
-- 初始状态设计：
--   * 「加法」已探索（explored）——学生的起始城市/出生点；
--   * 与「加法」相邻的「减法」「数轴」预置为 explorable——
--     其实这两行不写也能由图推导出来，但显式落行让初始体验可预测、可调试，
--     且验证了「explorable 持久化」这条链路。
INSERT INTO student (key, meta) VALUES
  ('demo-student', '{"name": "演示学生"}')
ON CONFLICT (key) DO NOTHING;

INSERT INTO student_exploration (student_id, knowledge_id, state, explored_at)
SELECT s.id, kp.id, 'explored', now()
FROM student s JOIN knowledge_point kp ON kp.key = 'kp-addition'
WHERE s.key = 'demo-student'
ON CONFLICT (student_id, knowledge_id) DO NOTHING;

INSERT INTO student_exploration (student_id, knowledge_id, state)
SELECT s.id, kp.id, 'explorable'
FROM student s JOIN knowledge_point kp ON kp.key IN ('kp-subtraction', 'kp-number-line')
WHERE s.key = 'demo-student'
ON CONFLICT (student_id, knowledge_id) DO NOTHING;

COMMIT;
