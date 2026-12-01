/**
 * ContentReviewPanel —— 教师端知识点讲解正文审核界面（里程碑 11）。
 *
 * 交互结构（移动端优先，单页内状态切换，不引路由库）：
 *   - 手机窄屏：列表与详情互相替换（详情顶部有「返回列表」）；
 *   - 平板/PC：左列表 + 右详情的双栏工作台；
 *   - 列表支持状态筛选（待审核/已通过/全部）、模块过滤、搜索与分页；
 *   - 详情渲染完整 Markdown，支持「通过 / 退回待审核 / 编辑正文」。
 *
 * 状态管理沿用教师台现有惯例：React useState/useEffect + apiFetch + zod 契约校验
 * （教师后台是低频管理视图，尚未引入跨页面 Zustand store；学生地图才是高频共享状态）。
 *
 * 学生端联动规则在界面顶部与详情中显式注明：
 *   学生端当前可见所有已入库正文；AI 且待审核时显示角标，
 *   审核通过后角标消失。审核是质量背书，不是上线闸门。
 */
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  contentReviewDetailSchema,
  contentReviewListResultSchema,
  type ContentReviewDetail,
  type ContentReviewItem,
  type ContentReviewListResult,
  type ContentReviewStatusFilter,
  type PatchKnowledgeContentInput,
} from "@teacher/shared";
import { apiFetch } from "../lib/api";
import { renderKnowledgeMarkdown } from "../lib/markdown";
import { useAuthStore } from "./auth-store";

const GRAPH_KEY = "primary";

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString("zh-CN", { hour12: false });
}

function sourceLabel(source: ContentReviewItem["source"]): string {
  return source === "ai" ? "AI 补充" : "教师整理";
}

function statusLabel(status: ContentReviewItem["review_status"]): string {
  return status === "pending" ? "待审核" : "已通过";
}

/** 与学生端同一渲染方案：lib/markdown.ts 的转义 raw HTML + marked 管线。 */
function useMarkdownHtml(markdown: string | null): string {
  const [html, setHtml] = useState("");
  useEffect(() => {
    if (markdown === null) {
      setHtml("");
      return;
    }
    let cancelled = false;
    void (async () => {
      const rendered = await renderKnowledgeMarkdown(markdown);
      if (!cancelled) setHtml(rendered);
    })();
    return () => {
      cancelled = true;
    };
  }, [markdown]);
  return html;
}

function StatusBadge({ status }: { status: ContentReviewItem["review_status"] }) {
  return <span className={`review-badge review-badge--${status}`}>{statusLabel(status)}</span>;
}

function SourceBadge({ source }: { source: ContentReviewItem["source"] }) {
  return <span className={`review-badge review-badge--${source}`}>{sourceLabel(source)}</span>;
}

interface DetailProps {
  detail: ContentReviewDetail | null;
  loading: boolean;
  error: string | null;
  mutating: boolean;
  onBack: () => void;
  onPatch: (input: PatchKnowledgeContentInput) => Promise<boolean>;
}

function ReviewDetail({ detail, loading, error, mutating, onBack, onPatch }: DetailProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [editorView, setEditorView] = useState<"edit" | "preview">("edit");

  // 换详情时退出编辑模式：草稿属于某一篇正文，绝不能串到下一篇。
  useEffect(() => {
    setEditing(false);
    setDraft("");
    setEditorView("edit");
  }, [detail?.knowledgeId]);

  const markdown = editing ? draft : (detail?.body_md ?? null);
  const html = useMarkdownHtml(markdown);

  const metaRows = useMemo(() => {
    if (!detail) return [];
    return [
      ["业务 key", detail.key],
      ["模块", detail.moduleName || detail.module || "—"],
      ["关联边", `${detail.edgeCount} 条（当前图谱未过期边）`],
      ["正文长度", `${detail.bodyLength} 字`],
      ["更新时间", formatTime(detail.updatedAt)],
    ] as const;
  }, [detail]);

  if (loading) {
    return (
      <section className="review-detail review-detail--loading">
        <button type="button" className="link-button review-back" onClick={onBack}>
          ← 返回列表
        </button>
        <p>正文加载中…</p>
      </section>
    );
  }

  if (error) {
    return (
      <section className="review-detail">
        <button type="button" className="link-button review-back" onClick={onBack}>
          ← 返回列表
        </button>
        <p className="auth-error" role="alert">
          {error}
        </p>
      </section>
    );
  }

  if (!detail) {
    return (
      <section className="review-detail review-detail--empty">
        <p className="panel-empty">从左侧选择一篇讲解正文开始审核。</p>
      </section>
    );
  }

  async function approve() {
    await onPatch({ action: "approve" });
  }

  async function returnToPending() {
    await onPatch({ action: "return" });
  }

  async function saveEdit() {
    const ok = await onPatch({ action: "edit", body_md: draft });
    if (ok) {
      setEditing(false);
      setEditorView("edit");
    }
  }

  return (
    <section className="review-detail" aria-label="讲解正文审核详情">
      <button type="button" className="link-button review-back" onClick={onBack}>
        ← 返回列表
      </button>

      <div className="review-detail__header">
        <div>
          <p className="review-detail__eyebrow">知识点讲解审核</p>
          <h2>{detail.name}</h2>
        </div>
        <div className="review-detail__badges">
          <SourceBadge source={detail.source} />
          <StatusBadge status={detail.review_status} />
        </div>
      </div>

      {detail.description && <p className="review-detail__description">{detail.description}</p>}

      <dl className="review-meta">
        {metaRows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>

      <p className="review-visibility-note">{detail.studentVisibilityNote}</p>

      <div className="review-actions">
        {detail.review_status === "pending" ? (
          <button type="button" className="review-action review-action--approve" disabled={mutating || editing} onClick={() => void approve()}>
            ✓ 通过审核
          </button>
        ) : (
          <button type="button" className="review-action review-action--return" disabled={mutating || editing} onClick={() => void returnToPending()}>
            ↩ 退回待审核
          </button>
        )}
        {!editing ? (
          <button
            type="button"
            className="review-action review-action--edit"
            disabled={mutating}
            onClick={() => {
              setDraft(detail.body_md);
              setEditing(true);
              setEditorView("edit");
            }}
          >
            ✎ 编辑正文
          </button>
        ) : (
          <button type="button" className="review-action review-action--secondary" disabled={mutating} onClick={() => setEditing(false)}>
            取消编辑
          </button>
        )}
      </div>

      {editing ? (
        <div className="review-editor">
          <div className="review-editor__tabs" role="tablist" aria-label="编辑/预览切换">
            <button
              type="button"
              className={`editor-tab${editorView === "edit" ? " editor-tab--active" : ""}`}
              onClick={() => setEditorView("edit")}
            >
              编辑 Markdown
            </button>
            <button
              type="button"
              className={`editor-tab${editorView === "preview" ? " editor-tab--active" : ""}`}
              onClick={() => setEditorView("preview")}
            >
              预览效果
            </button>
          </div>
          {editorView === "edit" ? (
            <textarea
              className="review-editor__textarea"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              rows={18}
              aria-label="编辑讲解正文 Markdown"
            />
          ) : (
            <div className="review-markdown review-markdown--preview" dangerouslySetInnerHTML={{ __html: html }} />
          )}
          <div className="review-editor__actions">
            <button
              type="button"
              className="review-action review-action--approve"
              disabled={mutating || draft.trim().length === 0}
              onClick={() => void saveEdit()}
            >
              {mutating ? "保存中…" : "保存并通过"}
            </button>
            <span className="review-editor__hint">保存即视为已通过审核；原始来源（AI/教师）保留不变。</span>
          </div>
        </div>
      ) : (
        <article className="review-markdown" dangerouslySetInnerHTML={{ __html: html }} />
      )}
    </section>
  );
}

export function ContentReviewPanel({ onBack }: { onBack: () => void }) {
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const [status, setStatus] = useState<ContentReviewStatusFilter>("pending");
  const [module, setModule] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [list, setList] = useState<ContentReviewListResult | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<ContentReviewDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [mutating, setMutating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const pageSize = 20;

  const loadList = useCallback(async () => {
    setListLoading(true);
    const params = new URLSearchParams({ status, page: String(page), pageSize: String(pageSize) });
    if (module) params.set("module", module);
    if (search) params.set("search", search);
    const result = await apiFetch(`/api/graphs/${GRAPH_KEY}/content-review?${params.toString()}`);
    if (!result.ok) {
      setListError(result.message ?? "加载审核列表失败");
      setListLoading(false);
      return;
    }
    try {
      const parsed = contentReviewListResultSchema.parse(result.data);
      setList(parsed);
      setListError(null);
    } catch {
      setListError("审核列表数据格式异常");
    } finally {
      setListLoading(false);
    }
  }, [status, page, module, search]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  // 操作反馈自动消退：它是「刚刚那一下」的确认，不是常驻横幅。
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (selectedId === null) {
      setDetail(null);
      setDetailError(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    setDetailError(null);
    void (async () => {
      const result = await apiFetch(`/api/graphs/${GRAPH_KEY}/content-review/${selectedId}`);
      if (cancelled) return;
      if (!result.ok) {
        setDetail(null);
        setDetailError(result.message ?? "加载正文详情失败");
        setDetailLoading(false);
        return;
      }
      try {
        setDetail(contentReviewDetailSchema.parse(result.data));
        setDetailError(null);
      } catch {
        setDetail(null);
        setDetailError("正文详情数据格式异常");
      } finally {
        setDetailLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  function chooseStatus(next: ContentReviewStatusFilter) {
    setStatus(next);
    setPage(1);
  }

  function submitSearch(event: FormEvent) {
    event.preventDefault();
    setSearch(searchInput.trim());
    setPage(1);
  }

  function chooseModule(next: string) {
    setModule(next);
    setPage(1);
  }

  async function patchDetail(input: PatchKnowledgeContentInput): Promise<boolean> {
    if (!detail) return false;
    setMutating(true);
    try {
      const result = await apiFetch(`/api/graphs/${GRAPH_KEY}/content-review/${detail.knowledgeId}`, {
        method: "PATCH",
        body: input,
      });
      if (!result.ok) {
        setDetailError(result.message ?? "审核操作失败");
        return false;
      }
      try {
        const parsed = contentReviewDetailSchema.parse(result.data);
        setDetail(parsed);
        setDetailError(null);
        if (input.action === "approve") setNotice(`已通过「${parsed.name}」的讲解正文`);
        if (input.action === "return") setNotice(`已把「${parsed.name}」退回待审核`);
        if (input.action === "edit") setNotice(`已保存「${parsed.name}」的修订，并标记为已通过`);
        // 审核状态影响列表分片：写操作后整体重载，避免本地状态与服务端漂移。
        await loadList();
        return true;
      } catch {
        setDetailError("审核响应数据格式异常");
        return false;
      }
    } finally {
      setMutating(false);
    }
  }

  const totalPages = list ? Math.max(1, Math.ceil(list.total / list.pageSize)) : 1;

  return (
    <main className={`panel-page panel-page--wide review-page${selectedId !== null ? " review-page--detail-open" : ""}`}>
      <header className="panel-header">
        <h1>讲解正文审核</h1>
        <div className="panel-user">
          {user?.displayName}（教师）
          <button type="button" className="link-button" onClick={onBack}>
            ← 返回学生列表
          </button>
          <button type="button" onClick={() => void logout()} className="link-button">
            退出
          </button>
        </div>
      </header>

      <p className="review-visibility-note review-visibility-note--top">
        学生端当前可见所有已入库正文；AI 且待审核时显示「AI 补充 · 待教师审核」角标，审核通过后角标消失。
      </p>

      {notice && (
        <p className="panel-notice" role="status">
          {notice}
        </p>
      )}
      {listError && (
        <p className="auth-error" role="alert">
          {listError}
        </p>
      )}

      <div className="review-toolbar">
        <div className="review-status-tabs" role="tablist" aria-label="审核状态筛选">
          {(
            [
              ["pending", `待审核 ${list?.counts.pending ?? "…"}`],
              ["approved", `已通过 ${list?.counts.approved ?? "…"}`],
              ["all", `全部 ${list?.counts.total ?? "…"}`],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={`editor-tab${status === value ? " editor-tab--active" : ""}`}
              onClick={() => chooseStatus(value)}
            >
              {label}
            </button>
          ))}
        </div>

        <form className="review-filter" onSubmit={submitSearch}>
          <select value={module} onChange={(event) => chooseModule(event.target.value)} aria-label="按模块筛选">
            <option value="">全部模块</option>
            {(list?.modules ?? []).map((item) => (
              <option key={item.moduleName || item.module || "未分组"} value={item.moduleName}>
                {item.moduleName || item.module || "未分组"}（待审 {item.pending}/{item.total}）
              </option>
            ))}
          </select>
          <input
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="搜索知识点 / 正文 / 模块"
            aria-label="搜索讲解正文"
          />
          <button type="submit">搜索</button>
          {search && (
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setSearchInput("");
                setSearch("");
                setPage(1);
              }}
            >
              清除
            </button>
          )}
        </form>
      </div>

      <div className={`review-layout${selectedId !== null ? " review-layout--has-detail" : ""}`}>
        <section className="review-list" aria-label="讲解正文列表">
          {listLoading ? (
            <p>列表加载中…</p>
          ) : !list || list.items.length === 0 ? (
            <p className="panel-empty">当前筛选下没有讲解正文。</p>
          ) : (
            <>
              <div className="review-list__items">
                {list.items.map((item) => (
                  <button
                    key={item.knowledgeId}
                    type="button"
                    className={`review-item${selectedId === item.knowledgeId ? " review-item--active" : ""}`}
                    onClick={() => setSelectedId(item.knowledgeId)}
                  >
                    <span className="review-item__title-row">
                      <span className="review-item__title">{item.name}</span>
                      <span className="review-item__badges">
                        <SourceBadge source={item.source} />
                        <StatusBadge status={item.review_status} />
                      </span>
                    </span>
                    <span className="review-item__meta">
                      {item.moduleName || item.module || "未分组"} · {item.edgeCount} 条关联边 · {item.bodyLength} 字
                    </span>
                    <span className="review-item__excerpt">{item.excerpt}</span>
                    <span className="review-item__time">更新于 {formatTime(item.updatedAt)}</span>
                  </button>
                ))}
              </div>

              <div className="review-pagination">
                <button type="button" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                  ← 上一页
                </button>
                <span>
                  第 {list.page} / {totalPages} 页 · 共 {list.total} 篇
                </span>
                <button type="button" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                  下一页 →
                </button>
              </div>
            </>
          )}
        </section>

        <ReviewDetail
          detail={detail}
          loading={detailLoading}
          error={detailError}
          mutating={mutating}
          onBack={() => setSelectedId(null)}
          onPatch={patchDetail}
        />
      </div>
    </main>
  );
}
