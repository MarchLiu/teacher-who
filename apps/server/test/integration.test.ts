/**
 * 集成测试 —— 连接真实 PostgreSQL。
 *
 * ── 为什么必须连真实数据库？（AGENTS.md §5）──────────────────
 *   CHECK 约束、外键级联、唯一约束这些都是数据库的行为，
 *   mock 出来的「假数据库」永远测不到它们。本项目的正确性大量依赖
 *   schema 层的强约束，所以必须有真实集成测试。
 *
 * ── 怎么跑？─────────────────────────────────────────────────
 *   export TEST_DATABASE_URL="postgres://user@host:5432/dbname"
 *   未设置时整个文件自动跳过（vitest 的 describe.skipIf），
 *   并打印提示——这是为了让纯算法单测在任何机器上都能跑。
 *
 * ── 测试数据库的卫生 ─────────────────────────────────────────
 *   每个用例前清表重来（TRUNCATE ... CASCADE），保证用例间隔离。
 *   请使用专用测试库，切勿指向开发/生产库！
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "../../..");

// 没有测试库就跳过整个文件（CI/无 PG 环境下单元测试仍然有效）。
describe.skipIf(!TEST_DATABASE_URL)("PostgreSQL 集成测试", () => {
  let client: pg.Client;

  beforeAll(async () => {
    client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();

    // 跑迁移：直接执行仓库里的迁移器（tsx），验证「迁移可重复执行」。
    // 第一次建表、第二次幂等跳过——迁移器幂等性本身就是被测对象。
    const env = { ...process.env, DATABASE_URL: TEST_DATABASE_URL };
    const migrateScript = join(repoRoot, "db/migrations/migrate.ts");
    const tsxBin = join(repoRoot, "node_modules/.bin/tsx");
    for (let round = 0; round < 2; round++) {
      execFileSync(tsxBin, [migrateScript], { env, stdio: "pipe" });
    }
  }, 60_000);

  beforeEach(async () => {
    // 清表顺序无所谓，CASCADE 会处理外键依赖。
    await client.query(
      "TRUNCATE student_answer, student_exploration, teacher_student, \"user\", question_knowledge_relevance, question_knowledge, question, knowledge_edge, knowledge_point, graph RESTART IDENTITY CASCADE",
    );
  });

  afterAll(async () => {
    await client.end();
  });

  it("迁移可重复执行且表已建立", async () => {
    const tables = await client.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename",
    );
    const names = tables.rows.map((r) => r.tablename);
    for (const expected of [
      "graph",
      "knowledge_point",
      "knowledge_edge",
      "question",
      "question_knowledge",
      "question_knowledge_relevance",
      "user",
      "teacher_student",
      "student_exploration",
      "student_answer",
      "_migrations",
    ]) {
      expect(names).toContain(expected);
    }
    // 迁移登记数等于仓库中的迁移文件数（第二次运行幂等跳过，不会重复登记）。
    const migrations = await client.query("SELECT count(*)::int AS n FROM _migrations");
    expect(migrations.rows[0]!.n).toBe(6); // 0001_init + 0002_students + 0003_student_answer + 0004_users + 0005_user_disabled + 0006_build_level_numeric
  });

  it("CHECK 约束拒绝 weight > 1 的边", async () => {
    await client.query("INSERT INTO graph (key) VALUES ('g1')");
    await client.query("INSERT INTO knowledge_point (key) VALUES ('a'), ('b')");
    await expect(
      client.query(
        `INSERT INTO knowledge_edge (graph_id, src, dst, weight)
         SELECT 1, 1, 2, 1.5`,
      ),
    ).rejects.toThrow(/weight|check/i);
  });

  it("CHECK 约束拒绝 weight < 0 的边", async () => {
    await expect(
      client.query(`INSERT INTO knowledge_edge (graph_id, src, dst, weight) VALUES (1, 1, 2, -0.1)`),
    ).rejects.toThrow();
  });

  it("边身份 (graph_id, src, dst) 唯一约束生效", async () => {
    await client.query("INSERT INTO graph (key) VALUES ('g1')");
    await client.query("INSERT INTO knowledge_point (key) VALUES ('a'), ('b')");
    await client.query("INSERT INTO knowledge_edge (graph_id, src, dst, weight) VALUES (1, 1, 2, 0.5)");
    await expect(
      client.query("INSERT INTO knowledge_edge (graph_id, src, dst, weight) VALUES (1, 1, 2, 0.8)"),
    ).rejects.toThrow(/duplicate|unique/i);
  });

  it("删除知识点时级联删除其边（ON DELETE CASCADE）", async () => {
    await client.query("INSERT INTO graph (key) VALUES ('g1')");
    await client.query("INSERT INTO knowledge_point (key) VALUES ('a'), ('b')");
    await client.query("INSERT INTO knowledge_edge (graph_id, src, dst, weight) VALUES (1, 1, 2, 0.5)");
    await client.query("DELETE FROM knowledge_point WHERE key = 'a'");
    const edges = await client.query("SELECT count(*)::int AS n FROM knowledge_edge");
    expect(edges.rows[0]!.n).toBe(0);
  });

  it("习题-知识点关联删除习题后级联清理", async () => {
    await client.query("INSERT INTO knowledge_point (key) VALUES ('a')");
    await client.query("INSERT INTO question (key) VALUES ('q1')");
    await client.query("INSERT INTO question_knowledge (question_id, knowledge_id, weight) VALUES (1, 1, 1)");
    await client.query("DELETE FROM question WHERE key = 'q1'");
    const links = await client.query("SELECT count(*)::int AS n FROM question_knowledge");
    expect(links.rows[0]!.n).toBe(0);
  });

  it("question_knowledge 的 weight 同样受 0..1 约束", async () => {
    await client.query("INSERT INTO knowledge_point (key) VALUES ('a')");
    await client.query("INSERT INTO question (key) VALUES ('q1')");
    await expect(
      client.query("INSERT INTO question_knowledge (question_id, knowledge_id, weight) VALUES (1, 1, 2.0)"),
    ).rejects.toThrow();
  });
});
