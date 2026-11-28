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
const CAMERA_MIN_ZOOM = 0.45;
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

    this.registerCameraInput();

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.cleanupSubscriptions());
    this.events.once(Phaser.Scenes.Events.DESTROY, () => this.cleanupSubscriptions());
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
  }

  /**
   * 用确定性的环形布局摆放节点。
   * 后端当前没有坐标字段；原型先由前端派生布局。未来若教师可编辑地图坐标，
   * 坐标应成为图谱数据的一部分，而不是每次随机布局。
   */
  private layoutNodes(nodes: StudentMapNode[]): NodeVisual[] {
    const radius = nodes.length <= 1 ? 0 : Math.max(180, 52 * nodes.length);
    return nodes.map((node, index) => {
      if (nodes.length === 1) return { node, x: 0, y: 0 };
      const angle = -Math.PI / 2 + (Math.PI * 2 * index) / nodes.length;
      return {
        node,
        x: Math.cos(angle) * radius,
        y: Math.sin(angle) * radius,
      };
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

    // ── 1. 边：只在「两端都脱出迷雾」时显示——迷雾中的路径不可见，强化探索感。 ──
    const graphics = this.add.graphics();
    this.edgeGraphics = graphics;
    for (const edge of edges) {
      const src = byId.get(edge.src);
      const dst = byId.get(edge.dst);
      if (!src || !dst) continue;
      const srcVisible = src.node.state !== "unexplored";
      const dstVisible = dst.node.state !== "unexplored";
      if (!srcVisible || !dstVisible) continue;
      // weight ∈ [0,1]，用透明度与线宽把「关联强弱」可视化。
      const alpha = 0.15 + edge.weight * 0.5;
      graphics.lineStyle(1.5 + edge.weight * 2.5, 0x3b82f6, alpha);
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

      const circle = this.add.circle(x, y, NODE_RADIUS, fillColor, fillAlpha);
      if (selected) {
        circle.setStrokeStyle(4, COLORS.selectedRing, 1);
      }
      circle.setInteractive({ useHandCursor: node.state !== "unexplored" });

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
      const labelText = node.state === "unexplored" ? "？" : nodeDisplayName(node);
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

    if (!this.hasCenteredOnce && nodes.length > 0) {
      this.cameras.main.centerOn(0, 0);
      this.hasCenteredOnce = true;
    }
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

    // PC 滚轮缩放；移动端双指缩放见 update() 中的 handlePinchZoom。
    this.input.on(
      "wheel",
      (
        _pointer: Phaser.Input.Pointer,
        _gameObjects: unknown,
        _deltaX: number,
        deltaY: number,
      ) => {
        const zoomFactor = deltaY > 0 ? 0.9 : 1.1;
        this.zoomCamera(camera.zoom * zoomFactor);
      },
    );
  }

  /** 双指捏合缩放：连续输入放在 update 中处理，比事件回调更直观。 */
  private handlePinchZoom(): void {
    const pointer1 = this.input.pointer1;
    const pointer2 = this.input.pointer2;

    if (pointer1.isDown && pointer2.isDown) {
      const distance = Phaser.Math.Distance.Between(pointer1.x, pointer1.y, pointer2.x, pointer2.y);
      if (this.lastPinchDistance > 0) {
        const scale = distance / this.lastPinchDistance;
        this.zoomCamera(this.cameras.main.zoom * scale);
        this.dragDistance += Math.abs(distance - this.lastPinchDistance);
      }
      this.lastPinchDistance = distance;
      this.isPanning = false;
    } else {
      this.lastPinchDistance = 0;
    }
  }

  private zoomCamera(nextZoom: number): void {
    const camera = this.cameras.main;
    camera.zoom = Phaser.Math.Clamp(nextZoom, CAMERA_MIN_ZOOM, CAMERA_MAX_ZOOM);
  }
}
