/**
 * AdminPanel —— 管理员后台（里程碑 7 完整版）。
 *
 * 分区：
 *   1. 统计仪表盘：用户/内容/作答总量卡片；
 *   2. 用户列表：改角色、重置密码、停用/启用。
 *
 * 安全交互：
 *   - 停用与重置密码都有二次确认——这是不可逆/高影响操作；
 *   - 服务端兜底了「不能停用自己/不能自降角色」，前端只是如实呈现 422 消息；
 *   - 密码重置后新密码只存在于管理员的输入框里，响应不携带密码材料。
 */
import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  adminStatsSchema,
  adminUsersResultSchemaV2,
  userRoleSchema,
  type AdminStats,
  type AdminUser,
} from "@teacher/shared";
import { useAuthStore } from "./auth-store";
import { apiFetch } from "../lib/api";

const ROLE_LABEL: Record<AdminUser["role"], string> = {
  student: "学生",
  teacher: "教师",
  admin: "管理员",
};

export function AdminPanel() {
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** 正在确认停用/启用的用户 id + 目标动作。 */
  const [confirming, setConfirming] = useState<{ id: number; action: "disable" | "enable" } | null>(null);
  /** 正在重置密码的用户 id。 */
  const [resettingId, setResettingId] = useState<number | null>(null);
  const [newPassword, setNewPassword] = useState("");

  const load = useCallback(async () => {
    const [usersResult, statsResult] = await Promise.all([apiFetch("/api/admin/users"), apiFetch("/api/admin/stats")]);
    if (!usersResult.ok) {
      setError(usersResult.message ?? "加载用户列表失败");
      return;
    }
    try {
      setUsers(adminUsersResultSchemaV2.parse(usersResult.data).users);
      if (statsResult.ok) setStats(adminStatsSchema.parse(statsResult.data));
      setError(null);
    } catch {
      setError("后台数据格式异常");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function onChangeRole(target: AdminUser, role: string) {
    if (role === target.role) return;
    const result = await apiFetch(`/api/admin/users/${target.id}`, { method: "PATCH", body: { role } });
    if (!result.ok) {
      setError(result.message ?? "修改角色失败");
    } else {
      setNotice(`已把 ${target.username} 的角色改为「${ROLE_LABEL[role as AdminUser["role"]]}」`);
      setError(null);
      await load();
    }
  }

  async function onToggleDisabled(target: AdminUser, disable: boolean) {
    const result = await apiFetch(`/api/admin/users/${target.id}`, { method: "PATCH", body: { disabled: disable } });
    if (!result.ok) {
      setError(result.message ?? "操作失败");
    } else {
      setNotice(disable ? `已停用 ${target.username}（立即生效，旧会话全部失效）` : `已恢复 ${target.username}`);
      setError(null);
      await load();
    }
    setConfirming(null);
  }

  async function onResetPassword(event: FormEvent, target: AdminUser) {
    event.preventDefault();
    if (!newPassword.trim()) return;
    const result = await apiFetch(`/api/admin/users/${target.id}/password`, {
      method: "POST",
      body: { password: newPassword },
    });
    if (!result.ok) {
      setError(result.message ?? "重置密码失败");
    } else {
      setNotice(`已重置 ${target.username} 的密码——请线下告知新密码`);
      setError(null);
      setResettingId(null);
      setNewPassword("");
    }
  }

  return (
    <main className="panel-page panel-page--wide">
      <header className="panel-header">
        <h1>管理员后台</h1>
        <div className="panel-user">
          {user?.displayName}（管理员）
          <button type="button" onClick={() => void logout()} className="link-button">
            退出
          </button>
        </div>
      </header>

      {error && (
        <p className="auth-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="panel-notice" role="status">
          {notice}
        </p>
      )}

      {stats && (
        <div className="stat-cards">
          <div className="stat-card">
            <div className="stat-card__value">{stats.userTotal}</div>
            <div className="stat-card__label">用户总数</div>
          </div>
          <div className="stat-card">
            <div className="stat-card__value">{stats.studentCount}</div>
            <div className="stat-card__label">学生</div>
          </div>
          <div className="stat-card">
            <div className="stat-card__value">{stats.teacherCount}</div>
            <div className="stat-card__label">教师</div>
          </div>
          <div className="stat-card">
            <div className="stat-card__value panel-warn">{stats.disabledCount}</div>
            <div className="stat-card__label">已停用</div>
          </div>
          <div className="stat-card">
            <div className="stat-card__value">{stats.knowledgePointCount}</div>
            <div className="stat-card__label">知识点</div>
          </div>
          <div className="stat-card">
            <div className="stat-card__value">{stats.edgeCount}</div>
            <div className="stat-card__label">关联边</div>
          </div>
          <div className="stat-card">
            <div className="stat-card__value">{stats.questionCount}</div>
            <div className="stat-card__label">习题</div>
          </div>
          <div className="stat-card">
            <div className="stat-card__value">{stats.answerCount}</div>
            <div className="stat-card__label">作答数</div>
          </div>
        </div>
      )}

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
              <th>状态</th>
              <th>创建时间</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} className={u.disabledAt ? "row-disabled" : ""}>
                <td>{u.id}</td>
                <td>{u.username}</td>
                <td>{u.displayName}</td>
                <td>
                  <select
                    value={u.role}
                    onChange={(e) => void onChangeRole(u, e.target.value)}
                    aria-label={`修改 ${u.username} 的角色`}
                  >
                    {userRoleSchema.options.map((role) => (
                      <option key={role} value={role}>
                        {ROLE_LABEL[role]}
                      </option>
                    ))}
                  </select>
                </td>
                <td>{u.disabledAt ? <span className="panel-warn">已停用</span> : "启用中"}</td>
                <td>{new Date(u.createdAt).toLocaleDateString()}</td>
                <td>
                  {resettingId === u.id ? (
                    <form className="inline-form" onSubmit={(e) => void onResetPassword(e, u)}>
                      <input
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        placeholder="新密码（≥4 位）"
                        aria-label="新密码"
                      />
                      <button type="submit" className="link-button panel-warn">
                        确认重置
                      </button>
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => {
                          setResettingId(null);
                          setNewPassword("");
                        }}
                      >
                        取消
                      </button>
                    </form>
                  ) : (
                    <button type="button" className="link-button" onClick={() => setResettingId(u.id)}>
                      重置密码
                    </button>
                  )}
                  {confirming?.id === u.id ? (
                    <>
                      <button
                        type="button"
                        className="link-button panel-warn"
                        onClick={() => void onToggleDisabled(u, confirming.action === "disable")}
                      >
                        {confirming.action === "disable" ? "确认停用（立即踢下线）" : "确认恢复"}
                      </button>
                      <button type="button" className="link-button" onClick={() => setConfirming(null)}>
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => setConfirming({ id: u.id, action: u.disabledAt ? "enable" : "disable" })}
                    >
                      {u.disabledAt ? "恢复" : "停用"}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}
