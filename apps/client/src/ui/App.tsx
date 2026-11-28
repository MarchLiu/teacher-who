/**
 * App —— 页面装配（里程碑 6：身份闸门 + 角色视图分派）。
 *
 * 视图分派逻辑（身份驱动，单向数据流）：
 *   status=unknown        → 全屏加载（启动时正在用 cookie 问 /api/auth/me）
 *   anonymous             → 登录/注册页（唯一的入口，无地图数据流出）
 *   authenticated + student → 学生地图（里程碑 3-5 的完整体验）
 *   authenticated + teacher → 教师面板（我的学生 + 进度概览）
 *   authenticated + admin   → 占位管理页（只读用户列表）
 *
 * 学生地图的数据流（与里程碑 3-5 相同）：
 *   后端个人地图 API → store.loadMap → store.nodes/edges（含探索状态）→ Phaser 迷雾渲染
 *   Phaser 点击 → bridge.emit('node:select') → store.selectNode → 面板出现
 *   面板「探索」按钮 → store.exploreNode（乐观更新）→ 服务端确认 → bridge.emit('explore:success') → 点亮动画
 *
 * 账户切换的卫生：user.id 变化时重置地图 store——
 * 学生 A 的探索状态绝不能残留给学生 B（zustand 是内存态，不重置就串号）。
 */
import { useEffect, useState } from "react";
import { gameBridge } from "../bridge";
import { GameCanvas } from "../game/GameCanvas";
import { bindGameBridgeToStore } from "./bindGameBridge";
import { BattleOverlay } from "./BattleOverlay";
import { NodeDetailPanel } from "./NodeDetailPanel";
import { WrongBookPanel } from "./WrongBookPanel";
import { LoginPage } from "./LoginPage";
import { TeacherPanel } from "./TeacherPanel";
import { AdminPanel } from "./AdminPanel";
import { GraphEditor } from "./GraphEditor";
import { useMapStore } from "./store";
import { useAuthStore } from "./auth-store";

/** 学生视图：里程碑 3-5 的地图主界面 + 用户角标。 */
function StudentView() {
  const status = useMapStore((state) => state.status);
  const error = useMapStore((state) => state.error);
  const nodes = useMapStore((state) => state.nodes);
  const wrongStats = useMapStore((state) => state.wrongBook.stats);
  const openWrongBook = useMapStore((state) => state.openWrongBook);
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);

  useEffect(() => {
    // 桥监听器的安装/卸载与 React 生命周期绑定，避免热更新或重挂载后重复订阅。
    return bindGameBridgeToStore(gameBridge);
  }, []);

  const exploredCount = nodes.filter((n) => n.state === "explored").length;
  const explorableCount = nodes.filter((n) => n.state === "explorable").length;

  const statusText =
    status === "loading"
      ? "正在展开个人地图…"
      : status === "error"
        ? `加载失败：${error ?? "未知错误"}`
        : status === "success"
          ? `已点亮 ${exploredCount} · 可探索 ${explorableCount}`
          : "准备加载";

  return (
    <main className="app-shell">
      <GameCanvas />
      <div className={`status-pill status-pill--${status}`} role="status">
        {statusText}
      </div>
      <div className="user-badge">
        <span className="user-badge__name">{user?.displayName}</span>
        <button type="button" className="link-button" onClick={() => void logout()}>
          退出
        </button>
      </div>
      <button type="button" className="wrongbook-entry" onClick={openWrongBook} aria-label="打开错题本">
        📕 错题本
        {wrongStats && wrongStats.unresolved > 0 && <span className="wrongbook-entry__badge">{wrongStats.unresolved}</span>}
      </button>
      <div className="gesture-hint">拖拽平移 · 滚轮/双指缩放 · 点击发光节点开始探索</div>
      <NodeDetailPanel />
      <WrongBookPanel />
      <BattleOverlay />
    </main>
  );
}

/**
 * 教师视图（里程碑 7）：工作台（学生管理）与图谱编辑器两个子视图切换。
 * 编辑器目标图谱取「primary 优先、否则 id 最小」——与学生端同一份图谱，
 * 教师编辑的就是学生看到的地图（数据语义的一致性比多图谱灵活性重要）。
 */
function TeacherView() {
  const [view, setView] = useState<"students" | "editor">("students");
  if (view === "editor") {
    // "primary" 由服务端解析为当前正式图谱（与学生端默认图谱同规则）——
    // 前端不硬编码图谱 key，将来图谱改名/换版也不需要改前端。
    return <GraphEditor graphKey="primary" onBack={() => setView("students")} />;
  }
  return <TeacherPanel onOpenGraphEditor={() => setView("editor")} />;
}

export function App() {
  const authStatus = useAuthStore((s) => s.status);
  const user = useAuthStore((s) => s.user);

  // 启动即恢复会话：httpOnly cookie 只有服务端能验证，必须先问。
  useEffect(() => {
    void useAuthStore.getState().me();
  }, []);

  // 身份就绪后的两卫生动作：
  //   1. 把当前用户 id 写入地图 store（学生视图的所有 API 都按 :id 寻址）；
  //   2. 账户切换时重置地图并重新加载——内存态绝不能跨账户残留。
  useEffect(() => {
    if (authStatus !== "authenticated" || !user || user.role !== "student") return;
    const mapStore = useMapStore.getState();
    if (mapStore.studentId !== user.id) {
      mapStore.reset();
      useMapStore.setState({ studentId: user.id });
    }
    void useMapStore.getState().loadMap();
    // 错题本同步首载：详情面板的「本知识点错题 N 道」与入口徽标都依赖它。
    void useMapStore.getState().loadWrongBook();
  }, [authStatus, user]);

  if (authStatus === "unknown") {
    return (
      <main className="auth-shell">
        <p className="auth-loading">正在恢复会话…</p>
      </main>
    );
  }

  if (authStatus === "anonymous" || !user) {
    return <LoginPage />;
  }

  switch (user.role) {
    case "teacher":
      return <TeacherView />;
    case "admin":
      return <AdminPanel />;
    default:
      return <StudentView />;
  }
}
