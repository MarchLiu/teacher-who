/**
 * LoginPage —— 登录/注册页（里程碑 6）。
 *
 * 未登录时的全屏页面：登录与注册共用一个外壳、用 tabs 切换。
 * 设计决策：
 *   - 注册角色只有 student/teacher 两个选项（admin 不能公开注册——
 *     后端 schema 同样强约束，这里只是 UI 层的诚实呈现）；
 *   - 表单错误直接展示服务端消息（用户名已占用/密码错误等都是
 *     用户可操作的信息）；
 *   - 登录成功后由 App 层的身份闸门自动切换到地图，本页不主动跳转——
 *     「身份驱动视图」是单向数据流，没有路由库也成立。
 */
import { useState, type FormEvent } from "react";
import { useAuthStore } from "./auth-store";

export function LoginPage() {
  const [mode, setMode] = useState<"login" | "register">("login");
  const error = useAuthStore((s) => s.error);
  const submitting = useAuthStore((s) => s.submitting);
  const login = useAuthStore((s) => s.login);
  const register = useAuthStore((s) => s.register);
  const clearError = useAuthStore((s) => s.clearError);

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<"student" | "teacher">("student");

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (mode === "login") {
      await login(username.trim(), password);
    } else {
      await register({ username: username.trim(), password, role, displayName: displayName.trim() || username.trim() });
    }
  }

  return (
    <main className="auth-shell">
      <form className="auth-card" onSubmit={onSubmit}>
        <h1 className="auth-title">胡老师·知识地图</h1>
        <div className="auth-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "login"}
            className={mode === "login" ? "auth-tab auth-tab--active" : "auth-tab"}
            onClick={() => {
              setMode("login");
              clearError();
            }}
          >
            登录
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "register"}
            className={mode === "register" ? "auth-tab auth-tab--active" : "auth-tab"}
            onClick={() => {
              setMode("register");
              clearError();
            }}
          >
            注册
          </button>
        </div>

        <label className="auth-field">
          用户名
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
            minLength={3}
            autoComplete="username"
            placeholder="字母/数字/下划线"
          />
        </label>
        <label className="auth-field">
          密码
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={4}
            autoComplete={mode === "login" ? "current-password" : "new-password"}
          />
        </label>

        {mode === "register" && (
          <>
            <label className="auth-field">
              显示名
              <input
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="地图上展示的名字"
                autoComplete="nickname"
              />
            </label>
            <div className="auth-field" role="radiogroup" aria-label="身份">
              我是
              <div className="auth-role-row">
                <label>
                  <input type="radio" name="role" checked={role === "student"} onChange={() => setRole("student")} />
                  学生
                </label>
                <label>
                  <input type="radio" name="role" checked={role === "teacher"} onChange={() => setRole("teacher")} />
                  教师
                </label>
              </div>
            </div>
          </>
        )}

        {error && <p className="auth-error" role="alert">{error}</p>}

        <button type="submit" className="auth-submit" disabled={submitting}>
          {submitting ? "请稍候…" : mode === "login" ? "进入地图" : "创建账户"}
        </button>

        <p className="auth-hint">
          demo 账户：student1/student123 · teacher1/teacher123 · admin/admin123（仅开发环境）
        </p>
      </form>
    </main>
  );
}
