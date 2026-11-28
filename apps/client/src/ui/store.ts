/**
 * Zustand 图谱 store —— React/UI 层的应用状态中心。
 *
 * Zustand 的三个核心心智：
 *   1. 单一 store：把「页面级共享状态」放在一个对象里，而不是散在多个组件 state；
 *   2. selector 订阅：组件只取自己需要的一小块（如 s.status），其他字段变化不触发重渲染；
 *   3. 不可变更新：set() 永远返回新对象/新数组，不原地 push/splice——
 *      这样引用变化才能精确通知订阅者，也方便理解每次状态迁移。
 *
 * 注意分层：Phaser 场景不直接调用这里的 action；
 * 它只通过 bridge 发事件，由 React 侧把事件翻译成 store 更新。
 */
import { create } from "zustand";
import {
  knowledgeEdgeSchema,
  knowledgePointSchema,
  type KnowledgeEdge,
  type KnowledgePoint,
} from "@teacher/shared";
import { z } from "zod";

export type GraphLoadStatus = "idle" | "loading" | "success" | "error";

export interface GraphState {
  /** 后端返回的知识点节点（当前原型一次加载全量；规模变大后再分页/裁剪）。 */
  nodes: KnowledgePoint[];
  /** 指定图谱中的未过期边。 */
  edges: KnowledgeEdge[];
  /** 当前被点选的知识点 id；null 表示没有选中。 */
  selectedId: number | null;
  /** 原型阶段的“已探索”只是本地内存态，不落库；用于演示交互闭环。 */
  exploredIds: number[];
  status: GraphLoadStatus;
  error: string | null;
  loadGraph: (graphKey?: string) => Promise<void>;
  selectNode: (id: number | null) => void;
  clearSelection: () => void;
  markExplored: (id: number) => void;
  reset: () => void;
}

const knowledgePointListSchema = z.array(knowledgePointSchema);
const knowledgeEdgeListSchema = z.array(knowledgeEdgeSchema);

const initialState = {
  nodes: [],
  edges: [],
  selectedId: null,
  exploredIds: [],
  status: "idle" as GraphLoadStatus,
  error: null,
};

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText}`);
  }
  return response.json() as Promise<unknown>;
}

/**
 * 工厂函数而不是只导出单例：测试可以每次创建干净 store，
 * 应用运行时则使用文件底部创建的 useGraphStore 单例。
 */
export function createGraphStore() {
  return create<GraphState>()((set, get) => ({
    ...initialState,

    async loadGraph(graphKey = "demo-graph") {
      // 不可变更新：只替换需要变化的字段，其余状态由 zustand 合并保留。
      set({ status: "loading", error: null });
      try {
        // 后端目前分别提供节点表与边表；前端在这里组合成一张图。
        const [pointsPayload, edgesPayload] = await Promise.all([
          fetchJson("/api/knowledge-points"),
          fetchJson(`/api/graphs/${encodeURIComponent(graphKey)}/edges`),
        ]);

        // 网络边界不可信：即使用 TypeScript，也必须用共享 zod schema 做一次运行时校验。
        const nodes = knowledgePointListSchema.parse(pointsPayload);
        const edges = knowledgeEdgeListSchema.parse(edgesPayload);
        set({ nodes, edges, status: "success", error: null });
      } catch (error) {
        set({
          status: "error",
          error: error instanceof Error ? error.message : "加载知识图谱失败",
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

    markExplored(id) {
      const current = get().exploredIds;
      if (current.includes(id)) return;
      // 不原地 push，而是创建新数组——这是 React 状态更新的关键习惯。
      set({ exploredIds: [...current, id] });
    },

    reset() {
      // 测试/未来切换图谱时使用。展开 initialState 生成新对象，不共享可变引用。
      set({ ...initialState, nodes: [], edges: [], exploredIds: [] });
    },
  }));
}

/** React 组件使用的 hook 单例。 */
export const useGraphStore = createGraphStore();
