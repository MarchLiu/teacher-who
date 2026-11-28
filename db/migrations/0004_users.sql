-- 0004_users.sql —— 用户身份系统（里程碑 6：学生/教师/管理员统一身份）
--
-- 设计决策（详见任务评审与 AGENTS.md §4「数据与图存储约定」）：
--
-- ── 为什么是统一 user 表，而不是 student/teacher 各一张表？───────────
--   spec 的角色（学生/教师/管理员）是「身份」而非「业务实体」：
--   三者共享同一套认证字段（用户名/密码哈希），业务差异只在于
--   他们被哪些关系表/进度表引用。统一 user 表后：
--     1. 认证只需查一张表；
--     2. 一个学生未来兼任教师（助教场景）不需要双表同步；
--     3. student 表原本只有 key+meta 两个实质字段，与 user 高度重叠，
--        保留它会让「同一个人两行身份」长期漂移。
--   因此本迁移把 student 表数据并入 user（保留原 id，外键引用不变），
--   然后 DROP student 表。
--
-- ── 表名为什么用 "user"（带引号的保留字）？──────────────────────
--   user 是 PostgreSQL 保留字，裸写会被解析为 current_user 函数。
--   所有手写 SQL 必须带双引号 "user"；Kysely 默认给所有标识符加引号，
--   不受影响。这是刻意保留的名字——「用户表叫 user」对学习者最直观，
--   引号代价只出现在手写 SQL 里（迁移/种子/测试），集中可控。
--
-- ── 密码哈希的存法 ─────────────────────────────────────────────
--   password_hash 列存「格式自描述」字符串：
--     scrypt$<N>$<r>$<p>$<salt-base64>$<hash-base64>
--   算法/参数/盐全部嵌在字符串里，未来升级参数（甚至换 argon2）
--   不需要改表结构——验证时按前缀分派。这是 PHC string 的简化版。
--
-- ── teacher_student 为什么用复合主键？──────────────────────────
--   师生关系是纯关系表（m:n）：身份 = (teacher_id, student_id) 二元组，
--   复合主键天然表达唯一性，不需要多余的自增 id。
--   「一个学生可以属于多个教师」是刻意保留的（学生可能跟多位老师学不同科目），
--   业务上是否需要唯一约束待确认。

BEGIN;

-- ── 1. user 表：统一身份 ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "user" (
  id            bigserial PRIMARY KEY,
  username      text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  role          text NOT NULL CHECK (role IN ('student', 'teacher', 'admin')),
  display_name  text NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- 教师侧热点查询：按角色过滤用户（学生名单/教师名单）。
CREATE INDEX IF NOT EXISTS idx_user_role ON "user" (role);

-- ── 2. teacher_student 关系表：教师管理哪些学生 ──────────────────
CREATE TABLE IF NOT EXISTS teacher_student (
  teacher_id bigint NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  student_id bigint NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (teacher_id, student_id)
);

-- 「这个学生被哪些教师管理」是权限校验的热点路径。
CREATE INDEX IF NOT EXISTS idx_teacher_student_student ON teacher_student (student_id);

-- ── 3. 迁移既有 student 数据并入 user ───────────────────────────
-- 保留原 id：student_exploration/student_answer 的外键值不变，
-- 只需把 FK 约束重新指向 user。INSERT 显式指定 id 后需要修正序列，
-- 否则下一个自增 id 可能与已迁入的 id 冲突（经典坑）。
INSERT INTO "user" (id, username, password_hash, role, display_name, created_at, updated_at)
SELECT s.id,
       s.key,
       -- 既有 demo 学生没有密码：写入一个「无法匹配任何密码」的占位哈希。
       -- 该账户在设置密码前无法登录，比留空或弱默认值更安全。
       -- 种子脚本 db/seed-users.ts 会为 demo 账户写入真实密码哈希。
       'scrypt$16384$8$1$ZGVhZGJlYWQ$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
       'student',
       COALESCE(s.meta->>'name', s.key),
       s.created_at,
       s.updated_at
FROM student s
ON CONFLICT (id) DO NOTHING;

-- 修正 bigserial 序列：推到当前最大 id，避免主键冲突。
SELECT setval(pg_get_serial_sequence('"user"', 'id'), COALESCE((SELECT max(id) FROM "user"), 1));

-- ── 4. 外键重定向：student_exploration / student_answer ──────────
-- 先删旧约束（指向 student 表），再加新约束（指向 "user" 表）。
-- 列名 student_id 保留——它表达的是「学生角色的用户」，语义清晰。
ALTER TABLE student_exploration DROP CONSTRAINT student_exploration_student_id_fkey;
ALTER TABLE student_exploration
  ADD CONSTRAINT student_exploration_student_id_fkey
  FOREIGN KEY (student_id) REFERENCES "user"(id) ON DELETE CASCADE;

ALTER TABLE student_answer DROP CONSTRAINT student_answer_student_id_fkey;
ALTER TABLE student_answer
  ADD CONSTRAINT student_answer_student_id_fkey
  FOREIGN KEY (student_id) REFERENCES "user"(id) ON DELETE CASCADE;

-- ── 5. 删除旧 student 表 ─────────────────────────────────────────
-- 数据已并入 user，外键已重定向，旧表没有存在价值。
-- 不用 IF EXISTS：迁移应当「要么完整执行、要么报错」，
-- 静默容忍缺表会掩盖环境漂移。
DROP TABLE student;

COMMIT;
