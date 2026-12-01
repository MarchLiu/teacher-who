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
import { apiFetch } from "../lib/api";
import { useAuthStore } from "./auth-store";
import {
  answerResultSchema,
  exploreResultSchema,
  knowledgeQuestionsResultSchema,
  reviewResultSchema,
  studentMapSchema,
  wrongQuestionsResultSchema,
  type AnswerResult,
  type BattleErrorKind,
  type BattleQuestion,
  type ExplorationState,
  type KnowledgeEdge,
  type StudentMapNode,
  type WrongQuestionEntry,
  type WrongQuestionStats,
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
  /**
   * 战斗模式：
   *   battle 常规战斗——POST /answer，答对推进建设度；
   *   review  错题重练——POST /wrong-questions/review，答对只销账不加建设度
   *           （待确认：教师可能希望重练也有奖励，见 server battle/service.ts）。
   */
  mode: "battle" | "review";
  phase: "idle" | "loading" | "answering" | "feedback" | "error";
  questions: BattleQuestion[];
  currentIndex: number;
  /** 最近一次判分结果（feedback 阶段展示）。 */
  lastResult: AnswerResult | null;
  /** 本次战斗的战果统计（结束时展示）。 */
  correctCount: number;
  answeredCount: number;
  error: string | null;
  /**
   * 错误形态（B 方案容错降级，类型在 @teacher/shared 冻结）：
   *   fatal       拉题失败/无题可战——只能结束战斗；
   *   recoverable 提交途中网络错误/5xx——保留当前题，可重试/跳过/结束。
   * 仅 phase=error 时有意义；业务拒绝（404/422）不进 error 态（见 notice/skipped）。
   */
  errorKind: BattleErrorKind | null;
  /** 本场被跳过的题（业务拒绝自动跳过 + 学生手动跳过），用于战报与 UI 标记。 */
  skippedQuestionIds: number[];
  /** 一次性 inline 提示（如「本题数据异常，已跳过」），下一动作时清除。 */
  notice: string | null;
  /** 网络错误时暂存的待重试答案——「重试」按钮直接重发，不必让学生重新输入。 */
  pendingAnswer: string | null;
}

/**
 * 错题本状态（里程碑 5）。
 *   entries/stats 由 GET /wrong-questions 一次下发（统计与列表同源，见服务端注释）；
 *   panelOpen 控制全局错题本面板开合；
 *   expanded 记录展开的题目（questionId:knowledgeId 复合键——同一题可在不同
 *   知识点语境下各有一条错题记录）。
 */
export interface WrongBookState {
  status: MapLoadStatus;
  entries: WrongQuestionEntry[];
  stats: WrongQuestionStats | null;
  panelOpen: boolean;
  /** 知识点局部视图过滤（spec：知识点局部错题本）；null = 全局视图。 */
  filterKnowledgeId: number | null;
  expanded: string[];
  error: string | null;
}

export interface StudentMapState {
  /** 当前学生 id——登录学生的 user.id，由 App 在身份就绪后写入（里程碑 6）。 */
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
  wrongBook: WrongBookState;
  /**
   * 相机聚焦请求（里程碑 9）：{ nodeId, nonce }。
   * nonce 单调递增——同一节点连续两次聚焦也能被订阅者区分。
   * Phaser 场景订阅 nonce 变化后把节点平移到屏幕中央（不改缩放）。
   * 用 store 字段而不是事件桥：聚焦是「应用状态驱动的导航意图」，
   * 且深链/战斗收尾都可能发生在没有 React 组件在场的路径上。
   */
  focusRequest: { nodeId: number; nonce: number } | null;
  loadMap: () => Promise<void>;
  selectNode: (id: number | null) => void;
  clearSelection: () => void;
  /** 请求相机聚焦到指定节点（深链定位、战斗收尾回归）。 */
  requestFocus: (nodeId: number) => void;
  exploreNode: (id: number) => Promise<boolean>;
  clearExploreError: () => void;
  startBattle: (knowledgeId: number) => Promise<boolean>;
  /** 深链直开战斗：以服务端下发的完整出题列表发起，但跳过拉题请求（里程碑 9）。 */
  startBattleWithQuestions: (knowledgeId: number, questions: BattleQuestion[], mode?: "battle" | "review") => boolean;
  submitBattleAnswer: (answer: string) => Promise<AnswerResult | null>;
  /** 下一题；练完一轮（末题）即结束战斗并回归地图节点。返回 true 表示本轮已收官。 */
  nextBattleQuestion: () => boolean;
  /** 网络错误后的「重试」：重发暂存的 pendingAnswer（无暂存时仅恢复 answering 态）。 */
  retryPendingAnswer: () => Promise<AnswerResult | null>;
  /** 跳过当前题：标记 skipped 并推进——业务拒绝自动调用，学生也可手动触发。 */
  skipBattleQuestion: () => void;
  /** 一轮练习收官：结束战斗、选中并聚焦当前知识点（里程碑 9）。 */
  finishBattleRound: () => void;
  closeBattle: () => void;
  loadWrongBook: () => Promise<void>;
  openWrongBook: () => void;
  /** 从知识点详情面板进入：只看该知识点的局部错题（spec 局部错题本）。 */
  openWrongBookForKnowledge: (knowledgeId: number) => void;
  clearWrongBookFilter: () => void;
  closeWrongBook: () => void;
  toggleWrongEntry: (compositeKey: string) => void;
  /** 错题重练：以单题战斗形式发起（复用答题 UI），答对即销账。 */
  startReview: (questionId: number, knowledgeId: number) => boolean;
  reset: () => void;
}

/** 学生 id 占位：未登录时的默认值，登录后被真实 user.id 覆盖。
 *  保留导出仅为兼容既有测试引用；新代码不应依赖它。 */
export const DEMO_STUDENT_ID = 1;

const initialBattle: BattleState = {
  knowledgeId: null,
  mode: "battle",
  phase: "idle",
  questions: [],
  currentIndex: 0,
  lastResult: null,
  correctCount: 0,
  answeredCount: 0,
  error: null,
  errorKind: null,
  skippedQuestionIds: [],
  notice: null,
  pendingAnswer: null,
};

const initialWrongBook: WrongBookState = {
  status: "idle",
  entries: [],
  stats: null,
  panelOpen: false,
  filterKnowledgeId: null,
  expanded: [],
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
  focusRequest: null as { nodeId: number; nonce: number } | null,
  battle: { ...initialBattle },
  wrongBook: { ...initialWrongBook },
};

async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  // 里程碑 6：所有 API 调用必须带凭证（httpOnly cookie）。
  // credentials: "same-origin" 让同源请求自动携带 cookie，跨源不带（防泄漏）。
  const withCredentials: RequestInit = { credentials: "same-origin", ...(init ?? {}) };
  const response = await fetch(url, withCredentials);
  // 401 全会话级语义：token 过期/用户被删/密钥轮换——降级回登录页。
  // 集中在这里处理，调用点不需要各自判断（auth-store.handleUnauthorized 有幂等守卫）。
  if (response.status === 401) {
    useAuthStore.getState().handleUnauthorized();
  }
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
 * 从 entries 纯函数折叠统计——与服务端 summarizeWrongQuestions 同规则。
 * 客户端在销账回写后用它保持「统计与列表同源」，不必等下一次全量拉取。
 */
export function foldWrongEntries(entries: WrongQuestionEntry[]): WrongQuestionStats {
  const byKnowledgeMap = new Map<number, { knowledgeKey: string; knowledgeName: string; unresolved: number; resolved: number }>();
  let unresolved = 0;
  let resolved = 0;
  for (const entry of entries) {
    const bucket = byKnowledgeMap.get(entry.knowledgeId) ?? {
      knowledgeKey: entry.knowledgeKey,
      knowledgeName: entry.knowledgeName,
      unresolved: 0,
      resolved: 0,
    };
    if (entry.unresolved) {
      bucket.unresolved += 1;
      unresolved += 1;
    } else {
      bucket.resolved += 1;
      resolved += 1;
    }
    byKnowledgeMap.set(entry.knowledgeId, bucket);
  }
  return {
    total: entries.length,
    unresolved,
    resolved,
    byKnowledge: [...byKnowledgeMap.entries()]
      .map(([knowledgeId, bucket]) => ({ knowledgeId, ...bucket }))
      .sort((a, b) => b.unresolved - a.unresolved || a.knowledgeId - b.knowledgeId),
  };
}

/** 错题条目的复合键：同一题可在不同知识点语境下各有记录。 */
export function wrongEntryKey(entry: Pick<WrongQuestionEntry, "questionId" | "knowledgeId">): string {
  return `${entry.questionId}:${entry.knowledgeId}`;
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

    requestFocus(nodeId) {
      const previous = get().focusRequest;
      set({ focusRequest: { nodeId, nonce: (previous?.nonce ?? 0) + 1 } });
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
      set({ battle: { ...initialBattle, mode: "battle", knowledgeId, phase: "loading" } });
      try {
        const payload = await fetchJson(`/api/students/${get().studentId}/knowledge/${knowledgeId}/questions`);
        const result = knowledgeQuestionsResultSchema.parse(payload);
        set({
          battle: {
            ...initialBattle,
            knowledgeId,
            questions: result.questions,
            phase: result.questions.length > 0 ? "answering" : "error",
            errorKind: result.questions.length > 0 ? null : "fatal",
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
            errorKind: "fatal",
            error: error instanceof Error ? error.message : "拉取习题失败",
          },
        });
        return false;
      }
    },

    /**
     * 深链直开战斗（里程碑 9：/questions/:id 进入指定习题）。
     * 与 startBattle 的差异：题目列表由调用方（深链编排）直接供给——
     * 深链目标是一道指定习题，不是「该知识点的整场出题」，
     * 因此跳过拉题请求，直接以单题会话进入 answering。
     */
    startBattleWithQuestions(knowledgeId, questions, mode = "battle") {
      if (get().battle.phase !== "idle") return false;
      if (questions.length === 0) return false;
      set({
        battle: {
          ...initialBattle,
          mode,
          knowledgeId,
          phase: "answering",
          questions,
        },
      });
      return true;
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

      const isReview = battle.mode === "review";
      try {
        // 重练与常规战斗分流：端点不同、副作用不同（重练答对只销账不加建设度）。
        // 传输入口用 apiFetch 而不是 fetchJson：错误分类（业务 4xx vs 网络/5xx）
        // 是降级策略的依据，throw 风格会把状态码信息丢掉。
        const response = await apiFetch(
          isReview
            ? `/api/students/${get().studentId}/wrong-questions/review`
            : `/api/students/${get().studentId}/answer`,
          {
            method: "POST",
            body: {
              questionId: question.questionId,
              answer,
              knowledgeId: battle.knowledgeId,
            },
          },
        );

        if (!response.ok) {
          // ── B 方案：按错误形态分流，不再一律推入 fatal error ──────────
          // 业务拒绝（404/422，服务端明确说不）：不是网络问题，重试无意义。
          // 不覆写战斗状态——标记本题 skipped、inline 提示、自动推进到下一题，
          // 战斗流程不中断（原 bug：间接题 404 直接终结整场战斗）。
          if (response.status >= 400 && response.status < 500 && response.status !== 401) {
            get().skipBattleQuestion();
            set({
              battle: {
                ...get().battle,
                notice: "本题数据异常，已跳过",
              },
            });
            return null;
          }
          // 网络错误/5xx/超时（status 0 = 网络连接失败）：保留当前题与答案，
          // 进入可恢复错误态——学生可选择重试/跳过/结束（BattleOverlay 三选项）。
          // 带 pgCode 的 5xx 是数据库确定性报错（PG SQLSTATE），与「请求根本没送达」
          // 的网络异常不同：仍允许学生跳过/结束，但文案必须明确「重试可能无效」。
          const pgDeterministicError = response.status >= 500 && response.pgCode !== null;
          set({
            battle: {
              ...get().battle,
              phase: "error",
              errorKind: "recoverable",
              error: pgDeterministicError
                ? `系统错误（${response.pgCode}），重试可能无效`
                : response.message ?? "网络异常，提交未完成",
              pendingAnswer: answer,
            },
          });
          return null;
        }

        const payload = response.data;

        // 两个端点的响应字段是超集关系：review 多 resolved/buildLevelAdvanced，
        // answer 多 state。计分规则 v1 起重练与战斗同一套计分（响应带真实
        // buildLevel/buildLevelGain/scoring）——统一收敛到 AnswerResult 形状驱动 feedback UI。
        let result: AnswerResult;
        if (isReview) {
          const review = reviewResultSchema.parse(payload);
          const node = get().nodes.find((n) => n.id === review.knowledgeId);
          result = {
            correct: review.correct,
            correctAnswer: review.correctAnswer,
            analysis: review.analysis,
            knowledgeId: review.knowledgeId,
            buildLevel: review.buildLevel,
            buildLevelCap: 5,
            buildLevelGain: review.buildLevelGain,
            scoring: review.scoring,
            state: node?.state ?? "unexplored",
            recordedToWrongBook: !review.correct,
          };
          // 建设度回写地图节点：重练答对推进时用服务端真源（与战斗答对同规则）。
          if (review.correct && review.buildLevelAdvanced) {
            set({
              nodes: get().nodes.map((n) =>
                n.id === review.knowledgeId
                  ? { ...n, buildLevel: review.buildLevel, state: n.state === "explored" ? "developing" : n.state }
                  : n,
              ),
            });
          }
          // 销账回写：答对时本知识点语境的该题条目立即标记已解决——
          // 统计同步折叠（与服务端 summarizeWrongQuestions 同规则，保持同源一致）。
          if (review.correct) {
            const entries = get().wrongBook.entries.map((entry) =>
              entry.questionId === question.questionId && entry.knowledgeId === review.knowledgeId
                ? { ...entry, unresolved: false }
                : entry,
            );
            set({
              wrongBook: {
                ...get().wrongBook,
                entries,
                stats: foldWrongEntries(entries),
              },
            });
          }
        } else {
          result = answerResultSchema.parse(payload);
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
        }

        set({
          battle: {
            ...get().battle,
            phase: "feedback",
            lastResult: result,
            correctCount: get().battle.correctCount + (result.correct ? 1 : 0),
            answeredCount: get().battle.answeredCount + 1,
            notice: null,
          },
        });
        return result;
      } catch (error) {
        // 到这里只剩 zod 契约校验失败等意外异常（网络错误已在上面分流）——
        // 契约破坏不是学生能恢复的，按 fatal 处理。
        set({
          battle: {
            ...get().battle,
            phase: "error",
            errorKind: "fatal",
            error: error instanceof Error ? error.message : "提交答案失败",
          },
        });
        return null;
      }
    },

    /**
     * 下一题（里程碑 9 改：一轮练完即收官，不再循环重置）。
     *
     * 规则：
     *   - battle 模式（多题练习）：到达末题后「完成本轮」结束战斗——
     *     关闭覆盖层、选中当前知识点并请求相机聚焦，学生回到地图上
     *     「正在修炼的那个城市」。旧行为是取模循环回第一题，练满 10 道
     *     后「回到最初」，轮次边界完全丢失；
     *   - review 模式（单题错题重练）：保持循环语义——「再试一次」依赖
     *     取模回到唯一的题目；重练的正确出口本来就是「返回错题本」按钮。
     * 返回 true 表示本轮已收官（调用方/UI 可据此区分「推进」与「结束」）。
     */
    nextBattleQuestion() {
      const { battle } = get();
      if (battle.phase !== "feedback") return false;
      const isLast = battle.currentIndex + 1 >= battle.questions.length;
      if (isLast && battle.mode === "battle") {
        get().finishBattleRound();
        return true;
      }
      const nextIndex = (battle.currentIndex + 1) % Math.max(1, battle.questions.length);
      set({ battle: { ...battle, phase: "answering", currentIndex: nextIndex, lastResult: null } });
      return false;
    },

    /**
     * 一轮练习收官：结束战斗并回到地图上的当前知识点。
     * 复用 closeBattle 的错题本刷新纪律（答错新增/答对销账都是派生数据），
     * 再叠加两件导航动作：选中该知识点（详情面板展开）+ 相机聚焦。
     */
    finishBattleRound() {
      const { battle } = get();
      if (battle.phase === "idle") return;
      const knowledgeId = battle.knowledgeId;
      const answered = battle.answeredCount;
      const mode = battle.mode;
      set({ battle: { ...initialBattle } });
      if (answered > 0 && mode === "battle") void get().loadWrongBook();
      if (knowledgeId !== null) {
        get().selectNode(knowledgeId);
        get().requestFocus(knowledgeId);
      }
    },

    /**
     * 网络错误后的「重试」：恢复 answering 态并重发暂存的答案。
     * 无暂存答案时只恢复答题态（学生手动重新作答），保证按钮永远有出路。
     */
    async retryPendingAnswer() {
      const { battle } = get();
      if (battle.phase !== "error" || battle.errorKind !== "recoverable") return null;
      const pending = battle.pendingAnswer;
      // 先恢复 answering——submitBattleAnswer 只在该态受理。
      set({ battle: { ...get().battle, phase: "answering", error: null, errorKind: null, pendingAnswer: null } });
      if (pending === null) return null;
      return get().submitBattleAnswer(pending);
    },

    /**
     * 跳过当前题：标记 skipped 并推进到下一题（循环逻辑与 nextBattleQuestion 一致）。
     * 两个入口：业务拒绝时 submitBattleAnswer 自动调用；recoverable error
     * 或 answering 态下学生手动点「跳过本题」。不计入 answeredCount——
     * 跳过的题没有作答事实，战绩统计只反映真实作答。
     */
    skipBattleQuestion() {
      const { battle } = get();
      if (battle.phase !== "answering" && battle.phase !== "error") return;
      const question = battle.questions[battle.currentIndex];
      if (!question || battle.questions.length === 0) return;
      const skipped = battle.skippedQuestionIds.includes(question.questionId)
        ? battle.skippedQuestionIds
        : [...battle.skippedQuestionIds, question.questionId];
      // 末题跳过（battle 模式）：没有下一题可推进，本轮直接收官——
      // 与 nextBattleQuestion 的末题规则同构，避免「最后一题被跳过后回到第一题」。
      const isLast = battle.currentIndex + 1 >= battle.questions.length;
      if (isLast && battle.mode === "battle") {
        // 先落 skipped 标记再收官，战绩统计不丢失本题信息。
        set({ battle: { ...battle, skippedQuestionIds: skipped } });
        get().finishBattleRound();
        return;
      }
      const nextIndex = (battle.currentIndex + 1) % battle.questions.length;
      set({
        battle: {
          ...battle,
          phase: "answering",
          currentIndex: nextIndex,
          lastResult: null,
          error: null,
          errorKind: null,
          pendingAnswer: null,
          skippedQuestionIds: skipped,
        },
      });
    },

    closeBattle() {
      if (get().battle.phase === "idle") return;
      const answered = get().battle.answeredCount;
      const mode = get().battle.mode;
      set({ battle: { ...initialBattle } });
      // 常规战斗的作答会改变错题派生（答错新增、重练外的答对也可能销账）；
      // 重练模式的销账已在 submitBattleAnswer 本地回写，不重复拉取。
      if (answered > 0 && mode === "battle") void get().loadWrongBook();
    },

    /** 拉取全局错题本（统计随列表一次下发）。知识点局部视图由面板前端过滤。 */
    async loadWrongBook() {
      set({ wrongBook: { ...get().wrongBook, status: "loading", error: null } });
      try {
        const payload = await fetchJson(`/api/students/${get().studentId}/wrong-questions`);
        const result = wrongQuestionsResultSchema.parse(payload);
        set({
          wrongBook: { ...get().wrongBook, entries: result.entries, stats: result.stats, status: "success", error: null },
        });
      } catch (error) {
        set({
          wrongBook: {
            ...get().wrongBook,
            status: "error",
            error: error instanceof Error ? error.message : "加载错题本失败",
          },
        });
      }
    },

    openWrongBook() {
      set({ wrongBook: { ...get().wrongBook, panelOpen: true, filterKnowledgeId: null } });
      // 每次打开都刷新——错题本是派生数据，战斗/重练在别的入口也会改变它。
      void get().loadWrongBook();
    },

    openWrongBookForKnowledge(knowledgeId) {
      set({ wrongBook: { ...get().wrongBook, panelOpen: true, filterKnowledgeId: knowledgeId } });
      void get().loadWrongBook();
    },

    clearWrongBookFilter() {
      if (get().wrongBook.filterKnowledgeId !== null) {
        set({ wrongBook: { ...get().wrongBook, filterKnowledgeId: null } });
      }
    },

    closeWrongBook() {
      set({ wrongBook: { ...get().wrongBook, panelOpen: false } });
    },

    toggleWrongEntry(compositeKey) {
      const expanded = get().wrongBook.expanded;
      set({
        wrongBook: {
          ...get().wrongBook,
          expanded: expanded.includes(compositeKey)
            ? expanded.filter((key) => key !== compositeKey)
            : [...expanded, compositeKey],
        },
      });
    },

    /**
     * 发起错题重练：单题战斗（复用 BattleOverlay 答题交互）。
     * 题目素材直接取错题本条目（学生本来就能在错题本看到解析，无保密问题），
     * 但 strip 掉答案/解析以复用出题形状。
     * 返回 false 表示没找到对应错题条目（调用方不应发生）。
     */
    startReview(questionId, knowledgeId) {
      if (get().battle.phase !== "idle") return false;
      const entry = get().wrongBook.entries.find(
        (candidate) => candidate.questionId === questionId && candidate.knowledgeId === knowledgeId,
      );
      if (!entry) return false;
      const { answer: _answer, analysis: _analysis, ...publicContent } = entry.content;
      set({
        battle: {
          ...initialBattle,
          mode: "review",
          knowledgeId,
          phase: "answering",
          questions: [
            {
              questionId,
              key: entry.key,
              content: publicContent,
              relevance: 1,
              relevanceSource: "direct",
            },
          ],
        },
        // 重练时收起错题本面板——答题覆盖层需要全屏专注。
        wrongBook: { ...get().wrongBook, panelOpen: false },
      });
      return true;
    },

    reset() {
      set({ ...initialState, nodes: [], edges: [] });
    },
  }));
}

/** React 组件使用的 hook 单例。 */
export const useMapStore = createMapStore();
