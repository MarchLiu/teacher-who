/**
 * WrongBookPanel —— 错题本面板（里程碑 5）。
 *
 * spec 对应：「学生有全局的错题本……错题本和已解决习题分开列清。」
 *
 * 结构：
 *   按知识点分组（未解决数多的组排前，与服务端统计同序）；
 *   组内未解决条目在前、已解决在后（分开列清——已解决条目折叠淡化）；
 *   每条可展开看题干/解析/我的错误记录（最近一次错答 + 累计错误次数）；
 *   「重新挑战」发起单题重练（复用 BattleOverlay，store.startReview），
 *   答对播放销账反馈并把条目标记已解决。
 *
 * 移动端优先：底部抽屉式全屏面板（与 detail-panel 同一套设计语言），
 * 触控目标 ≥44px，长题干允许纵向滚动。
 */
import { useMemo } from "react";
import type { WrongQuestionEntry } from "@teacher/shared";
import { useMapStore, wrongEntryKey } from "./store";

const DIFFICULTY_LABELS = ["", "★", "★★", "★★★", "★★★★", "★★★★★"];

function formatTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** 单条错题卡：展开/收起 + 重新挑战。 */
function WrongEntryCard({ entry }: { entry: WrongQuestionEntry }) {
  const expanded = useMapStore((state) => state.wrongBook.expanded);
  const toggleWrongEntry = useMapStore((state) => state.toggleWrongEntry);
  const startReview = useMapStore((state) => state.startReview);
  const compositeKey = wrongEntryKey(entry);
  const isOpen = expanded.includes(compositeKey);
  const difficulty = entry.content.difficulty ?? 1;

  return (
    <li className={`wrong-entry ${entry.unresolved ? "wrong-entry--unresolved" : "wrong-entry--resolved"}`}>
      <button
        type="button"
        className="wrong-entry__head"
        onClick={() => toggleWrongEntry(compositeKey)}
        aria-expanded={isOpen}
      >
        <span className="wrong-entry__state">{entry.unresolved ? "未解决" : "已销账"}</span>
        <span className="wrong-entry__stem">{entry.content.stem}</span>
        <span className="wrong-entry__meta">
          错 {entry.wrongCount} 次 · {isOpen ? "▲" : "▼"}
        </span>
      </button>

      {isOpen && (
        <div className="wrong-entry__body">
          <p className="wrong-entry__meta-line">
            {entry.content.type === "choice" ? "单选题" : "填空题"} · 难度 {DIFFICULTY_LABELS[difficulty] ?? "★"} · 最近作答{" "}
            {formatTime(entry.lastAnsweredAt)}
          </p>
          {entry.content.type === "choice" && entry.content.options && (
            <ul className="wrong-entry__options">
              {Object.entries(entry.content.options).map(([letter, text]) => (
                <li key={letter}>
                  <strong>{letter}.</strong> {text}
                </li>
              ))}
            </ul>
          )}
          <p className="wrong-entry__record">
            {entry.unresolved ? "我的最近一次错答" : "最近一次作答（已答对）"}：
            <strong>{entry.lastAnswer || "（空）"}</strong>
          </p>
          <p className="wrong-entry__answer">参考答案：{entry.content.answer}</p>
          <p className="wrong-entry__analysis">{entry.content.analysis}</p>
          {entry.unresolved && (
            <button
              type="button"
              className="primary-button wrong-entry__challenge"
              onClick={() => {
                startReview(entry.questionId, entry.knowledgeId);
              }}
            >
              ⚔️ 重新挑战
            </button>
          )}
        </div>
      )}
    </li>
  );
}

export function WrongBookPanel() {
  const wrongBook = useMapStore((state) => state.wrongBook);
  const closeWrongBook = useMapStore((state) => state.closeWrongBook);
  const loadWrongBook = useMapStore((state) => state.loadWrongBook);
  const clearWrongBookFilter = useMapStore((state) => state.clearWrongBookFilter);

  // 分组派生：知识点 → { unresolved[], resolved[] }。
  // 组顺序按 stats.byKnowledge（未解决数降序）；stats 缺失时退回 entries 首现顺序。
  // filterKnowledgeId 非空时为「知识点局部错题本」（spec），只看该组。
  const groups = useMemo(() => {
    const order = wrongBook.stats?.byKnowledge.map((k) => k.knowledgeId) ?? [];
    const byKnowledge = new Map<number, { name: string; unresolved: WrongQuestionEntry[]; resolved: WrongQuestionEntry[] }>();
    for (const entry of wrongBook.entries) {
      if (wrongBook.filterKnowledgeId !== null && entry.knowledgeId !== wrongBook.filterKnowledgeId) continue;
      const bucket = byKnowledge.get(entry.knowledgeId) ?? { name: entry.knowledgeName, unresolved: [], resolved: [] };
      (entry.unresolved ? bucket.unresolved : bucket.resolved).push(entry);
      byKnowledge.set(entry.knowledgeId, bucket);
    }
    const ids = [...byKnowledge.keys()].sort((a, b) => {
      const ia = order.indexOf(a);
      const ib = order.indexOf(b);
      return (ia === -1 ? order.length : ia) - (ib === -1 ? order.length : ib) || a - b;
    });
    return ids.map((id) => ({ knowledgeId: id, ...byKnowledge.get(id)! }));
  }, [wrongBook.entries, wrongBook.stats, wrongBook.filterKnowledgeId]);

  const filterName =
    wrongBook.filterKnowledgeId !== null
      ? wrongBook.entries.find((e) => e.knowledgeId === wrongBook.filterKnowledgeId)?.knowledgeName ?? "该知识点"
      : null;

  if (!wrongBook.panelOpen) return null;

  return (
    <div className="wrongbook-panel" role="dialog" aria-label="错题本">
      <div className="wrongbook-panel__topbar">
        <div>
          <p className="wrongbook-panel__eyebrow">📕 错题本{filterName ? ` · ${filterName}` : ""}</p>
          <p className="wrongbook-panel__stats">
            {wrongBook.stats
              ? `未解决 ${wrongBook.stats.unresolved} · 已销账 ${wrongBook.stats.resolved} · 共 ${wrongBook.stats.total}`
              : wrongBook.status === "loading"
                ? "正在清点错题…"
                : "—"}
          </p>
          {wrongBook.filterKnowledgeId !== null && (
            <button type="button" className="wrongbook-panel__filter-chip" onClick={clearWrongBookFilter}>
              查看全部知识点 ×
            </button>
          )}
        </div>
        <div className="wrongbook-panel__actions">
          <button type="button" className="wrongbook-panel__refresh" onClick={() => void loadWrongBook()} aria-label="刷新错题本">
            ⟳
          </button>
          <button type="button" className="icon-button" onClick={closeWrongBook} aria-label="关闭错题本">
            ×
          </button>
        </div>
      </div>

      {wrongBook.status === "error" && (
        <p className="wrongbook-panel__error" role="alert">
          {wrongBook.error ?? "加载错题本失败"}
        </p>
      )}

      {wrongBook.status !== "error" && wrongBook.entries.length === 0 && wrongBook.status === "success" && (
        <div className="wrongbook-panel__empty">
          <p>🎉 错题本是空的——去知识点战斗吧，做错的题会收进这里。</p>
        </div>
      )}

      <div className="wrongbook-panel__list">
        {groups.map((group) => (
          <section key={group.knowledgeId} className="wrong-group">
            <h3 className="wrong-group__title">
              {group.name}
              <span className="wrong-group__count">
                未解决 {group.unresolved.length}
                {group.resolved.length > 0 ? ` · 已销账 ${group.resolved.length}` : ""}
              </span>
            </h3>
            <ul className="wrong-group__entries">
              {/* 未解决在前、已解决在后——spec「错题本和已解决习题分开列清」 */}
              {group.unresolved.map((entry) => (
                <WrongEntryCard key={wrongEntryKey(entry)} entry={entry} />
              ))}
              {group.resolved.map((entry) => (
                <WrongEntryCard key={wrongEntryKey(entry)} entry={entry} />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
