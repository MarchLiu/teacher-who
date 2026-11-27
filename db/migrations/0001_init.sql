-- 0001_init.sql —— 初始 schema
--
-- 设计要点（详见 AGENTS.md §4「数据与图存储约定」）：
--   * 节点表 + 边表：知识点为节点，关联为三元组边 (graph_id, src, dst)；
--   * 边权是强类型 numeric 列（CHECK 0..1），绝不放 JSONB；
--   * JSONB 只放展示/扩展属性；
--   * start/end 表达时间有效性（教师标注「不再有效」），查询默认取未过期数据。

BEGIN;

-- 图谱本身：一份知识图谱可多版本发布，version 单调递增，
-- 物化表 question_knowledge_relevance.graph_version 靠它做失效重算。
CREATE TABLE IF NOT EXISTS graph (
  id       bigserial PRIMARY KEY,
  key      text UNIQUE NOT NULL,
  version  bigint NOT NULL DEFAULT 1,
  meta     jsonb NOT NULL DEFAULT '{}'
);

-- 知识点节点：业务唯一 key 是给教师/作者看的稳定标识。
CREATE TABLE IF NOT EXISTS knowledge_point (
  id         bigserial PRIMARY KEY,
  key        text UNIQUE NOT NULL,
  meta       jsonb NOT NULL DEFAULT '{}',
  start      timestamptz,
  "end"      timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 关联边：身份为 (graph_id, src, dst) 三元组。
-- ON DELETE CASCADE：删掉知识点时其边一并清理，避免悬挂边。
CREATE TABLE IF NOT EXISTS knowledge_edge (
  graph_id bigint NOT NULL REFERENCES graph(id) ON DELETE CASCADE,
  src      bigint NOT NULL REFERENCES knowledge_point(id) ON DELETE CASCADE,
  dst      bigint NOT NULL REFERENCES knowledge_point(id) ON DELETE CASCADE,
  weight   numeric NOT NULL DEFAULT 1 CHECK (weight BETWEEN 0 AND 1),
  meta     jsonb NOT NULL DEFAULT '{}',
  start    timestamptz,
  "end"    timestamptz,
  PRIMARY KEY (graph_id, src, dst)
);

-- 反向邻接查询（从 dst 找入边）与最短路邻接表加载都需要 dst 索引。
CREATE INDEX IF NOT EXISTS idx_knowledge_edge_dst ON knowledge_edge (dst);

-- 习题：content 结构未冻结（题干/选项/答案），先开放 JSONB。
CREATE TABLE IF NOT EXISTS question (
  id         bigserial PRIMARY KEY,
  key        text UNIQUE NOT NULL,
  content    jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 习题—知识点的直接关联权重。
CREATE TABLE IF NOT EXISTS question_knowledge (
  question_id  bigint NOT NULL REFERENCES question(id) ON DELETE CASCADE,
  knowledge_id bigint NOT NULL REFERENCES knowledge_point(id) ON DELETE CASCADE,
  weight       numeric NOT NULL DEFAULT 1 CHECK (weight BETWEEN 0 AND 1),
  PRIMARY KEY (question_id, knowledge_id)
);

-- 物化相关度表：应用层 Dijkstra 的计算结果落在这里，
-- 图每次发布 version +1，重算时按 graph_version 替换整批。
CREATE TABLE IF NOT EXISTS question_knowledge_relevance (
  question_id   bigint NOT NULL REFERENCES question(id) ON DELETE CASCADE,
  knowledge_id  bigint NOT NULL REFERENCES knowledge_point(id) ON DELETE CASCADE,
  relevance     numeric NOT NULL CHECK (relevance BETWEEN 0 AND 1),
  computed_at   timestamptz NOT NULL DEFAULT now(),
  graph_version bigint NOT NULL,
  PRIMARY KEY (question_id, knowledge_id)
);

-- JSONB 展示属性的检索入口（tags/name 等）。
CREATE INDEX IF NOT EXISTS idx_knowledge_point_meta ON knowledge_point USING GIN (meta);
CREATE INDEX IF NOT EXISTS idx_knowledge_edge_meta  ON knowledge_edge  USING GIN (meta);
CREATE INDEX IF NOT EXISTS idx_question_content     ON question        USING GIN (content);

-- 相关度按题查询是热点路径。
CREATE INDEX IF NOT EXISTS idx_qkr_question ON question_knowledge_relevance (question_id);

COMMIT;
