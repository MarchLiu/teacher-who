/**
 * auth-store.ts —— 认证状态的 zustand store（里程碑 6）。
 *
 * 与地图 store 的分工：
 *   auth-store   管「我是谁」——登录/注册/退出/会话恢复；
 *   map store    管「我在地图上干什么」——探索/战斗/错题本。
 * 分开两个 store 而不是合并的理由：生命周期不同——
 * 身份在整个 App 层级（未登录时连地图都不加载），
 * 地图状态只在学生视图内有意义；切换账户时地图整体重置。
 *
 * ── 会话恢复模型 ─────────────────────────────────────────────
 *   token 在 httpOnly cookie 里，JS 读不到（这是反 XSS 特性）。
 *   所以前端「是否已登录」的唯一判据是问服务端：GET /api/auth/me。
 *   App 启动时 status='unknown' → 调 me() → authenticated / anonymous。
 *   这个「先问再渲染」的闸门避免了已登录用户看到登录页闪现。
 *
 * ── 401 全局处理 ─────────────────────────────────────────────
 *   任何 API 返回 401 都意味着会话失效（过期/用户被删/密钥轮换）。
 *   fetchApi（lib/api.ts）在收到 401 时调用 handleUnauthorized()，
 *   把状态打回 anonymous——App 据此重新渲染登录页，无需每个调用点处理。
 */
import { create } from "zustand";
import type { PublicUser } from "@teacher/shared";

export type AuthStatus = "unknown" | "anonymous" | "authenticated";

export interface AuthState {
  status: AuthStatus;
  user: PublicUser | null;
  /** 登录/注册表单的错误消息（展示在表单内）。 */
  error: string | null;
  /** 登录/注册请求进行中（按钮 loading + 防重复提交）。 */
  submitting: boolean;
  /** 启动时恢复会话。 */
  me: () => Promise<void>;
  login: (username: string, password: string) => Promise<boolean>;
  register: (input: { username: string; password: string; role: "student" | "teacher"; displayName: string }) => Promise<boolean>;
  logout: () => Promise<void>;
  /** fetchApi 的 401 回调：会话失效，打回匿名态。 */
  handleUnauthorized: () => void;
  clearError: () => void;
}

async function postJson(url: string, body: unknown): Promise<{ ok: boolean; status: number; data: unknown }> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(body),
  });
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    // 非 JSON 响应按 null 处理，错误消息走状态行。
  }
  return { ok: response.ok, status: response.status, data };
}

function errorMessage(data: unknown, fallback: string): string {
  if (data && typeof data === "object" && "error" in data) {
    const err = (data as { error?: { message?: string } }).error;
    if (err?.message) return err.message;
  }
  return fallback;
}

export function createAuthStore() {
  return create<AuthState>()((set, get) => ({
    status: "unknown",
    user: null,
    error: null,
    submitting: false,

    async me() {
      try {
        const response = await fetch("/api/auth/me", { credentials: "same-origin" });
        if (!response.ok) {
          set({ status: "anonymous", user: null });
          return;
        }
        const data = (await response.json()) as { user: PublicUser };
        set({ status: "authenticated", user: data.user });
      } catch {
        // 网络失败时保守按匿名处理——用户看到登录页比看到白屏好。
        set({ status: "anonymous", user: null });
      }
    },

    async login(username, password) {
      if (get().submitting) return false;
      set({ submitting: true, error: null });
      try {
        const result = await postJson("/api/auth/login", { username, password });
        if (!result.ok) {
          set({ submitting: false, error: errorMessage(result.data, "登录失败，请稍后再试") });
          return false;
        }
        const data = result.data as { user: PublicUser };
        set({ status: "authenticated", user: data.user, submitting: false, error: null });
        return true;
      } catch {
        set({ submitting: false, error: "网络错误，请检查连接" });
        return false;
      }
    },

    async register(input) {
      if (get().submitting) return false;
      set({ submitting: true, error: null });
      try {
        const result = await postJson("/api/auth/register", input);
        if (!result.ok) {
          set({ submitting: false, error: errorMessage(result.data, "注册失败，请稍后再试") });
          return false;
        }
        const data = result.data as { user: PublicUser };
        set({ status: "authenticated", user: data.user, submitting: false, error: null });
        return true;
      } catch {
        set({ submitting: false, error: "网络错误，请检查连接" });
        return false;
      }
    },

    async logout() {
      try {
        await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
      } catch {
        // 即使请求失败也本地登出——cookie 会过期，用户体验优先。
      } finally {
        set({ status: "anonymous", user: null, error: null });
      }
    },

    handleUnauthorized() {
      // 只在「以为已登录」时降级——匿名态下的 401（如登录失败本身）不处理。
      if (get().status === "authenticated") {
        set({ status: "anonymous", user: null });
      }
    },

    clearError() {
      if (get().error !== null) set({ error: null });
    },
  }));
}

export const useAuthStore = createAuthStore();
