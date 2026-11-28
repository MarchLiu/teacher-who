/**
 * lib/api.ts —— 前端统一的 JSON API 调用助手（里程碑 7 抽出）。
 *
 * 为什么需要它：
 *   - 所有请求都要 credentials: "same-origin"（httpOnly cookie 是身份的唯一载体）；
 *   - 401 的语义全局一致：会话失效 → auth-store 降级匿名 → App 回到登录页。
 *     散在各组件里写 fetch 时这条规则必然漏网，收敛一处后漏不掉；
 *   - zod 校验在调用点做（schema 各不相同），这里只管传输与状态码。
 */
import { useAuthStore } from "../ui/auth-store";

export interface ApiResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  /** 服务端 error.message（如果有）。 */
  message: string | null;
}

export async function apiFetch<T = unknown>(
  url: string,
  init?: { method?: string; body?: unknown },
): Promise<ApiResult<T>> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: init?.method ?? "GET",
      headers: init?.body !== undefined ? { "content-type": "application/json" } : undefined,
      credentials: "same-origin",
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    return { ok: false, status: 0, data: null, message: "网络连接失败" };
  }

  if (response.status === 401) {
    useAuthStore.getState().handleUnauthorized();
  }

  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    // 非 JSON 响应按 null 处理。
  }
  const message =
    data !== null && typeof data === "object" && "error" in data
      ? ((data as { error?: { message?: string } }).error?.message ?? null)
      : null;
  return { ok: response.ok, status: response.status, data: data as T | null, message };
}
