/**
 * TeacherPanel —— 教师视图（里程碑 6：教师后台雏形）。
 *
 * 登录教师看到的「我的学生」面板：
 *   - 名下学生列表 + 每人进度概览（点亮数/累计建设度/未解决错题数）；
 *   - 按用户名添加学生到名下。
 * 完整教师后台（实时进度推送、图谱/习题管理）是后续里程碑，
 * 这里验证的是「师生关系 → 数据可见」这条权限链路。
 */
import { useEffect, useState, type FormEvent } from "react";
import { teacherStudentsResultSchema, type TeacherStudentOverview } from "@teacher/shared";
import { useAuthStore } from "./auth-store";

export function TeacherPanel() {
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const [students, setStudents] = useState<TeacherStudentOverview[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newStudent, setNewStudent] = useState("");
  const [adding, setAdding] = useState(false);

  async function load() {
    if (!user) return;
    try {
      const response = await fetch(`/api/teachers/${user.id}/students`, { credentials: "same-origin" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = teacherStudentsResultSchema.parse(await response.json());
      setStudents(data.students);
      setError(null);
    } catch {
      setError("加载学生列表失败");
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  async function onAdd(event: FormEvent) {
    event.preventDefault();
    if (!user || !newStudent.trim()) return;
    setAdding(true);
    try {
      const response = await fetch(`/api/teachers/${user.id}/students`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ studentUsername: newStudent.trim() }),
      });
      const data = (await response.json()) as { error?: { message?: string } };
      if (!response.ok) {
        setError(data.error?.message ?? "添加失败");
      } else {
        setNewStudent("");
        setError(null);
        await load();
      }
    } finally {
      setAdding(false);
    }
  }

  return (
    <main className="panel-page">
      <header className="panel-header">
        <h1>我的学生</h1>
        <div className="panel-user">
          {user?.displayName}（教师）
          <button type="button" onClick={() => void logout()} className="link-button">退出</button>
        </div>
      </header>

      <form className="panel-add" onSubmit={onAdd}>
        <input
          value={newStudent}
          onChange={(e) => setNewStudent(e.target.value)}
          placeholder="输入学生用户名，添加到名下"
          aria-label="学生用户名"
        />
        <button type="submit" disabled={adding || !newStudent.trim()}>添加学生</button>
      </form>

      {error && <p className="auth-error" role="alert">{error}</p>}

      {students === null ? (
        <p>加载中…</p>
      ) : students.length === 0 ? (
        <p className="panel-empty">还没有名下学生——用上面的输入框按用户名添加。</p>
      ) : (
        <table className="panel-table">
          <thead>
            <tr>
              <th>学生</th>
              <th>点亮知识点</th>
              <th>累计建设度</th>
              <th>未解决错题</th>
            </tr>
          </thead>
          <tbody>
            {students.map((s) => (
              <tr key={s.studentId}>
                <td>{s.displayName}（{s.username}）</td>
                <td>{s.litCount}</td>
                <td>{s.totalBuildLevel}</td>
                <td className={s.unresolvedWrongCount > 0 ? "panel-warn" : ""}>{s.unresolvedWrongCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <p className="panel-note">教师后台雏形：实时进度推送与图谱管理在后续里程碑。</p>
    </main>
  );
}
