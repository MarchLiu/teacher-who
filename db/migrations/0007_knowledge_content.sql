-- 0007_knowledge_content.sql —— 知识点讲解正文存储
--
-- 背景：
--   knowledge_point.meta 只放展示/扩展属性（AGENTS.md §4），description 是一句话摘要，
--   无法承载面向学生的完整讲解。正文是长文本内容资产，且需要区分来源与审核状态：
--     source        teacher = 胡老师教案素材整理；ai = AI 补写；
--     review_status pending = 待教师审核；approved = 教师已确认可用。
--
-- 设计：
--   * 一个知识点当前只有一份生效正文，因此 knowledge_id 兼作 PRIMARY KEY；
--     将来若需要历史版本/多课程版本，再演化为 (knowledge_id, version) 或独立 id。
--   * source / review_status 是业务状态，必须是强类型列 + CHECK，不进 JSONB；
--   * ON DELETE CASCADE：知识点删除时正文一并清理，避免悬挂内容；
--   * 正文本体是 Markdown 文本（body_md），客户端按需懒加载渲染。

BEGIN;

CREATE TABLE IF NOT EXISTS knowledge_content (
  knowledge_id  bigint PRIMARY KEY REFERENCES knowledge_point(id) ON DELETE CASCADE,
  body_md       text NOT NULL,
  source        text NOT NULL CHECK (source IN ('teacher', 'ai')),
  review_status text NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending', 'approved')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- 教师后台未来按审核状态筛内容（待审核队列）是热点路径。
CREATE INDEX IF NOT EXISTS idx_knowledge_content_review_status ON knowledge_content (review_status);

COMMIT;
