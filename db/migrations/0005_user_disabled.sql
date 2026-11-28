-- 0005_user_disabled.sql —— 管理员停用/启用账户（里程碑 7）
--
-- 设计决策：
--   * 停用用 disabled_at 时间戳而不是 boolean：
--     时间戳保留了「何时停用」的审计信息，NULL 即启用，语义同样清晰；
--   * 不删除账户：学生进度/作答记录都以 user.id 为外键，
--     删除会级联抹掉学习历史；停用只切断登录与会话，不碰数据。
--   * 小步迁移：只加一列 + 一个索引，不改既有约束。

BEGIN;

ALTER TABLE "user"
  ADD COLUMN IF NOT EXISTS disabled_at timestamptz;

-- 管理员按「启停用 + 角色」筛选用户列表是后台热点路径。
CREATE INDEX IF NOT EXISTS idx_user_disabled_at ON "user" (disabled_at);

COMMIT;
