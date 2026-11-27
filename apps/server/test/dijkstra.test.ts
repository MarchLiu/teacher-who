/**
 * dijkstra 单元测试 —— 纯内存计算，不需要数据库。
 *
 * 覆盖 spec 相关度示例表的精确数值，以及 AGENTS.md §5 要求的边界：
 *   环、w=0、不连通、多路径（取更短者）。
 *
 * 数值精度说明：JS 浮点数 1/0.1 = 10.000000000000002 之类，
 * 断言用 toBeCloseTo（默认 2 位小数精度判断）或带精度参数。
 */
import { describe, expect, it } from "vitest";
import { buildGraph, computeRelevance, singleSourceDistances } from "../src/graph/dijkstra.js";

describe("computeRelevance —— spec 示例表", () => {
  it("直接相邻 w=1 → R=1", () => {
    const r = computeRelevance([{ src: 1, dst: 2, weight: 1 }], 1);
    expect(r.get(2)).toBeCloseTo(1, 10);
  });

  it("直接相邻 w=0.5 → R=0.5", () => {
    const r = computeRelevance([{ src: 1, dst: 2, weight: 0.5 }], 1);
    expect(r.get(2)).toBeCloseTo(0.5, 10);
  });

  it("两跳 w=1,1 → R=0.5", () => {
    const r = computeRelevance(
      [
        { src: 1, dst: 2, weight: 1 },
        { src: 2, dst: 3, weight: 1 },
      ],
      1,
    );
    expect(r.get(3)).toBeCloseTo(0.5, 10);
  });

  it("两跳 w=0.5,0.5 → R=0.25", () => {
    const r = computeRelevance(
      [
        { src: 1, dst: 2, weight: 0.5 },
        { src: 2, dst: 3, weight: 0.5 },
      ],
      1,
    );
    expect(r.get(3)).toBeCloseTo(0.25, 10);
  });

  it("两跳 w=0.1,0.1 → R=0.05", () => {
    const r = computeRelevance(
      [
        { src: 1, dst: 2, weight: 0.1 },
        { src: 2, dst: 3, weight: 0.1 },
      ],
      1,
    );
    expect(r.get(3)).toBeCloseTo(0.05, 5);
  });

  it("不连通 → 节点不出现在结果中（查询层视为 R=0）", () => {
    const r = computeRelevance([{ src: 1, dst: 2, weight: 1 }], 1);
    expect(r.has(99)).toBe(false);
  });
});

describe("computeRelevance —— 边界情形", () => {
  it("节点与自身 R=1（距离为 0 的约定）", () => {
    const r = computeRelevance([{ src: 1, dst: 2, weight: 1 }], 1);
    expect(r.get(1)).toBeCloseTo(1, 10);
  });

  it("w=0 的边被剔除，视同不存在", () => {
    // 1—2 只有一条 w=0 的边：两点应当不连通。
    const r = computeRelevance([{ src: 1, dst: 2, weight: 0 }], 1);
    expect(r.has(2)).toBe(false);
  });

  it("环图不会死循环，且距离取最小值", () => {
    // 三角形：1→2→3→1，另有直边 1—3。
    const r = computeRelevance(
      [
        { src: 1, dst: 2, weight: 1 },
        { src: 2, dst: 3, weight: 1 },
        { src: 3, dst: 1, weight: 1 },
        { src: 1, dst: 3, weight: 1 },
      ],
      1,
    );
    // 1 到 3 有直接边（R=1），环路不应给出更小的值或死循环。
    expect(r.get(3)).toBeCloseTo(1, 10);
    expect(r.get(2)).toBeCloseTo(1, 10);
  });

  it("多路径取最短（代价最小）者", () => {
    // 路径 A：1—2—3，w=0.5,0.5 → D=4, R=0.25
    // 路径 B：1—3 直达，w=0.4      → D=2.5, R=0.4  ← 更优
    const r = computeRelevance(
      [
        { src: 1, dst: 2, weight: 0.5 },
        { src: 2, dst: 3, weight: 0.5 },
        { src: 1, dst: 3, weight: 0.4 },
      ],
      1,
    );
    expect(r.get(3)).toBeCloseTo(0.4, 10);
  });

  it("反向遍历：边按无向处理（从 dst 也能回到 src）", () => {
    const r = computeRelevance([{ src: 1, dst: 2, weight: 0.5 }], 2);
    expect(r.get(1)).toBeCloseTo(0.5, 10);
  });

  it("三跳衰减：w=1,1,1 → D=3 → R=1/3", () => {
    const r = computeRelevance(
      [
        { src: 1, dst: 2, weight: 1 },
        { src: 2, dst: 3, weight: 1 },
        { src: 3, dst: 4, weight: 1 },
      ],
      1,
    );
    expect(r.get(4)).toBeCloseTo(1 / 3, 10);
  });
});

describe("buildGraph / singleSourceDistances", () => {
  it("源节点不在图中时返回空表", () => {
    const built = buildGraph([{ src: 1, dst: 2, weight: 1 }]);
    expect(singleSourceDistances(built, 99).size).toBe(0);
  });

  it("距离表包含源节点自身且距离为 0", () => {
    const built = buildGraph([{ src: 1, dst: 2, weight: 1 }]);
    const d = singleSourceDistances(built, 1);
    expect(d.get(1)).toBe(0);
  });

  it("自环边被忽略", () => {
    const built = buildGraph([{ src: 1, dst: 1, weight: 1 }]);
    // 只有自环：图里甚至没有这条边，1 到任何节点都无从谈起。
    expect(built.graph.size).toBe(0);
  });

  it("seed 示例图：验证手算值（加法语义对照）", () => {
    // 对照 db/migrations/seed.sql 的示例图：
    //   加法—(1)—减法—(0.5)—乘法—(0.5)—分数
    //   加法—(0.5)—数轴—(0.5)—除法—(0.1)—分数
    // 从「加法」出发：
    //   减法 R=1（直达 w=1）
    //   乘法：经减法 D = 1+2 = 3 → R=1/3
    //   除法：经数轴 D = 2+2 = 4 → R=0.25
    //   分数有两条路：
    //     经乘法  D = 1+2+2 = 5     → R=0.2
    //     经除法  D = 2+2+10 = 14   → R≈0.071
    //   取最短：R=0.2
    const r = computeRelevance(
      [
        { src: 1, dst: 2, weight: 1 }, // 加法→减法
        { src: 2, dst: 4, weight: 0.5 }, // 减法→乘法
        { src: 1, dst: 3, weight: 0.5 }, // 加法→数轴
        { src: 3, dst: 5, weight: 0.5 }, // 数轴→除法
        { src: 5, dst: 6, weight: 0.1 }, // 除法→分数
        { src: 4, dst: 6, weight: 0.5 }, // 乘法→分数
      ],
      1,
    );
    expect(r.get(2)).toBeCloseTo(1, 10); // 减法
    expect(r.get(4)).toBeCloseTo(1 / 3, 10); // 乘法
    expect(r.get(5)).toBeCloseTo(0.25, 10); // 除法
    expect(r.get(6)).toBeCloseTo(0.2, 10); // 分数
    expect(r.has(7)).toBe(false); // 几何（孤立点）
  });
});
