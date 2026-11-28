/**
 * KnowledgeMapScene —— 用 Phaser 渲染知识图谱的最小场景。
 *
 * Phaser 场景生命周期（先用三句话建立心智）：
 *   - preload()：加载图片/音频等外部资源；本原型全部用矢量图形，暂无资源可载；
 *   - create()：场景启动时执行一次，适合创建对象、注册输入、订阅外部状态；
 *   - update()：每一帧执行，适合处理连续状态（本例用于双指捏合缩放）。
 *
 * 分层纪律：本场景不 fetch、不直接写 Zustand。
 * 它只读 store 快照/订阅变化，并通过 bridge 发布“用户点了节点”这种意图事件。
 */
import Phaser from "phaser";
import type { KnowledgeEdge, KnowledgePoint } from "@teacher/shared";
import { gameBridge } from "../bridge";
import { useGraphStore } from "../ui/store";

interface NodeVisual {
  point: KnowledgePoint;
  x: number;
  y: number;
}

const NODE_RADIUS = 34;
const CAMERA_MIN_ZOOM = 0.45;
const CAMERA_MAX_ZOOM = 2.4;

function pointDisplayName(point: KnowledgePoint): string {
  // meta 是 JSONB，TS 只知道 unknown；展示前做最小运行时收窄。
  const name = point.meta.name;
  return typeof name === "string" && name.length > 0 ? name : point.key;
}

export class KnowledgeMapScene extends Phaser.Scene {
  private edgeGraphics?: Phaser.GameObjects.Graphics;
  private nodeObjects: Phaser.GameObjects.Arc[] = [];
  private labelObjects: Phaser.GameObjects.Text[] = [];
  private unsubscribeStore?: () => void;
  private isPanning = false;
  private dragDistance = 0;
  private lastPinchDistance = 0;
  private hasCenteredOnce = false;

  constructor() {
    // key 用于 Phaser SceneManager 内部索引；一个场景类也可以注册多个实例。
    super("KnowledgeMapScene");
  }

  create(): void {
    this.cameras.main.setBackgroundColor("#101827");

    // 初次渲染：store 可能还没加载完，此时 graph 为空也没关系。
    this.renderGraph(useGraphStore.getState().nodes, useGraphStore.getState().edges);

    // 订阅应用状态：图谱数据、选中态或“已探索”集合变化时重绘。
    // 这里故意在 Phaser 内“只读”状态；状态写回仍然发生在 React/UI 层。
    this.unsubscribeStore = useGraphStore.subscribe((state, previous) => {
      if (
        state.nodes !== previous.nodes ||
        state.edges !== previous.edges ||
        state.selectedId !== previous.selectedId ||
        state.exploredIds !== previous.exploredIds
      ) {
        this.renderGraph(state.nodes, state.edges);
      }
    });

    this.registerCameraInput();

    // React 组件卸载时会 destroy game；Phaser 再触发场景的 shutdown/destroy。
    // 在生命周期钩子里退订，避免已销毁场景继续收到 store 通知。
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
  }

  /**
   * 用确定性的环形布局摆放节点。
   * 后端当前没有坐标字段；原型先由前端派生布局。未来若教师可编辑地图坐标，
   * 坐标应成为图谱数据的一部分，而不是每次随机布局。
   */
  private layoutNodes(nodes: KnowledgePoint[]): NodeVisual[] {
    const radius = nodes.length <= 1 ? 0 : Math.max(180, 52 * nodes.length);
    return nodes.map((point, index) => {
      if (nodes.length === 1) return { point, x: 0, y: 0 };
      const angle = -Math.PI / 2 + (Math.PI * 2 * index) / nodes.length;
      return {
        point,
        x: Math.cos(angle) * radius,
        y: Math.sin(angle) * radius,
      };
    });
  }

  private renderGraph(nodes: KnowledgePoint[], edges: KnowledgeEdge[]): void {
    // 最小原型直接全量重绘。百节点量级内这很简单可靠；
    // 后续性能优化方向是对象池/增量更新，避免每帧或每次小变更重建对象。
    for (const object of this.nodeObjects) object.destroy();
    for (const object of this.labelObjects) object.destroy();
    this.edgeGraphics?.destroy();
    this.nodeObjects = [];
    this.labelObjects = [];

    const visuals = this.layoutNodes(nodes);
    const byId = new Map(visuals.map((visual) => [visual.point.id, visual]));
    const state = useGraphStore.getState();

    // ── 1. 先画边：边必须位于节点下层。 ─────────────────────────
    const graphics = this.add.graphics();
    this.edgeGraphics = graphics;
    for (const edge of edges) {
      const src = byId.get(edge.src);
      const dst = byId.get(edge.dst);
      if (!src || !dst) continue;
      // weight ∈ [0,1]，用透明度与线宽把“关联强弱”可视化。
      const alpha = 0.2 + edge.weight * 0.65;
      graphics.lineStyle(2 + edge.weight * 3, 0x7dd3fc, alpha);
      graphics.lineBetween(src.x, src.y, dst.x, dst.y);
    }

    // ── 2. 再画节点与文字。 ─────────────────────────────────────
    for (const visual of visuals) {
      const { point, x, y } = visual;
      const selected = state.selectedId === point.id;
      const explored = state.exploredIds.includes(point.id);
      const fillColor = selected ? 0xf59e0b : explored ? 0x22c55e : 0x38bdf8;

      const circle = this.add.circle(x, y, NODE_RADIUS, fillColor, 0.95);
      circle.setStrokeStyle(selected ? 5 : 3, selected ? 0xfff7ed : 0xe0f2fe, 0.95);
      circle.setInteractive({ useHandCursor: true });

      circle.on("pointerover", () => {
        gameBridge.emit("node:hover", { knowledgePointId: point.id });
        circle.setFillStyle(selected ? 0xfbbf24 : 0x67e8f9, 1);
      });
      circle.on("pointerout", () => {
        gameBridge.emit("node:hover", { knowledgePointId: null });
        circle.setFillStyle(fillColor, 0.95);
      });
      circle.on("pointerup", () => {
        // 拖拽平移时手指/鼠标也会经过节点；用位移阈值区分“点选”与“拖地图”。
        if (this.dragDistance < 10) {
          gameBridge.emit("node:select", { knowledgePointId: point.id });
        }
      });

      const label = this.add
        .text(x, y + NODE_RADIUS + 18, pointDisplayName(point), {
          color: "#e5f2ff",
          fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif",
          fontSize: "16px",
          align: "center",
        })
        .setOrigin(0.5);
      // 移动端点击目标应足够大；文本只展示，不承担输入。
      label.setInteractive({ useHandCursor: true });
      label.on("pointerup", () => {
        if (this.dragDistance < 10) {
          gameBridge.emit("node:select", { knowledgePointId: point.id });
        }
      });

      this.nodeObjects.push(circle);
      this.labelObjects.push(label);
    }

    // 只有第一次拿到非空图谱时居中；否则点选/标记已探索触发的重绘
    // 会把用户辛苦拖到的位置重置掉，地图上“跳一下”非常打断心流。
    if (!this.hasCenteredOnce && nodes.length > 0) {
      this.cameras.main.centerOn(0, 0);
      this.hasCenteredOnce = true;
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

      // 屏幕像素要除以 zoom 才是世界坐标位移；方向取反，形成“抓地图”的手感。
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
