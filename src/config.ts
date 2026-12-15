import process from "node:process";

export type JenkinsEntry = {
  name: string;
  url: string;
  username?: string;
  token?: string;
};

export type Config = {
  jenkins: JenkinsEntry[];
  allowWrite: boolean;
  maxListItems: number;
  maxLogLines: number;
  timeoutMs: number;
};

// 环境变量名大小写不敏感，兼容 Linux 上写小写的情况
function env(key: string): string | undefined {
  const direct = process.env[key] ?? process.env[key.toUpperCase()];
  if (direct !== undefined && direct.trim() !== "") return direct.trim();

  const target = key.toUpperCase();
  for (const [name, value] of Object.entries(process.env)) {
    if (name.toUpperCase() !== target || value === undefined) continue;
    const trimmed = value.trim();
    if (trimmed !== "") return trimmed;
  }
  return undefined;
}

function num(key: string, fallback: number): number {
  const value = env(key);
  const parsed = value === undefined ? NaN : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function bool(key: string, fallback = false): boolean {
  const value = env(key)?.toLowerCase();
  if (value === undefined) return fallback;
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

function normalizeUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

// JENKINS_<名称>_URL / _USERNAME / _API_TOKEN（或 _PASSWORD / _TOKEN）
const KEY_SUFFIXES = ["_URL", "_USERNAME", "_API_TOKEN", "_PASSWORD", "_TOKEN"];
const ENV_PREFIX = "JENKINS_";

function toName(raw: string): string {
  return raw.toLowerCase();
}

function namedFromEnv(): JenkinsEntry[] {
  const rawNames = new Set<string>();
  for (const key of Object.keys(process.env)) {
    const upperKey = key.toUpperCase();
    if (!upperKey.startsWith(ENV_PREFIX)) continue;
    const rest = upperKey.slice(ENV_PREFIX.length);
    const suffix = KEY_SUFFIXES.find((item) => rest.endsWith(item));
    if (!suffix) continue;
    const raw = rest.slice(0, -suffix.length);
    if (raw) rawNames.add(raw);
  }

  return [...rawNames].sort().map((raw) => {
    const url = env(`${ENV_PREFIX}${raw}_URL`);
    if (!url) {
      throw new Error(`JENKINS_${raw}_* 缺少 JENKINS_${raw}_URL`);
    }
    return {
      name: toName(raw),
      url: normalizeUrl(url),
      username: env(`${ENV_PREFIX}${raw}_USERNAME`),
      token:
        env(`${ENV_PREFIX}${raw}_API_TOKEN`) ??
        env(`${ENV_PREFIX}${raw}_PASSWORD`) ??
        env(`${ENV_PREFIX}${raw}_TOKEN`),
    };
  });
}

function singleFromEnv(): JenkinsEntry | undefined {
  const url = env("JENKINS_URL");
  if (!url) return undefined;
  return {
    name: env("JENKINS_NAME") ?? "default",
    url: normalizeUrl(url),
    username: env("JENKINS_USERNAME"),
    token: env("JENKINS_API_TOKEN") ?? env("JENKINS_PASSWORD") ?? env("JENKINS_TOKEN"),
  };
}

function assertValid(entries: JenkinsEntry[]): void {
  const names = new Set<string>();
  for (const entry of entries) {
    if (names.has(entry.name)) throw new Error(`Jenkins 实例名重复：${entry.name}`);
    names.add(entry.name);
    if (!/^https?:\/\//i.test(entry.url)) {
      throw new Error(`Jenkins "${entry.name}" 的 URL 必须以 http:// 或 https:// 开头`);
    }
    // 允许匿名访问的实例只配 URL；只配一半凭据视为配置错误
    if (Boolean(entry.username) !== Boolean(entry.token)) {
      throw new Error(
        `Jenkins "${entry.name}" 凭据不完整：需要同时设置 _USERNAME 与 _API_TOKEN（或 _PASSWORD）；匿名访问则两者都不设`,
      );
    }
  }
}

export function loadConfig(): Config {
  let entries = namedFromEnv();

  if (entries.length === 0) {
    const single = singleFromEnv();
    if (!single) {
      throw new Error(
        "缺少配置：按 JENKINS_<名称>_URL / _USERNAME / _API_TOKEN 设置，如 JENKINS_TEST_URL",
      );
    }
    entries = [single];
  }

  assertValid(entries);

  return {
    jenkins: entries,
    allowWrite: bool("MCP_ALLOW_WRITE"),
    maxListItems: num("MCP_MAX_LIST_ITEMS", 50),
    maxLogLines: num("MCP_MAX_LOG_LINES", 200),
    timeoutMs: num("MCP_TIMEOUT_MS", 20000),
  };
}
