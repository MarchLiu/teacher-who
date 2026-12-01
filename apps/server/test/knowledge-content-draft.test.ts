/**
 * knowledge-content-draft.test.ts —— 内容种子文件质量门（纯逻辑，无需数据库）。
 *
 * 为什么值得测：种子文件是新部署的初始化数据，key 错位/正文过短会在
 * 导入时才爆雷——把这扇门挪到测试里，CI 就能拦住坏种子。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadKnowledgeContentDraft } from "../../../db/knowledge-content-lib.js";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "../../..");

describe("knowledge-content-draft.json 种子质量", () => {
  const draftPath = join(repoRoot, "documents/knowledge-content-draft.json");
  const draft = loadKnowledgeContentDraft(draftPath);
  const mapDraft = JSON.parse(readFileSync(join(repoRoot, "documents/knowledge-map-draft.json"), "utf8")) as {
    nodes: Array<{ key: string }>;
  };

  it("格式校验通过且条目数与地图草案节点数一致", () => {
    expect(draft.contents.length).toBe(mapDraft.nodes.length);
  });

  it("每个 key 都能在地图草案的节点中找到（内容不悬空）", () => {
    const nodeKeys = new Set(mapDraft.nodes.map((n) => n.key));
    const orphans = draft.contents.filter((c) => !nodeKeys.has(c.key)).map((c) => c.key);
    expect(orphans).toEqual([]);
  });

  it("每条正文满足最小长度与结构要求（含标题）", () => {
    for (const entry of draft.contents) {
      expect(entry.body_md.trim().length).toBeGreaterThanOrEqual(80);
      expect(entry.body_md).toMatch(/^## /m);
    }
  });

  it("source/review_status 组合合法：ai 必须 pending，teacher 必须 approved", () => {
    for (const entry of draft.contents) {
      if (entry.source === "ai") expect(entry.review_status).toBe("pending");
      if (entry.source === "teacher") expect(entry.review_status).toBe("approved");
    }
  });

  it("拒绝畸形种子文件（格式错误大声失败）", () => {
    expect(() => loadKnowledgeContentDraft(join(repoRoot, "documents/knowledge-map-draft.json"))).toThrow();
  });
});
