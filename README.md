# jenkins-mcp

[Model Context Protocol](https://modelcontextprotocol.io) 服务器，把 **Jenkins** 接给 AI 客户端（Claude Code、Cursor、CodeBuddy、VS Code 等）。

一个进程可同时接入**多个 Jenkins 实例**。

## 特性

- **多实例** —— 用 `JENKINS_<名称>_*` 环境变量配置多个实例，工具通过 `instance` 参数路由
- **支持文件夹任务** —— job 路径支持多级文件夹，如 `team-a/app`
- **为 AI 设计** —— 返回精简字段；控制台日志默认只取末尾若干行
- **纯环境变量配置** —— 无需配置文件，不读取本地凭据文件
- **两级权限** —— 默认只读（只注册只读工具）；`MCP_ALLOW_WRITE=true` 进入可写（管理员）模式，注册全部写工具并自动允许所有操作
- **隐私保护** —— 日志与自检不输出密码/Token；构建参数中疑似密钥的值脱敏；无任何遥测

## 环境要求

- Node.js >= 18.17
- Jenkins 2.x

## 安装

```bash
npx -y @yuanwangshijie/jenkins-mcp      # 免安装
npm i -g @yuanwangshijie/jenkins-mcp    # 或全局安装
```

从源码运行（在仓库目录内）：

```bash
npm install                 # 自动 build
node dist/index.js doctor
```

## 快速开始

**第一步**，在 MCP 客户端配置里填入 Jenkins 地址和账号（推荐使用 API Token 而不是密码）：

```json
{
  "mcpServers": {
    "jenkins": {
      "command": "npx",
      "args": ["-y", "@yuanwangshijie/jenkins-mcp"],
      "env": {
        "MCP_ALLOW_WRITE": "true",
        "JENKINS_dev_URL": "http://your-jenkins:8080",
        "JENKINS_dev_USERNAME": "readonly",
        "JENKINS_dev_API_TOKEN": "your-api-token"
      }
    }
  }
}
```

多实例再追加一组环境变量即可，例如 `JENKINS_prod_URL` / `JENKINS_prod_USERNAME` / `JENKINS_prod_API_TOKEN`；多实例时调用工具必须传 `instance`（取 `_<名称>_` 的小写形式），单实例可省略。

**第二步**，先跑自检确认链路通畅：

```bash
JENKINS_dev_URL=http://your-jenkins:8080 \
JENKINS_dev_USERNAME=readonly \
JENKINS_dev_API_TOKEN=your-api-token \
npx -y @yuanwangshijie/jenkins-mcp doctor
```

## 环境变量

| 变量 | 说明 |
|---|---|
| `JENKINS_<名称>_URL` | 实例地址（必填），`<名称>` 会被转为小写作为实例名 |
| `JENKINS_<名称>_USERNAME` | 用户名；匿名可读的实例可不填 |
| `JENKINS_<名称>_API_TOKEN` | API Token；匿名可读的实例可不填 |
| `JENKINS_<名称>_PASSWORD` | 密码（`_API_TOKEN` 的替代，不推荐） |
| `MCP_ALLOW_WRITE` | `true` 时注册写操作工具（默认关闭） |
| `MCP_MAX_LIST_ITEMS` | 任务/构建列表最大条数（默认 50） |
| `MCP_MAX_LOG_LINES` | 控制台日志最多返回行数（默认 200） |
| `MCP_TIMEOUT_MS` | 请求超时毫秒数（默认 20000） |

单实例也支持简写：`JENKINS_URL` / `JENKINS_USERNAME` / `JENKINS_API_TOKEN`。

## 工具

### 只读

| 工具 | 说明 |
|---|---|
| `jenkins_list_instances` | 列出已配置实例 |
| `jenkins_list_jobs` | 列出根目录、视图（view）或指定文件夹下的任务/文件夹 |
| `jenkins_get_job` | 任务详情：描述、最近构建、参数定义、最近构建记录 |
| `jenkins_get_build` | 构建详情：结果、耗时、触发原因、参数、变更、产物 |
| `jenkins_get_console` | 构建控制台日志；默认流式返回末尾 N 行，支持 `startOffset`、`full`、`maxBytes` |
| `jenkins_get_stages` | Pipeline 构建阶段状态（Blue Ocean REST，回退 wfapi） |
| `jenkins_get_job_config` | 获取任务完整 `config.xml`（仅在需要修改配置时调用） |

### 写操作（需 `MCP_ALLOW_WRITE=true`，可写模式自动允许）

| 工具 | 说明 |
|---|---|
| `jenkins_trigger_build` | 触发构建，支持参数 |
| `jenkins_stop_build` | 停止构建 |
| `jenkins_update_job` | 更新完整 `config.xml`：先读取原配置并校验 XML 结构，生成 diff；可用 `expectedDigest` 检测并发修改，`force=true` 强制覆盖 |

## 安全提示

MCP 拿到的是你 Jenkins 账号的权限，所以：

- 给 MCP 单独建一个**只读账号**并生成 **API Token**，不要共用管理员或密码
- 写操作默认不注册；确需开启时配 `MCP_ALLOW_WRITE=true`（管理员级别，所有写操作自动允许），请提醒使用者该模式下 AI 可直接修改任务配置、触发或停止构建
- 构建参数名包含 `pass` / `secret` / `token` / `key` / `credential` 时，返回值会脱敏为 `<masked>`
- 控制台日志由任务本身输出决定，Jenkins Credentials 绑定通常会自动打码；**不要在任务脚本里直接 echo 密钥**
- 本包只发布 `dist`，不含测试凭据与本地配置；运行期不会向配置之外的地址发送数据，也无遥测

## 常见问题

| 现象 | 原因与处理 |
|---|---|
| `缺少配置` | 一个 `JENKINS_<名称>_URL` 都没设 |
| `缺少凭据` | 只填了 `_URL`，没填 `_USERNAME` + `_API_TOKEN` |
| `认证失败 (401)` | 用户名或 API Token 错误；或匿名访问但执行了写操作 |
| `权限不足 (403)` | 账号缺权限，或 CSRF 校验失败（客户端会自动获取 crumb） |
| `资源不存在 (404)` | 实例、job 路径、文件夹路径或构建号错误，先用 `jenkins_list_jobs` 确认 |
| 客户端里工具列表为空 | 检查 `command` / `args` 是否可执行，`npx` 首次运行需要联网 |

## 已知限制

- 未实现 Pipeline 阶段详情、节点管理、插件管理、制品下载
- 文件夹任务路径按 `/` 分隔，任务名本身包含 `/` 时无法区分（Jenkins 不允许任务名含 `/`）

## License

MIT
