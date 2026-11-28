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
  answerResultSchema,
  exploreResultSchema,
  knowledgeQuestionsResultSchema,
  studentMapSchema,
  type AnswerResult,
  type BattleQuestion,
  type ExplorationState,
  type KnowledgeEdge,
  type StudentMapNode,
} from "@teacher/shared";

export type MapLoadStatus = "idle" | "loading" | "success" | "error";

/**
 * 战斗（答题）界面的会话状态（里程碑 4）。
 *   phase: idle       没有战斗；
 *          loading    正在拉取该知识点的题目；
 *          answering  答题中（current 指向当前题）；
 *          feedback   已提交、展示正误与解析；
 *          error      拉题/提交失败。
 * 一次战斗只围绕一个知识点（knowledgeId）展开——「按知识点开战」。
 */
export interface BattleState {
  knowledgeId: number | null;
  phase: "idle" | "loading" | "answering" | "feedback" | "error";
  questions: BattleQuestion[];
  currentIndex: number;
  /** 最近一次判分结果（feedback 阶段展示）。 */
  lastResult: AnswerResult | null;
  /** 本次战斗的战果统计（结束时展示）。 */
  correctCount: number;
  answeredCount: number;
  error: string | null;
}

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
  battle: BattleState;
  loadMap: () => Promise<void>;
  selectNode: (id: number | null) => void;
  clearSelection: () => void;
  exploreNode: (id: number) => Promise<boolean>;
  clearExploreError: () => void;
  startBattle: (knowledgeId: number) => Promise<boolean>;
  submitBattleAnswer: (answer: string) => Promise<AnswerResult | null>;
  nextBattleQuestion: () => void;
  closeBattle: () => void;
  reset: () => void;
}

/** demo 学生固定 id：种子数据创建的第一个学生。用户系统接入后由会话身份取代。 */
export const DEMO_STUDENT_ID = 1;

const initialBattle: BattleState = {
  knowledgeId: null,
  phase: "idle",
  questions: [],
  currentIndex: 0,
  lastResult: null,
  correctCount: 0,
  answeredCount: 0,
  error: null,
};

const initialState = {
  nodes: [] as StudentMapNode[],
  edges: [] as KnowledgeEdge[],
  selectedId: null as number | null,
  exploringId: null as number | null,
  exploreError: null as string | null,
  status: "idle" as MapLoadStatus,
  error: null as string | null,
  battle: { ...initialBattle },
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

    /**
     * 开始战斗：拉取该知识点的题目（按相关度降序）。
     * 与 exploreNode 不同，这里没有乐观更新——题目内容必须等服务端下发，
     * 「无题可战」也是一种合法结果（空数组由 UI 展示）。
     */
    async startBattle(knowledgeId) {
      if (get().battle.phase === "loading") return false;
      set({ battle: { ...initialBattle, knowledgeId, phase: "loading" } });
      try {
        const payload = await fetchJson(`/api/students/${get().studentId}/knowledge/${knowledgeId}/questions`);
        const result = knowledgeQuestionsResultSchema.parse(payload);
        set({
          battle: {
            ...initialBattle,
            knowledgeId,
            questions: result.questions,
            phase: result.questions.length > 0 ? "answering" : "error",
            error: result.questions.length > 0 ? null : "这个知识点还没有可挑战的习题",
          },
        });
        return result.questions.length > 0;
      } catch (error) {
        set({
          battle: {
            ...initialBattle,
            knowledgeId,
            phase: "error",
            error: error instanceof Error ? error.message : "拉取习题失败",
          },
        });
        return false;
      }
    },

    /**
     * 提交答案：判分在服务端，响应带正误+解析+建设度。
     * 答对时同步更新地图节点的 buildLevel/state——这是「战斗推进建设」
     * 在客户端的唯一状态写入点（视觉升级由 Phaser 订阅 store 自然重绘）。
     * 答题不是幂等动作，不做乐观更新：反馈必须等真源。
     */
    async submitBattleAnswer(answer) {
      const { battle } = get();
      if (battle.phase !== "answering") return null;
      const question = battle.questions[battle.currentIndex];
      if (!question || battle.knowledgeId === null) return null;

      try {
        const payload = await fetchJson(`/api/students/${get().studentId}/answer`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            questionId: question.questionId,
            answer,
            knowledgeId: battle.knowledgeId,
          }),
        });
        const result = answerResultSchema.parse(payload);

        // 建设度回写地图节点：答对时 buildLevel/state 以服务端真源为准。
        if (result.correct) {
          set({
            nodes: get().nodes.map((node) =>
              node.id === result.knowledgeId
                ? { ...node, buildLevel: result.buildLevel, state: result.state }
                : node,
            ),
          });
        }

        set({
          battle: {
            ...get().battle,
            phase: "feedback",
            lastResult: result,
            correctCount: get().battle.correctCount + (result.correct ? 1 : 0),
            answeredCount: get().battle.answeredCount + 1,
          },
        });
        return result;
      } catch (error) {
        set({
          battle: {
            ...get().battle,
            phase: "error",
            error: error instanceof Error ? error.message : "提交答案失败",
          },
        });
        return null;
      }
    },

    /** 下一题：到末尾则循环回第一题（练熟为止，是否「通关即止」待确认）。 */
    nextBattleQuestion() {
      const { battle } = get();
      if (battle.phase !== "feedback") return;
      const nextIndex = (battle.currentIndex + 1) % Math.max(1, battle.questions.length);
      set({ battle: { ...battle, phase: "answering", currentIndex: nextIndex, lastResult: null } });
    },

    closeBattle() {
      if (get().battle.phase !== "idle") set({ battle: { ...initialBattle } });
    },

    reset() {
      set({ ...initialState, nodes: [], edges: [] });
    },
  }));
}

/** React 组件使用的 hook 单例。 */
export const useMapStore = createMapStore();
