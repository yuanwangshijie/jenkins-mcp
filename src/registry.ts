import type { Config, JenkinsEntry } from "./config.js";
import { JenkinsClient } from "./jenkins.js";

export type Target = {
  instance: string;
  client: JenkinsClient;
};

type Entry = { cfg: JenkinsEntry; client: JenkinsClient };

// 管理多个 Jenkins 实例，把 instance 参数解析为目标实例
export class Registry {
  private entries: Entry[];

  constructor(private readonly config: Config) {
    this.entries = config.jenkins.map((cfg) => ({
      cfg,
      client: new JenkinsClient({
        baseUrl: cfg.url,
        username: cfg.username,
        token: cfg.token,
        timeoutMs: config.timeoutMs,
      }),
    }));
  }

  private describe(): string {
    return this.entries.map((entry) => entry.cfg.name).join(", ");
  }

  list(): { name: string; url: string }[] {
    return this.entries.map((entry) => ({ name: entry.cfg.name, url: entry.cfg.url }));
  }

  clientOf(name: string): JenkinsClient {
    const entry = this.entries.find((item) => item.cfg.name === name.toLowerCase());
    if (!entry) throw new Error(`未知的 Jenkins 实例 "${name}"。已配置：${this.describe()}`);
    return entry.client;
  }

  // 单实例时自动选中，多实例必须显式传 instance
  resolve(input?: string): Target {
    const raw = input?.trim().toLowerCase();
    if (!raw && this.entries.length > 1) {
      throw new Error(`存在多个 Jenkins 实例，请传 instance。可选：${this.describe()}`);
    }
    const entry = raw ? this.entries.find((item) => item.cfg.name === raw) : this.entries[0];
    if (!entry) {
      throw new Error(`未知的 Jenkins 实例 "${input}"。已配置：${this.describe()}`);
    }
    return { instance: entry.cfg.name, client: entry.client };
  }
}
