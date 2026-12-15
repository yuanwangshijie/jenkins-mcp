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
