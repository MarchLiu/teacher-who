/**
 * fitCameraToNodes 的回归测试（bug：学生登录后初始视野落在空白区）。
 *
 * 根因背景：真实图谱坐标按「模块分簇」分布在半径 1500 的环上，世界原点
 * (0,0) 是没有节点的空地；旧实现 centerOn(0,0) 导致学生首屏全空白。
 *
 * 测试策略：Phaser Scene 无法在无 GPU 的 node 环境完整启动，
 * 这里用 Object.create 拿到真实原型链上的私有方法，注入最小 fake
 * cameras/scale，精确验证「视野必须覆盖学生可见节点集合」的数学契约。
 */
import { describe, expect, it, vi } from "vitest";
import type { StudentMapNode } from "@teacher/shared";

// Phaser 的 ESM 包在 import 时做浏览器特性检测（canvas 像素操作等），
// node 环境无法完整启动。本测试只验证 fitCameraToNodes 的数学契约，
// 不需要渲染器，因此用最小桩替代 phaser 模块：Scene 基类 + Math.Clamp +
// 事件常量，与真实 API 形状一致。
vi.mock("phaser", () => {
  class Scene {
    // 构造时 SceneManager 注入 key；测试中不使用。
    constructor(_config?: unknown) {}
  }
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
  return {
    default: {
      Scene,
      Math: { Clamp: clamp, Distance: { Between: () => 0 } },
      Scale: { Events: { RESIZE: "resize" } },
      Scenes: { Events: { SHUTDOWN: "shutdown", DESTROY: "destroy" } },
    },
  };
});

import { KnowledgeMapScene } from "./KnowledgeMapScene";

interface FakeCamera {
  zoom: number;
  scrollX: number;
  scrollY: number;
  width: number;
  height: number;
  centerOn(x: number, y: number): void;
  centeredAt: { x: number; y: number } | null;
}

function makeNode(id: number, x: number, y: number, state: StudentMapNode["state"]): StudentMapNode {
  return {
    id,
    key: `k${id}`,
    meta: { name: `n${id}`, position: { x, y } },
    state,
    exploredAt: null,
    buildLevel: 0,
  } as StudentMapNode;
}

/** 用真实原型 + 最小 fake 依赖调用私有 fitCameraToNodes。 */
function runFit(
  nodes: StudentMapNode[],
  viewport: { width: number; height: number },
): { zoom: number; centerX: number; centerY: number } | null {
  const scene = Object.create(KnowledgeMapScene.prototype) as KnowledgeMapScene;
  const camera: FakeCamera = {
    zoom: 1,
    scrollX: 0,
    scrollY: 0,
    width: viewport.width,
    height: viewport.height,
    centeredAt: null,
    centerOn(x: number, y: number) {
      this.centeredAt = { x, y };
    },
  };
  Object.defineProperty(scene, "cameras", { value: { main: camera } });
  Object.defineProperty(scene, "scale", { value: { width: viewport.width, height: viewport.height } });

  const visuals = nodes.map((node) => {
    const position = node.meta.position as { x: number; y: number };
    return { node, x: position.x, y: position.y };
  });
  // 私有方法在 TS 层面不可见；测试里通过类型断言触及，验证真实实现而非副本。
  (scene as unknown as { fitCameraToNodes(v: typeof visuals): void }).fitCameraToNodes(visuals);
  if (camera.centeredAt === null) return null;
  return { zoom: camera.zoom, centerX: camera.centeredAt.x, centerY: camera.centeredAt.y };
}

/** 判断节点是否落在视野内（按 fit 后的 zoom/center 做世界→屏幕换算）。 */
function isOnScreen(
  point: { x: number; y: number },
  view: { zoom: number; centerX: number; centerY: number },
  viewport: { width: number; height: number },
): boolean {
  const halfW = viewport.width / 2 / view.zoom;
  const halfH = viewport.height / 2 / view.zoom;
  return (
    point.x >= view.centerX - halfW &&
    point.x <= view.centerX + halfW &&
    point.y >= view.centerY - halfH &&
    point.y <= view.centerY + halfH
  );
}

// 真实数据（student1，2026-11-29 从开发库取样）：已探索 + 可探索节点坐标。
const REAL_WORLD_VISIBLE: Array<[number, number, number, StudentMapNode["state"]]> = [
  [2, -156, -1357, "explorable"],
  [5, 183, -1262, "explored"],
  [60, 1482, -512, "explored"],
  [61, 1104, -1127, "explorable"],
  [62, 969, -808, "explored"],
  [70, 1449, -750, "explorable"],
  [30, 23, 1241, "explorable"],
];

describe("fitCameraToNodes（学生初始视野适配）", () => {
  it("真实数据：手机竖屏下全部可见节点都在首屏视野内", () => {
    const nodes = REAL_WORLD_VISIBLE.map(([id, x, y, state]) => makeNode(id, x, y, state));
    const viewport = { width: 390, height: 844 };
    const view = runFit(nodes, viewport);
    expect(view).not.toBeNull();
    if (!view) return;
    for (const [, x, y] of REAL_WORLD_VISIBLE) {
      expect(isOnScreen({ x, y }, view, viewport)).toBe(true);
    }
  });

  it("绝不居中于远离节点的世界原点（本 bug 的回归断言）", () => {
    const nodes = REAL_WORLD_VISIBLE.map(([id, x, y, state]) => makeNode(id, x, y, state));
    const view = runFit(nodes, { width: 390, height: 844 });
    expect(view).not.toBeNull();
    if (!view) return;
    // 旧实现的 centerOn(0,0) 距可见节点包围盒中心 (663, -58) 超过 600 世界单位。
    expect(Math.hypot(view.centerX - 0, view.centerY - 0)).toBeGreaterThan(400);
    expect(view.centerX).toBeCloseTo((-156 + 1482) / 2, 0);
    expect(view.centerY).toBeCloseTo((-1357 + 1241) / 2, 0);
  });

  it("迷雾中的 unexplored 节点不参与首屏适配", () => {
    const nodes = [
      makeNode(1, 1000, 1000, "explored"),
      makeNode(2, 1100, 1000, "explorable"),
      // 远端迷雾节点：若被纳入包围盒，zoom 会被拉小、可见节点被挤到角落。
      makeNode(3, -9000, -9000, "unexplored"),
    ];
    const viewport = { width: 390, height: 844 };
    const view = runFit(nodes, viewport);
    expect(view).not.toBeNull();
    if (!view) return;
    expect(isOnScreen({ x: 1000, y: 1000 }, view, viewport)).toBe(true);
    expect(isOnScreen({ x: 1100, y: 1000 }, view, viewport)).toBe(true);
    // 中心应贴近可见节点簇，而不是被迷雾节点拉走。
    expect(Math.abs(view.centerX - 1050)).toBeLessThan(200);
  });

  it("全部节点都在迷雾中（新学生极端情况）：退化为适配全部节点，不崩溃", () => {
    const nodes = [makeNode(1, 500, 500, "unexplored"), makeNode(2, 700, 500, "unexplored")];
    const view = runFit(nodes, { width: 390, height: 844 });
    expect(view).not.toBeNull();
    if (!view) return;
    expect(view.centerX).toBeCloseTo(600, 0);
  });

  it("空数据：不做任何事，不崩溃", () => {
    const view = runFit([], { width: 390, height: 844 });
    expect(view).toBeNull();
  });

  it("视口尺寸未就绪（0×0，容器折叠场景）：跳过 fit，等待 resize 补救", () => {
    const nodes = REAL_WORLD_VISIBLE.map(([id, x, y, state]) => makeNode(id, x, y, state));
    const view = runFit(nodes, { width: 0, height: 0 });
    expect(view).toBeNull();
  });

  it("单节点：缩放被夹在上限内，不会糊脸放大", () => {
    const nodes = [makeNode(1, -1500, -1500, "explored")];
    const view = runFit(nodes, { width: 390, height: 844 });
    expect(view).not.toBeNull();
    if (!view) return;
    expect(view.zoom).toBeLessThanOrEqual(2.4);
    expect(view.centerX).toBeCloseTo(-1500, 0);
    expect(view.centerY).toBeCloseTo(-1500, 0);
  });
});
