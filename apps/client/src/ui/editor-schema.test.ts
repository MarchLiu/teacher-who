/**
 * 编辑器/后台契约测试（里程碑 7）：前端解析依赖的 shared schema 边界行为。
 *
 * 为什么在前端仓库测 shared schema？
 *   前端所有面板都用 `xxxSchema.parse(apiResult.data)` 做运行时闸门——
 *   这些测试锁死「服务端合法输出一定能过前端的闸」的契约假设，
 *   防止 schema 演进时两端静默错位（如 datetime 必须带 offset、
 *   weight 边界 0/1 合法、frequencyCount 可空）。
 */
import { describe, expect, it } from "vitest";
import {
  adminStatsSchema,
  adminUsersResultSchemaV2,
  graphEditorStateSchema,
  teacherStudentDetailSchema,
  upsertKnowledgeEdgeInputSchema,
} from "@teacher/shared";

const NOW = "2026-11-28T12:00:00.000+08:00";

describe("前端契约：编辑器/后台 schema 边界", () => {
  it("合法编辑器状态通过前端校验闸", () => {
    const state = graphEditorStateSchema.parse({
      graph: { id: 1, key: "g1", version: 3 },
      nodes: [
        {
          id: 1,
          key: "kp-a",
          name: "甲",
          module: "m1",
          moduleName: "模块一",
          description: "",
          frequencyCount: null,
          meta: {},
          edgeCount: 1,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      edges: [
        { src: 1, dst: 2, srcKey: "kp-a", dstKey: "kp-b", srcName: "甲", dstName: "乙", weight: 0.5, relation: "related", rationale: "" },
      ],
      components: [{ index: 1, size: 1, nodes: [{ id: 1, key: "kp-a", name: "甲", moduleName: "模块一" }] }],
    });
    expect(state.graph.version).toBe(3);
  });

  it("权重边界 0 与 1 都合法（0 的语义是「无边」但允许落库）", () => {
    for (const weight of [0, 1]) {
      const parsed = upsertKnowledgeEdgeInputSchema.parse({ src: 1, dst: 2, weight, relation: "related", rationale: "" });
      expect(parsed.weight).toBe(weight);
    }
    expect(() => upsertKnowledgeEdgeInputSchema.parse({ src: 1, dst: 2, weight: 1.01, relation: "related" })).toThrow();
    expect(() => upsertKnowledgeEdgeInputSchema.parse({ src: 1, dst: 2, weight: -0.01, relation: "related" })).toThrow();
  });

  it("教师详情的 datetime 必须带 offset（无时区字符串过不了闸）", () => {
    const base = {
      overview: {
        studentId: 1,
        username: "s",
        displayName: "s",
        litCount: 0,
        totalNodes: 0,
        exploredCount: 0,
        developingCount: 0,
        masteredCount: 0,
        totalBuildLevel: 0,
        buildLevelDistribution: {},
        unresolvedWrongCount: 0,
        lastActiveAt: null,
      },
      wrongStats: { total: 0, unresolved: 0, resolved: 0, byKnowledge: [] },
      recentAnswers: [],
    };
    expect(teacherStudentDetailSchema.parse(base).overview.studentId).toBe(1);
    expect(() =>
      teacherStudentDetailSchema.parse({
        ...base,
        overview: { ...base.overview, lastActiveAt: "2026-11-28 12:00:00" }, // 无 offset —— 必须拒绝
      }),
    ).toThrow();
  });

  it("管理员用户列表要求 disabledAt 字段存在（可空但不可缺）", () => {
    const user = { id: 1, username: "a", role: "admin", displayName: "a", createdAt: NOW, disabledAt: null };
    expect(adminUsersResultSchemaV2.parse({ users: [user] }).users).toHaveLength(1);
    const missing = { ...user } as Record<string, unknown>;
    delete missing.disabledAt;
    expect(() => adminUsersResultSchemaV2.parse({ users: [missing] })).toThrow();
  });

  it("仪表盘统计拒绝负数（数据异常时宁可在前端报错也不显示错数）", () => {
    const good = {
      userTotal: 1,
      studentCount: 0,
      teacherCount: 1,
      adminCount: 0,
      disabledCount: 0,
      questionCount: 0,
      answerCount: 0,
      knowledgePointCount: 0,
      edgeCount: 0,
    };
    expect(adminStatsSchema.parse(good).userTotal).toBe(1);
    expect(() => adminStatsSchema.parse({ ...good, answerCount: -1 })).toThrow();
  });
});
