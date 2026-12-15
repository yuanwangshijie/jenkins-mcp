import type { Config } from "./config.js";
import { loadConfig } from "./config.js";
import { Registry } from "./registry.js";
import { errorMessage } from "./util.js";

function line(label: string, value: string): void {
  console.log(`  ${label}: ${value}`);
}

export async function runDoctor(): Promise<void> {
  console.log("== Jenkins MCP 自检 ==\n");

  let cfg: Config;
  try {
    cfg = loadConfig();
  } catch (error) {
    console.log(`✗ 配置错误：${errorMessage(error)}`);
    process.exitCode = 1;
    return;
  }

  const registry = new Registry(cfg);
  const list = registry.list();
  line("Jenkins 实例", `${list.length} 个（${list.length === 1 ? "单实例自动使用" : "多实例需传 instance"}）`);
  line("写操作", cfg.allowWrite ? "开启" : "关闭");
  console.log("");

  let allOk = true;
  for (const item of list) {
    console.log(`[${item.name}] ${item.url}`);
    const client = registry.clientOf(item.name);
    try {
      const who = await client.api<any>("/whoAmI/api/json");
      line("认证", `✓ ${who?.name ?? "(匿名)"}${who?.anonymous ? "（匿名，只读检查可能受限）" : ""}`);
    } catch (error) {
      line("认证", `✗ ${errorMessage(error)}`);
      allOk = false;
      console.log("");
      continue;
    }

    try {
      const root = await client.api<any>(
        `/api/json?tree=${encodeURIComponent("jobs[name,url,_class]")}`,
      );
      const jobs: any[] = root?.jobs ?? [];
      const folders = jobs.filter((job) => /folder/i.test(String(job._class ?? ""))).length;
      line("任务", `${jobs.length} 项（文件夹 ${folders} 个）`);
    } catch (error) {
      allOk = false;
      line("任务", `✗ ${errorMessage(error)}`);
    }
    console.log("");
  }

  if (allOk) {
    console.log("自检通过，可以接入 MCP 客户端。");
  } else {
    console.log("自检未完全通过，请按上面的 ✗ 项排查。");
    process.exitCode = 1;
  }
}
