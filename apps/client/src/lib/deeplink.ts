/**
 * lib/deeplink.ts —— RESTful 深链解析（里程碑 9）。
 *
 * 客户端路由表（无 react-router 依赖的极简实现——当前只有两条资源路由，
 * 引入完整路由库的收益抵不上依赖成本；路由增多时再换）：
 *   /knowledge/:key  知识点深链——地图定位到该知识点并相机居中、打开详情；
 *   /questions/:id   习题深链——直接进入该习题的答题会话；
 *   /                默认地图。
 *
 * 解析是纯函数（parseDeeplink），便于单元测试钉住边界：
 *   - 数字 id 非法（非正整数）时不视为习题深链——落到 "other"，
 *     避免出现「/questions/abc 静默当地图处理」的隐蔽行为；
 *   - key 做 decodeURIComponent 兜底——中文/空格 key 经地址栏编码后仍能寻址。
 */

export type DeeplinkTarget =
  | { kind: "map" }
  | { kind: "knowledge"; key: string }
  | { kind: "question"; questionId: number }
  | { kind: "other"; path: string };

export function parseDeeplink(pathname: string): DeeplinkTarget {
  if (pathname === "/" || pathname === "") return { kind: "map" };

  const knowledgeMatch = /^\/knowledge\/([^/]+)\/?$/.exec(pathname);
  if (knowledgeMatch?.[1]) {
    let key = knowledgeMatch[1];
    try {
      key = decodeURIComponent(key);
    } catch {
      // 非法编码序列按原样使用——服务端解析不到就是 404，前端不做额外裁判。
    }
    return { kind: "knowledge", key };
  }

  const questionMatch = /^\/questions\/([^/]+)\/?$/.exec(pathname);
  if (questionMatch?.[1]) {
    const id = Number(questionMatch[1]);
    if (Number.isInteger(id) && id > 0) {
      return { kind: "question", questionId: id };
    }
    // 形如 /questions/abc：形状像深链但 id 非法——按 other 处理（前端展示「无法识别」）。
    return { kind: "other", path: pathname };
  }

  return { kind: "other", path: pathname };
}

/** 知识点深链 URL（业务 key 需要编码——中文 key 在地址栏保持合法）。 */
export function knowledgeUrl(key: string): string {
  return `/knowledge/${encodeURIComponent(key)}`;
}

/** 习题深链 URL。 */
export function questionUrl(id: number): string {
  return `/questions/${id}`;
}
