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
  private crumb: { field: string; value: string } | null | undefined;

  constructor(private readonly options: JenkinsClientOptions) {
    if (options.username && options.token) {
      this.auth = `Basic ${Buffer.from(`${options.username}:${options.token}`).toString("base64")}`;
    }
  }

  get baseUrl(): string {
    return this.options.baseUrl;
  }

  private fetchRaw(path: string, init: RequestInit = {}): Promise<Response> {
    const headers: Record<string, string> = {
      accept: "application/json, */*",
      ...(this.auth ? { authorization: this.auth } : {}),
      ...(init.headers as Record<string, string> | undefined),
    };
    return fetch(`${this.options.baseUrl}${path}`, {
      ...init,
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(this.options.timeoutMs),
    });
  }

  private async throwIfError(res: Response, path: string): Promise<void> {
    if (res.status < 400) return;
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
      await this.throwIfError(res, path);
      return { status: res.status, location: res.headers.get("location") ?? undefined };
    }
    throw new JenkinsError(`Jenkins POST 请求失败：${path}`, 403);
  }
}
