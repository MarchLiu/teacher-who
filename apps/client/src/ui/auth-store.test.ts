/**
 * auth-store 测试（里程碑 6）。
 *
 * 覆盖认证状态机的关键迁移：
 *   me()      启动恢复会话——200 → authenticated，401/网络错 → anonymous；
 *   login()   成功写入用户，失败露出服务端错误消息；
 *   logout()  即使请求失败也本地登出（用户体验优先）；
 *   handleUnauthorized  只在 authenticated 态降级（幂等守卫）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAuthStore } from "./auth-store";
import type { PublicUser } from "@teacher/shared";

const demoUser: PublicUser = {
  id: 1,
  username: "student1",
  role: "student",
  displayName: "演示学生",
  createdAt: "2026-11-28T00:00:00.000+08:00",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("认证 zustand store", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("me() 成功恢复会话为 authenticated", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ user: demoUser }));
    const store = createAuthStore();
    expect(store.getState().status).toBe("unknown");
    await store.getState().me();
    expect(store.getState().status).toBe("authenticated");
    expect(store.getState().user?.username).toBe("student1");
    // 会话恢复必须带凭证——cookie 是身份的唯一载体。
    expect((vi.mocked(fetch).mock.calls[0]![1] as RequestInit).credentials).toBe("same-origin");
  });

  it("me() 401 → anonymous（未登录用户看到的入口）", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ error: { code: "UNAUTHORIZED" } }, 401));
    const store = createAuthStore();
    await store.getState().me();
    expect(store.getState().status).toBe("anonymous");
    expect(store.getState().user).toBeNull();
  });

  it("me() 网络错误也保守降级 anonymous（登录页好过白屏）", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error("network down"));
    const store = createAuthStore();
    await store.getState().me();
    expect(store.getState().status).toBe("anonymous");
  });

  it("login 成功写入用户并进入 authenticated", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ user: demoUser }));
    const store = createAuthStore();
    const ok = await store.getState().login("student1", "student123");
    expect(ok).toBe(true);
    expect(store.getState().status).toBe("authenticated");
    expect(store.getState().user?.role).toBe("student");
  });

  it("login 失败露出服务端消息且不改变匿名态", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ error: { code: "BAD_CREDENTIALS", message: "用户名或密码错误" } }, 401),
    );
    const store = createAuthStore();
    store.setState({ status: "anonymous" });
    const ok = await store.getState().login("student1", "wrong");
    expect(ok).toBe(false);
    expect(store.getState().error).toBe("用户名或密码错误");
    expect(store.getState().status).toBe("anonymous");
    expect(store.getState().submitting).toBe(false);
  });

  it("register 成功直接登录（注册即登录体验）", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ user: demoUser }));
    const store = createAuthStore();
    const ok = await store.getState().register({
      username: "newbie",
      password: "abcd",
      role: "student",
      displayName: "新同学",
    });
    expect(ok).toBe(true);
    expect(store.getState().status).toBe("authenticated");
  });

  it("logout 后回到匿名态，即使请求失败也本地登出", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error("network down"));
    const store = createAuthStore();
    store.setState({ status: "authenticated", user: demoUser });
    await store.getState().logout();
    expect(store.getState().status).toBe("anonymous");
    expect(store.getState().user).toBeNull();
  });

  it("handleUnauthorized 只在 authenticated 态降级", () => {
    const store = createAuthStore();
    // 匿名态下的 401（登录失败本身就是 401）不应触发任何变化。
    store.setState({ status: "anonymous" });
    store.getState().handleUnauthorized();
    expect(store.getState().status).toBe("anonymous");

    store.setState({ status: "authenticated", user: demoUser });
    store.getState().handleUnauthorized();
    expect(store.getState().status).toBe("anonymous");
    expect(store.getState().user).toBeNull();
  });

  it("submitting 期间拒绝重复提交（防双击/连点）", async () => {
    let resolveFetch: ((r: Response) => void) | null = null;
    vi.mocked(fetch).mockImplementationOnce(
      () => new Promise<Response>((resolve) => { resolveFetch = resolve; }),
    );
    const store = createAuthStore();
    const first = store.getState().login("student1", "x");
    expect(store.getState().submitting).toBe(true);
    const second = await store.getState().login("student1", "x");
    expect(second).toBe(false); // 提交中被拒绝
    resolveFetch!(jsonResponse({ user: demoUser }));
    expect(await first).toBe(true);
  });
});
