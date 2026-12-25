import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Config } from "../config.js";
import { JenkinsError, jobPath } from "../jenkins.js";
import type { Registry } from "../registry.js";
import { diffSummary, errorMessage, guardWrite, json, text, validateXml } from "../util.js";

const instanceParam = z
  .string()
  .optional()
  .describe("Jenkins 实例名（JENKINS_<名称>_* 中的小写名称）；仅配置一个实例时可省略");

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function registerWriteTools(server: McpServer, registry: Registry, cfg: Config): void {
  server.registerTool(
    "jenkins_trigger_build",
    {
      title: "触发构建",
      description:
        "触发任务构建；带参数时走 buildWithParameters。写操作（可写模式自动允许）。",
      inputSchema: {
        job: z.string().describe("任务路径，如 team-a/app"),
        params: z.record(z.string(), z.string()).optional().describe("构建参数键值对；无参数任务可省略"),
        instance: instanceParam,
      },
      annotations: { destructiveHint: true },
    },
    async ({ job, params, instance }) => {
      try {
        guardWrite(cfg, "触发构建");
        const target = registry.resolve(instance);
        const form = params && Object.keys(params).length > 0 ? new URLSearchParams(params) : undefined;
        const path = jobPath(job) + (form ? "/buildWithParameters" : "/build");
        const result = await target.client.post(path, {
          body: form?.toString(),
          contentType: form ? "application/x-www-form-urlencoded" : undefined,
        });
        const matched = result.location ? /\/queue\/item\/(\d+)\//.exec(result.location) : null;
        const queueId = matched ? Number(matched[1]) : null;
        return json({
          ok: true,
          instance: target.instance,
          job,
          queueId,
          status: result.status,
          note: "构建已入队；可用 jenkins_get_job 查看 lastBuild 或稍后查询构建详情",
        });
      } catch (error) {
        return text(`触发构建失败：${errorMessage(error)}`);
      }
    },
  );

  server.registerTool(
    "jenkins_stop_build",
    {
      title: "停止构建",
      description: "终止正在运行的构建。写操作（可写模式自动允许）。执行前请先向用户确认。",
      inputSchema: {
        job: z.string().describe("任务路径，如 team-a/app"),
        number: z.number().int().positive().describe("要停止的构建号"),
        instance: instanceParam,
      },
      annotations: { destructiveHint: true },
    },
    async ({ job, number, instance }) => {
      try {
        guardWrite(cfg, "停止构建");
        const target = registry.resolve(instance);
        await target.client.post(`${jobPath(job)}/${number}/stop`);
        return json({ ok: true, instance: target.instance, job, number });
      } catch (error) {
        return text(`停止构建失败：${errorMessage(error)}`);
      }
    },
  );

  server.registerTool(
    "jenkins_update_job",
    {
      title: "更新任务配置",
      description:
        "用完整 config.xml 更新任务配置（描述、参数、流水线脚本等）。写操作（可写模式自动允许）。" +
        "更新前会读取原配置做 XML 结构校验并生成 diff，内容未变化时不会提交。" +
        "建议先调用 jenkins_get_job_config 获取原文并基于它修改；覆盖前建议自行保存原配置作为备份，工具不会自动备份。",
      inputSchema: {
        job: z.string().describe("任务路径，如 team-a/app"),
        configXml: z.string().min(1).describe("完整的任务 config.xml 内容"),
        expectedDigest: z
          .string()
          .optional()
          .describe("上次读取配置得到的 SHA256 摘要；配置已变化时拒绝覆盖"),
        force: z.boolean().optional().describe("为 true 时跳过写前冲突复检并强制覆盖"),
        instance: instanceParam,
      },
      annotations: { destructiveHint: true },
    },
    async ({ job, configXml, expectedDigest, force, instance }) => {
      try {
        guardWrite(cfg, "更新任务配置");
        const target = registry.resolve(instance);
        validateXml(configXml, "configXml");
        let oldConfig: string;
        try {
          oldConfig = await target.client.text(`${jobPath(job)}/config.xml`);
        } catch (error) {
          if (error instanceof JenkinsError && error.status === 404) {
            throw new Error(`任务 "${job}" 不存在（404），无法读取原配置`);
          }
          throw error;
        }
        if (oldConfig === configXml) {
          return json({ ok: true, instance: target.instance, job, changed: false, note: "配置内容未变化，未提交" });
        }
        const oldDigest = digest(oldConfig);
        if (expectedDigest && expectedDigest.toLowerCase() !== oldDigest) {
          return json({
            ok: false,
            conflict: true,
            instance: target.instance,
            job,
            expectedDigest,
            actualDigest: oldDigest,
            note: "配置已变化，未提交；请重新读取后生成 configXml",
          });
        }
        const diff = diffSummary(oldConfig, configXml);
        if (force !== true) {
          const current = await target.client.text(`${jobPath(job)}/config.xml`);
          if (current !== oldConfig) {
            return json({
              ok: false,
              conflict: true,
              instance: target.instance,
              job,
              actualDigest: digest(current),
              note: "复核时发现配置已被其他调用修改，未提交；请重新读取，或传 force=true 强制覆盖",
            });
          }
        }
        await target.client.post(`${jobPath(job)}/config.xml`, {
          body: configXml,
          contentType: "application/xml; charset=utf-8",
        });
        return json({ ok: true, instance: target.instance, job, changed: true, digest: digest(configXml), ...diff });
      } catch (error) {
        return text(`更新任务配置失败：${errorMessage(error)}`);
      }
    },
  );
}
