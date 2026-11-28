/**
 * 探索/点亮核心循环 —— 连真实 PostgreSQL 的集成测试。
 *
 * 为什么探索逻辑必须连真实库测？
 *   「探索后自动把相邻节点置为 explorable」是事务内的多步写入，
 *   涉及 ON CONFLICT upsert、CHECK 约束、外键级联——这些全是数据库行为，
 *   内存 mock 测不到。AGENTS.md §5 明确要求 SQL 查询有真实集成测试。
 *
 * 跑法：export TEST_DATABASE_URL="postgres://user@host:5432/teacher_who_test"
 * 未设置时整个文件自动跳过（describe.skipIf），单元测试不受影响。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { buildApp } from "../src/app.js";
import type { FastifyInstance } from "fastify";
import { buildAdjacency } from "../src/exploration/service.js";
import { asUser, seedUser } from "./helpers.js";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "../../..");

// ────────────────────────────────────────────────────────────────
// 纯逻辑单元测试：邻接表构建（不需要数据库，任何环境都跑）
// ────────────────────────────────────────────────────────────────
describe("buildAdjacency 无向邻接表", () => {
  it("边按无向处理：src 与 dst 互相可见", () => {
    const adjacency = buildAdjacency([{ src: 1, dst: 2, weight: 1 }]);
    expect(adjacency.get(1)?.has(2)).toBe(true);
    expect(adjacency.get(2)?.has(1)).toBe(true);
  });

  it("w = 0 视为无边（spec 约定）", () => {
    const adjacency = buildAdjacency([{ src: 1, dst: 2, weight: 0 }]);
    expect(adjacency.get(1)?.has(2) ?? false).toBe(false);
    expect(adjacency.get(2)?.has(1) ?? false).toBe(false);
  });

  it("自环边不产生邻接", () => {
    const adjacency = buildAdjacency([{ src: 1, dst: 1, weight: 1 }]);
    expect(adjacency.get(1)?.has(1) ?? false).toBe(false);
  });

  it("多条边正确累积邻居", () => {
    const adjacency = buildAdjacency([
      { src: 1, dst: 2, weight: 1 },
      { src: 1, dst: 3, weight: 0.5 },
      { src: 2, dst: 3, weight: 0.5 },
    ]);
    expect([...(adjacency.get(1) ?? [])].sort()).toEqual([2, 3]);
    expect([...(adjacency.get(3) ?? [])].sort()).toEqual([1, 2]);
  });
});

// ────────────────────────────────────────────────────────────────
// 集成测试：探索 API 走完整 HTTP → 路由 → 事务 → 数据库链路
// ────────────────────────────────────────────────────────────────
describe.skipIf(!TEST_DATABASE_URL)("探索 API 集成测试", () => {
  let client: pg.Client;
  let app: FastifyInstance;

  beforeAll(async () => {
    client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();

    // 跑迁移两遍：第一遍建表，第二遍验证幂等（迁移可重复执行本身是验收项）。
    const env = { ...process.env, DATABASE_URL: TEST_DATABASE_URL };
    const migrateScript = join(repoRoot, "db/migrations/migrate.ts");
    const tsxBin = join(repoRoot, "node_modules/.bin/tsx");
    for (let round = 0; round < 2; round++) {
      execFileSync(tsxBin, [migrateScript], { env, stdio: "pipe" });
    }

    app = await buildApp({ databaseUrl: TEST_DATABASE_URL! });
  }, 60_000);

  beforeEach(async () => {
    // 每个用例重建最小图：
    //   1(加法) ── 2(减法) ── 3(乘法)      4(孤岛：无边相连)
    //   学生 1 初始只点亮 1；这正对应种子数据的「加法开局」。
    await client.query(
      "TRUNCATE student_answer, student_exploration, teacher_student, \"user\", question_knowledge_relevance, question_knowledge, question, knowledge_edge, knowledge_point, graph RESTART IDENTITY CASCADE",
    );
    await client.query("INSERT INTO graph (key) VALUES ('g1')");
    await client.query(
      "INSERT INTO knowledge_point (key, meta) VALUES " +
        "('kp-add', '{\"name\":\"加法\"}'), ('kp-sub', '{\"name\":\"减法\"}'), ('kp-mul', '{\"name\":\"乘法\"}'), ('kp-island', '{\"name\":\"孤岛\"}')",
    );
    await client.query("INSERT INTO knowledge_edge (graph_id, src, dst, weight) VALUES (1, 1, 2, 1), (1, 2, 3, 0.5)");
    // 里程碑 6：学生是 user 表里的 student 角色行；id=1 由 RESTART IDENTITY 保证。
    await seedUser(client, { username: "demo-student", role: "student", displayName: "演示学生" });
    await client.query(
      "INSERT INTO student_exploration (student_id, knowledge_id, state, explored_at) VALUES (1, 1, 'explored', now())",
    );
    await client.query(
      "INSERT INTO student_exploration (student_id, knowledge_id, state) VALUES (1, 2, 'explorable')",
    );
  });

  afterAll(async () => {
    await app.close();
    await client.end();
  });

  it("GET /api/students/:id/map 返回节点+边+每个节点的探索状态", async () => {
    const response = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/map" });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      studentId: number;
      graphKey: string;
      nodes: Array<{ id: number; key: string; state: string }>;
      edges: Array<{ src: number; dst: number }>;
    };
    expect(body.studentId).toBe(1);
    // 节点成员资格（图谱换代后引入的语义）：只有「被本图边引用」或
    // 「学生在本图上有进度行」的节点才进入视野。孤岛 kp-island 无边无进度，
    // 不属于这张图——这是多图共存下防止「幽灵迷雾点」的关键设计。
    expect(body.nodes).toHaveLength(3);
    const stateByKey = new Map(body.nodes.map((n) => [n.key, n.state]));
    expect(stateByKey.get("kp-add")).toBe("explored");
    expect(stateByKey.get("kp-sub")).toBe("explorable");
    // 没有进度行的节点缺省为 unexplored（不落行的省行数语义）。
    expect(stateByKey.get("kp-mul")).toBe("unexplored");
    expect(stateByKey.has("kp-island")).toBe(false);
    expect(body.edges).toHaveLength(2);
  });

  it("不存在的学生返回 404", async () => {
    const response = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/999/map" });
    expect(response.statusCode).toBe(404);
  });

  it("探索可探索节点成功：点亮 + 邻接节点自动变 explorable", async () => {
    const response = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/explore",
      payload: { knowledgeId: 2 },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      node: { id: number; state: string; exploredAt: string | null };
      newlyExplorableIds: number[];
    };
    expect(body.node.state).toBe("explored");
    expect(body.exploredAt).not.toBeNull();
    // 减法的邻居：加法（已探索，不动）、乘法（新解锁）→ newlyExplorableIds 只含乘法。
    expect(body.newlyExplorableIds).toEqual([3]);

    // 数据库里的持久化状态也必须正确（不是只看响应）。
    const rows = await client.query<{ knowledge_id: number; state: string }>(
      "SELECT knowledge_id, state FROM student_exploration WHERE student_id = 1 ORDER BY knowledge_id",
    );
    expect(rows.rows).toEqual([
      { knowledge_id: 1, state: "explored" },
      { knowledge_id: 2, state: "explored" },
      { knowledge_id: 3, state: "explorable" },
    ]);
  });

  it("不能探索不相邻的节点（422 + 状态不变）", async () => {
    // 乘法与已探索的加法不相邻（中间隔着减法）。
    const response = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/explore",
      payload: { knowledgeId: 3 },
    });
    expect(response.statusCode).toBe(422);
    const body = response.json() as { error: { code: string } };
    expect(body.error.code).toBe("NOT_EXPLORABLE");

    // 失败必须是「零写入」：乘法连 explorable 行都不该有。
    const rows = await client.query("SELECT count(*)::int AS n FROM student_exploration WHERE knowledge_id = 3");
    expect(rows.rows[0]!.n).toBe(0);
  });

  it("孤岛节点永远无法被探索（与任何已探索节点都不相邻）", async () => {
    const response = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/explore",
      payload: { knowledgeId: 4 },
    });
    expect(response.statusCode).toBe(422);
  });

  it("重复探索已点亮节点返回 409", async () => {
    const response = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/explore",
      payload: { knowledgeId: 1 },
    });
    expect(response.statusCode).toBe(409);
    const body = response.json() as { error: { code: string } };
    expect(body.error.code).toBe("ALREADY_EXPLORED");
  });

  it("探索不存在的知识点返回 404", async () => {
    const response = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/explore",
      payload: { knowledgeId: 999 },
    });
    expect(response.statusCode).toBe(404);
  });

  it("起始节点特例：没有任何已探索节点时任意节点可作为起点", async () => {
    // 清空学生的全部探索进度——模拟新生入学。
    await client.query("DELETE FROM student_exploration WHERE student_id = 1");
    const response = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/explore",
      payload: { knowledgeId: 3 },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { node: { state: string }; newlyExplorableIds: number[] };
    expect(body.node.state).toBe("explored");
    // 乘法的邻居只有减法 → 减法变为 explorable。
    expect(body.newlyExplorableIds).toEqual([2]);
  });

  it("链式探索：依次点亮后地图状态持续推进", async () => {
    // 减法 → 乘法逐个探索，验证多步状态机迁移的正确性。
    await app.inject({ ...asUser(1, "student"), method: "POST", url: "/api/students/1/explore", payload: { knowledgeId: 2 } });
    const response = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/explore",
      payload: { knowledgeId: 3 },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { newlyExplorableIds: number[] };
    // 乘法的邻居只有减法，但减法已探索 → 没有新解锁。
    expect(body.newlyExplorableIds).toEqual([]);

    const map = await app.inject({ ...asUser(1, "student"), method: "GET", url: "/api/students/1/map" });
    const stateByKey = new Map(
      (map.json() as { nodes: Array<{ key: string; state: string }> }).nodes.map((n) => [n.key, n.state]),
    );
    expect(stateByKey.get("kp-mul")).toBe("explored");
  });

  it("w=0 的边不产生可探索性", async () => {
    // 把加法→减法的边权置 0（视为无边），则减法不再是「相邻可探索」。
    // 但注意：种子里减法已有 explorable 行——这正好测试「校验看的是图邻接，不是存量状态」。
    // 先删掉减法的 explorable 行，让它回到未探索，再验证探索被拒。
    await client.query("UPDATE knowledge_edge SET weight = 0 WHERE src = 1 AND dst = 2");
    await client.query("DELETE FROM student_exploration WHERE student_id = 1 AND knowledge_id = 2");
    const response = await app.inject({ ...asUser(1, "student"),
      method: "POST",
      url: "/api/students/1/explore",
      payload: { knowledgeId: 2 },
    });
    expect(response.statusCode).toBe(422);
  });
});
