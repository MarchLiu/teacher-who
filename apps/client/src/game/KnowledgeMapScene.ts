/**
 * KnowledgeMapScene —— 用 Phaser 渲染学生个人知识地图（里程碑 3：战争迷雾）。
 *
 * 探索状态的三档视觉语言（游戏化核心反馈）：
 *   unexplored  战争迷雾：节点只剩暗色轮廓，不显示名字——「那里似乎有什么」；
 *   explorable  可探索：亮色虚线边框 + 呼吸动画（alpha 正弦脉动）——「可以去看看」；
 *   explored    已点亮：实心亮色 + 完整名称——「这是我的领地」。
 *   developing/mastered 为后续里程碑预留，当前按 explored 的亮态渲染。
 *
 * 动画反馈（事件桥驱动）：
 *   UI 层探索成功后发 explore:success → 场景对新点亮节点播缩放 tween + 粒子，
 *   对新解锁的 explorable 邻居播「迷雾散开」（从暗到呼吸态由状态重绘自然承担）。
 *
 * 分层纪律不变：场景不 fetch、不写 store；只读快照、发意图事件、收动画事件。
 */
import Phaser from "phaser";
import type { KnowledgeEdge, StudentMapNode } from "@teacher/shared";
import { gameBridge } from "../bridge";
import { useMapStore } from "../ui/store";

interface NodeVisual {
  node: StudentMapNode;
  x: number;
  y: number;
}

const NODE_RADIUS = 34;
// 缩小下限依据真实地图尺度：模块分簇布局把簇心放在半径 1500 的环上，
// 学生可见区域跨度常达 1500~3000 世界单位；0.45 的下限会让「适配全部可见节点」
// 在手机上永远失败。0.2 足以在竖屏装下两片相邻模块簇，又不至于小成噪点。
const CAMERA_MIN_ZOOM = 0.2;
const CAMERA_MAX_ZOOM = 2.4;

/** 状态配色：点亮用暖金（占领/领地），可探索用青蓝（机会），迷雾用深灰。 */
const COLORS = {
  exploredFill: 0xf5b942,
  explorableFill: 0x1e3a4c,
  unexploredFill: 0x141d2b,
  developingFill: 0x34d399,
  masteredFill: 0x22d3ee,
  selectedRing: 0xfff7ed,
  explorableRing: 0x67e8f9,
  unexploredRing: 0x2c3a4f,
} as const;

function nodeDisplayName(node: StudentMapNode): string {
  // meta 是 JSONB，TS 只知道 unknown；展示前做最小运行时收窄。
  const name = node.meta.name;
  return typeof name === "string" && name.length > 0 ? name : node.key;
}

// ────────────────────────────────────────────────────────────────
// 模块着色：12 个模块 12 色（高考数学地图按 meta.module 分簇）。
// 颜色挑选原则：深色底上有辨识度、彼此拉开色相；顺序无所谓——
// 着色按「模块 key 排序后的索引」取色，保证确定性（同输入同输出）。
// ────────────────────────────────────────────────────────────────
const MODULE_PALETTE = [
  0xf87171, // 红
  0xfb923c, // 橙
  0xfacc15, // 黄
  0xa3e635, // 黄绿
  0x34d399, // 翠绿
  0x2dd4bf, // 青
  0x38bdf8, // 天蓝
  0x818cf8, // 靛蓝
  0xa78bfa, // 紫
  0xe879f9, // 品红
  0xfb7185, // 玫红
  0x94a3b8, // 灰蓝（兜底/低饱和）
] as const;

/** 读取节点 meta.position（导入器写入的确定性布局坐标）；无坐标返回 null。 */
function metaPosition(node: StudentMapNode): { x: number; y: number } | null {
  const position = node.meta.position as { x?: unknown; y?: unknown } | undefined;
  if (position && typeof position.x === "number" && typeof position.y === "number") {
    return { x: position.x, y: position.y };
  }
  return null;
}

function metaModule(node: StudentMapNode): string | null {
  const module = node.meta.module;
  return typeof module === "string" && module.length > 0 ? module : null;
}

/** 模块 → 颜色的确定性映射：按模块 key 字典序编号后取调色板。 */
function buildModuleColorMap(nodes: StudentMapNode[]): Map<string, number> {
  const modules = [...new Set(nodes.map(metaModule).filter((m): m is string => m !== null))].sort();
  return new Map(
    modules.map((m, i) => {
      // noUncheckedIndexedAccess 下取模索引仍可能 undefined，显式兜底（逻辑上不可达）。
      const color = MODULE_PALETTE[i % MODULE_PALETTE.length] ?? 0x94a3b8;
      return [m, color];
    }),
  );
}

/** 该节点是否处于「点亮族」状态（explored/developing/mastered）。 */
function isLit(state: StudentMapNode["state"]): boolean {
  return state === "explored" || state === "developing" || state === "mastered";
}

export class KnowledgeMapScene extends Phaser.Scene {
  private edgeGraphics?: Phaser.GameObjects.Graphics;
  private fogGraphics?: Phaser.GameObjects.Graphics;
  private nodeObjects: Phaser.GameObjects.Arc[] = [];
  private ringObjects: Phaser.GameObjects.Arc[] = [];
  private labelObjects: Phaser.GameObjects.Text[] = [];
  /** 呼吸动画登记：节点 id → tween，重绘时统一清理，避免动画泄漏到已销毁对象。 */
  private breathingTweens: Phaser.Tweens.Tween[] = [];
  private unsubscribeStore?: () => void;
  private unsubscribeBridge: Array<() => void> = [];
  private isPanning = false;
  private dragDistance = 0;
  private lastPinchDistance = 0;
  private hasCenteredOnce = false;
  /** 最近一次布局结果：动画事件需要按 id 找到节点坐标。 */
  private visualById = new Map<number, NodeVisual>();

  constructor() {
    // key 用于 Phaser SceneManager 内部索引；一个场景类也可以注册多个实例。
    super("KnowledgeMapScene");
  }

  create(): void {
    this.cameras.main.setBackgroundColor("#0b1220");

    const snapshot = useMapStore.getState();
    this.renderGraph(snapshot.nodes, snapshot.edges);

    // 订阅应用状态：地图数据、选中态变化时重绘。
    this.unsubscribeStore = useMapStore.subscribe((state, previous) => {
      if (
        state.nodes !== previous.nodes ||
        state.edges !== previous.edges ||
        state.selectedId !== previous.selectedId
      ) {
        this.renderGraph(state.nodes, state.edges);
      }
    });

    // 订阅动画事件：探索成功 → 点亮 tween + 粒子。
    // 注意顺序：store 先确认状态（重绘已完成），动画再在新对象上播放。
    this.unsubscribeBridge.push(
      gameBridge.on("explore:success", ({ knowledgePointId, newlyExplorableIds }) => {
        this.playExploreAnimation(knowledgePointId, newlyExplorableIds);
      }),
    );

    // 战斗胜利 → 建设动画（翠绿升级闪圈 + 粒子）；战斗失利 → 暗红抖动提示。
    this.unsubscribeBridge.push(
      gameBridge.on("battle:correct", ({ knowledgePointId, buildLevel }) => {
        this.playBuildAnimation(knowledgePointId, buildLevel);
      }),
    );
    this.unsubscribeBridge.push(
      gameBridge.on("battle:wrong", ({ knowledgePointId }) => {
        this.playWrongAnimation(knowledgePointId);
      }),
    );

    // 多触点关键一步：Phaser 默认只启用 1 个触控 pointer（mousePointer + pointer1），
    // pointer2 是 undefined。不写这一行的话：
    //   1. 双指捏合永远没有第二个触点可追踪 —— 触屏缩放整体缺失；
    //   2. update() 里访问 pointer2.isDown 每帧抛 TypeError —— RAF 主循环在第一步就死掉，
    //      整个 canvas 冻结成「能看不能动」，单指拖拽也因此看似完全没反应。
    // addPointer(2) 一次性把触控槽位补齐（上限内安全；重复调用无副作用风险由启动一次的场景保证）。
    this.input.addPointer(2);

    this.registerCameraInput();

    // 容器尺寸晚于地图数据就绪的场景（如侧边栏/折叠布局先渲染 0 宽容器）：
    // 初次 fit 会因视口宽高为 0 而跳过，这里在尺寸真正就绪后补一次。
    // 只在「尚未成功居中」时生效，绝不干扰学生后续的手动平移缩放。
    this.scale.on(Phaser.Scale.Events.RESIZE, this.handleResizeForInitialFit, this);

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.cleanupSubscriptions());
    this.events.once(Phaser.Scenes.Events.DESTROY, () => this.cleanupSubscriptions());
  }

  /** 视口尺寸变化时的补救入口：仅当首轮 fit 未成功（尺寸未就绪）才重试。 */
  private handleResizeForInitialFit(): void {
    if (this.hasCenteredOnce) return;
    const visuals = [...this.visualById.values()];
    if (visuals.length > 0) this.fitCameraToNodes(visuals);
  }

  /** update 每帧调用。不要把昂贵工作放这里；捏合距离计算非常轻量。 */
  override update(): void {
    this.handlePinchZoom();
  }

  private cleanupSubscriptions(): void {
    this.unsubscribeStore?.();
    this.unsubscribeStore = undefined;
    for (const unsubscribe of this.unsubscribeBridge) unsubscribe();
    this.unsubscribeBridge = [];
    this.scale.off(Phaser.Scale.Events.RESIZE, this.handleResizeForInitialFit, this);
  }

  /**
   * 节点布局的三级回退：
   *   1. meta.position 坐标（导入器按「模块分簇」算法写入，或教师编辑器手工摆放）
   *      ——首选：与数据库一致、跨设备稳定；
   *   2. 无坐标但有 meta.module 的节点：前端按同一套「模块分簇」思想兜底——
   *      模块按 key 字典序摆环，簇内黄金角螺旋散布（确定性，不随机）；
   *   3. 既无坐标又无模块的节点（如 demo 图）：回退到原环形布局。
   * 坐标未来属于图谱数据的一部分（教师可视化编辑器写同一字段）。
   */
  private layoutNodes(nodes: StudentMapNode[]): NodeVisual[] {
    const CLUSTER_RADIUS = 1500;
    const INNER_SPACING = 150;

    const direct = new Map<number, { x: number; y: number }>();
    const needFallback: StudentMapNode[] = [];
    for (const node of nodes) {
      const position = metaPosition(node);
      if (position) direct.set(node.id, position);
      else needFallback.push(node);
    }

    // 第二级：模块分簇兜底。模块顺序按 key 字典序（确定性）。
    const fallbackPos = new Map<number, { x: number; y: number }>();
    if (needFallback.length > 0) {
      const withModule = needFallback.filter((n) => metaModule(n) !== null);
      const withoutModule = needFallback.filter((n) => metaModule(n) === null);

      if (withModule.length > 0) {
        const modules = [...new Set(withModule.map((n) => metaModule(n)!))].sort();
        const byModule = new Map<string, StudentMapNode[]>();
        for (const node of withModule) {
          const mod = metaModule(node)!;
          const bucket = byModule.get(mod) ?? [];
          bucket.push(node);
          byModule.set(mod, bucket);
        }
        const clusterCount = Math.max(1, modules.length);
        for (const [mod, bucket] of byModule) {
          const clusterIndex = modules.indexOf(mod);
          const angle = -Math.PI / 2 + (Math.PI * 2 * clusterIndex) / clusterCount;
          const cx = Math.cos(angle) * CLUSTER_RADIUS;
          const cy = Math.sin(angle) * CLUSTER_RADIUS;
          const sorted = bucket.slice().sort((a, b) => a.key.localeCompare(b.key));
          sorted.forEach((node, i) => {
            if (i === 0) {
              fallbackPos.set(node.id, { x: cx, y: cy });
            } else {
              const golden = (i - 1) * 137.508 * (Math.PI / 180);
              const r = INNER_SPACING * Math.sqrt(i);
              fallbackPos.set(node.id, { x: cx + Math.cos(golden) * r, y: cy + Math.sin(golden) * r });
            }
          });
        }
      }

      // 第三级：无模块节点（demo 图等）原环形布局。
      if (withoutModule.length > 0) {
        const radius = withoutModule.length <= 1 ? 0 : Math.max(180, 52 * withoutModule.length);
        withoutModule.forEach((node, index) => {
          if (withoutModule.length === 1) {
            fallbackPos.set(node.id, { x: 0, y: 0 });
          } else {
            const angle = -Math.PI / 2 + (Math.PI * 2 * index) / withoutModule.length;
            fallbackPos.set(node.id, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius });
          }
        });
      }
    }

    return nodes.map((node) => {
      const position = direct.get(node.id) ?? fallbackPos.get(node.id) ?? { x: 0, y: 0 };
      return { node, x: position.x, y: position.y };
    });
  }

  private renderGraph(nodes: StudentMapNode[], edges: KnowledgeEdge[]): void {
    // 全量重绘前清场：对象、tween 一并销毁，否则旧 tween 会操作已销毁对象（崩溃）。
    for (const tween of this.breathingTweens) tween.stop();
    this.breathingTweens = [];
    for (const object of [...this.nodeObjects, ...this.ringObjects, ...this.labelObjects]) object.destroy();
    this.edgeGraphics?.destroy();
    this.fogGraphics?.destroy();
    this.nodeObjects = [];
    this.ringObjects = [];
    this.labelObjects = [];

    const visuals = this.layoutNodes(nodes);
    this.visualById = new Map(visuals.map((visual) => [visual.node.id, visual]));
    const byId = this.visualById;
    const state = useMapStore.getState();
    const moduleColors = buildModuleColorMap(nodes);

    // ── 1. 边：只在「两端都脱出迷雾」时显示——迷雾中的路径不可见，强化探索感。 ──
    // 关系类型可视化（meta.relation，导入器归一后写入）：
    //   prerequisite 前置依赖：暖金色、更粗——学习的「主干道」；
    //   related      相关/同考：青蓝色、更细——「旁路」；
    //   无 relation（demo 图等）：中性蓝，按原样。
    // weight ∈ [0,1] 仍然调制线宽与透明度（关联强弱）。
    const graphics = this.add.graphics();
    this.edgeGraphics = graphics;
    for (const edge of edges) {
      const src = byId.get(edge.src);
      const dst = byId.get(edge.dst);
      if (!src || !dst) continue;
      const srcVisible = src.node.state !== "unexplored";
      const dstVisible = dst.node.state !== "unexplored";
      if (!srcVisible || !dstVisible) continue;
      const relation = typeof edge.meta?.relation === "string" ? edge.meta.relation : null;
      const baseWidth = relation === "prerequisite" ? 2.2 : relation === "related" ? 1.1 : 1.5;
      const width = baseWidth + edge.weight * (relation === "prerequisite" ? 2.6 : 1.8);
      const color = relation === "prerequisite" ? 0xd9a441 : relation === "related" ? 0x3b82f6 : 0x3b82f6;
      const alpha = (relation === "prerequisite" ? 0.2 : 0.12) + edge.weight * 0.45;
      graphics.lineStyle(width, color, alpha);
      graphics.lineBetween(src.x, src.y, dst.x, dst.y);
    }

    // ── 2. 节点：按状态分档渲染。 ──────────────────────────────
    for (const visual of visuals) {
      const { node, x, y } = visual;
      const selected = state.selectedId === node.id;

      // 填充色与透明度按状态分档。
      let fillColor: number;
      let fillAlpha: number;
      if (node.state === "unexplored") {
        fillColor = COLORS.unexploredFill;
        fillAlpha = 0.55;
      } else if (node.state === "explorable") {
        fillColor = COLORS.explorableFill;
        fillAlpha = 0.9;
      } else if (node.state === "developing") {
        fillColor = COLORS.developingFill;
        fillAlpha = 0.95;
      } else if (node.state === "mastered") {
        fillColor = COLORS.masteredFill;
        fillAlpha = 0.95;
      } else {
        fillColor = COLORS.exploredFill;
        fillAlpha = 0.95;
      }

      // 外圈环：可探索用虚线感的亮青环（用独立 Arc 近似虚线：描边 + 缺口动画成本高，
      // 原型用「呼吸环」表达同等语义）；选中叠加更粗的暖白环。
      const ringColor =
        node.state === "unexplored"
          ? COLORS.unexploredRing
          : node.state === "explorable"
            ? COLORS.explorableRing
            : COLORS.exploredFill;
      const ring = this.add.circle(x, y, NODE_RADIUS + 5);
      ring.setStrokeStyle(node.state === "explorable" ? 3 : 2, ringColor, node.state === "unexplored" ? 0.5 : 0.9);
      ring.setFillStyle(0x000000, 0);
      this.ringObjects.push(ring);

      // 建设度光环（里程碑 4）：buildLevel > 0 的点亮节点叠加翠绿色光环，
      // 环数/透明度随等级加深——1~2 级单环淡光，3 级以上双环，5 级满环更亮。
      // 视觉语义：城市「建设程度」，与 spec「做对习题推进建设」对应。
      if (isLit(node.state) && node.buildLevel > 0) {
        const haloAlpha = 0.25 + Math.min(1, node.buildLevel / 5) * 0.55;
        const halo = this.add.circle(x, y, NODE_RADIUS + 11);
        halo.setStrokeStyle(2 + node.buildLevel * 0.8, 0x34d399, haloAlpha);
        halo.setFillStyle(0x000000, 0);
        this.ringObjects.push(halo);
        if (node.buildLevel >= 3) {
          const outer = this.add.circle(x, y, NODE_RADIUS + 17);
          outer.setStrokeStyle(1.5, 0x6ee7b7, haloAlpha * 0.55);
          outer.setFillStyle(0x000000, 0);
          this.ringObjects.push(outer);
        }
      }

      const circle = this.add.circle(x, y, NODE_RADIUS, fillColor, fillAlpha);
      if (selected) {
        circle.setStrokeStyle(4, COLORS.selectedRing, 1);
      }
      circle.setInteractive({ useHandCursor: node.state !== "unexplored" });

      // 模块色核心点：节点中央的小圆点标记所属模块（12 模块 12 色）。
      // 战争迷雾优先于模块信息：unexplored 节点不画——迷雾里连模块归属都不可见。
      const moduleKey = metaModule(node);
      if (moduleKey !== null && node.state !== "unexplored") {
        const dot = this.add.circle(x, y, 8, moduleColors.get(moduleKey) ?? 0x94a3b8, 1);
        this.nodeObjects.push(dot);
      }

      circle.on("pointerover", () => {
        gameBridge.emit("node:hover", { knowledgePointId: node.id });
        if (node.state !== "unexplored") circle.setFillStyle(fillColor, Math.min(1, fillAlpha + 0.1));
      });
      circle.on("pointerout", () => {
        gameBridge.emit("node:hover", { knowledgePointId: null });
        circle.setFillStyle(fillColor, fillAlpha);
      });
      circle.on("pointerup", () => {
        // 拖拽平移时手指/鼠标也会经过节点；用位移阈值区分「点选」与「拖地图」。
        if (this.dragDistance < 10) {
          gameBridge.emit("node:select", { knowledgePointId: node.id });
        }
      });

      // 呼吸动画：可探索节点的 alpha 正弦脉动，让「能去」的节点在迷雾中发光。
      if (node.state === "explorable") {
        const tween = this.tweens.add({
          targets: [circle, ring],
          alpha: { from: 1, to: 0.45 },
          duration: 900,
          yoyo: true,
          repeat: -1,
          ease: "Sine.easeInOut",
        });
        this.breathingTweens.push(tween);
      }

      // 名称：迷雾中的节点不显示名字（「未知区域」），其余显示。
      // 点亮节点追加建设星级（★×buildLevel）——星标即建设度的可读表达。
      const stars = isLit(node.state) && node.buildLevel > 0 ? " " + "★".repeat(Math.min(5, node.buildLevel)) : "";
      const labelText = node.state === "unexplored" ? "？" : nodeDisplayName(node) + stars;
      const label = this.add
        .text(x, y + NODE_RADIUS + 18, labelText, {
          color: node.state === "unexplored" ? "#44566f" : isLit(node.state) ? "#ffe9b8" : "#a5e8f5",
          fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif",
          fontSize: "16px",
          align: "center",
        })
        .setOrigin(0.5);
      label.setInteractive({ useHandCursor: node.state !== "unexplored" });
      label.on("pointerup", () => {
        if (this.dragDistance < 10) {
          gameBridge.emit("node:select", { knowledgePointId: node.id });
        }
      });

      this.nodeObjects.push(circle);
      this.labelObjects.push(label);
    }

    if (!this.hasCenteredOnce && visuals.length > 0) {
      this.fitCameraToNodes(visuals);
    }
  }

  /**
   * 初始视野适配：把学生「看得见」的节点装进首屏。
   *
   * 为什么不能用 centerOn(0, 0)：
   *   真实图谱的坐标由导入器按「模块分簇」写入，簇心分布在半径 1500 的环上，
   *   世界原点 (0,0) 往往是一片没有任何节点的空地——学生登录后正对原点，
   *   看到的就是全空白（本 bug 的根因）。
   *
   * 适配对象优先级（对应 spec 的个人地图语义）：
   *   1. 学生可见节点：explorable + 点亮族（explored/developing/mastered）——
   *      「已探索 + 可探索」是初始视野必须覆盖的区域；
   *   2. 若一个可见节点都没有（极端空档），退化为全部节点；
   *   3. 完全没有节点时不做任何事（空数据 fallback：保留默认视野，不崩溃）。
   *
   * 缩放只缩不放：zoom 取「恰好装下包围盒」的值并夹在 [MIN, MAX] 内；
   * 单节点/极小包围盒用尺寸下限兜底，避免除零或过度放大糊脸。
   * 容器尺寸未就绪（宽高为 0）时不判定为已居中——等 scale resize 或下一次重绘再试。
   */
  private fitCameraToNodes(visuals: NodeVisual[]): void {
    const camera = this.cameras.main;
    const viewportWidth = this.scale.width || camera.width;
    const viewportHeight = this.scale.height || camera.height;
    if (viewportWidth <= 0 || viewportHeight <= 0) return;

    const visible = visuals.filter((visual) => visual.node.state !== "unexplored");
    const targets = visible.length > 0 ? visible : visuals;
    if (targets.length === 0) return;

    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const target of targets) {
      minX = Math.min(minX, target.x);
      minY = Math.min(minY, target.y);
      maxX = Math.max(maxX, target.x);
      maxY = Math.max(maxY, target.y);
    }

    // 边距：节点本身有半径 + 环 + 名称标签，外加呼吸感留白。
    const padding = NODE_RADIUS * 4;
    const boundsWidth = Math.max(maxX - minX, NODE_RADIUS * 4) + padding * 2;
    const boundsHeight = Math.max(maxY - minY, NODE_RADIUS * 4) + padding * 2;

    const zoomX = viewportWidth / boundsWidth;
    const zoomY = viewportHeight / boundsHeight;
    camera.zoom = Phaser.Math.Clamp(Math.min(zoomX, zoomY), CAMERA_MIN_ZOOM, CAMERA_MAX_ZOOM);
    camera.centerOn((minX + maxX) / 2, (minY + maxY) / 2);
    this.hasCenteredOnce = true;
  }

  /**
   * 探索成功的动画反馈：
   *   1. 目标节点「点亮弹跳」——缩放 tween 从小弹回正常尺寸；
   *   2. 金色粒子短暂喷发——一次性的正反馈，不做常驻粒子（性能纪律）；
   *   3. 新解锁邻居的呼吸动画已由状态重绘自然承担。
   */
  private playExploreAnimation(knowledgePointId: number, newlyExplorableIds: number[]): void {
    const visual = this.visualById.get(knowledgePointId);
    if (!visual) return;
    const { x, y } = visual;

    // 找到当前重绘后的目标节点对象（renderGraph 重建过，必须按索引对应关系找）。
    // 简化做法：直接在世界坐标上新建一个临时高亮圆，做缩放+淡出，不动常驻对象。
    const flash = this.add.circle(x, y, NODE_RADIUS + 10, COLORS.exploredFill, 0.9);
    flash.setStrokeStyle(4, 0xfff7ed, 1);
    this.tweens.add({
      targets: flash,
      scale: { from: 0.3, to: 1.6 },
      alpha: { from: 0.9, to: 0 },
      duration: 600,
      ease: "Cubic.easeOut",
      onComplete: () => flash.destroy(),
    });

    // 简单粒子：Phaser 4 粒子 API 需要纹理；用 Graphics 生成一个 4x4 金色方块纹理。
    if (!this.textures.exists("spark")) {
      const gfx = this.make.graphics({ x: 0, y: 0 }, false);
      gfx.fillStyle(0xffd977, 1);
      gfx.fillRect(0, 0, 6, 6);
      gfx.generateTexture("spark", 6, 6);
      gfx.destroy();
    }
    const emitter = this.add.particles(x, y, "spark", {
      speed: { min: 60, max: 180 },
      angle: { min: 0, max: 360 },
      lifespan: 700,
      quantity: 14,
      scale: { start: 1.2, end: 0 },
      emitting: false,
    });
    emitter.explode(14);
    // 粒子发射器是一次性的，播放完毕后销毁，避免对象泄漏（中端安卓机内存纪律）。
    this.time.delayedCall(900, () => emitter.destroy());

    // 新解锁的邻居：各播一次小型「迷雾散开」闪圈，提示视线的移动方向。
    for (const neighborId of newlyExplorableIds) {
      const neighborVisual = this.visualById.get(neighborId);
      if (!neighborVisual) continue;
      const hint = this.add.circle(neighborVisual.x, neighborVisual.y, NODE_RADIUS + 14, 0x67e8f9, 0);
      hint.setStrokeStyle(2, 0x67e8f9, 0.8);
      this.tweens.add({
        targets: hint,
        scale: { from: 0.6, to: 1.25 },
        alpha: { from: 0.8, to: 0 },
        duration: 800,
        delay: 250,
        ease: "Sine.easeOut",
        onComplete: () => hint.destroy(),
      });
    }
  }

  /**
   * 战斗胜利的建设动画（里程碑 4）：
   *   1. 翠绿闪圈从节点扩散——「建设完成一次」的即时正反馈；
   *   2. 绿色粒子小规模喷发（复用 spark 纹理的变色逻辑：独立纹理，避免污染探索金）；
   *   3. 满级（5 级）时追加一圈金色满冠闪环——封顶是稀有事件，值得差异化庆祝。
   * 光环与星标的持久升级由 store 状态重绘自然承担，这里只播一次性动效。
   */
  private playBuildAnimation(knowledgePointId: number, buildLevel: number): void {
    const visual = this.visualById.get(knowledgePointId);
    if (!visual) return;
    const { x, y } = visual;

    const flash = this.add.circle(x, y, NODE_RADIUS + 12, 0x34d399, 0.85);
    flash.setStrokeStyle(4, 0xa7f3d0, 1);
    this.tweens.add({
      targets: flash,
      scale: { from: 0.4, to: 1.5 },
      alpha: { from: 0.85, to: 0 },
      duration: 550,
      ease: "Cubic.easeOut",
      onComplete: () => flash.destroy(),
    });

    if (!this.textures.exists("spark-green")) {
      const gfx = this.make.graphics({ x: 0, y: 0 }, false);
      gfx.fillStyle(0x6ee7b7, 1);
      gfx.fillRect(0, 0, 6, 6);
      gfx.generateTexture("spark-green", 6, 6);
      gfx.destroy();
    }
    const emitter = this.add.particles(x, y, "spark-green", {
      speed: { min: 50, max: 150 },
      angle: { min: 0, max: 360 },
      lifespan: 600,
      quantity: 10,
      scale: { start: 1.1, end: 0 },
      emitting: false,
    });
    emitter.explode(10);
    this.time.delayedCall(800, () => emitter.destroy());

    // 满级追加金色满冠闪环。
    if (buildLevel >= 5) {
      const crown = this.add.circle(x, y, NODE_RADIUS + 22, 0xf5b942, 0);
      crown.setStrokeStyle(3, 0xfde68a, 0.9);
      this.tweens.add({
        targets: crown,
        scale: { from: 0.7, to: 1.35 },
        alpha: { from: 0.9, to: 0 },
        duration: 800,
        delay: 200,
        ease: "Sine.easeOut",
        onComplete: () => crown.destroy(),
      });
    }
  }

  /** 战斗失利反馈：暗红小闪圈 + 短暂抖动提示「这一仗没打赢」。 */
  private playWrongAnimation(knowledgePointId: number): void {
    const visual = this.visualById.get(knowledgePointId);
    if (!visual) return;
    const { x, y } = visual;

    const flash = this.add.circle(x, y, NODE_RADIUS + 8, 0xef4444, 0);
    flash.setStrokeStyle(3, 0xf87171, 0.85);
    this.tweens.add({
      targets: flash,
      scale: { from: 0.85, to: 1.15 },
      alpha: { from: 0.85, to: 0 },
      duration: 420,
      ease: "Sine.easeOut",
      onComplete: () => flash.destroy(),
    });
  }

  /** 注册拖拽平移与滚轮缩放。Phaser 会统一抽象鼠标与单指触摸。 */
  private registerCameraInput(): void {
    const camera = this.cameras.main;

    this.input.on("pointerdown", () => {
      this.isPanning = true;
      this.dragDistance = 0;
    });

    this.input.on("pointermove", (pointer: Phaser.Input.Pointer) => {
      if (!this.isPanning || !pointer.isDown) return;
      // 双指捏合时不再执行单指平移，避免两种手势互相抢控制权。
      if (this.input.pointer1.isDown && this.input.pointer2.isDown) return;

      const dx = pointer.x - pointer.prevPosition.x;
      const dy = pointer.y - pointer.prevPosition.y;
      this.dragDistance += Math.abs(dx) + Math.abs(dy);

      // 屏幕像素要除以 zoom 才是世界坐标位移；方向取反，形成「抓地图」的手感。
      camera.scrollX -= dx / camera.zoom;
      camera.scrollY -= dy / camera.zoom;
    });

    this.input.on("pointerup", () => {
      this.isPanning = false;
    });
    this.input.on("pointerupoutside", () => {
      this.isPanning = false;
    });

    // PC 滚轮缩放（以光标为缩放锚点）；移动端双指缩放见 update() 中的 handlePinchZoom。
    this.input.on(
      "wheel",
      (
        pointer: Phaser.Input.Pointer,
        _gameObjects: unknown,
        _deltaX: number,
        deltaY: number,
      ) => {
        const zoomFactor = deltaY > 0 ? 0.9 : 1.1;
        this.zoomCameraAt(camera.zoom * zoomFactor, pointer.x, pointer.y);
      },
    );
  }

  /**
   * 双指捏合缩放：连续输入放在 update 中处理，比事件回调更直观。
   * 以两指中点为缩放锚点——捏合时内容应「吸在两根手指中间」，而不是绕相机左上角缩放。
   */
  private handlePinchZoom(): void {
    const pointer1 = this.input.pointer1;
    const pointer2 = this.input.pointer2;
    // 防御：多触点未启用（addPointer 未执行/场景异常）时直接跳过，绝不抛错冻住主循环。
    if (!pointer1 || !pointer2) {
      this.lastPinchDistance = 0;
      return;
    }

    if (pointer1.isDown && pointer2.isDown) {
      const distance = Phaser.Math.Distance.Between(pointer1.x, pointer1.y, pointer2.x, pointer2.y);
      if (this.lastPinchDistance > 0 && distance > 0) {
        const scale = distance / this.lastPinchDistance;
        const midX = (pointer1.x + pointer2.x) / 2;
        const midY = (pointer1.y + pointer2.y) / 2;
        this.zoomCameraAt(this.cameras.main.zoom * scale, midX, midY);
        this.dragDistance += Math.abs(distance - this.lastPinchDistance);
      }
      this.lastPinchDistance = distance;
      this.isPanning = false;
    } else {
      this.lastPinchDistance = 0;
    }
  }

  /**
   * 以屏幕上某个点（捏合中点/鼠标光标）为锚点缩放：
   * 缩放前后，该屏幕点对应的世界坐标保持不动。
   * 实现是标准的「锚点世界坐标差值回补 scroll」手法，与相机内部矩阵无关。
   */
  private zoomCameraAt(nextZoom: number, screenX: number, screenY: number): void {
    const camera = this.cameras.main;
    const clamped = Phaser.Math.Clamp(nextZoom, CAMERA_MIN_ZOOM, CAMERA_MAX_ZOOM);
    if (clamped === camera.zoom) return;

    const before = camera.getWorldPoint(screenX, screenY);
    camera.zoom = clamped;
    const after = camera.getWorldPoint(screenX, screenY);
    camera.scrollX += before.x - after.x;
    camera.scrollY += before.y - after.y;
  }
}
