/**
 * markdown.test.ts —— 讲解正文渲染管线单元测试。
 *
 * 关键契约：Markdown 语法照常渲染；raw HTML 不进入 DOM HTML 结构；
 * 数学不等号按文本保留（现有高考正文大量使用 a < 1 / d < r）。
 */
import { describe, expect, it } from "vitest";
import { renderKnowledgeMarkdown } from "./markdown";

describe("renderKnowledgeMarkdown", () => {
  it("保留 Markdown 结构，同时转义 raw HTML", async () => {
    const html = await renderKnowledgeMarkdown("## 标题\n\n**重点** 与 <script>alert(1)</script>");
    expect(html).toContain("<h2>标题</h2>");
    expect(html).toContain("<strong>重点</strong>");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("数学不等号不会被浏览器误认为 HTML 标签，引用块语法仍保留", async () => {
    const html = await renderKnowledgeMarkdown("当 a < 1 且 d < r 时成立\n\n> 注：a > 0");
    expect(html).toContain("a &lt; 1");
    expect(html).toContain("d &lt; r");
    expect(html).toContain("<blockquote>");
    expect(html).toContain("a &gt; 0");
  });
});
