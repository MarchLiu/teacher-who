/**
 * lib/api.ts 测试（里程碑 7）。
 *
 * 关键行为：
 *   1. 所有请求默认带 credentials: "same-origin"——cookie 是身份唯一载体；
 *   2. body 存在时自动加 content-type 头并 JSON 序列化；
 *   3. 401 → auth-store 降级 anonymous（全局会话失效的唯一入口）；
 *   4. 非 2xx 时忠实透出服务端 error.message；
 *   5. 网络层异常不抛出——调用点只处理结果对象。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "./api";
import { createAuthStore, useAuthStore } from "../ui/auth-store";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("apiFetch 统一 API 助手", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("GET 请求默认携带 same-origin 凭证", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ ok: true }));
    const result = await apiFetch("/api/test");
    expect(result.ok).toBe(true);
    const init = vi.mocked(fetch).mock.calls[0]![1] as RequestInit;
    expect(init.credentials).toBe("same-origin");
    expect(init.method).toBe("GET");
  });

  it("带 body 的请求自动 JSON 序列化并补 content-type", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ ok: true }));
    await apiFetch("/api/test", { method: "POST", body: { a: 1 } });
    const init = vi.mocked(fetch).mock.calls[0]![1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(init.body).toBe('{"a":1}');
    expect((init.headers as Record<string, string>)["content-type"]).toBe("application/json");
  });

  it("401 触发 auth-store 全局降级 anonymous", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ error: { code: "UNAUTHORIZED" } }, 401));
    // 把全局 auth-store 人为置于已登录态。
    useAuthStore.setState({
      status: "authenticated",
      user: { id: 1, username: "x", role: "student", displayName: "x", createdAt: "2026-01-01T00:00:00Z" },
    });
    const result = await apiFetch("/api/whatever");
    expect(result.status).toBe(401);
    expect(result.ok).toBe(false);
    expect(useAuthStore.getState().status).toBe("anonymous");
    expect(useAuthStore.getState().user).toBeNull();
  });

  it("非 2xx 透出服务端 error.message", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ error: { code: "DUPLICATE_KEY", message: "key 'kp-a' 已存在" } }, 409),
    );
    const result = await apiFetch("/api/graphs/g1/nodes", { method: "POST", body: {} });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(409);
    expect(result.message).toBe("key 'kp-a' 已存在");
  });

  it("网络异常不抛出——result.ok=false 且 status=0", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error("offline"));
    const result = await apiFetch("/api/whatever");
    expect(result.ok).toBe(false);
    expect(result.status).toBe(0);
    expect(result.message).toBe("网络连接失败");
    expect(result.pgCode).toBeNull();
  });

  it("5xx 响应提取顶层 pgCode（PG SQLSTATE）", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ statusCode: 500, code: "22P02", error: "Internal Server Error", message: "invalid input", pgCode: "22P02" }, 500),
    );
    const result = await apiFetch("/api/students/1/answer", { method: "POST", body: {} });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(500);
    expect(result.pgCode).toBe("22P02");
  });

  it("auth-store 独立实例不受 apiFetch 影响（全局 store 是唯一身份真源）", async () => {
    // 这条测试锁定架构决策：apiFetch 只操作全局 useAuthStore，
    // 测试里创建的隔离实例互不影响——防止未来有人把 store 参数化后悄悄分叉。
    const isolated = createAuthStore();
    isolated.setState({
      status: "authenticated",
      user: { id: 9, username: "iso", role: "teacher", displayName: "i", createdAt: "2026-01-01T00:00:00Z" },
    });
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({}, 401));
    await apiFetch("/api/whatever");
    expect(isolated.getState().status).toBe("authenticated");
  });
});
