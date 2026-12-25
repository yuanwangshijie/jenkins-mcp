import process from "node:process";

export function log(...args: unknown[]): void {
  // stdio 模式下 stdout 属于协议通道，日志一律走 stderr
  console.error("[jenkins-mcp]", ...args);
}

export class JenkinsError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "JenkinsError";
  }
}

export type JenkinsClientOptions = {
  baseUrl: string;
  username?: string;
  token?: string;
  timeoutMs: number;
};

// job 支持文件夹路径，如 "team-a/app"，每段映射为 /job/<段>
export function jobPath(job: string, suffix = ""): string {
  const segments = job.split("/").map((item) => item.trim()).filter(Boolean);
  if (segments.length === 0) throw new Error("job 名称不能为空");
  return segments.map((item) => `/job/${encodeURIComponent(item)}`).join("") + suffix;
}

function snippet(body: string): string {
  return body.replace(/\s+/g, " ").trim().slice(0, 200);
}

export class JenkinsClient {
  private readonly auth?: string;
  private readonly cookies = new Map<string, string>();
  private crumb: { field: string; value: string } | null | undefined;

  constructor(private readonly options: JenkinsClientOptions) {
    if (options.username && options.token) {
      this.auth = `Basic ${Buffer.from(`${options.username}:${options.token}`).toString("base64")}`;
    }
  }

  get baseUrl(): string {
    return this.options.baseUrl;
  }

  // 匿名 crum 绑定 JSESSIONID，需在请求间回传 cookie
  private async fetchRaw(path: string, init: RequestInit = {}): Promise<Response> {
    const headers: Record<string, string> = {
      accept: "application/json, */*",
      ...(this.auth ? { authorization: this.auth } : {}),
      ...(this.cookies.size > 0
        ? { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ") }
        : {}),
      ...(init.headers as Record<string, string> | undefined),
    };
    const res = await fetch(`${this.options.baseUrl}${path}`, {
      ...init,
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(this.options.timeoutMs),
    });
    const setCookies =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : [res.headers.get("set-cookie") ?? ""];
    for (const item of setCookies) {
      const pair = item.split(";")[0];
      const idx = pair.indexOf("=");
      if (idx > 0) this.cookies.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
    }
    return res;
  }

  private async throwIfError(res: Response, path: string, allowRedirect = false): Promise<void> {
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location") ?? "";
      const isLogin = /login/i.test(location);
      if (allowRedirect && !isLogin) return;
      const reason = isLogin ? "认证可能已失效（被重定向到登录页）" : "响应重定向";
      throw new JenkinsError(
        `Jenkins ${reason} (HTTP ${res.status}) ${path}${location ? ` -> ${location}` : ""}`,
        res.status,
      );
    }
    if (res.status < 300) return;
    const body = await res.text().catch(() => "");
    const hint = snippet(body);
    if (res.status === 401) {
      throw new JenkinsError(
        `认证失败 (401)：请检查 JENKINS 用户名与 API Token/密码是否正确。${hint ? `服务端提示：${hint}` : ""}`,
        res.status,
      );
    }
    if (res.status === 403) {
      throw new JenkinsError(
        `权限不足 (403)：当前账号在 ${path} 上没有权限，或 CSRF 校验失败。${hint ? `服务端提示：${hint}` : ""}`,
        res.status,
      );
    }
    if (res.status === 404) {
      throw new JenkinsError(
        `资源不存在 (404)：${path}。请检查实例、job、文件夹路径和构建号是否正确。${hint ? `服务端提示：${hint}` : ""}`,
        res.status,
      );
    }
    throw new JenkinsError(`Jenkins 请求失败 (HTTP ${res.status}) ${path}${hint ? `：${hint}` : ""}`, res.status);
  }

  private async parseBody<T>(res: Response): Promise<T> {
    const body = await res.text();
    if (!body) return undefined as T;
    const contentType = res.headers.get("content-type") ?? "";
    if (contentType.includes("json")) return JSON.parse(body) as T;
    try {
      return JSON.parse(body) as T;
    } catch {
      return body as T;
    }
  }

  async api<T = any>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await this.fetchRaw(path, init);
    await this.throwIfError(res, path);
    return this.parseBody<T>(res);
  }

  async text(path: string): Promise<string> {
    const res = await this.fetchRaw(path, { headers: { accept: "text/plain, */*" } });
    await this.throwIfError(res, path);
    return res.text();
  }

  async streamText(
    path: string,
    options: { mode?: "head" | "tail"; maxBytes?: number } = {},
  ): Promise<{ text: string; truncated: boolean }> {
    const res = await this.fetchRaw(path, { headers: { accept: "text/plain, */*" } });
    await this.throwIfError(res, path);
    if (!res.body) return { text: await res.text(), truncated: false };
    const maxBytes = Math.max(1, Math.floor(options.maxBytes ?? 2 * 1024 * 1024));
    const reader = res.body.getReader();
    let kept: Buffer[] = [];
    let keptBytes = 0;
    let truncated = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.from(value);
        if (options.mode === "head") {
          const remaining = maxBytes - keptBytes;
          if (remaining <= 0) {
            truncated = true;
            await reader.cancel();
            break;
          }
          const take = Math.min(remaining, chunk.length);
          kept.push(chunk.subarray(0, take));
          keptBytes += take;
          if (take < chunk.length) {
            truncated = true;
            await reader.cancel();
            break;
          }
        } else {
          kept.push(chunk);
          keptBytes += chunk.length;
          if (keptBytes > maxBytes) {
            let combined = Buffer.concat(kept);
            combined = combined.subarray(combined.length - maxBytes);
            kept = [combined];
            keptBytes = combined.length;
            truncated = true;
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
    return { text: Buffer.concat(kept).toString("utf8"), truncated };
  }

  // POST 需要 CSRF crumb；未开启 CSRF 保护时 crumbIssuer 返回 404
  private async ensureCrumb(): Promise<{ field: string; value: string } | null> {
    if (this.crumb !== undefined) return this.crumb;
    try {
      const res = await this.fetchRaw("/crumbIssuer/api/json");
      if (!res.ok) {
        this.crumb = null;
        return null;
      }
      const data = (await res.json()) as { crumbRequestField?: string; crumb?: string };
      this.crumb =
        data.crumbRequestField && data.crumb ? { field: data.crumbRequestField, value: data.crumb } : null;
    } catch {
      this.crumb = null;
    }
    return this.crumb;
  }

  async post(
    path: string,
    options: { body?: string; contentType?: string } = {},
  ): Promise<{ status: number; location?: string }> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const headers: Record<string, string> = {};
      if (options.contentType) headers["content-type"] = options.contentType;
      const crumb = await this.ensureCrumb();
      if (crumb) headers[crumb.field] = crumb.value;

      const res = await this.fetchRaw(path, {
        method: "POST",
        headers,
        body: options.body,
      });

      // crumb 过期时刷新后重试一次
      if (res.status === 403 && attempt === 0 && crumb) {
        await res.text().catch(() => "");
        this.crumb = undefined;
        continue;
      }
      await this.throwIfError(res, path, true);
      return { status: res.status, location: res.headers.get("location") ?? undefined };
    }
    throw new JenkinsError(`Jenkins POST 请求失败：${path}`, 403);
  }
}
