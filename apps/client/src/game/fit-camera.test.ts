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

import { KnowledgeMapScene, clickDragThreshold } from "./KnowledgeMapScene";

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
    practiceCorrect: 0,
    practiceTotal: 0,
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

/**
 * clampCameraToWorld 的数学契约（验收缺口：连续放大 16+ 档后内容飞出视野）。
 * 与 runFit 同一套「真实原型 + 最小 fake」策略，直接驱动私有方法。
 */
describe("clampCameraToWorld（视野永不甩出世界）", () => {
  const NODE_RADIUS = 34;

  function runClamp(options: {
    bounds: { minX: number; minY: number; maxX: number; maxY: number } | null;
    zoom: number;
    scrollX: number;
    scrollY: number;
    viewport: { width: number; height: number };
  }): { centerX: number; centerY: number } {
    const scene = Object.create(KnowledgeMapScene.prototype) as KnowledgeMapScene;
    const camera = {
      zoom: options.zoom,
      scrollX: options.scrollX,
      scrollY: options.scrollY,
      width: options.viewport.width,
      height: options.viewport.height,
    };
    Object.defineProperty(scene, "cameras", { value: { main: camera } });
    (scene as unknown as { worldBounds: typeof options.bounds }).worldBounds = options.bounds;
    (scene as unknown as { clampCameraToWorld(): void }).clampCameraToWorld();
    // 与 Camera.preRender 一致：视野中心世界坐标 = scroll + 视口/2（不带 zoom）。
    return {
      centerX: camera.scrollX + camera.width / 2,
      centerY: camera.scrollY + camera.height / 2,
    };
  }

  // 与 renderGraph 相同的余量构造一个 1000×1000 内容包围盒。
  const bounds = { minX: -500 - NODE_RADIUS * 4, minY: -500 - NODE_RADIUS * 4, maxX: 500 + NODE_RADIUS * 4, maxY: 500 + NODE_RADIUS * 4 };

  it("高倍放大漂移到远方空地：中心被钳回包围盒附近，内容仍在屏上", () => {
    // 视口 800×600、zoom 4.8（dpr2 设备最大档）：半视野仅 83×62 世界单位。
    const result = runClamp({
      bounds,
      zoom: 4.8,
      scrollX: 50000, // 模拟锚点漂移后的离谱 scroll
      scrollY: -50000,
      viewport: { width: 800, height: 600 },
    });
    // 钳制后视野中心不得超出「包围盒 + overlap - 半视野」区间。
    expect(result.centerX).toBeLessThanOrEqual(bounds.maxX);
    expect(result.centerX).toBeGreaterThanOrEqual(bounds.minX);
    expect(result.centerY).toBeLessThanOrEqual(bounds.maxY);
    expect(result.centerY).toBeGreaterThanOrEqual(bounds.minY);
  });

  it("缩略全景漂移：视野仍与内容包围盒保持重叠（屏幕不是全空白）", () => {
    const viewport = { width: 2560, height: 1600 };
    const zoom = 0.4;
    const result = runClamp({
      bounds,
      zoom,
      scrollX: 9000,
      scrollY: 9000,
      viewport,
    });
    // 钳制后视野 [cx±halfW] 与包围盒必须有非空交集——即屏幕上始终有内容。
    const halfW = viewport.width / (2 * zoom);
    const halfH = viewport.height / (2 * zoom);
    const overlapX = Math.min(result.centerX + halfW, bounds.maxX) - Math.max(result.centerX - halfW, bounds.minX);
    const overlapY = Math.min(result.centerY + halfH, bounds.maxY) - Math.max(result.centerY - halfH, bounds.minY);
    expect(overlapX).toBeGreaterThan(0);
    expect(overlapY).toBeGreaterThan(0);
  });

  it("正常视野不被误伤：中心已在合法区间内时 scroll 不变", () => {
    const viewport = { width: 800, height: 600 };
    const zoom = 1;
    // 选一个正中视野：中心恰好在 (0,0)（包围盒中心）。
    // 视野中心世界坐标 = scroll + 视口/2（不带 zoom，见 preRender 语义）。
    const scrollX = 0 - viewport.width / 2;
    const scrollY = 0 - viewport.height / 2;
    const result = runClamp({ bounds, zoom, scrollX, scrollY, viewport });
    expect(result.centerX).toBeCloseTo(0, 5);
    expect(result.centerY).toBeCloseTo(0, 5);
  });

  it("无世界数据（bounds=null）：不崩溃、不动相机", () => {
    const result = runClamp({
      bounds: null,
      zoom: 2,
      scrollX: 123,
      scrollY: 456,
      viewport: { width: 800, height: 600 },
    });
    expect(result.centerX).toBeCloseTo(123 + 800 / 2, 5);
    expect(result.centerY).toBeCloseTo(456 + 600 / 2, 5);
  });
});

/**
 * clickDragThreshold 的 HiDPI 契约（bug：视网膜屏点击节点无反应）。
 *
 * 根因：HiDPI 改造后游戏内屏幕坐标 1 单位 = 1 设备像素，dragDistance
 * 的累积量在 dpr=2 屏上翻倍；而「点选 vs 拖拽」阈值沿用 css 像素时代的 10，
 * 有效容忍度缩到 5 css px（触屏 dpr 2.5 时仅 4）——真实点击的轻微抖动
 * 大面积被误判为拖拽，pointerup 选中逻辑被吞。
 * 契约：阈值必须按 devicePixelRatio 同比放大，保持 css 像素语义不变。
 */
describe("clickDragThreshold（点选/拖拽判别的 HiDPI 契约）", () => {
  it("dpr=1 环境（测试容器无 devicePixelRatio）：阈值保持 10 css px 基线", () => {
    expect(clickDragThreshold()).toBe(10);
  });

  it("dpr=2 视网膜语义：阈值放大到 20 设备像素（= 10 css px 不变）", () => {
    const original = (globalThis as { devicePixelRatio?: number }).devicePixelRatio;
    Object.defineProperty(globalThis, "devicePixelRatio", { value: 2, configurable: true });
    try {
      expect(clickDragThreshold()).toBe(20);
    } finally {
      Object.defineProperty(globalThis, "devicePixelRatio", { value: original, configurable: true });
    }
  });

  it("dpr 封顶 2.5：3x 屏阈值不超过 25 设备像素", () => {
    const original = (globalThis as { devicePixelRatio?: number }).devicePixelRatio;
    Object.defineProperty(globalThis, "devicePixelRatio", { value: 3, configurable: true });
    try {
      expect(clickDragThreshold()).toBe(25);
    } finally {
      Object.defineProperty(globalThis, "devicePixelRatio", { value: original, configurable: true });
    }
  });
});
