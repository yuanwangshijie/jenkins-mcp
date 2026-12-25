#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { runDoctor } from "./doctor.js";
import { log } from "./jenkins.js";
import { Registry } from "./registry.js";
import { registerTools } from "./tools/index.js";

const INSTRUCTIONS = [
  "本服务通过 Jenkins REST API 访问多个 Jenkins 实例。",
  "instance 参数传实例名；不确定时先调用 jenkins_list_instances。",
  "排查顺序建议：jenkins_list_jobs → jenkins_get_job → jenkins_get_build / jenkins_get_stages / jenkins_get_console。",
  "权限只有两级：只读（默认，只注册只读工具）与可写（MCP_ALLOW_WRITE=true，管理员级别，注册全部写工具并自动允许所有操作）。",
].join("\n");

async function main(): Promise<void> {
  if (process.argv[2] === "doctor") {
    await runDoctor();
    return;
  }

  const cfg = loadConfig();
  const registry = new Registry(cfg);

  const server = new McpServer({ name: "jenkins", version: "0.1.0" }, { instructions: INSTRUCTIONS });
  registerTools(server, registry, cfg);

  await server.connect(new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 16 * 1024 * 1024 }));
  log(
    `ready -> ${cfg.jenkins.map((item) => `${item.name}:${item.url}`).join(", ")} write=${cfg.allowWrite ? "on" : "off"}`,
  );
}

main().catch((error: unknown) => {
  log("启动失败：", error instanceof Error ? error.message : error);
  process.exit(1);
});
