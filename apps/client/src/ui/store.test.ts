/**
 * 学生地图 store 测试（里程碑 3）。
 *
 * 重点覆盖「乐观更新 + 失败回滚」——这是本里程碑前端最容易出错的状态机：
 *   - 成功路径：本地点亮 → 服务端确认校准；
 *   - 失败路径：本地点亮 → 服务端拒绝 → 完整回滚 + 错误消息；
 *   - 防护：非 explorable 节点不能发起、探索中禁止并发双击。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMapStore, nodeStateOf, foldWrongEntries, wrongEntryKey, DEMO_STUDENT_ID } from "./store";
import type { BattleQuestion, StudentMapNode, WrongQuestionEntry } from "@teacher/shared";

function makeNode(id: number, key: string, state: StudentMapNode["state"]): StudentMapNode {
  return {
    id,
    key,
    meta: { name: key },
    state,
    exploredAt: state === "explored" ? "2026-11-28T00:00:00.000+08:00" : null,
    buildLevel: 0,
    practiceCorrect: 0,
    practiceTotal: 0,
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
    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/students/${DEMO_STUDENT_ID}/map`);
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
    buildLevelGain: overrides?.correct ?? true ? 1 : 0,
    scoring: overrides?.correct ?? true ? { relevanceEffective: 1, decayFactor: 1, correctCount: 1 } : null,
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
    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/students/${DEMO_STUDENT_ID}/knowledge/1/questions`);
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

  it("nextBattleQuestion 推进到下一题；末题后收官结束练习（里程碑 9）", async () => {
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

    expect(store.getState().nextBattleQuestion()).toBe(false);
    expect(store.getState().battle.phase).toBe("answering");
    expect(store.getState().battle.currentIndex).toBe(1);
    expect(store.getState().battle.lastResult).toBeNull();

    // 第二题（末题）答完后再推进：本轮收官——战斗关闭、不再循环回第一题。
    await store.getState().submitBattleAnswer("A");
    expect(store.getState().nextBattleQuestion()).toBe(true);
    expect(store.getState().battle.phase).toBe("idle");
  });

  it("一轮收官后回到地图节点：选中 + 相机聚焦请求（里程碑 9）", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ knowledgeId: 1, questions: [makeBattleQuestion(1)] }))
      .mockImplementation(() => Promise.resolve(jsonResponse(makeAnswerResult({ correct: true }))));

    const store = createMapStore();
    await store.getState().startBattle(1);
    await store.getState().submitBattleAnswer("A");

    const finished = store.getState().nextBattleQuestion();
    expect(finished).toBe(true);
    // 收官三件套：战斗关闭、选中当前知识点、发出相机聚焦请求。
    expect(store.getState().battle.phase).toBe("idle");
    expect(store.getState().selectedId).toBe(1);
    expect(store.getState().focusRequest?.nodeId).toBe(1);
    const nonce = store.getState().focusRequest?.nonce ?? 0;
    expect(nonce).toBeGreaterThan(0);

    // 再次聚焦同一节点：nonce 单调递增，订阅者仍能区分。
    store.getState().requestFocus(1);
    expect(store.getState().focusRequest?.nonce).toBe(nonce + 1);
  });

  it("末题跳过同样收官（里程碑 9）", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ knowledgeId: 1, questions: [makeBattleQuestion(1), makeBattleQuestion(2)] }),
    );

    const store = createMapStore();
    await store.getState().startBattle(1);

    // 第一题跳过：正常推进到第二题。
    store.getState().skipBattleQuestion();
    expect(store.getState().battle.phase).toBe("answering");
    expect(store.getState().battle.currentIndex).toBe(1);
    expect(store.getState().battle.skippedQuestionIds).toEqual([1]);

    // 末题跳过：没有下一题可去——本轮直接收官。
    store.getState().skipBattleQuestion();
    expect(store.getState().battle.phase).toBe("idle");
    expect(store.getState().selectedId).toBe(1);
    expect(store.getState().focusRequest?.nodeId).toBe(1);
  });

  it("review 模式保持循环语义（重练「再试一次」依赖回到本题）", async () => {
    const store = createMapStore();
    // 直接构造单题重练会话（绕过错题本拉取——startReview 的行为由专项测试覆盖）。
    const started = store.getState().startBattleWithQuestions(1, [makeBattleQuestion(1)], "review");
    expect(started).toBe(true);

    // review 模式末题推进：仍然循环回本题（返回 false = 未收官）。
    store.setState({
      battle: { ...store.getState().battle, phase: "feedback" },
    });
    expect(store.getState().nextBattleQuestion()).toBe(false);
    expect(store.getState().battle.phase).toBe("answering");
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

// ────────────────────────────────────────────────────────────────
// 里程碑 5：错题本
// 重点覆盖：
//   - loadWrongBook 拉取 entries+stats（同源下发）；
//   - openWrongBook/openWrongBookForKnowledge 的过滤器语义；
//   - startReview 单题重练会话（mode=review、content 剥离答案解析）；
//   - review 答对走 /wrong-questions/review 端点、本地销账回写 + 统计折叠；
//   - review 答对按计分规则 v1 同规则推进建设度（以服务端真源回写）；
//   - closeBattle 在常规战斗后刷新错题本、重练后不重复拉取。
// ────────────────────────────────────────────────────────────────

function makeWrongEntry(overrides?: Partial<WrongQuestionEntry>): WrongQuestionEntry {
  return {
    questionId: 1,
    key: "q1",
    content: {
      type: "choice",
      stem: "1+1=?",
      options: { A: "2", B: "3" },
      answer: "A",
      analysis: "显然",
      difficulty: 1,
    },
    knowledgeId: 1,
    knowledgeKey: "kp-a",
    knowledgeName: "知识点甲",
    lastAnsweredAt: "2026-11-28T10:00:00.000+08:00",
    lastAnswer: "B",
    wrongCount: 1,
    unresolved: true,
    ...overrides,
  };
}

function makeWrongBookPayload(entries: WrongQuestionEntry[]) {
  return { studentId: DEMO_STUDENT_ID, entries, stats: foldWrongEntries(entries) };
}

// ────────────────────────────────────────────────────────────────
// B 方案：战斗容错降级
// 重点覆盖：
//   - 业务拒绝（404/422）不进 error 态：标记 skipped + notice + 自动推进；
//   - 网络错误/5xx 进 recoverable error：保留当前题与 pendingAnswer；
//   - retryPendingAnswer 重发暂存答案；skipBattleQuestion 手动跳过；
//   - 跳过的题不计入 answeredCount（没有作答事实）。
// ────────────────────────────────────────────────────────────────

describe("战斗容错降级（B 方案）", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function startTwoQuestionBattle(store: ReturnType<typeof createMapStore>) {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ knowledgeId: 1, questions: [makeBattleQuestion(1), makeBattleQuestion(2)] }),
    );
    await store.getState().startBattle(1);
  }

  it("业务 404：不进 error 态，本题标记 skipped、提示已跳过并自动推进到下一题", async () => {
    const store = createMapStore();
    await startTwoQuestionBattle(store);

    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ error: { code: "KNOWLEDGE_NOT_FOUND", message: "该习题与指定知识点无关联" } }, { status: 404, statusText: "Not Found" }),
    );

    const result = await store.getState().submitBattleAnswer("A");

    expect(result).toBeNull();
    const battle = store.getState().battle;
    // 战斗不中断：仍是 answering，且已推进到第 2 题。
    expect(battle.phase).toBe("answering");
    expect(battle.currentIndex).toBe(1);
    expect(battle.skippedQuestionIds).toEqual([1]);
    expect(battle.notice).toContain("已跳过");
    // 跳过的题没有作答事实：战绩统计不变。
    expect(battle.answeredCount).toBe(0);
  });

  it("业务 422 同样按 skipped 处理（服务端拒绝 ≠ 网络问题）", async () => {
    const store = createMapStore();
    await startTwoQuestionBattle(store);

    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ error: { code: "QUESTION_NOT_LINKED", message: "x" } }, { status: 422, statusText: "Unprocessable Entity" }),
    );
    await store.getState().submitBattleAnswer("A");

    expect(store.getState().battle.phase).toBe("answering");
    expect(store.getState().battle.skippedQuestionIds).toEqual([1]);
  });

  it("网络错误：进入 recoverable error，保留当前题与暂存答案，不推进", async () => {
    const store = createMapStore();
    await startTwoQuestionBattle(store);

    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await store.getState().submitBattleAnswer("A");

    const battle = store.getState().battle;
    expect(battle.phase).toBe("error");
    expect(battle.errorKind).toBe("recoverable");
    expect(battle.error).toBe("网络连接失败");
    expect(battle.error).not.toContain("系统错误");
    expect(battle.currentIndex).toBe(0); // 当前题保留
    expect(battle.pendingAnswer).toBe("A");
    expect(battle.skippedQuestionIds).toEqual([]);
  });

  it("5xx 同样按 recoverable 处理", async () => {
    const store = createMapStore();
    await startTwoQuestionBattle(store);

    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ error: { message: "boom" } }, { status: 500, statusText: "Internal Server Error" }),
    );
    await store.getState().submitBattleAnswer("A");

    expect(store.getState().battle.phase).toBe("error");
    expect(store.getState().battle.errorKind).toBe("recoverable");
  });

  it("带 pgCode 的 5xx 提示系统错误且重试可能无效（区别于网络异常）", async () => {
    const store = createMapStore();
    await startTwoQuestionBattle(store);

    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse(
        { statusCode: 500, code: "22P02", error: "Internal Server Error", message: "invalid input", pgCode: "22P02" },
        { status: 500, statusText: "Internal Server Error" },
      ),
    );
    await store.getState().submitBattleAnswer("A");

    const battle = store.getState().battle;
    expect(battle.phase).toBe("error");
    expect(battle.errorKind).toBe("recoverable");
    expect(battle.error).toContain("系统错误");
    expect(battle.error).toContain("22P02");
    expect(battle.error).toContain("重试可能无效");
    expect(battle.error).not.toContain("网络异常，提交未完成");
    // 当前题与答案仍保留：学生可跳过/结束，必要时也可按提示自行决定是否重试。
    expect(battle.pendingAnswer).toBe("A");
  });

  it("retryPendingAnswer：恢复 answering 并重发暂存答案（成功则进 feedback）", async () => {
    const store = createMapStore();
    await startTwoQuestionBattle(store);

    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await store.getState().submitBattleAnswer("A");
    expect(store.getState().battle.phase).toBe("error");

    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(makeAnswerResult({ correct: true })));
    const result = await store.getState().retryPendingAnswer();

    expect(result?.correct).toBe(true);
    expect(store.getState().battle.phase).toBe("feedback");
    expect(store.getState().battle.answeredCount).toBe(1);
    // 重发的就是暂存的答案：请求体里 answer 必须是 "A"。
    const retryCall = vi.mocked(fetch).mock.calls.at(-1)!;
    expect(JSON.parse(retryCall[1]?.body as string)).toMatchObject({ answer: "A", questionId: 1 });
  });

  it("skipBattleQuestion：网络错误后手动跳过——标记 skipped 并推进，退出 error 态", async () => {
    const store = createMapStore();
    await startTwoQuestionBattle(store);

    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await store.getState().submitBattleAnswer("A");

    store.getState().skipBattleQuestion();

    const battle = store.getState().battle;
    expect(battle.phase).toBe("answering");
    expect(battle.errorKind).toBeNull();
    expect(battle.currentIndex).toBe(1);
    expect(battle.skippedQuestionIds).toEqual([1]);
    expect(battle.pendingAnswer).toBeNull();
  });

  it("重复跳过同一题不产生重复 skipped 记录", async () => {
    const store = createMapStore();
    // 三题战场（里程碑 9 后末题跳过即收官，循环测试需要 ≥3 题才能
    // 在收官前走完「q1 → q2 → q3」：q2 阶段手动跳回 q1 场景已不存在，
    // 去重语义改为验证「同一题在同一轮内多次被拒仍只记一次」——
    // 通过 q1 被拒后推进 q2，再验证 skipped 列表精确性）。
    const fetchMock0 = vi.mocked(fetch);
    fetchMock0.mockResolvedValueOnce(
      jsonResponse({
        knowledgeId: 1,
        questions: [makeBattleQuestion(1), makeBattleQuestion(2), makeBattleQuestion(3)],
      }),
    );
    await store.getState().startBattle(1);

    vi.mocked(fetch).mockImplementation(() =>
      Promise.resolve(jsonResponse({ error: { code: "KNOWLEDGE_NOT_FOUND", message: "x" } }, { status: 404 })),
    );
    await store.getState().submitBattleAnswer("A"); // q1 skipped → q2
    // 手动再跳回 q1 场景不存在（只能顺序推进），改为直接验证：
    // q1 的 skipped 记录只出现一次，即使跳过逻辑可能被重复触发。
    store.getState().skipBattleQuestion(); // q2 skipped → q3
    expect(store.getState().battle.skippedQuestionIds).toEqual([1, 2]);
    // 已经记录过的题再次进入 skipped 逻辑时不重复（review/边界路径防护）：
    // 直接调用去重分支——把 currentIndex 拨回第 1 题再跳过。
    store.setState({ battle: { ...store.getState().battle, currentIndex: 0 } });
    store.getState().skipBattleQuestion();
    expect(store.getState().battle.skippedQuestionIds).toEqual([1, 2]);
  });

  it("fatal 拉题错误带 errorKind=fatal", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error("network down"));
    const store = createMapStore();
    await store.getState().startBattle(1);

    expect(store.getState().battle.phase).toBe("error");
    expect(store.getState().battle.errorKind).toBe("fatal");
  });
});

describe("错题本（里程碑 5）", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("foldWrongEntries 折叠统计：总数/未解决/按知识点分布（与服务端同规则）", () => {
    const entries = [
      makeWrongEntry({ questionId: 1, knowledgeId: 1, unresolved: true }),
      makeWrongEntry({ questionId: 2, knowledgeId: 1, unresolved: false }),
      makeWrongEntry({ questionId: 3, knowledgeId: 2, knowledgeKey: "kp-b", knowledgeName: "知识点乙", unresolved: true }),
      makeWrongEntry({ questionId: 4, knowledgeId: 2, knowledgeKey: "kp-b", knowledgeName: "知识点乙", unresolved: true }),
    ];
    const stats = foldWrongEntries(entries);
    expect(stats.total).toBe(4);
    expect(stats.unresolved).toBe(3);
    expect(stats.resolved).toBe(1);
    // 未解决数降序：kp-b(2) 在 kp-a(1) 前。
    expect(stats.byKnowledge.map((k) => k.knowledgeId)).toEqual([2, 1]);
    expect(stats.byKnowledge[0]).toMatchObject({ unresolved: 2, resolved: 0, knowledgeName: "知识点乙" });
    expect(stats.byKnowledge[1]).toMatchObject({ unresolved: 1, resolved: 1 });
  });

  it("wrongEntryKey 复合键区分同题不同知识点语境", () => {
    expect(wrongEntryKey({ questionId: 1, knowledgeId: 2 })).toBe("1:2");
    expect(wrongEntryKey({ questionId: 1, knowledgeId: 1 })).not.toBe(wrongEntryKey({ questionId: 1, knowledgeId: 2 }));
  });

  it("loadWrongBook 拉取 entries+stats 并写入成功状态", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse(makeWrongBookPayload([makeWrongEntry()])));

    const store = createMapStore();
    await store.getState().loadWrongBook();

    expect(store.getState().wrongBook.status).toBe("success");
    expect(store.getState().wrongBook.entries).toHaveLength(1);
    expect(store.getState().wrongBook.stats?.unresolved).toBe(1);
    expect(fetchMock.mock.calls.at(-1)![0]).toBe(`/api/students/${DEMO_STUDENT_ID}/wrong-questions`);
  });

  it("loadWrongBook 失败进入 error 态", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockRejectedValueOnce(new Error("network down"));

    const store = createMapStore();
    await store.getState().loadWrongBook();

    expect(store.getState().wrongBook.status).toBe("error");
    expect(store.getState().wrongBook.error).toContain("network down");
  });

  it("openWrongBook 打开全局视图并触发刷新；openWrongBookForKnowledge 带局部过滤", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(makeWrongBookPayload([makeWrongEntry()]))));

    const store = createMapStore();
    store.getState().openWrongBook();
    expect(store.getState().wrongBook.panelOpen).toBe(true);
    expect(store.getState().wrongBook.filterKnowledgeId).toBeNull();

    store.getState().closeWrongBook();
    expect(store.getState().wrongBook.panelOpen).toBe(false);

    store.getState().openWrongBookForKnowledge(1);
    expect(store.getState().wrongBook.panelOpen).toBe(true);
    expect(store.getState().wrongBook.filterKnowledgeId).toBe(1);

    store.getState().clearWrongBookFilter();
    expect(store.getState().wrongBook.filterKnowledgeId).toBeNull();
  });

  it("toggleWrongEntry 展开/收起幂等切换", () => {
    const store = createMapStore();
    store.getState().toggleWrongEntry("1:1");
    expect(store.getState().wrongBook.expanded).toEqual(["1:1"]);
    store.getState().toggleWrongEntry("1:1");
    expect(store.getState().wrongBook.expanded).toEqual([]);
  });

  it("startReview 构造单题重练会话：mode=review、剥离答案解析、收起面板", () => {
    const store = createMapStore();
    store.setState({
      wrongBook: {
        ...store.getState().wrongBook,
        entries: [makeWrongEntry()],
        stats: foldWrongEntries([makeWrongEntry()]),
        panelOpen: true,
      },
    });

    const ok = store.getState().startReview(1, 1);

    expect(ok).toBe(true);
    const battle = store.getState().battle;
    expect(battle.mode).toBe("review");
    expect(battle.phase).toBe("answering");
    expect(battle.questions).toHaveLength(1);
    expect(battle.knowledgeId).toBe(1);
    // 答案与解析被剥离（复用 BattleQuestion 出题形状）。
    expect((battle.questions[0]!.content as Record<string, unknown>).answer).toBeUndefined();
    expect((battle.questions[0]!.content as Record<string, unknown>).analysis).toBeUndefined();
    expect(battle.questions[0]!.content.stem).toBe("1+1=?");
    // 面板收起：答题覆盖层需要全屏专注。
    expect(store.getState().wrongBook.panelOpen).toBe(false);
  });

  it("startReview 找不到对应错题条目返回 false（不发会话）", () => {
    const store = createMapStore();
    expect(store.getState().startReview(999, 1)).toBe(false);
    expect(store.getState().battle.phase).toBe("idle");
  });

  it("review 答对：走 review 端点、本地销账回写、统计折叠同步、按同规则回写建设度", async () => {
    const entry = makeWrongEntry();
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        correct: true,
        correctAnswer: "A",
        analysis: "显然",
        knowledgeId: 1,
        resolved: true,
        buildLevelAdvanced: true,
        buildLevel: 2.5,
        buildLevelGain: 0.5,
        scoring: { relevanceEffective: 1, decayFactor: 0.5, correctCount: 2 },
      }),
    );

    const store = createMapStore();
    store.setState({
      nodes: [makeNode(1, "加法", "developing")],
      wrongBook: {
        ...store.getState().wrongBook,
        entries: [entry],
        stats: foldWrongEntries([entry]),
      },
    });
    // 节点原本的建设度：2，重练答对按计分规则 v1 推进到服务端真源 2.5。
    store.setState({
      nodes: [{ ...makeNode(1, "加法", "developing"), buildLevel: 2 }],
    });
    store.getState().startReview(1, 1);

    const result = await store.getState().submitBattleAnswer("A");

    expect(result?.correct).toBe(true);
    // 端点分流：必须是 /wrong-questions/review 而不是 /answer。
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/students/${DEMO_STUDENT_ID}/wrong-questions/review`,
      expect.objectContaining({ method: "POST" }),
    );
    // 销账回写：条目从未解决变已解决，统计同步折叠。
    const wrongBook = store.getState().wrongBook;
    expect(wrongBook.entries[0]!.unresolved).toBe(false);
    expect(wrongBook.stats?.unresolved).toBe(0);
    expect(wrongBook.stats?.resolved).toBe(1);
    // 计分规则 v1：重练答对同规则推进，建设度以服务端真源 2.5 回写。
    expect(store.getState().nodes.find((n) => n.id === 1)!.buildLevel).toBe(2.5);
    // feedback 正常进入（答题 UI 复用）。
    expect(store.getState().battle.phase).toBe("feedback");
  });

  it("review 答错：不销账，条目保持未解决", async () => {
    const entry = makeWrongEntry();
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        correct: false,
        correctAnswer: "A",
        analysis: "显然",
        knowledgeId: 1,
        resolved: false,
        buildLevelAdvanced: false,
        buildLevel: 0,
        buildLevelGain: 0,
        scoring: null,
      }),
    );

    const store = createMapStore();
    store.setState({
      wrongBook: {
        ...store.getState().wrongBook,
        entries: [entry],
        stats: foldWrongEntries([entry]),
      },
    });
    store.getState().startReview(1, 1);

    const result = await store.getState().submitBattleAnswer("B");

    expect(result?.correct).toBe(false);
    expect(result?.recordedToWrongBook).toBe(true);
    expect(store.getState().wrongBook.entries[0]!.unresolved).toBe(true);
    expect(store.getState().wrongBook.stats?.unresolved).toBe(1);
  });

  it("closeBattle：常规战斗作答后刷新错题本；重练后不重复拉取", async () => {
    const fetchMock = vi.mocked(fetch);
    // 常规战斗：拉题 → 答题 → 关闭时应当补一次错题本拉取。
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ knowledgeId: 1, questions: [makeBattleQuestion(1)] }))
      .mockResolvedValueOnce(
        jsonResponse({
          correct: false,
          correctAnswer: "A",
          analysis: "解析",
          knowledgeId: 1,
          buildLevel: 0,
          buildLevelCap: 5,
          buildLevelGain: 0,
          scoring: null,
          state: "explored",
          recordedToWrongBook: true,
        }),
      )
      .mockResolvedValueOnce(jsonResponse(makeWrongBookPayload([makeWrongEntry()]))); // closeBattle 触发的刷新

    const store = createMapStore();
    store.setState({ nodes: [makeNode(1, "加法", "explored")], status: "success" });
    await store.getState().startBattle(1);
    expect(store.getState().battle.mode).toBe("battle");
    await store.getState().submitBattleAnswer("B");
    store.getState().closeBattle();

    expect(store.getState().battle.phase).toBe("idle");
    // 等 microtask 队列里的 loadWrongBook 完成。
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls.at(-1)![0]).toBe(`/api/students/${DEMO_STUDENT_ID}/wrong-questions`);
  });
});
