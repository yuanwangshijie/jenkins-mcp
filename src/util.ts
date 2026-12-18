import { createTwoFilesPatch, diffLines } from "diff";
import type { Config } from "./config.js";

export function text(value: string): { content: { type: "text"; text: string }[] } {
  return { content: [{ type: "text", text: value }] };
}

export function json(value: unknown): { content: { type: "text"; text: string }[] } {
  return text(JSON.stringify(value, null, 2));
}

export function guardWrite(cfg: Config, action: string): void {
  if (!cfg.allowWrite) {
    throw new Error(`写操作已禁用：${action} 需要设置 MCP_ALLOW_WRITE=true 后才能执行`);
  }
}

export function truncateLines(content: string, maxLines: number): { text: string; truncated: boolean } {
  const lines = content.split(/\r?\n/);
  if (lines.length <= maxLines) return { text: content, truncated: false };
  return { text: lines.slice(-maxLines).join("\n"), truncated: true };
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

const SENSITIVE_PARAM = /pass|secret|token|key|credential/i;

// 构建参数里疑似密钥的值脱敏，避免暴露到对话上下文
export function maskParam(name: string, value: unknown): unknown {
  return SENSITIVE_PARAM.test(name) ? "<masked>" : value;
}

export function toIso(timestamp?: number): string | undefined {
  return typeof timestamp === "number" ? new Date(timestamp).toISOString() : undefined;
}

export function validateXml(raw: string, label = "XML"): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error(`${label} 不能为空`);
  if (!trimmed.startsWith("<")) throw new Error(`${label} 不是合法的 XML：需以 < 开头`);
  if (!trimmed.endsWith(">")) throw new Error(`${label} 不完整：需以 > 结尾（可能被截断）`);
  const stripped = trimmed.replace(/^<\?xml[^>]*\?>\s*/i, "").replace(/^(?:<!--[\s\S]*?-->\s*)+/, "");
  if (/^<(?:!doctype\s+html|html[\s>])/i.test(stripped)) {
    throw new Error(`${label} 看起来是 HTML 页面而不是目标 XML（可能被重定向到登录页）`);
  }
  const rootMatch = /^<([A-Za-z_][A-Za-z0-9_.:-]*)(?=[\s/>])/.exec(stripped);
  if (!rootMatch) throw new Error(`${label} 缺少根元素`);
  const root = rootMatch[1];
  const escaped = root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`^<${escaped}[^>]*/>\\s*$`, "s").test(stripped)) return root;
  if (!new RegExp(`</${escaped}>\\s*$`).test(stripped)) {
    throw new Error(`${label} 结构不完整：缺少 </${root}> 结束标签（可能被截断）`);
  }
  return root;
}

export function diffSummary(oldText: string, newText: string, maxPreview = 4000) {
  let addedLines = 0;
  let removedLines = 0;
  for (const part of diffLines(oldText, newText)) {
    const count = part.count ?? part.value.split("\n").length;
    if (part.added) addedLines += count;
    else if (part.removed) removedLines += count;
  }
  const patch = createTwoFilesPatch("before", "after", oldText, newText, "", "", { context: 3 });
  const diff = patch.length > maxPreview ? `${patch.slice(0, maxPreview)}\n...（diff 已截断）` : patch;
  return { addedLines, removedLines, diff };
}

