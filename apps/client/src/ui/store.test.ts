import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGraphStore } from "./store";

const point = {
  id: 1,
  key: "kp-addition",
  meta: { name: "加法" },
  start: null,
  end: null,
  createdAt: "2026-11-28T00:00:00.000+08:00",
  updatedAt: "2026-11-28T00:00:00.000+08:00",
};

const edge = {
  graphId: 1,
  src: 1,
  dst: 2,
  weight: 1,
  meta: {},
  start: null,
  end: null,
};

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: init?.status ?? 200,
    statusText: init?.statusText ?? "OK",
    headers: { "content-type": "application/json" },
  });
}

describe("知识图谱 Zustand store", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("loadGraph 并发加载节点与边，并写入成功状态", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse([point]));
    fetchMock.mockResolvedValueOnce(jsonResponse([edge]));

    const store = createGraphStore();
    await store.getState().loadGraph("demo-graph");

    expect(store.getState().status).toBe("success");
    expect(store.getState().nodes).toHaveLength(1);
    expect(store.getState().edges).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/knowledge-points");
    expect(fetchMock).toHaveBeenCalledWith("/api/graphs/demo-graph/edges");
  });

  it("HTTP 失败时进入 error 状态并保留可读错误", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "boom" }, { status: 500, statusText: "Server Error" }));
    fetchMock.mockResolvedValueOnce(jsonResponse([]));

    const store = createGraphStore();
    await store.getState().loadGraph();

    expect(store.getState().status).toBe("error");
    expect(store.getState().error).toContain("HTTP 500");
  });

  it("selectNode/clearSelection 管理选中态，重复选中保持幂等", () => {
    const store = createGraphStore();

    store.getState().selectNode(1);
    expect(store.getState().selectedId).toBe(1);

    const selectedReference = store.getState();
    store.getState().selectNode(1);
    // zustand 幂等时不 set，state 引用不变；这能避免无意义渲染。
    expect(store.getState()).toBe(selectedReference);

    store.getState().clearSelection();
    expect(store.getState().selectedId).toBeNull();
  });

  it("markExplored 使用不可变数组更新并正确去重", () => {
    const store = createGraphStore();

    store.getState().markExplored(1);
    const first = store.getState().exploredIds;
    store.getState().markExplored(2);
    const second = store.getState().exploredIds;
    store.getState().markExplored(2);

    expect(first).toEqual([1]);
    expect(second).toEqual([1, 2]);
    expect(second).not.toBe(first);
    expect(store.getState().exploredIds).toEqual([1, 2]);
  });
});
