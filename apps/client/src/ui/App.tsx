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
import { questionDetailSchema, type BattleQuestion } from "@teacher/shared";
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
import { ContentReviewPanel } from "./ContentReviewPanel";
import { useMapStore } from "./store";
import { useAuthStore } from "./auth-store";
import { apiFetch } from "../lib/api";
import { parseDeeplink } from "../lib/deeplink";

/**
 * 深链编排（里程碑 9）：把地址栏的 RESTful URL 落到地图/战斗状态上。
 *
 * 时序约束：必须等「身份就绪 + 个人地图加载成功」之后才能解析——
 * 知识点定位依赖地图节点全集，习题深链依赖战斗状态机空闲。
 * 返回一次性提示文案（null 表示无需提示）：未探索/不存在/无法识别的
 * 深链不静默失败，在状态条下方给出明确原因。
 *
 * 只处理「进入应用时的那一次」深链；应用内导航（未来若加 history 切换）
 * 需要监听 popstate——当前入口只有「打开/刷新/分享链接」，pushState 收听
 * 待真正出现应用内链接组件时再补（避免过度设计）。
 */
function useDeeplinkResolution(): string | null {
  const [notice, setNotice] = useState<string | null>(null);
  const authStatus = useAuthStore((s) => s.status);
  const user = useAuthStore((s) => s.user);
  const mapStatus = useMapStore((s) => s.status);

  // 提示自动消退：深链原因是「入场时的一次性解释」，不是常驻状态。
  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (authStatus !== "authenticated" || !user || user.role !== "student") return;
    if (mapStatus !== "success") return;

    const target = parseDeeplink(window.location.pathname);
    if (target.kind === "map") return;

    const store = useMapStore.getState();

    if (target.kind === "other") {
      setNotice(`无法识别的链接：${target.path}——已回到地图`);
      return;
    }

    if (target.kind === "knowledge") {
      const node = store.nodes.find((n) => n.key === target.key);
      if (!node) {
        setNotice(`知识点「${target.key}」不在当前图谱中（不存在或已失效）`);
        return;
      }
      if (node.state === "unexplored") {
        // 迷雾语义优先于深链便利：未探索节点不定位、不打开详情——
        // 否则深链就成了「透视迷雾」的越权通道。相机聚焦 + 提示概略方位也不给：
        // 「那里似乎有什么」是战争迷雾体验的最后底线。
        setNotice(`知识点「${target.key}」尚未探索——先点亮与它相邻的知识点`);
        return;
      }
      store.selectNode(node.id);
      store.requestFocus(node.id);
      return;
    }

    // 习题深链：拉取习题公开轮廓，按权重最高的直接关联知识点开战（单题会话）。
    if (target.kind === "question") {
      let cancelled = false;
      void (async () => {
        const result = await apiFetch(`/api/questions/${target.questionId}`);
        if (cancelled) return;
        if (!result.ok || !result.data) {
          setNotice(
            result.status === 404
              ? `习题 #${target.questionId} 不存在`
              : `习题加载失败：${result.message ?? "网络异常"}`,
          );
          return;
        }
        let detail;
        try {
          detail = questionDetailSchema.parse(result.data);
        } catch {
          setNotice("习题数据异常（契约校验失败）");
          return;
        }
        if (detail.knowledgeLinks.length === 0) {
          setNotice("该习题未关联任何知识点，无法进入练习");
          return;
        }
        // 语境选择：权重最高的直接关联知识点（与服务端缺省口径一致）。
        // 未点亮也能进入——与战斗入口「是否限制已点亮节点」的现有口径一致
        // （最小实现不限制，见 server routes/battle.ts 注释）。
        const best = detail.knowledgeLinks[0]!;
        const question: BattleQuestion = {
          questionId: detail.questionId,
          key: detail.key,
          content: detail.content,
          relevance: best.weight,
          relevanceSource: "direct",
        };
        const started = useMapStore.getState().startBattleWithQuestions(best.knowledgeId, [question]);
        if (!started) {
          setNotice("当前有进行中的战斗，无法进入该习题");
        }
      })();
      return () => {
        cancelled = true;
      };
    }
    return;
    // 地图加载完成后解析一次即可；节点数据后续变化（探索/战斗）不再重放深链——
    // 深链是「入场券」，不是持续绑定的路由状态。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authStatus, user, mapStatus]);

  return notice;
}

/** 学生视图：里程碑 3-5 的地图主界面 + 用户角标。 */
function StudentView() {
  const status = useMapStore((state) => state.status);
  const error = useMapStore((state) => state.error);
  const nodes = useMapStore((state) => state.nodes);
  const wrongStats = useMapStore((state) => state.wrongBook.stats);
  const openWrongBook = useMapStore((state) => state.openWrongBook);
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const deeplinkNotice = useDeeplinkResolution();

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
      {deeplinkNotice && (
        <div className="deeplink-notice" role="status">
          {deeplinkNotice}
        </div>
      )}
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
  const [view, setView] = useState<"students" | "editor" | "content-review">("students");
  if (view === "editor") {
    // "primary" 由服务端解析为当前正式图谱（与学生端默认图谱同规则）——
    // 前端不硬编码图谱 key，将来图谱改名/换版也不需要改前端。
    return <GraphEditor graphKey="primary" onBack={() => setView("students")} />;
  }
  if (view === "content-review") {
    return <ContentReviewPanel onBack={() => setView("students")} />;
  }
  return <TeacherPanel onOpenGraphEditor={() => setView("editor")} onOpenContentReview={() => setView("content-review")} />;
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
