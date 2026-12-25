import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Config } from "../config.js";
import { JenkinsClient, JenkinsError, jobPath } from "../jenkins.js";
import type { Registry } from "../registry.js";
import { clamp, errorMessage, json, maskParam, text, toIso, truncateLines } from "../util.js";

const instanceParam = z
  .string()
  .optional()
  .describe("Jenkins 实例名（JENKINS_<名称>_* 中的小写名称）；仅配置一个实例时可省略");

const buildNumberParam = z
  .number()
  .int()
  .positive()
  .optional()
  .describe("构建号；省略时取最后一次构建");

function buildSummary(build: any): Record<string, unknown> {
  return {
    number: build.number,
    result: build.building ? "BUILDING" : build.result ?? null,
    duration: build.duration,
    time: toIso(build.timestamp),
  };
}

function jobTree(maxBuilds: number): string {
  return [
    "name",
    "displayName",
    "fullName",
    "description",
    "buildable",
    "inQueue",
    "color",
    "lastBuild[number,result,building,timestamp,duration]",
    "lastSuccessfulBuild[number,result,building,timestamp,duration]",
    "lastFailedBuild[number,result,building,timestamp,duration]",
    `builds[number,result,building,timestamp,duration]{0,${maxBuilds}}`,
    "property[parameterDefinitions[name,type,description,defaultParameterValue[value]]]",
  ].join(",");
}

async function resolveBuildNumber(client: JenkinsClient, job: string, number?: number): Promise<number> {
  if (number !== undefined) return number;
  const data = await client.api<any>(`${jobPath(job)}/api/json?tree=lastBuild[number]`);
  const last = data?.lastBuild?.number;
  if (typeof last !== "number") throw new Error(`job "${job}" 还没有任何构建`);
  return last;
}

export function registerReadTools(server: McpServer, registry: Registry, cfg: Config): void {
  server.registerTool(
    "jenkins_list_instances",
    {
      title: "列出 Jenkins 实例",
      description: "列出已配置的 Jenkins 实例。其他工具的 instance 参数取这里的实例名；多实例时必须显式指定。",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () =>
      json({
        usage: "instance 取下列实例名；仅配置一个实例时可省略",
        instances: registry.list(),
      }),
  );

  server.registerTool(
    "jenkins_list_jobs",
    {
      title: "列出任务",
      description:
        "列出实例根目录、视图或指定文件夹下的任务/文件夹。view 指定视图名（如 研发dev），folder 支持多级路径（如 team-a/sub），两者不可同时传；返回项中 folder 表示它是文件夹，可继续用它作为 folder 查询。",
      inputSchema: {
        view: z.string().optional().describe("视图名，如 研发dev；省略则按 folder 或根目录查询"),
        folder: z.string().optional().describe("文件夹路径；省略列出根目录"),
        instance: instanceParam,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ view, folder, instance }) => {
      try {
        if (view && folder) return text("view 与 folder 不能同时指定");
        const target = registry.resolve(instance);
        const prefix = view ? `/view/${encodeURIComponent(view)}` : folder ? jobPath(folder) : "";
        const tree = encodeURIComponent("jobs[name,url,color,buildable,inQueue,_class]");
        const data = await target.client.api<any>(`${prefix}/api/json?tree=${tree}`);
        const all: any[] = data?.jobs ?? [];
        const jobs = all.slice(0, cfg.maxListItems).map((item) => {
          const name = String(item.name ?? "");
          const className = String(item._class ?? "");
          return {
            name,
            path: folder ? `${folder}/${name}` : name,
            folder: /folder/i.test(className),
            color: item.color,
            buildable: item.buildable,
            inQueue: item.inQueue,
          };
        });
        return json({
          instance: target.instance,
          ...(view ? { view } : { folder: folder ?? "/" }),
          total: all.length,
          jobs,
          ...(all.length > jobs.length ? { note: `仅返回前 ${jobs.length} 项` } : {}),
        });
      } catch (error) {
        return text(`查询任务列表失败：${errorMessage(error)}`);
      }
    },
  );

  server.registerTool(
    "jenkins_get_job",
    {
      title: "查看任务详情",
      description:
        "查看任务描述、最近构建（lastBuild 等）、最近若干次构建记录和参数定义。job 支持文件夹路径，如 team-a/app。",
      inputSchema: {
        job: z.string().describe("任务路径，如 team-a/app"),
        instance: instanceParam,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ job, instance }) => {
      try {
        const target = registry.resolve(instance);
        const data = await target.client.api<any>(
          `${jobPath(job)}/api/json?tree=${encodeURIComponent(jobTree(cfg.maxListItems))}`,
        );
        const parameters = (data.property ?? [])
          .flatMap((prop: any) => prop.parameterDefinitions ?? [])
          .map((def: any) => ({
            name: def.name,
            type: def.type,
            description: def.description,
            default: maskParam(String(def.name ?? ""), def.defaultParameterValue?.value),
          }));
        return json({
          instance: target.instance,
          job,
          fullName: data.fullName,
          displayName: data.displayName,
          description: data.description,
          buildable: data.buildable,
          inQueue: data.inQueue,
          color: data.color,
          lastBuild: data.lastBuild ? buildSummary(data.lastBuild) : null,
          lastSuccessfulBuild: data.lastSuccessfulBuild ? buildSummary(data.lastSuccessfulBuild) : null,
          lastFailedBuild: data.lastFailedBuild ? buildSummary(data.lastFailedBuild) : null,
          parameters,
          builds: (data.builds ?? []).map(buildSummary),
        });
      } catch (error) {
        return text(`查询任务失败：${errorMessage(error)}`);
      }
    },
  );

  server.registerTool(
    "jenkins_get_build",
    {
      title: "查看构建详情",
      description:
        "查看某次构建的结果、耗时、触发原因、构建参数和代码变更。number 省略时取最后一次构建。",
      inputSchema: {
        job: z.string().describe("任务路径，如 team-a/app"),
        number: buildNumberParam,
        instance: instanceParam,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ job, number, instance }) => {
      try {
        const target = registry.resolve(instance);
        const buildNumber = await resolveBuildNumber(target.client, job, number);
        const data = await target.client.api<any>(`${jobPath(job)}/${buildNumber}/api/json`);
        const causes = (data.actions ?? [])
          .flatMap((action: any) => action.causes ?? [])
          .map((cause: any) => cause.shortDescription ?? cause.className)
          .filter(Boolean);
        const parameters = (data.actions ?? [])
          .flatMap((action: any) => action.parameters ?? [])
          .map((param: any) => ({
            name: param.name,
            value: maskParam(String(param.name ?? ""), param.value),
          }));
        // Pipeline 返回 changeSets 数组，Freestyle 返回单个 changeSet
        const changeItems = [
          ...(data.changeSet?.items ?? []),
          ...(data.changeSets ?? []).flatMap((set: any) => set.items ?? []),
        ];
        const changes = changeItems.map((item: any) => ({
          message: item.msg,
          author: item.author?.fullName,
        }));
        return json({
          instance: target.instance,
          job,
          number: data.number ?? buildNumber,
          result: data.building ? "BUILDING" : data.result ?? null,
          building: data.building,
          duration: data.duration,
          estimatedDuration: data.estimatedDuration,
          startedAt: toIso(data.timestamp),
          url: data.url,
          description: data.description,
          causes,
          parameters,
          changes,
          artifacts: (data.artifacts ?? []).map((item: any) => item.relativePath),
        });
      } catch (error) {
        return text(`查询构建失败：${errorMessage(error)}`);
      }
    },
  );

  server.registerTool(
    "jenkins_get_console",
    {
      title: "查看构建控制台日志",
      description:
        "获取构建控制台输出。默认流式保留日志尾部；可指定起始字节或 full=true 读取完整日志，仍受 maxBytes 保护。number 省略时取最后一次构建。",
      inputSchema: {
        job: z.string().describe("任务路径，如 team-a/app"),
        number: buildNumberParam,
        lines: z.number().int().positive().optional().describe("返回末尾行数；默认取 MCP_MAX_LOG_LINES"),
        startOffset: z.number().int().min(0).optional().describe("从指定字节位置继续读取日志，适合分段读取"),
        full: z.boolean().optional().describe("为 true 时从头读取完整日志，最多返回 maxBytes"),
        maxBytes: z.number().int().min(1024).max(100 * 1024 * 1024).optional().describe("日志最多读取字节数，默认 2MB"),
        instance: instanceParam,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ job, number, lines, startOffset, full, maxBytes, instance }) => {
      try {
        const target = registry.resolve(instance);
        const buildNumber = await resolveBuildNumber(target.client, job, number);
        const maxLines = clamp(lines ?? cfg.maxLogLines, 1, cfg.maxLogLines);
        const limitBytes = maxBytes ?? 2 * 1024 * 1024;
        if (startOffset !== undefined || full === true) {
          const offset = startOffset ?? 0;
          const path =
            startOffset !== undefined
              ? `${jobPath(job)}/${buildNumber}/logText/progressiveText?start=${offset}`
              : `${jobPath(job)}/${buildNumber}/consoleText`;
          const result = await target.client.streamText(path, { mode: "head", maxBytes: limitBytes });
          const header = `[${target.instance}] ${job} #${buildNumber} ${full ? "完整日志" : `起始字节 ${offset}`}${result.truncated ? `（已截断至 ${limitBytes} 字节）` : ""}`;
          return text(`${header}\n${result.text || "(控制台无输出)"}`);
        }
        const result = await target.client.streamText(`${jobPath(job)}/${buildNumber}/consoleText`, {
          mode: "tail",
          maxBytes: limitBytes,
        });
        const { text: body, truncated: linesTruncated } = truncateLines(result.text, maxLines);
        const truncated = result.truncated || linesTruncated;
        const header = `[${target.instance}] ${job} #${buildNumber}${truncated ? `（仅显示最后 ${maxLines} 行）` : ""}`;
        return text(`${header}\n${body || "(控制台无输出)"}`);
      } catch (error) {
        return text(`查询控制台日志失败：${errorMessage(error)}`);
      }
    },
  );

  server.registerTool(
    "jenkins_get_job_config",
    {
      title: "获取任务配置 XML",
      description:
        "获取任务完整的 config.xml（含描述、参数、流水线脚本、SCM 等）。仅在需要修改配置时调用，内容可能包含敏感信息。",
      inputSchema: {
        job: z.string().describe("任务路径，如 team-a/app"),
        instance: instanceParam,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ job, instance }) => {
      try {
        const target = registry.resolve(instance);
        const xml = await target.client.text(`${jobPath(job)}/config.xml`);
        return text(xml);
      } catch (error) {
        return text(`获取任务配置失败：${errorMessage(error)}`);
      }
    },
  );

  server.registerTool(
    "jenkins_get_stages",
    {
      title: "查看 Pipeline 阶段",
      description:
        "查看 Pipeline 构建的各阶段状态与耗时（优先 Blue Ocean REST，不可用时回退 wfapi），用于快速定位失败阶段。number 省略时取最后一次构建。非 Pipeline 任务不可用。",
      inputSchema: {
        job: z.string().describe("任务路径，如 team-a/app"),
        number: buildNumberParam,
        instance: instanceParam,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ job, number, instance }) => {
      try {
        const target = registry.resolve(instance);
        const buildNumber = await resolveBuildNumber(target.client, job, number);
        const pipeline = job
          .split("/")
          .map((item) => item.trim())
          .filter(Boolean)
          .map(encodeURIComponent)
          .join("/");

        let stages: Record<string, unknown>[] | undefined;
        try {
          const nodes = await target.client.api<any>(
            `/blue/rest/organizations/jenkins/pipelines/${pipeline}/runs/${buildNumber}/nodes/`,
          );
          if (Array.isArray(nodes)) {
            const onlyStages = nodes.filter((node: any) => String(node.type ?? "").toUpperCase() === "STAGE");
            const list = onlyStages.length > 0 ? onlyStages : nodes;
            stages = list.map((node: any) => ({
              name: node.displayName ?? node.name,
              status: node.result ?? node.state,
              state: node.state,
              durationMs: node.durationInMillis,
              startTime: toIso(node.startTime ?? node.startTimeMillis),
            }));
          }
        } catch {
          // Blue Ocean 未安装或不可用时回退 wfapi
        }

        if (!stages) {
          const data = await target.client.api<any>(`${jobPath(job)}/${buildNumber}/wfapi/describe`);
          stages = (data.stages ?? []).map((stage: any) => ({
            name: stage.name,
            status: stage.status,
            durationMs: stage.durationMillis,
            startTime: toIso(stage.startTimeMillis),
            error: stage.error?.message,
          }));
        }

        return json({ instance: target.instance, job, number: buildNumber, stages });
      } catch (error) {
        if (error instanceof JenkinsError && error.status === 404) {
          return text(`无法获取阶段信息：${job} #${number ?? "last"} 不是 Pipeline 构建，或该实例未启用 Blue Ocean/wfapi。`);
        }
        return text(`查询阶段失败：${errorMessage(error)}`);
      }
    },
  );
}
