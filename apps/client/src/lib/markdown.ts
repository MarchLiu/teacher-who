/**
 * lib/markdown.ts —— 前后端共用的前端 Markdown 渲染入口（学生详情/教师审核复用）。
 *
 * 安全与正确性决策：
 *   - marked 不做 HTML sanitize；而正文现在允许教师在审核页编辑，
 *     教师账户又可公开注册，不能把 raw HTML 原样注入学生端/教师端 DOM；
 *   - 现有正文大量使用数学不等号（如 a < 1、d < r），若按 raw HTML 解析，
 *     浏览器会把 `<a...` 一类文本误当标签吞掉——转义后反而渲染更正确；
 *   - 因此先把 `<` 转义再交给 marked：Markdown 语法（标题/列表/加粗/表格/引用）
 *     仍正常解析，raw HTML 一律按文本展示。`>` 不需要转义——单独的 `>`
 *     不能开始 HTML 标签，且 Markdown 引用块语法依赖它。若未来确实需要受控
 *     HTML 子集，应引入 DOMPurify 白名单，而不是放开 raw HTML。
 */
import { marked } from "marked";

function escapeRawHtml(markdown: string): string {
  return markdown.replace(/</g, "&lt;");
}

export async function renderKnowledgeMarkdown(markdown: string): Promise<string> {
  return (await marked.parse(escapeRawHtml(markdown), { async: true })) as string;
}
