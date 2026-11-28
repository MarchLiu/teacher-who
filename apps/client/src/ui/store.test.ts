/**
 * 学生地图 store 测试（里程碑 3）。
 *
 * 重点覆盖「乐观更新 + 失败回滚」——这是本里程碑前端最容易出错的状态机：
 *   - 成功路径：本地点亮 → 服务端确认校准；
 *   - 失败路径：本地点亮 → 服务端拒绝 → 完整回滚 + 错误消息；
 *   - 防护：非 explorable 节点不能发起、探索中禁止并发双击。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMapStore, nodeStateOf, DEMO_STUDENT_ID } from "./store";
import type { BattleQuestion, StudentMapNode } from "@teacher/shared";

function makeNode(id: number, key: string, state: StudentMapNode["state"]): StudentMapNode {
  return {
    id,
    key,
    meta: { name: key },
    state,
    exploredAt: state === "explored" ? "2026-11-28T00:00:00.000+08:00" : null,
    buildLevel: 0,
  };
}

const edge = {
  graphId: 1,
  src: 1,
  dst: 2,
  weight: 1,
  meta: {},
  start: null,
  end: null,
};

function jsonResponse(body: unknown, init?: { status?: number; statusText?: string }): Response {
  return new Response(JSON.stringify(body), {
    status: init?.status ?? 200,
    statusText: init?.statusText ?? "OK",
    headers: { "content-type": "application/json" },
  });
}

/** 构造一张最小地图：1(已点亮) ── 2(可探索) ── 3(迷雾)。 */
function seededNodes(): StudentMapNode[] {
  return [makeNode(1, "加法", "explored"), makeNode(2, "减法", "explorable"), makeNode(3, "乘法", "unexplored")];
}

function seededEdges() {
  return [
    edge,
    { ...edge, src: 2, dst: 3, weight: 0.5 },
  ];
}

describe("学生地图 Zustand store", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("loadMap 加载个人地图并写入成功状态", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        studentId: DEMO_STUDENT_ID,
        graphKey: "demo-graph",
        nodes: seededNodes(),
        edges: seededEdges(),
      }),
    );

    const store = createMapStore();
    await store.getState().loadMap();

    expect(store.getState().status).toBe("success");
    expect(store.getState().nodes).toHaveLength(3);
    expect(store.getState().edges).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledWith(`/api/students/${DEMO_STUDENT_ID}/map`);
  });

  it("HTTP 失败时进入 error 状态并保留服务端错误消息", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ error: { code: "STUDENT_NOT_FOUND", message: "学生不存在" } }, { status: 404, statusText: "Not Found" }),
    );

    const store = createMapStore();
    await store.getState().loadMap();

    expect(store.getState().status).toBe("error");
    expect(store.getState().error).toContain("学生不存在");
  });

  it("selectNode/clearSelection 管理选中态，重复选中保持幂等", () => {
    const store = createMapStore();

    store.getState().selectNode(1);
    expect(store.getState().selectedId).toBe(1);

    const reference = store.getState();
    store.getState().selectNode(1);
    expect(store.getState()).toBe(reference);

    store.getState().clearSelection();
    expect(store.getState().selectedId).toBeNull();
  });

  it("exploreNode 成功：乐观点亮 + 服务端确认后邻接节点变 explorable", async () => {
    const fetchMock = vi.mocked(fetch);
    // 服务端确认：减法点亮，乘法新解锁。
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        node: { ...makeNode(2, "减法", "explored"), exploredAt: "2026-11-28T01:00:00.000+08:00" },
        newlyExplorableIds: [3],
      }),
    );

    const store = createMapStore();
    store.setState({ nodes: seededNodes(), edges: seededEdges(), status: "success" });

    const ok = await store.getState().exploreNode(2);

    expect(ok).toBe(true);
    expect(nodeStateOf(store.getState().nodes, 2)).toBe("explored");
    expect(nodeStateOf(store.getState().nodes, 3)).toBe("explorable");
    expect(store.getState().exploringId).toBeNull();
    expect(store.getState().exploreError).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/students/${DEMO_STUDENT_ID}/explore`,
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("exploreNode 失败：完整回滚到探索前状态并暴露错误", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ error: { code: "NOT_EXPLORABLE", message: "该知识点不在可探索范围内" } }, { status: 422 }),
    );

    const store = createMapStore();
    const initialNodes = seededNodes();
    store.setState({ nodes: initialNodes, edges: seededEdges(), status: "success" });

    const ok = await store.getState().exploreNode(2);

    expect(ok).toBe(false);
    // 回滚：节点切片恢复原状（引用级别——回滚用的就是之前保存的数组）。
    expect(store.getState().nodes).toBe(initialNodes);
    expect(nodeStateOf(store.getState().nodes, 2)).toBe("explorable");
    expect(nodeStateOf(store.getState().nodes, 3)).toBe("unexplored");
    expect(store.getState().exploringId).toBeNull();
    expect(store.getState().exploreError).toContain("不在可探索范围");

    // 错误可以被用户关闭清除。
    store.getState().clearExploreError();
    expect(store.getState().exploreError).toBeNull();
  });

  it("网络异常同样回滚", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockRejectedValueOnce(new Error("network down"));

    const store = createMapStore();
    const initialNodes = seededNodes();
    store.setState({ nodes: initialNodes, edges: seededEdges(), status: "success" });

    const ok = await store.getState().exploreNode(2);
    expect(ok).toBe(false);
    expect(store.getState().nodes).toBe(initialNodes);
    expect(store.getState().exploreError).toContain("network down");
  });

  it("非 explorable 节点不能发起探索（不发请求）", async () => {
    const fetchMock = vi.mocked(fetch);
    const store = createMapStore();
    store.setState({ nodes: seededNodes(), edges: seededEdges(), status: "success" });

    // 迷雾节点 3 与已点亮节点 1 都不能被「探索」。
    expect(await store.getState().exploreNode(3)).toBe(false);
    expect(await store.getState().exploreNode(1)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("探索进行中禁止并发双击", async () => {
    const fetchMock = vi.mocked(fetch);
    // 让第一个请求悬着不 resolve，模拟慢网络。
    let resolveFirst: ((r: Response) => void) | undefined;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        }),
    );

    const store = createMapStore();
    store.setState({ nodes: seededNodes(), edges: seededEdges(), status: "success" });

    const first = store.getState().exploreNode(2);
    // 第一个还在进行中，第二个直接被拒。
    expect(await store.getState().exploreNode(2)).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveFirst?.(
      jsonResponse({ node: makeNode(2, "减法", "explored"), newlyExplorableIds: [3] }),
    );
    expect(await first).toBe(true);
  });

  it("乐观更新在请求未返回时已经点亮（即时反馈是核心体验）", async () => {
    const fetchMock = vi.mocked(fetch);
    let resolveRequest: ((r: Response) => void) | undefined;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveRequest = resolve;
        }),
    );

    const store = createMapStore();
    store.setState({ nodes: seededNodes(), edges: seededEdges(), status: "success" });

    const pending = store.getState().exploreNode(2);
    // 请求还没回来，但节点已经在本地亮起，相邻迷雾也已揭开——这就是乐观更新。
    expect(nodeStateOf(store.getState().nodes, 2)).toBe("explored");
    expect(nodeStateOf(store.getState().nodes, 3)).toBe("explorable");
    expect(store.getState().exploringId).toBe(2);

    resolveRequest?.(jsonResponse({ node: makeNode(2, "减法", "explored"), newlyExplorableIds: [3] }));
    await pending;
  });
});

// ────────────────────────────────────────────────────────────────
// 里程碑 4：战斗（答题）流程
// 重点覆盖：
//   - startBattle 拉题入会话、空题/失败进 error 态；
//   - submitBattleAnswer 答对时把服务端建设度真源回写地图节点；
//   - 答题不做乐观更新（feedback 必须等服务端）；
//   - nextBattleQuestion 循环推进、closeBattle 复位。
// ────────────────────────────────────────────────────────────────

function makeBattleQuestion(questionId: number): BattleQuestion {
  return {
    questionId,
    key: `q${questionId}`,
    content: {
      type: "choice",
      stem: "1+1=?",
      options: { A: "2", B: "3" },
      difficulty: 1,
    },
    relevance: 1,
    relevanceSource: "direct",
  };
}

function makeAnswerResult(overrides?: Partial<{
  correct: boolean;
  knowledgeId: number;
  buildLevel: number;
  state: "explored" | "developing";
}>) {
  return {
    correct: overrides?.correct ?? true,
    correctAnswer: "A",
    analysis: "解析",
    knowledgeId: overrides?.knowledgeId ?? 1,
    buildLevel: overrides?.buildLevel ?? 1,
    buildLevelCap: 5,
    state: overrides?.state ?? "developing",
    recordedToWrongBook: !(overrides?.correct ?? true),
  };
}

describe("战斗流程（里程碑 4）", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("startBattle 拉取题目并进入 answering 态", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ knowledgeId: 1, questions: [makeBattleQuestion(1), makeBattleQuestion(2)] }),
    );

    const store = createMapStore();
    const ok = await store.getState().startBattle(1);

    expect(ok).toBe(true);
    expect(store.getState().battle.phase).toBe("answering");
    expect(store.getState().battle.questions).toHaveLength(2);
    expect(store.getState().battle.knowledgeId).toBe(1);
    expect(fetchMock).toHaveBeenCalledWith(`/api/students/${DEMO_STUDENT_ID}/knowledge/1/questions`);
  });

  it("知识点无题时进入 error 态并提示", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse({ knowledgeId: 1, questions: [] }));

    const store = createMapStore();
    const ok = await store.getState().startBattle(1);

    expect(ok).toBe(false);
    expect(store.getState().battle.phase).toBe("error");
    expect(store.getState().battle.error).toContain("还没有可挑战的习题");
  });

  it("拉题网络失败进入 error 态", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockRejectedValueOnce(new Error("network down"));

    const store = createMapStore();
    expect(await store.getState().startBattle(1)).toBe(false);
    expect(store.getState().battle.phase).toBe("error");
    expect(store.getState().battle.error).toContain("network down");
  });

  it("submitBattleAnswer 答对：进入 feedback 并把服务端建设度回写地图节点", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ knowledgeId: 1, questions: [makeBattleQuestion(1)] }))
      .mockResolvedValueOnce(jsonResponse(makeAnswerResult({ correct: true, buildLevel: 3, state: "developing" })));

    const store = createMapStore();
    store.setState({ nodes: [makeNode(1, "加法", "explored")], status: "success" });
    await store.getState().startBattle(1);

    const result = await store.getState().submitBattleAnswer("A");

    expect(result?.correct).toBe(true);
    const battle = store.getState().battle;
    expect(battle.phase).toBe("feedback");
    expect(battle.correctCount).toBe(1);
    expect(battle.answeredCount).toBe(1);
    // 服务端真源回写：buildLevel 3 + 晋级 developing。
    const node = store.getState().nodes.find((n) => n.id === 1)!;
    expect(node.buildLevel).toBe(3);
    expect(node.state).toBe("developing");
  });

  it("submitBattleAnswer 答错：不回写建设度，recordedToWrongBook 为 true", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ knowledgeId: 1, questions: [makeBattleQuestion(1)] }))
      .mockResolvedValueOnce(jsonResponse(makeAnswerResult({ correct: false })));

    const store = createMapStore();
    store.setState({ nodes: [makeNode(1, "加法", "explored")], status: "success" });
    await store.getState().startBattle(1);

    const result = await store.getState().submitBattleAnswer("B");

    expect(result?.correct).toBe(false);
    expect(result?.recordedToWrongBook).toBe(true);
    expect(store.getState().battle.correctCount).toBe(0);
    // 节点不被污染：答错不改建设度。
    expect(store.getState().nodes.find((n) => n.id === 1)!.buildLevel).toBe(0);
  });

  it("答题不做乐观更新：提交未返回时保持 answering 态", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse({ knowledgeId: 1, questions: [makeBattleQuestion(1)] }));

    const store = createMapStore();
    await store.getState().startBattle(1);

    let resolveSubmit: ((r: Response) => void) | undefined;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveSubmit = resolve;
        }),
    );
    const pending = store.getState().submitBattleAnswer("A");
    // 未返回前不是 feedback——判分结论必须等真源。
    expect(store.getState().battle.phase).toBe("answering");

    resolveSubmit?.(jsonResponse(makeAnswerResult({ correct: true })));
    await pending;
    expect(store.getState().battle.phase).toBe("feedback");
  });

  it("非 answering 态不允许提交（不发请求）", async () => {
    const fetchMock = vi.mocked(fetch);
    const store = createMapStore();
    expect(await store.getState().submitBattleAnswer("A")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("nextBattleQuestion 推进到下一题并在末尾循环", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ knowledgeId: 1, questions: [makeBattleQuestion(1), makeBattleQuestion(2)] }),
      )
      // Response body 是一次性资源：多次提交必须每次新建响应（否则第二次读 body 报错）。
      .mockImplementation(() => Promise.resolve(jsonResponse(makeAnswerResult({ correct: true }))));

    const store = createMapStore();
    await store.getState().startBattle(1);
    await store.getState().submitBattleAnswer("A");

    store.getState().nextBattleQuestion();
    expect(store.getState().battle.phase).toBe("answering");
    expect(store.getState().battle.currentIndex).toBe(1);
    expect(store.getState().battle.lastResult).toBeNull();

    // 第二题答完后再推进：循环回第一题（练熟为止）。
    await store.getState().submitBattleAnswer("A");
    store.getState().nextBattleQuestion();
    expect(store.getState().battle.currentIndex).toBe(0);
  });

  it("closeBattle 复位会话", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse({ knowledgeId: 1, questions: [makeBattleQuestion(1)] }));

    const store = createMapStore();
    await store.getState().startBattle(1);
    store.getState().closeBattle();

    expect(store.getState().battle.phase).toBe("idle");
    expect(store.getState().battle.questions).toHaveLength(0);
    expect(store.getState().battle.knowledgeId).toBeNull();
  });
});
