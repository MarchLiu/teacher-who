/**
 * Zustand 学生地图 store —— React/UI 层的应用状态中心（里程碑 3）。
 *
 * 与里程碑 2 的「全量图谱 store」相比，本版的两个质变：
 *   1. 视角从「教师全图」切换为「学生个人地图」：
 *      节点自带探索状态（unexplored/explorable/explored/...），数据来自
 *      GET /api/students/:id/map，不再拼装裸节点表+裸边表。
 *   2. 探索动作有服务端真源：exploreNode 走「乐观更新 + 失败回滚」模式——
 *      先本地点亮让学生感到即时反馈，服务端拒绝时恢复原状并露出错误。
 *
 * 乐观更新为什么值得？
 *   探索是学生最高频的正反馈动作，哪怕 200ms 的等待都会削弱「点亮」的爽感。
 *   而回滚成本很低：状态机是幂等可重建的，恢复旧切片即可。
 *   注意纪律：只有「可推导、可重建」的状态适合乐观更新；
 *   涉及积分/货币等不可见副作用的动作不应这样做。
 */
import { create } from "zustand";
import {
  exploreResultSchema,
  studentMapSchema,
  type ExplorationState,
  type KnowledgeEdge,
  type StudentMapNode,
} from "@teacher/shared";

export type MapLoadStatus = "idle" | "loading" | "success" | "error";

export interface StudentMapState {
  /** 当前学生 id。用户系统未建，固定为种子的 demo 学生（id=1，见 seed.sql）。 */
  studentId: number;
  /** 个人地图节点（含每个节点的探索状态）。 */
  nodes: StudentMapNode[];
  edges: KnowledgeEdge[];
  /** 当前被点选的知识点 id；null 表示没有选中。 */
  selectedId: number | null;
  /** 正在探索中的节点 id（用于按钮 loading 态与禁止并发双击）。 */
  exploringId: number | null;
  /** 最近一次探索失败的错误消息（面板展示后由用户关闭清除）。 */
  exploreError: string | null;
  status: MapLoadStatus;
  error: string | null;
  loadMap: () => Promise<void>;
  selectNode: (id: number | null) => void;
  clearSelection: () => void;
  exploreNode: (id: number) => Promise<boolean>;
  clearExploreError: () => void;
  reset: () => void;
}

/** demo 学生固定 id：种子数据创建的第一个学生。用户系统接入后由会话身份取代。 */
export const DEMO_STUDENT_ID = 1;

const initialState = {
  nodes: [] as StudentMapNode[],
  edges: [] as KnowledgeEdge[],
  selectedId: null as number | null,
  exploringId: null as number | null,
  exploreError: null as string | null,
  status: "idle" as MapLoadStatus,
  error: null as string | null,
};

async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  // init 为空时不传第二参：避免显式 undefined 干扰调用方（也让 fetch 单参语义更清晰）。
  const response = init ? await fetch(url, init) : await fetch(url);
  if (!response.ok) {
    // 错误响应里也尽量带上服务端给的机器可读码/消息，方便面板展示。
    let detail = `HTTP ${response.status} ${response.statusText}`;
    try {
      const body = (await response.json()) as { error?: { message?: string } };
      if (body.error?.message) detail = body.error.message;
    } catch {
      // 非 JSON 错误体就用状态行，不影响主流程。
    }
    throw new Error(detail);
  }
  return response.json() as Promise<unknown>;
}

/** 查询单个节点的探索状态；节点不存在时按迷雾处理。 */
export function nodeStateOf(nodes: StudentMapNode[], id: number): ExplorationState {
  return nodes.find((n) => n.id === id)?.state ?? "unexplored";
}

/**
 * 工厂函数而不是只导出单例：测试可以每次创建干净 store，
 * 应用运行时则使用文件底部创建的 useMapStore 单例。
 */
export function createMapStore() {
  return create<StudentMapState>()((set, get) => ({
    studentId: DEMO_STUDENT_ID,
    ...initialState,

    async loadMap() {
      set({ status: "loading", error: null });
      try {
        const payload = await fetchJson(`/api/students/${get().studentId}/map`);
        // 网络边界不可信：用共享 zod schema 做运行时校验，脏数据在这里就被拦住。
        const map = studentMapSchema.parse(payload);
        set({ nodes: map.nodes, edges: map.edges, status: "success", error: null });
      } catch (error) {
        set({
          status: "error",
          error: error instanceof Error ? error.message : "加载个人地图失败",
        });
      }
    },

    selectNode(id) {
      // 幂等：重复选中同一个节点时不产生新状态，避免无意义重渲染。
      if (get().selectedId === id) return;
      set({ selectedId: id });
    },

    clearSelection() {
      if (get().selectedId !== null) set({ selectedId: null });
    },

    async exploreNode(id) {
      const state = get();
      // 并发双击防护：探索中的节点不允许再次发起。
      if (state.exploringId !== null) return false;
      const target = state.nodes.find((n) => n.id === id);
      if (!target || target.state !== "explorable") return false;

      // ── 乐观更新：先假设成功，立刻点亮 + 揭开相邻迷雾。 ──────────
      // 保存旧切片用于回滚；数组元素是不可变替换，不涉及深层拷贝问题。
      const previousNodes = state.nodes;
      const optimisticNodes = state.nodes.map((node) => {
        if (node.id === id) {
          return { ...node, state: "explored" as const, exploredAt: new Date().toISOString() };
        }
        // 相邻节点的 explorable 推导需要边信息；这里做与服务端一致的无向邻接。
        const adjacent = state.edges.some(
          (edge) =>
            edge.weight > 0 &&
            ((edge.src === id && edge.dst === node.id) || (edge.dst === id && edge.src === node.id)),
        );
        if (adjacent && node.state === "unexplored") {
          return { ...node, state: "explorable" as const };
        }
        return node;
      });
      set({ nodes: optimisticNodes, exploringId: id, exploreError: null });

      try {
        const payload = await fetchJson(`/api/students/${get().studentId}/explore`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ knowledgeId: id }),
        });
        const result = exploreResultSchema.parse(payload);
        // ── 服务端确认：以真源为准校准（修正乐观推导与服务端规则的任何偏差）。─
        const confirmedNodes = get().nodes.map((node) => {
          if (node.id === result.node.id) return result.node;
          if (result.newlyExplorableIds.includes(node.id) && node.state === "unexplored") {
            return { ...node, state: "explorable" as const };
          }
          return node;
        });
        set({ nodes: confirmedNodes, exploringId: null });
        return true;
      } catch (error) {
        // ── 失败回滚：恢复探索前的完整节点切片，并把错误露给学生。 ──
        set({
          nodes: previousNodes,
          exploringId: null,
          exploreError: error instanceof Error ? error.message : "探索失败，请稍后再试",
        });
        return false;
      }
    },

    clearExploreError() {
      if (get().exploreError !== null) set({ exploreError: null });
    },

    reset() {
      set({ ...initialState, nodes: [], edges: [] });
    },
  }));
}

/** React 组件使用的 hook 单例。 */
export const useMapStore = createMapStore();
