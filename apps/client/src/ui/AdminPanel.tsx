/**
 * AdminPanel —— 管理员视图（里程碑 6：占位管理页）。
 *
 * 只读用户列表——验证「admin 专有数据」权限链路的最小页面。
 * 完整管理后台（角色变更/重置密码/停用账户）留给后续里程碑。
 */
import { useEffect, useState } from "react";
import { adminUsersResultSchema, type PublicUser } from "@teacher/shared";
import { useAuthStore } from "./auth-store";

const ROLE_LABEL: Record<PublicUser["role"], string> = {
  student: "学生",
  teacher: "教师",
  admin: "管理员",
};

export function AdminPanel() {
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const [users, setUsers] = useState<PublicUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch("/api/admin/users", { credentials: "same-origin" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = adminUsersResultSchema.parse(await response.json());
        setUsers(data.users);
      } catch {
        setError("加载用户列表失败");
      }
    })();
  }, []);

  return (
    <main className="panel-page">
      <header className="panel-header">
        <h1>用户管理（只读）</h1>
        <div className="panel-user">
          {user?.displayName}（管理员）
          <button type="button" onClick={() => void logout()} className="link-button">退出</button>
        </div>
      </header>

      {error && <p className="auth-error" role="alert">{error}</p>}

      {users === null ? (
        <p>加载中…</p>
      ) : (
        <table className="panel-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>用户名</th>
              <th>显示名</th>
              <th>角色</th>
              <th>创建时间</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td>{u.id}</td>
                <td>{u.username}</td>
                <td>{u.displayName}</td>
                <td>{ROLE_LABEL[u.role]}</td>
                <td>{new Date(u.createdAt).toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <p className="panel-note">占位管理页：角色变更、密码重置等操作在后续里程碑。</p>
    </main>
  );
}
