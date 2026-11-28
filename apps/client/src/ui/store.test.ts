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
import type { StudentMapNode } from "@teacher/shared";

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
