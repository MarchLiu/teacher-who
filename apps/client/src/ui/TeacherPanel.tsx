/**
 * TeacherPanel —— 教师工作台（里程碑 7 完整版）。
 *
 * 三个视图层级（单页内状态切换，不引路由库——视图层级只有两层）：
 *   1. 学生列表：概览表格（点亮率/状态分布/建设度/未解决错题/最近活跃）
 *      + 按用户名添加 + 移出名下（二次确认）；
 *   2. 学生详情：错题分布（按知识点分列未解决/已解决）+ 最近 20 条作答时间线；
 *   3. 图谱编辑器入口：跳到 GraphEditor（由 App 层切换——编辑器是独立大视图）。
 *
 * 数据来源全部是 /api/teachers/:id/*——权限矩阵在服务端，
 * 前端不重复判断「是不是我的学生」，只做错误消息的忠实呈现。
 */
import { useEffect, useState, type FormEvent } from "react";
import {
  teacherStudentsResultSchema,
  teacherStudentDetailSchema,
  type TeacherStudentDetail,
  type TeacherStudentOverview,
} from "@teacher/shared";
import { useAuthStore } from "./auth-store";
import { apiFetch } from "../lib/api";

function formatTime(iso: string | null): string {
  if (!iso) return "从未作答";
  return new Date(iso).toLocaleString();
}

/** 学生详情视图：错题分布 + 近期作答时间线。 */
function StudentDetail({
  teacherId,
  student,
  onBack,
}: {
  teacherId: number;
  student: TeacherStudentOverview;
  onBack: () => void;
}) {
  const [detail, setDetail] = useState<TeacherStudentDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      const result = await apiFetch(`/api/teachers/${teacherId}/students/${student.studentId}`);
      if (!result.ok) {
        setError(result.message ?? "加载学生详情失败");
        return;
      }
      try {
        setDetail(teacherStudentDetailSchema.parse(result.data));
      } catch {
        setError("详情数据格式异常");
      }
    })();
  }, [teacherId, student.studentId]);

  return (
    <section className="panel-section">
      <button type="button" className="link-button" onClick={onBack}>
        ← 返回学生列表
      </button>
      <h2>
        {student.displayName}（{student.username}）
      </h2>
      {error && (
        <p className="auth-error" role="alert">
          {error}
        </p>
      )}
      {detail === null ? (
        <p>加载中…</p>
      ) : (
        <>
          <div className="stat-cards">
            <div className="stat-card">
              <div className="stat-card__value">
                {detail.overview.litCount}/{detail.overview.totalNodes}
              </div>
              <div className="stat-card__label">点亮进度</div>
            </div>
            <div className="stat-card">
              <div className="stat-card__value">{detail.overview.totalBuildLevel}</div>
              <div className="stat-card__label">累计建设度</div>
            </div>
            <div className="stat-card">
              <div className="stat-card__value panel-warn">{detail.wrongStats.unresolved}</div>
              <div className="stat-card__label">未解决错题</div>
            </div>
            <div className="stat-card">
              <div className="stat-card__value">{detail.wrongStats.resolved}</div>
              <div className="stat-card__label">已解决错题</div>
            </div>
          </div>

          <h3>错题分布（按知识点）</h3>
          {detail.wrongStats.byKnowledge.length === 0 ? (
            <p className="panel-empty">没有错题为零的好学生——或还没开始做题。</p>
          ) : (
            <table className="panel-table">
              <thead>
                <tr>
                  <th>知识点</th>
                  <th>未解决</th>
                  <th>已解决</th>
                </tr>
              </thead>
              <tbody>
                {detail.wrongStats.byKnowledge.map((row) => (
                  <tr key={row.knowledgeId}>
                    <td>{row.knowledgeName}</td>
                    <td className={row.unresolved > 0 ? "panel-warn" : ""}>{row.unresolved}</td>
                    <td>{row.resolved}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <h3>近期作答（最近 {detail.recentAnswers.length} 条）</h3>
          {detail.recentAnswers.length === 0 ? (
            <p className="panel-empty">还没有作答记录。</p>
          ) : (
            <table className="panel-table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>题目</th>
                  <th>知识点</th>
                  <th>作答</th>
                  <th>结果</th>
                </tr>
              </thead>
              <tbody>
                {detail.recentAnswers.map((answer) => (
                  <tr key={answer.answerId}>
                    <td>{formatTime(answer.answeredAt)}</td>
                    <td className="cell-ellipsis" title={answer.stem}>
                      {answer.stem || answer.questionKey}
                    </td>
                    <td>{answer.knowledgeName}</td>
                    <td>{answer.answer}</td>
                    <td className={answer.correct ? "panel-ok" : "panel-warn"}>{answer.correct ? "✓ 对" : "✗ 错"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </section>
  );
}

export function TeacherPanel({
  onOpenGraphEditor,
  onOpenContentReview,
}: {
  onOpenGraphEditor: () => void;
  onOpenContentReview: () => void;
}) {
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const [students, setStudents] = useState<TeacherStudentOverview[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newStudent, setNewStudent] = useState("");
  const [adding, setAdding] = useState(false);
  const [selected, setSelected] = useState<TeacherStudentOverview | null>(null);
  const [confirmingRemove, setConfirmingRemove] = useState<number | null>(null);

  async function load() {
    if (!user) return;
    const result = await apiFetch(`/api/teachers/${user.id}/students`);
    if (!result.ok) {
      setError(result.message ?? "加载学生列表失败");
      return;
    }
    try {
      const data = teacherStudentsResultSchema.parse(result.data);
      setStudents(data.students);
      setError(null);
    } catch {
      setError("学生列表数据格式异常");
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
      const result = await apiFetch(`/api/teachers/${user.id}/students`, {
        method: "POST",
        body: { studentUsername: newStudent.trim() },
      });
      if (!result.ok) {
        setError(result.message ?? "添加失败");
      } else {
        setNewStudent("");
        setError(null);
        await load();
      }
    } finally {
      setAdding(false);
    }
  }

  async function onRemove(studentId: number) {
    if (!user) return;
    const result = await apiFetch(`/api/teachers/${user.id}/students/${studentId}`, { method: "DELETE" });
    if (!result.ok) {
      setError(result.message ?? "移出失败");
    } else {
      setError(null);
      if (selected?.studentId === studentId) setSelected(null);
      await load();
    }
    setConfirmingRemove(null);
  }

  return (
    <main className="panel-page">
      <header className="panel-header">
        <h1>教师工作台</h1>
        <div className="panel-user">
          {user?.displayName}（教师）
          <button type="button" className="link-button" onClick={onOpenGraphEditor}>
            图谱编辑器 →
          </button>
          <button type="button" className="link-button" onClick={onOpenContentReview}>
            讲解审核 →
          </button>
          <button type="button" onClick={() => void logout()} className="link-button">
            退出
          </button>
        </div>
      </header>

      {selected ? (
        <StudentDetail teacherId={user!.id} student={selected} onBack={() => setSelected(null)} />
      ) : (
        <>
          <form className="panel-add" onSubmit={onAdd}>
            <input
              value={newStudent}
              onChange={(e) => setNewStudent(e.target.value)}
              placeholder="输入学生用户名，添加到名下"
              aria-label="学生用户名"
            />
            <button type="submit" disabled={adding || !newStudent.trim()}>
              添加学生
            </button>
          </form>

          {error && (
            <p className="auth-error" role="alert">
              {error}
            </p>
          )}

          {students === null ? (
            <p>加载中…</p>
          ) : students.length === 0 ? (
            <p className="panel-empty">还没有名下学生——用上面的输入框按用户名添加。</p>
          ) : (
            <table className="panel-table">
              <thead>
                <tr>
                  <th>学生</th>
                  <th>点亮进度</th>
                  <th>状态分布</th>
                  <th>建设度</th>
                  <th>未解决错题</th>
                  <th>最近活跃</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {students.map((s) => (
                  <tr key={s.studentId}>
                    <td>
                      {s.displayName}（{s.username}）
                    </td>
                    <td>
                      {s.litCount}/{s.totalNodes}
                    </td>
                    <td className="cell-states">
                      {(
                        [
                          ["已点亮", s.exploredCount],
                          ["建设中", s.developingCount],
                          ["已掌握", s.masteredCount],
                        ] as const
                      )
                        .filter(([, count]) => count > 0)
                        .map(([label, count]) => `${label} ${count}`)
                        .join(" · ") || "—"}
                    </td>
                    <td>{s.totalBuildLevel}</td>
                    <td className={s.unresolvedWrongCount > 0 ? "panel-warn" : ""}>{s.unresolvedWrongCount}</td>
                    <td>{formatTime(s.lastActiveAt)}</td>
                    <td>
                      <button type="button" className="link-button" onClick={() => setSelected(s)}>
                        详情
                      </button>
                      {confirmingRemove === s.studentId ? (
                        <>
                          <button type="button" className="link-button panel-warn" onClick={() => void onRemove(s.studentId)}>
                            确认移出
                          </button>
                          <button type="button" className="link-button" onClick={() => setConfirmingRemove(null)}>
                            取消
                          </button>
                        </>
                      ) : (
                        <button type="button" className="link-button" onClick={() => setConfirmingRemove(s.studentId)}>
                          移出
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </main>
  );
}
