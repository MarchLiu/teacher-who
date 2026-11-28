/**
 * seed-users.ts —— demo 账户种子脚本（里程碑 6）。
 *
 * 为什么密码种子不能放在 seed.sql 里？
 *   scrypt 哈希需要随机盐 + 真实计算，纯 SQL 表达不了（也不应该——
 *   把固定哈希字符串写进 SQL 等于把「盐」变成常量，违背每密码独立盐的原则）。
 *   因此账户种子走 tsx 脚本，复用服务端 auth/password.ts 的同一个实现——
 *   哈希逻辑永远只有一处真源。
 *
 * ── demo 账户清单（密码全部仅开发用，生产前必须改）────────────────
 *   admin     / admin123   管理员（唯一 admin，不能公开注册）
 *   teacher1  / teacher123 教师——名下有 student1、student2
 *   student1  / student123 学生——继承原 demo-student（id=1）的全部探索进度
 *   student2  / student123 学生——零基础新学生（验证「从零开始探索」）
 *
 * ── student1 与原 demo-student 的关系 ────────────────────────────
 *   迁移 0004 已把旧 student 表数据并入 user（保留 id）。
 *   本脚本做的是「认领」：把 id=1（原 demo-student，username=demo-student）
 *   的账户改名为 student1 并写入可登录密码——历史进度一行不动。
 *   如果该账户不存在（全新数据库），则按普通逻辑创建。
 *
 * 幂等：可反复执行；已存在的账户只更新密码哈希（开发重置密码的常用操作）。
 *
 * 用法：DATABASE_URL=postgres://... pnpm seed:users
 */
import pg from "pg";
import { hashPassword } from "../apps/server/src/auth/password.js";

const { Client } = pg;

interface DemoAccount {
  username: string;
  password: string;
  role: "student" | "teacher" | "admin";
  displayName: string;
}

const DEMO_ACCOUNTS: DemoAccount[] = [
  { username: "admin", password: "admin123", role: "admin", displayName: "管理员" },
  { username: "teacher1", password: "teacher123", role: "teacher", displayName: "胡老师" },
  { username: "student1", password: "student123", role: "student", displayName: "演示学生" },
  { username: "student2", password: "student123", role: "student", displayName: "新生小明" },
];

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("错误：缺少环境变量 DATABASE_URL");
    process.exit(1);
  }
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    await client.query("BEGIN");

    // ── 1. 认领/创建 demo 账户 ─────────────────────────────────
    const ids = new Map<string, number>();
    for (const account of DEMO_ACCOUNTS) {
      const passwordHash = await hashPassword(account.password);

      // 特殊路径：student1 优先认领「原 demo-student」（迁移 0004 并入的 id=1），
      // 它的 student_exploration/student_answer 历史全部保留。
      if (account.username === "student1") {
        const legacy = await client.query<{ id: number }>(
          `SELECT id FROM "user" WHERE username = 'demo-student' AND role = 'student'`,
        );
        if (legacy.rows[0]) {
          await client.query(
            `UPDATE "user" SET username = $1, password_hash = $2, display_name = $3, updated_at = now() WHERE id = $4`,
            [account.username, passwordHash, account.displayName, legacy.rows[0].id],
          );
          ids.set(account.username, legacy.rows[0].id);
          console.log(`认领原 demo-student（id=${legacy.rows[0].id}）为 student1，历史进度保留`);
          continue;
        }
      }

      const result = await client.query<{ id: number }>(
        `INSERT INTO "user" (username, password_hash, role, display_name)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (username) DO UPDATE
           SET password_hash = EXCLUDED.password_hash,
               display_name = EXCLUDED.display_name,
               updated_at = now()
         RETURNING id`,
        [account.username, passwordHash, account.role, account.displayName],
      );
      ids.set(account.username, result.rows[0]!.id);
      console.log(`账户就绪：${account.username}（${account.role}，id=${result.rows[0]!.id}）`);
    }

    // ── 2. 师生关系：teacher1 名下 student1 + student2 ───────────
    const teacherId = ids.get("teacher1")!;
    for (const studentName of ["student1", "student2"]) {
      await client.query(
        `INSERT INTO teacher_student (teacher_id, student_id)
         VALUES ($1, $2)
         ON CONFLICT (teacher_id, student_id) DO NOTHING`,
        [teacherId, ids.get(studentName)!],
      );
    }
    console.log("师生关系就绪：teacher1 名下 student1、student2");

    // ── 3. student2 的初始探索状态（与 seed.sql 里 demo 学生同构的开局）──
    // 「加法开局」：出生点 kp-addition 已点亮，相邻点 explorable。
    // 用知识点 key 解析 id——不假设具体主键值，对导入的高考图/demno 图都适用。
    const addition = await client.query<{ id: number }>(
      `SELECT id FROM knowledge_point WHERE key = 'kp-addition' LIMIT 1`,
    );
    if (addition.rows[0]) {
      const student2Id = ids.get("student2")!;
      await client.query(
        `INSERT INTO student_exploration (student_id, knowledge_id, state, explored_at)
         VALUES ($1, $2, 'explored', now())
         ON CONFLICT (student_id, knowledge_id) DO NOTHING`,
        [student2Id, addition.rows[0].id],
      );
      console.log("student2 初始探索状态就绪（加法开局）");
    } else {
      // 高考数学地图没有 kp-addition：新学生从零开始，不落任何行——
      // 由教师/后续里程碑决定起始点规则（待确认）。
      console.log("提示：未找到 kp-addition 知识点，student2 从全迷雾状态开始");
    }

    await client.query("COMMIT");
    console.log("种子完成。demo 密码仅开发使用，生产部署前必须全部更换！");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("种子失败：", err instanceof Error ? err.message : err);
  process.exit(1);
});
