/**
 * 深链解析单元测试（里程碑 9）：parseDeeplink 是纯函数，边界全部钉死。
 */
import { describe, expect, it } from "vitest";
import { knowledgeUrl, parseDeeplink, questionUrl } from "./deeplink";

describe("parseDeeplink", () => {
  it("根路径与空路径是默认地图", () => {
    expect(parseDeeplink("/")).toEqual({ kind: "map" });
    expect(parseDeeplink("")).toEqual({ kind: "map" });
  });

  it("知识点深链按 key 解析", () => {
    expect(parseDeeplink("/knowledge/kp-add")).toEqual({ kind: "knowledge", key: "kp-add" });
    expect(parseDeeplink("/knowledge/kp-add/")).toEqual({ kind: "knowledge", key: "kp-add" });
  });

  it("URL 编码的 key 被解码（中文知识点）", () => {
    expect(parseDeeplink(`/knowledge/${encodeURIComponent("加法")}`)).toEqual({ kind: "knowledge", key: "加法" });
  });

  it("习题深链按数字 id 解析", () => {
    expect(parseDeeplink("/questions/42")).toEqual({ kind: "question", questionId: 42 });
    expect(parseDeeplink("/questions/42/")).toEqual({ kind: "question", questionId: 42 });
  });

  it("非法习题 id 不落进 question（避免静默吞掉错误链接）", () => {
    expect(parseDeeplink("/questions/abc")).toEqual({ kind: "other", path: "/questions/abc" });
    expect(parseDeeplink("/questions/0")).toEqual({ kind: "other", path: "/questions/0" });
    expect(parseDeeplink("/questions/-3")).toEqual({ kind: "other", path: "/questions/-3" });
  });

  it("未知路径归为 other", () => {
    expect(parseDeeplink("/random/path")).toEqual({ kind: "other", path: "/random/path" });
    // 多级路径不匹配知识点深链（key 不允许含斜杠）。
    expect(parseDeeplink("/knowledge/a/b")).toEqual({ kind: "other", path: "/knowledge/a/b" });
  });
});

describe("深链 URL 构造", () => {
  it("knowledgeUrl 编码中文 key", () => {
    expect(knowledgeUrl("kp-add")).toBe("/knowledge/kp-add");
    expect(knowledgeUrl("加法")).toBe(`/knowledge/${encodeURIComponent("加法")}`);
  });

  it("questionUrl 按 id 构造", () => {
    expect(questionUrl(42)).toBe("/questions/42");
  });
});
