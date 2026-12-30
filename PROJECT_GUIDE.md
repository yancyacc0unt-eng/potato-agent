# Potato Agent 项目说明（PROJECT_GUIDE）

> 本文是给开发者看的项目手册，不是快速上手 README。它说明当前工作区的真实实现、模块边界、数据协议、测试与已知限制。
>
> **文档基线：2026-12-30 的当前工作区源码。** 源码已完成一轮以 SSE 流式输出为中心的重大改造：LM Studio 流式返回、独立的 `model` 事件、思维链与正文分离、实时 UI、单路 token 预算、一次回复多个工具调用、允许重复调用、成功写文件后不再自动收尾，以及加载 Skill 后当前轮后续系统提示注入全文。本文以磁盘上的当前源码为准，不以旧 README 段落、历史测试报告或早期构建产物为准；编写期间其他协作者可能继续提交代码或重建产物，以你阅读时的源码和构建信息为准。
>
> **验证范围：** 按本次文档任务要求，只创建了本文件；没有运行 `npm test`、构建、打包或启动服务，也没有读取 `%LOCALAPPDATA%\PotatoAgent\data` 等用户私有数据。文中的“52 项测试”是 `test/unit` 中测试声明的数量（README 当前也列出 52 项），不是本次文档工作重新执行或确认全部通过的结果。

## 目录

1. [项目定位与设计原则](#1-项目定位与设计原则)
2. [技术栈与运行环境](#2-技术栈与运行环境)
3. [顶层目录与完整文件结构](#3-顶层目录与完整文件结构)
4. [系统架构与请求流程](#4-系统架构与请求流程)
5. [核心模块详解](#5-核心模块详解)
6. [流式输出、思维链与 token 预算](#6-流式输出思维链与-token-预算)
7. [工具重复调用与 maxSteps 政策](#7-工具重复调用与-maxsteps-政策)
8. [Skills 机制、示例与存储](#8-skills-机制示例与存储)
9. [测试体系](#9-测试体系)
10. [构建、启动与桌面封装](#10-构建启动与桌面封装)
11. [已知限制、设计取舍与常见问题](#11-已知限制设计取舍与常见问题)
12. [模块索引、术语表与维护清单](#12-模块索引术语表与维护清单)

---

## 1. 项目定位与设计原则

### 1.1 这是什么

Potato Agent 是一个**本地运行、权限感知的 Agent 工作台**，默认面向 LM Studio 提供的本地小模型（默认配置是 `claude-toolcall-slm-2b-safetensors`，2B 级别、8192 上下文）。它让模型通过 7 个专用工具读写工作区文件、运行 PowerShell、列出目录和加载 Skill，并把每一次模型输出与工具调用公开地显示在时间线上。

它由两部分组成：

- **浏览器 / WebView2 前端 + Node 后端**：默认在 `http://127.0.0.1:4317` 提供单页应用和本地 HTTP API；后端用 LM Studio 的模型发现接口和 OpenAI 兼容聊天接口驱动模型。
- **可选的 WebView2 桌面壳**：WinForms + Microsoft Edge WebView2，随包携带 `node.exe`，关闭窗口时终止后端与 PowerShell 进程树。桌面版不是简单用浏览器打开 URL，而是自己启动内置 Node、分配回环随机端口并导航到页面。

项目版本是 **1.1.0**（`package.json`、`src/runtime.mjs` 的 `APP_VERSION`、桌面 `csproj` 与 `app.manifest` 一致）。仓库根目录没有独立的 `LICENSE` 文件；README 将其描述为本地自用示例代码，第三方模型、LM Studio、Node、.NET 与 WebView2 受各自许可约束。

### 1.2 关键事实速查

| 项目 | 当前实现 / 默认值 | 依据 |
|---|---|---|
| 应用版本 | `1.1.0` | `package.json`、`src/runtime.mjs`、`PotatoAgent.WebView.csproj` |
| 默认监听 | `127.0.0.1:4317`，可用 `PORT`、`POTATO_PORT`、`POTATO_HOST` 覆盖 | `server.mjs` |
| 默认数据目录 | 源码模式 `<项目根>/data`；可用 `POTATO_DATA_DIR` 覆盖 | `src/runtime.mjs` |
| 默认工作区 | 源码模式 `<项目根>/workspace`；可用 `POTATO_WORKSPACE_DIR` 覆盖 | `src/runtime.mjs` |
| 默认 LM Studio 地址 | `http://127.0.0.1:1234` | `DEFAULT_SETTINGS` |
| 默认模型 | `claude-toolcall-slm-2b-safetensors` | `DEFAULT_SETTINGS` |
| 模型上下文 | 由 `/api/v1/models` 的加载实例读取并在 UI 展示；**不是设置项，也不随对话请求发送** | `src/lmstudio.mjs`、`public/app.js` |
| 权限模式 | `review`（人工审查，默认）、`workspace`（工作区内修改）、`trusted`（完全信任） | `src/store.mjs`、`src/prompts.mjs` |
| 工具数量 | 7：`Read`、`Write`、`Edit`、`Delete`、`PowerShell`、`ListFiles`、`LoadSkill` | `src/tools.mjs` 的 `TOOL_NAMES` |
| 默认温度 | `0.05`（允许 0–1） | `DEFAULT_SETTINGS` |
| `maxOutputTokens` | `650`，范围 64–8192；表示**思维链、正文各自的单路预算目标** | `DEFAULT_SETTINGS`、`src/agent.mjs` |
| 单次请求 `max_tokens` | `2 × maxOutputTokens`，默认 1300，最大 16384 | `_chat()` 的 `requestBudget` |
| `maxSteps` | `12`，范围 1–256；只计模型发起的工具调用 | `DEFAULT_SETTINGS`、`src/agent.mjs` |
| 用户消息上限 | 8,000 字符 | `sendMessage()` |
| Skills 上限 | 50 个；单个全文 30,000 字符；单文件 `SKILL.md` | `src/skills.mjs` |
| HTTP 鉴权 | 首页内嵌每进程随机 token；除 `/api/health` 外所有 `/api/*` 要 `X-Potato-Token` | `src/runtime.mjs`、`src/http.mjs` |
| 模型 → 后端 | LM Studio SSE（`stream: true` + `stream_options.include_usage`） | `src/lmstudio.mjs` |
| 后端 → 浏览器 | JSON 轮询；流式时约每 120 ms 拉一次，不是 WebSocket/SSE | `public/app.js` 的 `pollDelayFor()` |
| 单元/集成测试 | `test/unit` 共 52 个 `test(...)` 声明（7 个测试文件） | 测试源码；README 记载为 52 项 |

### 1.3 设计原则

1. **应用掌握事实来源，模型不掌握。** 历史中的工具结果只来自真实执行过的步骤；模型自己在正文里写的“已执行/工具结果”不进入干净的模型消息链。`buildAgentMessages()` 用真实的 `tool` 事件重建 `assistant(<tool_call>) → tool` 对。
2. **安全在服务端强制，不靠提示词。** 三档权限、路径边界、审批、数据目录保护、PowerShell 安全阀都在 Node 进程或 PowerShell 子进程中实现；模型只能“请求”，不能自行放行。
3. **小模型优先的容错。** Claude 风格工具名、宽容 JSON 解析、单行/多行工具调用块、错误提示、自动补读、`replace_all` 启发式修正、伪造执行拦截、确定性兜底回答，都是针对 2B 模型常见失败模式设计的可用性补丁。
4. **过程透明、可检查。** 每一次工具调用是独立卡片；每一次模型调用（包括中间推理、最终整理、失败的流）保存为 `model` 事件；思维链、正文、用量、结束原因和预算超出情况分开呈现。
5. **先读后改、乐观并发校验。** 修改/删除已有文件需要当前哈希与最近一次真实 `Read` 一致；审批确认后、真正写入前再核对一次，防止确认期间文件被外部改动。
6. **不自动重放。** 待确认操作、运行中的流和未完成步骤在服务重启后只做取消/中断标记并追加提示，不自动执行、不自动重试会产生副作用的操作。
7. **本地优先、最小依赖。** 应用本体没有第三方 npm 依赖；前端是无框架的静态 HTML/CSS/JS；对话与模型服务默认都在回环地址。数据保存在本地 JSON/Markdown 中，没有遥测。
8. **明确承认边界。** 这不是虚拟机或操作系统级沙箱；PowerShell 与“完全信任”模式都有无法由静态检查覆盖的能力。文档和 UI 都直接告诉用户这一点。

### 1.4 本轮流式改造后的行为摘要

这一节只是阅读索引，准确细节见后文对应章节。

- LM Studio 请求体固定带 `stream: true` 与 `stream_options: { include_usage: true }`；按 `text/event-stream` 读 SSE，同时保留非流式 JSON 响应兜底。错误响应的 `content-type` 不是 SSE 时，仍走 JSON 分支。
- 每次模型调用先创建一条 `type: "model"` 事件，边接收边更新 `content` / `reasoning` / `durationMs`；结束时写入 `finishReason`、`usage`、`streaming: false` 等。
- 思维链来自专用字段和/或内联 `<think>` 块，和正文分开显示；默认不把模型自己上一轮的思维链或原始输出回传给下一轮模型。
- `maxOutputTokens` 是单路预算目标，不是硬隔离：请求 `max_tokens = 2 × maxOutputTokens`，思维链与输出按 LM Studio 返回的 usage 分项统计；某一路超过单路值时写 `budgetExceeded` 并在卡片提示。LM Studio 的 OpenAI 兼容接口只有共享 `max_tokens`。
- 不再以 320/500 tokens 或 2500/3000/6000 字符截断模型输出；模型输出卡片也不再限制最大高度。仍有历史、工具结果、文件读取等独立字符预算限制（见 §6.7 和 §11）。
- 一次模型回复中的多个 `<tool_call>` 会按顺序全部执行；每个模型发起的工具调用都计入 `maxSteps`，包括重复成功、重复失败、准备失败、被拒绝、被拦截和 `LoadSkill`。自动补读是 harness 步骤，不占 `maxSteps`。
- 重复成功/失败工具调用不再按签名拦截；`callSignature()` 仍在 `tools.mjs` 导出并有一个单元测试，但 Agent 已不调用它。`maxSteps`、用户停止或模型自行结束才是停止条件。
- `Write`、`Edit`、`Delete` 成功后不再自动结束本轮；模型可以继续读取核对、再次修改或直接汇报。能否继续由模型决定，达到 `maxSteps` 或格式异常时才走 finalizer。
- `LoadSkill` 成功后，本轮后续每次 `buildAgentMessages()` 的系统提示都会带该 Skill 全文；它不会改变权限。当前 `finalizer` 使用的是独立提示词，不带全文（这是边界，见 §8.5 与 §11）。

### 1.5 非目标与明确边界

- 不是 OS 级沙箱或虚拟机。人工审查/工作区内模式下，经批准的 PowerShell 仍拥有当前 Windows 用户权限；完全信任模式会进一步扩大文件工具可达范围。
- 不是多用户/远程部署服务。没有登录系统，只有一个页面内嵌 token，没有 TLS、CORS 放行或租户隔离。若把 `POTATO_HOST` 绑定到非回环地址，任何能访问该地址并打开首页的人都能拿到 token，风险由部署者承担。
- 不保证小模型的事实准确性、工具协议遵从率或 Skill 格式遵循率。应用把“真实执行与真实结果”管住，但模型仍可能选错工具、漏读、编造事实或写错内容。
- 不是 OpenAI 标准 function calling 客户端。工具调用走模型正文里的 `<tool_call>{...}</tool_call>` 文本协议；请求不发送 `tools`/`tool_choice`，`delta.tool_calls` 也不被读取。
- 不是流式直推前端。LM Studio → Node 是 SSE；Node → 浏览器是本地 JSON 轮询，流式期间约 120 ms 一次。没有 WebSocket、没有浏览器 EventSource、没有断线续传协议。
- 不提供安装器/MSI，也不随包携带 WebView2 Runtime。桌面版当前是 win-x64 自包含单文件 exe + 随包 Node 的文件夹/ZIP。
- 没有自动任务队列、重启恢复执行、工具执行的事务日志或工作区回滚。重启只把旧运行标记为中断/取消并提示用户。

### 1.6 与仓库内其他文档的差异（重要）

当前工作区有几份“看起来像最新说明、实际已漂移”的文本。阅读/维护时请以本指南与源码为准：

| 文件 | 状态 | 需要注意的事实 |
|---|---|---|
| `README.md` | 已更新到流式改造，面向用户 | 基本反映新行为，但它写 `/v1/chat/completions` 请求“带上……8192 上下文”并不准确：`chatCompletion()` 的请求体只有 `model`、`messages`、`temperature`、`max_tokens`、`stream`、`stream_options`；8192 是从模型列表读出的加载实例上下文，仅用于界面展示。 |
| `docs/LIVE_TEST_REPORT.md` | **历史记录**（2026-12-17） | 记录的是旧版 33 项测试、旧“成功写文件立即结束本轮”和“重复调用拦截”行为。不要用它判断当前行为或当前测试数。 |
| `desktop/PACKAGE-README.txt` | **部分过时** | 仍写着“一轮只落盘一次成功的文件写入/编辑/删除，随后先汇报结果；复杂任务请分成多轮继续”，与当前“写成功后不自动收尾、可继续调用工具”相反。构建时该文件会被复制为分发包内的 `README.txt`。 |
| `dist/` | 已构建，但**早于当前源码** | `dist/BUILD-INFO.txt` 记录构建时间 `2026-12-30 11:08:38 UTC`、Node `v26.15.0`、宿主 exe 63.2 MB；当前 `src/`、`public/` 的流式改动时间约为同日 13:09–13:13 UTC。直接运行现有 `dist/PotatoAgent/PotatoAgent.exe` 不会包含新改动；`start.cmd` 会因时间戳较旧而触发重建，或先执行 `build.cmd`。 |
| `README.md` 的测试数 | 当前为 52 | `docs/LIVE_TEST_REPORT.md` 中的 33/33 是历史数字；当前 `test/unit` 共 52 个测试声明。本文没有重新运行测试。 |

---

## 2. 技术栈与运行环境

### 2.1 运行时与依赖

| 层 | 技术 | 说明 |
|---|---|---|
| 后端运行时 | Node.js ≥ 22，ESM（`"type": "module"`） | `package.json` 没有 `dependencies`/`devDependencies`，不需要 `npm install`。使用 `node:http`、全局 `fetch`、Web Streams、`TextDecoder`、`AbortController`、`node:crypto`、`fs`、`child_process`、`node:test`。 |
| 前端 | 原生 HTML + CSS + JavaScript | `public/index.html` 用 `<script src="/app.js" defer>` 与 `<link rel="stylesheet" href="/styles.css">`；没有打包器、框架、外部字体、CDN 或运行时脚本注入。 |
| 模型服务 | LM Studio REST + OpenAI 兼容 API | 发现用 `GET /api/v1/models`；对话用 `POST /v1/chat/completions`（SSE）。默认 `http://127.0.0.1:1234`。 |
| PowerShell 工具 | Windows PowerShell 5.1 | 优先 `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`，否则 `powershell.exe`；通过 AST 解析做静态检查，再用 `-EncodedCommand` 启动非交互运行器。 |
| 桌面壳 | C# / .NET 8 WinForms + Microsoft Edge WebView2 | `net8.0-windows`、`win-x64`、自包含单文件；NuGet 包 `Microsoft.Web.WebView2` 1.0.4402.50。 |
| 桌面构建 | .NET SDK 8+、Node.js ≥ 22、PowerShell、NuGet 还原 | 首次构建需要还原 WebView2 包；发布用 `dotnet publish`。 |
| 浏览器模式 | 现代浏览器（推荐 Microsoft Edge） | 使用标准 `<dialog>`、CSS 自定义属性与 `fetch`；可选 UI smoke 明确要求 Edge。 |

**“零第三方 npm 依赖”不等于“零外部组件”**：应用本体是零 npm 依赖；桌面构建有 .NET/WebView2 NuGet 包；运行桌面成品需要系统已有 WebView2 Runtime，LM Studio 及模型也各自独立。

### 2.2 操作系统的要求

- 主要支持 Windows 10/11：PowerShell 工具、`taskkill.exe` 进程树终止与 WebView2 桌面壳都面向 Windows。Node 后端在非 Windows 上仍能启动并使用大部分文件工具，但 PowerShell 工具与桌面壳的完整行为未作为受支持目标。
- PowerShell 工具要求 Windows PowerShell 5.1 的解析器与 `powershell.exe`；不依赖 PowerShell 7 的 `pwsh`。
- 桌面版是 win-x64 自包含宿主；目标机器若是 ARM64 或 32 位 Windows，不能直接使用当前发布物。
- 只运行已打包的 `dist/PotatoAgent/PotatoAgent.exe` 或解压后的 ZIP，不需要本机安装 Node.js 或 .NET；仍需要 WebView2 Runtime（Windows 11 通常自带）与 LM Studio。
- 从源码执行 `start.cmd`/`build.cmd` 或 `npm run build:desktop` 需要 Node.js 与 .NET SDK，且 `start.cmd` 调用的 `build-desktop.ps1` 即使命中“构建已是最新”分支也会先解析 `node` 与 `dotnet` 命令。

### 2.3 LM Studio 接口约定

- 启动 LM Studio 的 Local Server，默认为 `http://127.0.0.1:1234`；目标模型必须处于**已加载**状态，否则发送任务会在调用聊天接口时报“模型不可用”，UI 会显示“模型尚未加载”/“当前模型不在列表”。
- 模型发现：`GET <baseUrl>/api/v1/models`，兼容返回 `models[]` 或 `data[]`。只保留 `type` 为空或 `type === 'llm'` 的条目；用第一个 `loaded_instances` 判断 `loaded`，读取 `context_length`/`max_context_length`。详情见 §5.4。
- 对话：`POST <baseUrl>/v1/chat/completions`，使用 OpenAI 兼容的 `messages`（含 `system`/`user`/`assistant`/`tool` 角色）与 SSE 响应。**不使用有状态 `/api/v1/chat`**；历史完全由应用重建，避免 LM Studio 保存模型原始输出（含伪造工具结果）并在下一轮被模型模仿。
- 如果设置了环境变量 `LMSTUDIO_API_KEY` 或 `LM_API_TOKEN`，模型发现和聊天请求会带 `Authorization: Bearer <token>`。应用本身默认不存储或展示该 key；该环境变量也会被 PowerShell 环境的敏感变量规则剔除。
- `baseUrl` 允许带路径前缀（例如反向代理 `http://host:port/prefix`），但拒绝用户名/密码、查询参数和 `#`；只接受 `http:`/`https:`。它不限制必须为回环地址，因此用户主动改成远程地址时，对话内容会发送到该地址。

### 2.4 数据与隐私

- 源码/浏览器模式写 `<项目根>/data/state.json` 与 `<项目根>/data/skills/<id>/SKILL.md`；桌面版写 `%LOCALAPPDATA%\PotatoAgent\data`。日志在桌面版 `%LOCALAPPDATA%\PotatoAgent\logs\server.log`。
- 默认没有遥测、统计或外部字体/脚本。前端 CSP 限定资源为 `'self'`，`img-src` 额外允许 `data:`。
- 状态文件**没有加密**：它会保存用户任务、模型原始输出（含模型可能输出的敏感内容）、工具参数与结果、命令输出、文件 diff 预览、工作区路径等。敏感内容不应交给模型；备份、共享 `data/` 时要按敏感数据处理。
- 用户选择的 LM Studio `baseUrl` 可以不是本机；把外部服务当作 LM Studio 使用时，数据会离开本机。应用不会强制回环地址。

---

## 3. 顶层目录与完整文件结构

### 3.1 源码树

以下列出仓库内的源码、配置、测试、示例、文档与工作区文件；`build/`、`dist/`、`desktop/**/bin`、`desktop/**/obj` 是生成/忽略目录，另列在后。

```text
potato-agent/
├─ server.mjs                         # Node 启动入口：解析端口/主机/--open，createRuntime，listen，SIGINT/SIGTERM
├─ package.json                       # name/version 1.1.0、type=module、Node >=22、scripts（无依赖）
├─ README.md                          # 面向用户的使用说明、截图、FAQ（当前已更新到流式改造）
├─ build-desktop.ps1                  # 构建主体：测试、dotnet publish、组装 dist、ZIP/SHA256、-ForLaunch 增量判断
├─ build.cmd                          # 一键完整构建入口；参数透传给 build-desktop.ps1
├─ start.cmd                          # 一键启动：build-desktop.ps1 -ForLaunch，然后启动 dist 里的 exe
├─ start-browser.cmd                  # 浏览器开发模式：node server.mjs --open
├─ .gitignore                         # 忽略 node_modules、data、test/.tmp、build、dist、bin/obj 等
│
├─ src/                               # Node 后端（14 个源文件，含 ps-inspect.ps1）
│  ├─ agent.mjs                       # AgentService：异步轮次、多工具队列、审批等待、取消、finalizer、清理/恢复
│  ├─ runtime.mjs                     # createRuntime：装配 store/skills/tools/agent；默认设置；bootstrap；listen/close
│  ├─ http.mjs                        # 原生 HTTP 服务、静态白名单、路由、鉴权、安全响应头、错误映射
│  ├─ store.mjs                       # StateStore：state.json 原子读写、默认线程字段、启动恢复提示
│  ├─ skills.mjs                      # SkillsService：SKILL.md/frontmatter、校验、CRUD、导入解析
│  ├─ tools.mjs                       # ToolService：参数归一化、7 个工具的 prepare/execute、哈希与审批判定
│  ├─ paths.mjs                       # resolveAgentPath、isWithin、mutationSafetyReason、validateWorkspaceDirectory
│  ├─ powershell.mjs                  # PowerShell AST 安全检查、环境清理、执行、超时、输出上限、进程树终止
│  ├─ ps-inspect.ps1                  # 仅解析不执行：把 PowerShell 命令转成 JSON 的 AST/命令/常量参数清单
│  ├─ prompts.mjs                     # 系统提示、模式文案、干净消息重建、续写提示、finalizer、启发式
│  ├─ protocol.mjs                    # 宽容的工具调用解析：标签、JSON-ish 修复、数组、多块、缺结束标签
│  ├─ lmstudio.mjs                    # 模型发现、chatCompletion、SSE 读取、思维链拆分、usage 归一化、重试
│  ├─ diff.mjs                        # 无依赖行级 LCS diff，供审批卡片使用
│  └─ util.mjs                        # newId/nowIso/truncate/oneLine/sha256/safeJson/cloneJson/stableStringify/sleep
│
├─ public/                            # 无框架前端（5 个文件）
│  ├─ index.html                      # 语义结构：侧栏、顶栏权限切换、时间线、输入区、Skills/设置 dialog、模板占位
│  ├─ app.js                          # 状态、API、轮询、时间线增量渲染、模型卡片、Markdown、对话框、事件绑定
│  ├─ styles.css                      # 纸感主题、布局、工具/模型/审批卡片、流式状态、响应式、减少动效
│  ├─ favicon.svg                     # 站点图标
│  └─ manifest.webmanifest            # PWA manifest（无 service worker）
│
├─ desktop/
│  ├─ PACKAGE-README.txt              # 分发包 README 的源文件（当前含一处已过时的“写完即收尾”描述）
│  └─ PotatoAgent.WebView/
│     ├─ Program.cs                   # 单实例、DesktopHost（Node 进程/Job Object/日志/健康检查）、MainForm/WebView2、ProcessJob
│     ├─ PotatoAgent.WebView.csproj   # net8.0-windows、WinForms、自包含单文件、win-x64、WebView2 1.0.4402.50
│     ├─ app.manifest                 # asInvoker、PerMonitorV2 DPI、longPathAware、Windows 10/11 兼容
│     └─ Assets/
│        ├─ app.ico                   # 应用图标（csproj 的 ApplicationIcon）
│        └─ app-icon.png              # 图标资源文件
│
├─ test/
│  ├─ live-smoke.mjs                  # 6 个真实 LM Studio 端到端场景；临时工作区/数据目录
│  ├─ desktop-smoke.mjs               # 已打包 exe + 隔离 appdata + CDP + 真实模型任务 + 关闭清理验证
│  ├─ streaming-ui-smoke.mjs          # 可选 Edge headless/CDP + 假 LM：流式 UI、自动展开、focus/scroll 验证
│  └─ unit/
│     ├─ helpers.mjs                  # 假 LM Studio SSE 服务器、char=token 预算、createHarness、waitFor
│     ├─ agent-http.test.mjs          # 12 个：HTTP 安全、Agent 主流程、审批/拒绝/取消、自动补读、恢复
│     ├─ lmstudio.test.mjs            # 4 个：慢响应不超时、断线重试、重试后中断、取消不重试
│     ├─ powershell.test.mjs          # 5 个：环境清理、静态拒绝、真实执行、失败/超时、拦截不执行
│     ├─ protocol.test.mjs            # 6 个：工具解析容错、JSON-ish、缺标签、畸形块
│     ├─ skills.test.mjs              # 3 个：CRUD、frontmatter、大小/名称校验
│     ├─ streaming-budget.test.mjs    # 15 个：SSE、思维链、实时事件、单路预算、重复/多调用、取消、断流、maxSteps
│     └─ tools.test.mjs               # 7 个：别名/参数、读写改删、哈希、模式、分页/ListFiles、LoadSkill
│
├─ examples/
│  └─ skills/
│     └─ weekly-review/
│        └─ SKILL.md                  # 可导入示例 Skill（英文周报整理）
│
├─ workspace/                         # 默认演示工作区（源码模式）
│  ├─ README.md                       # 欢迎页/权限小抄
│  └─ notes.txt                       # 采购清单演示文件（含两处“苹果”）
│
├─ docs/
│  ├─ LIVE_TEST_REPORT.md             # 2026-12-17 历史实测记录（旧行为，见 §1.6）
│  └─ screenshots/
│     ├─ welcome.png                  # 欢迎页截图
│     ├─ approval.png                 # 差异确认卡片截图
│     └─ skills.png                   # Skills 库截图
│
├─ data/                              # 运行时生成（忽略）；源码模式 state.json、skills/（初始通常不存在）
├─ build/                             # 构建中间产物（忽略）；build/desktop/publish 等
└─ dist/                              # 构建成品（忽略）；当前存在但早于本轮源码，详见 §10
```

### 3.2 逐目录职责速览

| 目录 | 职责 | 主要入口 / 约定 |
|---|---|---|
| 根 | 启动、构建与文档 | `server.mjs`；`start.cmd` / `build.cmd`；`README.md` 与本指南。 |
| `src/` | 全部后端逻辑 | `createRuntime()` 装配；HTTP 由 `createHttpServer()` 创建；Agent 主循环在 `AgentService._runTurn()`。 |
| `public/` | 单页前端 | `app.js` 是唯一应用脚本；HTML 中 `__POTATO_TOKEN__` 由服务器替换；无构建步骤。 |
| `desktop/` | Windows 桌面宿主与分发 README | `Program.cs` 同时负责进程托管、WebView2 窗口和 Job Object；不改后端逻辑。 |
| `test/unit/` | 确定性单元/集成测试 | `helpers.mjs` 提供假 LM Studio、临时目录 harness；不依赖真实模型或 Edge。 |
| `test/*.mjs` | 环境相关的 smoke | live 需要真实 LM Studio/模型；desktop 需要已构建 exe 和 WebView2；streaming-ui 需要 Edge。 |
| `examples/` | Skill 导入示例 | `weekly-review/SKILL.md`；用户也可在设置/Skills 对话框“填入示例”或从 `.md` 文件导入。 |
| `workspace/` | 源码模式默认练习材料 | `notes.txt`、`README.md`；桌面版首次启动时作为 `seed-workspace` 复制到文档工作区。 |
| `docs/` | 截图与历史测试记录 | 测试报告是旧基线；截图可供 README 引用。 |
| `data/` | 运行时会话、设置、Skills | 原子写入 `state.json`；`skills/<id>/SKILL.md`；`knownFiles` 也在状态里（仅内部）。 |
| `build/`、`dist/` | 发布中间与成品 | `build/desktop/publish`；`dist/PotatoAgent/{PotatoAgent.exe,app,node,...}`；ZIP、SHA256、BUILD-INFO。 |

`.gitignore` 忽略：`node_modules/`、`data/`、`test/.tmp/`、`build/`、`dist/`、`desktop/**/bin/`、`desktop/**/obj/`、`.DS_Store`、`Thumbs.db`。当前仓库里还能看到 `desktop/PotatoAgent.WebView/bin`、`obj` 与 `build` 等本机生成目录，不能把它们当作源码或发布基线。

---

## 4. 系统架构与请求流程

### 4.1 总体架构

```mermaid
flowchart LR
    subgraph Client["浏览器 / WebView2"]
      UI["public/app.js<br/>状态 · 轮询 · 时间线 · 表单"]
    end
    subgraph Node["Node 进程（本地）"]
      HTTP["http.mjs<br/>静态文件 · API · token · 安全头"]
      RT["runtime.mjs<br/>createRuntime 装配"]
      AG["agent.mjs<br/>AgentService._runTurn / _chat / finalizer"]
      TOOLS["tools.mjs · powershell.mjs · paths.mjs<br/>工具编排与安全边界"]
      STORE["store.mjs<br/>data/state.json"]
      SKILLS["skills.mjs<br/>data/skills/&lt;id&gt;/SKILL.md"]
    end
    LM["LM Studio 本地服务<br/>GET /api/v1/models<br/>POST /v1/chat/completions (SSE)"]
    FS["工作区文件 · PowerShell 子进程"]

    UI -->|"首页 / 静态资源"| HTTP
    UI -->|"轮询 GET 线程<br/>POST 消息 / 审批 / 取消"| HTTP
    HTTP --> RT
    RT --> AG
    AG -->|"buildAgentMessages / chatCompletion"| LM
    LM -->|"data: {...} SSE 增量"| AG
    AG -->|"prepare / execute（审批后）"| TOOLS
    TOOLS --> FS
    RT --> STORE
    AG --> STORE
    RT --> SKILLS
    AG --> SKILLS
```

要点：

- **一个 Node 进程、一个单线程事件循环**。长任务不阻塞 HTTP：`_runTurn()` 是后台 Promise；HTTP 立即返回线程快照，前端通过轮询取得进度。
- **运行态只在内存里**。`AgentService.active` 是 `Map<threadId, run>`；`run` 含 `AbortController`、`pendingStepId`、`approvalResolvers`。重启后不恢复这些运行对象，只做持久化数据修复。
- **LM Studio 的 SSE 只到 Node 为止**。浏览器没有 SSE 连接；Node 把每次模型的进展写进 `thread.events` 的 `model` 事件，浏览器轮询整个线程，再由前端增量更新 DOM。
- **文件与 PowerShell 是唯一有副作用的执行器**。工具先 `prepare()` 做参数、路径、安全、审批预览，再在批准后调用 `execute()`；Agent 不直接写工作区。

### 4.2 启动装配

`server.mjs`：

1. 读取 `PORT`（优先）或 `POTATO_PORT`（默认 `4317`）、`POTATO_HOST`（默认 `127.0.0.1`）；`--open` 控制是否启动后打开默认浏览器。端口不是 1–65535 的整数时报错退出。
2. 调用 `createRuntime({ rootDir, dataDir, workspaceDir, port, host })`，并监听。`EADDRINUSE` 时给出换端口提示。SIGINT/SIGTERM 进入 `runtime.close()`。

`createRuntime()` 的装配顺序（`src/runtime.mjs`）：

1. 解析 `rootDir`、`dataDir`（默认 `<root>/data`，可用 `POTATO_DATA_DIR`）、`workspaceDir`（默认 `<root>/workspace`，可用 `POTATO_WORKSPACE_DIR`），创建这两个目录。
2. 生成访问 token：`crypto.randomBytes(24).toString('hex')`，即 48 个十六进制字符；测试可传入固定 `token`。每次启动都不同。
3. 构造 `defaultSettings`：默认值加绝对 `workspaceDir`。
4. 创建 `StateStore`、`SkillsService`、`ToolService`、`AgentService`。`AgentService` 构造时运行 `_recoverStaleRuns()`，这是重启恢复发生的地方。
5. 暴露 `lmStatus()`、`bootstrap()`、`updateSettings()`、`validateThreadMode()`、`listen()`、`close()`，并持有 `store`、`skills`、`tools`、`agent` 供 HTTP 路由使用。
6. 默认数据目录和默认工作区目录会在启动时被创建；**`data/state.json` 通常要到第一次状态变更**（如创建对话、保存设置）才落盘，因为 `StateStore` 在没有文件时只返回初始内存状态，并不立即 `save()`。

`bootstrap()` 返回：`app`（name/version/defaultWorkspace）、完整 `settings`、`modes`（`MODE_INFO` 每档的 label/description 等文案）、仅元数据的 `skills`（无正文）、`threads` 摘要、`lm`（模型发现结果）、`limits`（`maxSkillContent: 30000`、`maxSkills: 50`、`maxSteps: 256`、`maxMessage: 8000`）。`lmStatus()` 在浏览页启动时最多等 3.5 秒；连接失败不会阻止页面加载，只展示“未连接”。

### 4.3 一次任务的完整时序

以“人工审查模式下修改一个文件”为例：

1. 用户点击发送。前端若处于草稿状态，先 `POST /api/threads`，再 `POST /api/threads/:id/messages`；否则直接发消息。
2. `AgentService.sendMessage()` 校验线程非忙、内容非空且 ≤8,000 字符、工作区存在；写入 `user` 事件；首条用户消息自动生成标题（最多 26 个字符，超出用 `…`）；将线程置为 `running`、清除旧错误，创建 `run` 并放入 `active`，**先 `store.save()`**。随后它调用 `_runTurn(...)` 但不 `await`。
3. **同步执行到第一个 `await` 之前**：`_runTurn()` 构造干净消息（系统提示 + 历史 + 当前用户 + 当前轮真实工具记录）并进入 `_chat()`；`_chat()` 推入 `type:"model"`、`streaming:true` 的事件、再次保存，并调用 `chatCompletion()` 发起 fetch。之后控制权回到 `sendMessage()`。
4. HTTP 返回 **202** 与当前 `thread` 快照。**该快照通常已包含用户事件和刚创建的空 `model` 事件（`streaming:true`），而不只是用户消息**；若连接极快，首段增量甚至可能已在响应前到达，但通常仍为空。前端 `applyThread()` 立刻渲染并开始轮询。
5. `_chat()` 的 `onProgress` 随 SSE 增量更新内存中的 `model` 事件；距上次保存 ≥120 ms 就执行 `store.save()`。
6. 流结束，`_chat()` 写入最终的 `content`/`reasoning`/`finishReason`/`usage`/`budgetExceeded`/`durationMs`，把 `streaming` 设为 `false`，保存。
7. `_runTurn()` 用 `parseModelOutput(result.text)` 解析正文中的 `<tool_call>`。若请求修改文件，进入工具准备流程。
8. 工具 `prepare()` 得到预览；Agent 推入 `type: "tool"`、`status: "awaiting_approval"` 事件，把线程状态设为 `waiting_approval` 并记录 `pendingStepId`；`_waitForApproval()` 等待 Promise。
9. 前端轮询看到等待审批，自动展开卡片，显示 diff 预览。用户点击“批准执行” → `POST /approve`；`decideApproval()` 校验 `stepId` 与当前 `run.pendingStepId`，更新步骤/线程状态并 `resolver(true)`，立即返回线程；后台 `_runTurn()` 被唤醒。
10. `_runTurn()` 重新把步骤设为 `running`，调用 `tools.execute()`。写入前工具再次读取文件、核对哈希与 `knownFiles`，然后原子写入。结果写回步骤、`status: "success"`，`stepsUsed++`，保存。
11. 因为文件修改成功不再自动结束，Agent 回到循环顶部；模型会再收到“上面的真实工具结果”，可以继续调用工具或直接回答。若模型直接给最终文字，`_completeRun()` 推入 `assistant` 事件、线程恢复 `idle`、清除 `active`。
12. 前端下一次轮询看到空闲，停止轮询；显示助手答案，输入框和权限切换恢复可用。

需要特别理解“异步”的含义：

- `POST .../messages` 的 **202 响应不是任务完成**，只是已接收并开始。
- `POST .../approve|reject` 返回的 `thread` 是决策后的立即可见快照，也不代表工具已执行完；前端仍会继续轮询。
- `POST .../cancel` 同理，只发出取消信号并返回快照；“正在停止…” 到实际清理完成之间仍可能短暂看到 `running`。
- 一个线程同一时刻只有一个 `run`；`sendMessage()` 在 `isBusy()` 时直接 409。多个线程可以各自运行，没有全局并发上限（`hasActiveRuns()` 只用于阻止设置修改）。

### 4.4 线程状态、轮询、审批与取消

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> running: POST /messages
    running --> waiting_approval: 工具需要审批
    waiting_approval --> running: approve / reject（继续循环）
    running --> idle: 得到最终回答 / cancel 清理完成
    running --> error: 未捕获错误 / 流中断
    waiting_approval --> idle: cancel 清理完成
    error --> running: 下一次用户消息
    running --> idle: 服务重启恢复（附中断 notice）
    waiting_approval --> idle: 服务重启恢复（附取消 notice）
```

| 机制 | 当前实现 |
|---|---|
| 忙碌判定 | 后端：`active.has(thread.id)` 或 `thread.status` 为 `running`/`waiting_approval`；前端 `isBusy()` 只看 `thread.status`。 |
| 前端轮询 | `setTimeout` 递归调度，不是 `setInterval`。轮询返回完整线程；`timelineKey` 判断是否需要重建 DOM。 |
| 轮询间隔 | 有 `streaming` 的 `model` 事件：**120 ms**；`running` 但无流：**250 ms**；空闲：停止定时器（不会空转轮询）；页面重新可见且线程忙：100 ms 后立即补拉；轮询失败：1,500 ms 后重试。 |
| 并发保护 | `sendTask()` 的 `state.sending`、审批的 `pendingDecisionStep`、取消的 `cancelling`；后端 `isBusy()` 为最终裁决。 |
| 审批校验 | `decideApproval()` 要求存在 `active` run、`run.pendingStepId === stepId`、步骤仍为 `awaiting_approval`、resolver 仍在；否则 409 `no_pending_approval`。取消后旧步骤的审批也会 409。 |
| 批准 | 立即把步骤设为 `running`、`startedAt`，线程恢复 `running`，调用 resolver；实际执行由 `_runTurn()` 唤醒后继续。 |
| 拒绝 | 立即把步骤设为 `denied`，写入 `result`（`{ok:false, denied:true, error:...}`）；`reason` 会截断到 300 字符保存为 `decisionReason`（当前前端不发送 reason，API 支持）。`_runTurn()` 唤醒后也会补做一次同样的状态赋值并 `stepsUsed++`。 |
| 取消 | `cancel()` 设置 `run.cancelled = true`、`run.abort.abort()`、把所有审批 resolver 以 `false` 解析，然后返回快照。后台清理会把本轮仍为 `awaiting_approval`/`running` 的工具步骤置为 `cancelled`，把仍在流式的模型事件收尾，追加 `warn` notice，线程置 `idle`。正在运行的 PowerShell 会收到 abort 并终止进程树。 |
| 错误 | `sendMessage()` 的 `.catch` 在未取消时调用 `_failRun()`：追加 `error` notice，线程状态 `error`，写 `lastError`；流式 `model` 事件若已有部分输出会保留并标记错误。 |
| 设置/模式修改 | 有任意 active run 时 `PATCH /api/settings` 409；线程忙碌时 `PATCH/DELETE /api/threads/:id` 409；空闲后才允许切模式或删会话。Skills 编辑没有运行锁。 |

### 4.5 持久化、取消与重启恢复

- **保存时机**：创建线程、发用户消息、入队 `model` 事件后、按约 120 ms 节流保存生成进度、完成后、每个工具步骤开始/结束、审批决策、设置更新、模式/标题修改、AutoRead/notice 等关键点。`StateStore.save()` 先把完整状态写到同目录临时文件（`state.json.<pid>.<random>.tmp`），再 `renameSync` 覆盖；不是 append-only WAL。Skills 不写 state，而是单独原子写 `SKILL.md`。
- **进程内正在运行的任务不持久化恢复**：`active` Map、`AbortController`、`approvalResolvers` 只存在于内存。`Thread.activeRunId` 仅用于诊断/状态字段，不用于重启续跑。
- **启动恢复**（`AgentService._recoverStaleRuns()`，构造时调用）：只对 `status` 为 `running` 或 `waiting_approval` 的线程执行：
  - 清空该线程 `activeRunId`、`pendingStepId`；
  - 把该线程中状态为 `awaiting_approval` 或 `running` 的工具步骤改成 `cancelled`，写 `finishedAt`、`error: "应用退出，操作未执行"` 和失败 `result`（不按 `turnId` 过滤，因为忙碌线程中只有旧轮步骤可能处于这些状态）；
  - 把仍为 `streaming` 的 `model` 事件关闭：`streaming: false`、`finishReason` 缺省为 `interrupted`、`error: "应用退出，输出被中断"`、按 `createdAt` 到当前时间估算 `durationMs`；
  - 线程置 `idle`、`lastError: null`，追加一条 `warn` notice：“应用上次退出时任务被中断；未完成的操作没有自动执行，等待确认的操作也已取消。”；
  - 保存。若线程原本不是忙碌状态，只清 `activeRunId`/`pendingStepId`，不追加 notice。
- **不自动重放**：重启后没有任何代码会恢复待确认操作或重新调用模型。用户需要重新发送任务。
- **恢复的边界**：状态不是事务日志。如果进程在“文件已经写入/命令已经产生副作用”与“步骤结果落盘”之间崩溃，重启后的记录可能显示 `cancelled`/“未执行”，但工作区已发生部分变化；应用不会自动对账或回滚。详见 §11。
- **关闭**：`runtime.close()` 先 `agent.shutdown()`（把所有 active run 标为 cancelled、abort、解析审批为 false），再 `closeAllConnections()`、关闭 HTTP server，并等待 30 ms 让被中止的 run 尽量完成收尾保存；`server.mjs` 随后退出。桌面壳还会用 Job Object 作为兜底（§10）。

---

## 5. 核心模块详解

### 5.1 前端 `public/app.js`、`index.html`、`styles.css`

#### 5.1.1 启动与状态

`app.js` 是一个立即执行函数，从 `<meta name="potato-token">` 读取 token，在 `DOMContentLoaded` 时调用 `init()`：`bindEvents()` → `refreshBootstrap()` → 根据 `location.hash` 选择 `#<threadId>`、`#new` 或最近线程；无历史线程则进入草稿。

`state` 的关键字段：

| 分组 | 字段 | 作用 |
|---|---|---|
| 服务端数据镜像 | `boot`、`settings`、`modes`、`skills`（摘要）、`skillsFull`（完整）、`threads`（摘要）、`lm` | bootstrap / skills 接口的结果；`modes` 是 `id → MODE_INFO` 映射。 |
| 当前任务 | `currentThread`、`draftMode` | `currentThread` 为完整公共线程（无 `knownFiles`）；草稿没有线程时用 `draftMode`。 |
| 视图展开状态 | `toolOverrides[id]`、`modelOverrides[id]`、`modelAutoOpen[id]` | 工具卡片和模型卡片的手动展开/折叠覆盖；流式模型自动打开标记。 |
| 轮询 | `pollTimer`、`pollSeq` | 递归 `setTimeout`；`pollSeq` 防止较早的慢响应覆盖较新的结果。 |
| 操作锁 | `sending`、`cancelling`、`pendingDecisionStep` | 防重复发送、重复取消、重复审批。 |
| 渲染控制 | `timelineKey`、`forceScroll`、`animateNextTimeline`、`lastAnnouncement` | 判断是否全量重建时间线、是否滚到底、是否播放入场动画、屏幕阅读器播报去重。 |
| 对话框 | `editingSkillId`、`settingsProbeModels`、`settingsProbeLm`、`skillsOpen` | Skills 编辑状态；设置里临时探测的模型列表与状态。 |

#### 5.1.2 线程生命周期与网络

- `api(path, { method, body })` 自动加 `X-Potato-Token`；响应不是 JSON 时按文本处理；非 2xx 提取 `data.error.message` 抛错。
- `sendTask()`：校验非空/非发送中/当前线程不忙；草稿先创建线程；再发消息；处理 202 返回的线程；失败时恢复输入框并 toast。`Ctrl+K` 新建草稿；`Enter` 发送、`Shift+Enter` 换行（输入法合成期间不拦截）。
- `changeMode()`：草稿只改 `draftMode`；已有线程调用 `PATCH /api/threads/:id`；忙碌时按钮在 UI 上被禁用，服务端也会 409。
- `decideApproval()`：发出 approve/reject 前把 `toolOverrides[stepId]=true` 保持卡片可见并先停止轮询，避免在请求中对同一步骤重复点击；HTTP 后再 `applyThread()` 并恢复轮询。
- `cancelTask()`：调用 `/cancel` 后主动 `pollCurrent()`；按钮/标签显示“正在停止…”。
- `deleteThread()`：浏览器 `confirm()` 提示“工作区里由它修改过的文件不会被还原”；只删除会话记录。
- 标题编辑 API 存在（`PATCH /threads/:id` 的 `title`），当前前端没有独立的标题重命名控件。

#### 5.1.3 时间线：全量重建 vs 原地增量更新

`renderTimeline()` 是前端流式体验的核心：

1. 若线程中有 `streaming` 的 `model` 事件，把 `state.modelAutoOpen[ev.id] = true`。
2. 决定欢迎页/时间线显示；`running` 时显示打字行，内容随当前 streaming model 或最后工具状态变化。
3. 计算 `timelineRenderKey(thread)`：它把每个 `model` 事件的 `content`、`reasoning`、`durationMs` 去掉并用空值/0 代替，只保留结构字段（状态、finishReason、usage、budget、overrides、pending 状态、其他事件）。也就是说，**仅思维链/正文/耗时的变化不会触发全量重建**。
4. 若结构 key 相同：只调用 `syncLiveModelCards(thread)` 原地更新模型卡片的标题统计、预览、思维链徽标、正文文本与计数，再按滚动位置决定是否滚到底。用户节点、工具体、按钮、焦点都不被替换。
5. 若结构 key 改变：记录当前滚动位置、是否接近底部、时间线内焦点元素（通过 `data-model-toggle` / `data-tool-toggle` / `data-approve` / `data-reject` 选择器），用 `thread.events.map(renderEvent)` 重建 HTML，恢复焦点，并按“原本接近底部或 `forceScroll`”决定滚动。活跃任务（`running`/`waiting_approval`）禁用入场动画，避免流式内容闪烁/淡入。
6. DOM 重建时如果 `state.forceScroll` 为真（新发送、切线程等）就滚到底；否则保持原滚动位置。

`syncLiveModelCards()`：按 `data-event-id` 查找已有 `<article>`；更新 `.model-stats`、`.model-preview`、`.model-reasoning-badge`。正文是否重构建由 `modelBodySignature` 决定：包含“有无思维链/正文/streaming/cancelled/failed、finishReason、budgetExceeded”等结构特征，而不包含实际文本长度；结构不变时只原地改 `<pre>` 的 `textContent` 和字符计数。这样持续增长的流内容不会让卡片反复 fade 或丢焦点。

#### 5.1.4 模型输出卡片：自动展开与折叠

- `isModelOpen(ev)`：先看 `state.modelOverrides[ev.id]`（用户手动覆盖优先），否则 `ev.streaming || state.modelAutoOpen[ev.id]`。
- 流式开始后，`renderTimeline()` 将当前 `streaming` 的模型事件标为自动展开；因此**生成中默认展开并显示“输出中”**。用户点击标题按钮会设置 `modelOverrides[id] = !open`，并且**只原地切换 `.open` 类与 `aria-expanded`**，不重建时间线，从而不跳滚动位置、不丢键盘焦点（`streaming-ui-smoke.mjs` 专门验证）。
- 用户折叠后，后续轮询不会因为 `modelAutoOpen` 又强制展开它，因为手动 `modelOverrides` 优先。用户重新点开则保留展开。
- 流式完成时，自动展开状态在本次页面会话内保留（默认保持展开）；如果在流式过程中手动折叠，则即使完成也保持折叠。**刷新页面后** `modelAutoOpen`/`modelOverrides` 是空的，已经完成的历史模型卡片默认折叠；只有仍在流式的卡片会在新页面自动展开。
- 卡片标题显示：`模型输出`、流式标签、`思维链` 徽标、`purpose` 标签（`任务推理` / `整理最终答复`，前端还预留了 `Skill 作答` / `修改说明` 文案，但当前后端只产生前两种）、字符统计、用时、预览。展开后分成“思维链”和“模型输出（不含思维链）”两段 `<pre>`，带字符计数、错误/取消/长度/超预算提示与页脚 tokens/结束原因。
- `.model-thought`、`.model-raw` 都没有 `max-height` 或字符裁剪；`max-height: none` 在 `styles.css` 明确覆盖通用 `.code-block` 的 260px，因此长输出在卡片里完整展开。卡片标题的 140 字符预览和折叠态截断只影响预览文本，不是内容丢失。

#### 5.1.5 安全 Markdown 渲染

`renderMarkdown(text)` 是一个受限的小型渲染器，不是完整 CommonMark：

- 先处理三反引号代码块（原样保存，最后 `escapeHtml`）；其余全部先 `escapeHtml` 再替换有限的行内语法。
- 支持：`#`–`####` 标题、水平线、`>` 引用、无序/有序列表（不嵌套）、段落（行间 `<br>`）、行内代码、`**粗体**` / `__粗体__`、单星号斜体、`[文字](http/https URL)` 链接。
- 不支持：原始 HTML、图片、表格、嵌套列表、任务列表、自动链接、脚注、语法高亮。链接只接受 `http://`/`https://`，带 `target="_blank" rel="noopener noreferrer"`。桌面 WebView2 的 `NewWindowRequested` 会把 http/https 外链交给系统浏览器。
- 模型思维链、原始模型输出、工具参数、工具结果、diff、命令、通知等都是 `escapeHtml` 后插入；动态 HTML 模板不把模型原文直接拼进可执行标签。
- 浏览器 CSP 禁止内联脚本和外部脚本/字体；前端加载的 `/app.js`、`/styles.css` 是服务器白名单静态文件。页面不使用 `eval`、内联事件处理器或远程资源。

#### 5.1.6 工具卡片、审批与显示截断

- 工具卡片头部显示工具中文名、状态（等待确认/执行中/已完成/未成功/已拒绝/已拦截/已取消）、主题（路径、命令等）。默认展开规则：`awaiting_approval` 总是展开；用户手动覆盖优先；`error` 和 `blocked` 默认展开；其他默认折叠（刚批准的步骤因 `decideApproval()` 设置了 `toolOverrides=true`，会保持展开）。
- 审批面板：`diff` 展示行号、`+`/`−`、增删计数、旧/新行数和是否截断；`command` 展示完整命令、超时与“不受工作区沙箱限制”警告；`delete` 展示大小与 1,000 字符摘录；按钮“批准执行/拒绝”，等待时禁用并转圈。
- 工具详情仍为**纯显示**做字符裁剪：请求参数 JSON 最多显示 2,600 字符；执行结果最长 3,800 字符（`formatResultForDisplay()` 对 `content` 和 `stdout/stderr` 有更友好的分段）。模型实际得到的 `modelContent` 和状态文件中的内容不受这两处 UI 裁剪影响。
- 后端保存的 diff 预览本身也有上限：`buildDiff(..., { maxLines: 400, context: 2 })`；每行文本在放入 `preview` 前又截到 500 字符（`jsonPreviewLine`）；增删统计仍按完整块计算，`diff.truncated` 告知 UI。审批 diff 卡片高度限制 295px，可滚动。
- 工具卡片不显示 `auto` 徽标字段本身，但自动补读会作为一张普通“读取文件”卡片出现，并伴随“已自动读取 …”notice；可通过 `tool.auto === true` 在状态/API 中识别。
- 长文本类输入框（任务输入）最高 168px 自动增高；模型正文和审批 diff 都可滚动查看。

#### 5.1.7 设置、Skills 与状态呈现

- **设置对话框**：填充 `baseUrl`、`workspace`、`temperature`、`maxOutputTokens`、`maxSteps`；模型下拉来自 `state.lm.models` 或临时探测结果。点击“刷新模型列表”调用 `GET /api/models?baseUrl=<输入值>`，**只探测不保存**；若探测成功会更新当前 `state.lm`。保存前前端校验 model/workspace/范围（单路 64–8192、步数 1–256）；保存走 `PATCH /api/settings`，成功后关闭对话框、重新 bootstrap、刷新当前线程。运行/等待中的任务存在时保存会被服务端 409。
- **Skills 库**：打开时先渲染列表并显示新建表单，再 `GET /api/skills` 拉全文；左侧列表显示名称、说明、字符数；右侧可编辑名称/说明/Markdown 内容、计数 `x / 30,000`、新建/保存/取消编辑、删除、从 `.md` 文件导入、填入 UI 示例 `会议纪要整理`。导入时前端先读文件（>120 KB 提示过大）、用 `parseSkillMarkdownClient()` 拆 frontmatter 后填入表单，由用户确认再 `POST` 保存；真正的校验仍以服务端 `SkillsService` 为准。
- **Skills 自动补全/Skill 加载逻辑在后端**，前端只消费 `tool.args` 与 `notice`；前端没有额外的“选择 Skill”开关。
- **LM 状态**：`renderLmStatus()` 依据 bootstrap 的 `lm` 和当前模型是否在列表/已加载，显示“LM Studio 已连接 / 未连接 / 当前模型不在列表 / 模型尚未加载”。底栏刷新按钮调用 `GET /api/models`；没有后台定时模型探测。
- **通知与无障碍**：notice 居中小药丸；toast 最多同时 4 条；`#timeline-status` 是单独 `role=status` 的屏幕阅读器播报区，时间线本身 `aria-live="off"` 避免流式每个 token 都朗读；模式按钮用 `role=radio`/`aria-checked`，模型/工具按钮用 `aria-expanded`。
- **响应式**：≤1180px 缩小侧栏；≤980px 侧栏变为抽屉；≤840px 顶栏纵排、欢迎页隐藏插画；≤600px 进一步压缩控件并取消工具/模型卡片的左缩进。`prefers-reduced-motion` 下几乎关闭所有动画。

### 5.2 HTTP 层与 API 路由

`createHttpServer(runtime)` 用 Node `http.createServer` 包装一个异步 handler。请求体 JSON 限制为 1,500,000 字节，必须是对象；空 body 当作 `{}`。状态与响应均加安全头（见 §5.8）。

#### 5.2.1 静态资源与鉴权

| 路径 | 方法 | 鉴权 | 说明 |
|---|---|---|---|
| `/`、`/index.html` | GET / HEAD | 无 | 读取 `public/index.html`，把所有 `__POTATO_TOKEN__` 替换为 `runtime.token`，`cache-control: no-store`。 |
| `/app.js`、`/styles.css`、`/favicon.svg`、`/manifest.webmanifest` | GET / HEAD | 无 | 白名单静态文件；`cache-control: no-cache`。路径不在白名单且不是 `/api/*` → 404。 |
| `/api/health` | GET | **无** | `{ ok: true, name: "Potato Agent", version: "1.1.0" }`；桌面宿主的就绪探测使用它。 |
| 其余所有 `/api/*` | 见下表 | **需要** `X-Potato-Token` | 缺少或不等于 `runtime.token` 一律 401 `unauthorized`，在路由分发前拦截。 |

Token 是每次运行时随机生成的 48 位十六进制串（或测试传入值），通过首页 meta 标签交给同源 JS。没有 CORS 放行头；`OPTIONS` 不特殊处理。`runtime.token_meta_placeholder = '__POTATO_TOKEN__'` 是替换占位符。前端不能通过跨站脚本读取 token 的前提是 CSP + 输出转义 + 静态白名单成立。

#### 5.2.2 API 路由表

> 下表所有 `/api` 路由（除 `/api/health`）都要求 `X-Potato-Token`。返回中的 `thread` 都是 `toPublicThread()`，**不含 `knownFiles`**。错误返回格式统一为 `{ "error": { "code": "...", "message": "..." } }`。

| 方法与路径 | 请求 | 成功响应 | 说明 |
|---|---|---|---|
| `GET /api/bootstrap` | 无 | `200 {app, settings, modes, skills, threads, lm, limits}` | `skills` 是摘要（无 `content`，有 `size`）；`lm` 是模型发现结果（见 §5.4）；设置、模式、线程摘要。 |
| `GET /api/models` | 可选 `?baseUrl=<url>` | `200 {ok, baseUrl, models, error, selectedAvailable, selectedLoaded, checkedAt}` | 临时探测其他地址，不写设置；内部超时 3.5 秒；地址无效也以 `ok:false` 对象返回，不抛 4xx。 |
| `PATCH /api/settings` | JSON，可含 `baseUrl`、`model`、`workspace`、`temperature`、`maxOutputTokens`、`maxSteps` | `200 {settings, workspaceChanged}` | 只接受这 6 个键；有其他活动任务时 409 `thread_busy`；校验见 §5.2.3。 |
| `GET /api/skills` | 无 | `200 {skills: [完整Skill...]}` | 每项含 `id/name/description/content/createdAt/updatedAt`；按名称 `zh-CN` locale 排序。 |
| `POST /api/skills` | `{name, description, content}` 或 `{markdown, filename?}` | `201 {skill}` | `markdown` 形式走后端 `skillFromMarkdown()` 解析 frontmatter；`filename` 仅作为缺省名称。 |
| `PUT /api/skills/:id` | 可含 `name`、`description`、`content`（未提供的沿用旧值） | `200 {skill}` | ID 必须匹配 `/^[a-z0-9][a-z0-9-]{0,49}$/`；不存在 404；重名 409。 |
| `DELETE /api/skills/:id` | 无 | `200 {ok:true}` | 删除整个 `data/skills/<id>/`；不存在 404。**不检查活动任务锁**。 |
| `GET /api/threads` | 无 | `200 {threads: [摘要...]}` | 摘要按 `updatedAt` 降序；含 `id/title/mode/status/createdAt/updatedAt/preview/pendingStepId`。 |
| `POST /api/threads` | 可选 `{mode, title}` | `201 {thread}` | `mode` 缺省 `review`，非法 400；`title` 缺省“新对话”，提供时必须 1–80 字符（trim 后非空）。 |
| `GET /api/threads/:id` | 无 | `200 {thread}` | 完整公共线程（事件与状态）；未知 404 `thread_not_found`。 |
| `PATCH /api/threads/:id` | `{title?, mode?}`，至少一个 | `200 {thread}` | 忙碌 409 `thread_busy`；标题 1–80 字符；`mode` 只能是三档之一；空 patch 400 `empty_patch`。 |
| `DELETE /api/threads/:id` | 无 | `200 {ok:true}` | 忙碌 409；只删除记录，不还原工作区文件。 |
| `POST /api/threads/:id/messages` | `{content: string}` | **`202 {thread}`** | 同步校验并写入用户事件，后台启动 `_runTurn()`；内容 trim 后非空、≤8,000 字符；忙碌 409；不存在线程 404。 |
| `POST /api/threads/:id/approve` | `{stepId: string}` | `200 {thread}` | 必须匹配当前 `pendingStepId`；过期/非等待中 409 `no_pending_approval`；标记步骤 running 并唤醒后台执行。 |
| `POST /api/threads/:id/reject` | `{stepId: string, reason?: string}` | `200 {thread}` | 标记步骤 denied；`reason` 截断 300 字符保存为 `decisionReason`；拒绝后本轮继续（模型会看到未执行结果）。 |
| `POST /api/threads/:id/cancel` | 任意/空对象 | `200 {thread}` | 设置取消并 abort；无 active run 时只是返回线程；实际清理异步完成。 |

未列出的方法/路径通常落到 404（静态路径的方法错误会先得到 405 `method_not_allowed`）。API handler 的 `try/catch` 将 `HttpError`、`AgentError`、`SkillError`、`LMStudioError` 映射为 `{error:{code,message}}`；未识别异常输出 500 并 `console.error`。常见状态码/错误码：

- `400`：`bad_json`、`invalid_title`、`empty_patch`、`invalid_content`、`missing_step_id`、`invalid_settings`（设置校验）、`empty_message`、`message_too_long`、`no_workspace`、Skill 校验错误（多无专用 code，默认 `request_failed`）。
- `401`：`unauthorized`；`404`：`not_found`、`thread_not_found`、Skill 404；`405`：`method_not_allowed`；`409`：`thread_busy`、`no_pending_approval`、`cancelled`、Skill 重名（409）；`413`：`payload_too_large`；`500`：`internal_error`；`502`：`LMStudioError` 直接冒泡时的错误码（当前多数模型发现错误会在 `lmStatus` 内转为 `ok:false`）。
- 后台运行失败（模型流中断、上下文过长、未捕获异常等）**不会**让已经返回 202 的消息请求变成 HTTP 错误；它们体现为线程 `status:"error"`、`lastError` 和事件里的 `notice[level="error"]`。

#### 5.2.3 `PATCH /api/settings` 校验矩阵

| 字段 | 校验 / 规范化 |
|---|---|
| `baseUrl` | `normalizeBaseUrl()`：合法 http/https、无用户名密码、无 query/hash；去掉尾部 `/`，保留路径前缀；错误转 `SettingsError`（400）。 |
| `model` | 非空字符串，trim 后 ≤200 字符。 |
| `workspace` | 必须为已存在目录的绝对路径；解析 realpath；不得等于应用数据目录，也不得是**包含应用数据目录**的目录（包括其任意上级；由 `isWithin(real, dataReal)` 检查）；不得落在受保护的系统/用户目录（见 §5.8）。返回 realpath。切换时与旧工作区做小写比较，变化才清空所有线程 `knownFiles` 并给所有线程追加一条 notice。 |
| `temperature` | 数值化后必须有限且在 0–1；四舍五入到两位小数。 |
| `maxOutputTokens` | 整数，64–8192。只改单路预算目标（请求为 2×）。 |
| `maxSteps` | 整数，1–256。 |

只要 `agent.hasActiveRuns()` 为真（包括等待审批），整个设置 PATCH 被拒绝；工具/Skills 的编辑不受此限。保存成功会 `store.save()`。工作区切换的 notice 文案：“工作区已切换到 …；已有对话中的‘已读取’记录已清空，修改文件前需要重新 Read。”没有文件被移动或删除。

#### 5.2.4 一个不带猜测的最小 API 交互

```jsonc
// POST /api/threads/:id/messages 请求
{ "content": "读取 notes.txt，告诉我里面写了什么。不要修改文件。" }

// 202 响应（节选）
{
  "thread": {
    "id": "thr_…",
    "status": "running",
    "mode": "review",
    "pendingStepId": null,
    "events": [
      { "id": "evt_…", "type": "user", "turnId": "turn_…", "content": "读取 notes.txt…", "createdAt": "2026-…" }
    ]
  }
}
```

读取进度用 `GET /api/threads/:id`；`thread.events` 里会出现 `model`（含 `streaming`、`content`、`reasoning`、`usage`、`budget`）和 `tool`（含 `status`、`preview`、`result`）事件。HTTP 响应没有“增量补丁”接口，始终返回整条线程。上面的 202 示例只列了用户事件用于强调 `content` 形状；**真实 202 响应通常已经含有一条空的 streaming `model` 事件**，因为 `_runTurn()` 在返回响应前已同步执行到首个 await。

### 5.3 Agent 执行循环（`src/agent.mjs`）

#### 5.3.1 状态与入口

`sendMessage()` 见 §4.3。`AgentService` 自己维护：`active`（运行中的 run）、`_recoverStaleRuns()`、摘要、`_chat()`、`_generateFinal()`、`_finishWithFinal()`、`_runTurn()`、`_autoReadForModify()`、`decideApproval()`、`cancel()`、`shutdown()`、`waitForIdle()`（测试辅助，轮询 `isBusy`）。

每次用户消息产生一个 `turnId`；本轮所有工具/模型/notice 事件都带这个 `turnId`（工作区切换等全局 notice 的 `turnId` 为 `null`）。`stepsUsed`、`pendingCalls`、重试计数都局限在 `_runTurn()` 的本次调用中；新的用户消息是新的 turn，步数重新计数，但之前轮的对话历史会被 `buildAgentMessages()` 有限地带上（§5.6）。

#### 5.3.2 主循环伪代码

```text
_runTurn(thread, run):
  wantsMutation = taskWantsMutation(userText)      # 仅影响提示语，不是权限
  stepsUsed = 0; pendingCalls = []
  formatRetries = 0; prematureClaimRetries = 0
  compactUsed = false; autoReadTried = new Set()

  while true:
    if run.cancelled: return
    if stepsUsed >= maxSteps:
      skipped = pendingCalls.splice(0)
      addNotice("已达到单轮最多 N 个工具步骤…")
      finishWithFinal(note=skipped 时列出未执行调用)
      return

    if pendingCalls 为空:
      messages = buildAgentMessages(..., loadedSkills=本轮成功 LoadSkill, compact=compactUsed)
      result = _chat(agent)          # context_length 且未用 compact 时，重建紧凑消息重试一次
      parsed = parseModelOutput(result.text)
      归一化 parsed.calls；若任一 normalizeCall 抛 ProtocolCallError → 本轮批次作废，格式重试
      若无调用: 处理 malformed / 空文本 / suspicious final / 无步骤伪称 / 正常直接回答
      若有调用: pendingCalls = normalized

    call = pendingCalls.shift()
    若 LoadSkill 缺 name → 尝试 inferSkillNameFromTask
    prepared = tools.prepare(call)   # 失败先进入自动补读/错误步骤分支
    若“未读/已过期”导致 Edit/Write/Delete 失败 → 自动补读后重试同一调用
    若 Edit 因多处匹配且任务明确要求全替换 → 自动补 replace_all 后重试 prepare
    若仍未 prepared → 写入 failed/blocked 工具步骤，stepsUsed++，给模型提示，continue
    写入 awaiting_approval/running 工具步骤；若需审批则等待
    批准则 execute；拒绝则 denied；结果写回步骤；stepsUsed++
    更新 reminder / lastToolHint，继续循环
```

#### 5.3.3 最终回答与 finalizer

正常路径不需要 finalizer：模型输出不含工具调用、也不是可疑文本时，`_completeRun()` 直接把 `parsed.text` 写成 `assistant` 事件并结束。

以下情况改走 `_finishWithFinal()` / `_generateFinal()`：

| 触发条件 | 发生位置 | 是否给 finalizer 加 error note | 说明 |
|---|---|---|---|
| 达到 `maxSteps` | 循环顶部 | 否（只有 `warn` notice） | 若同一回复还有未执行的 `pendingCalls`，将其丢弃并写 notice；finalizer 收到 `note` 列出这些调用不能声称完成。 |
| 工具调用格式连续失败（`parsed.malformed`，或解析不出调用） | 无调用分支 | 是 | 最多重试 3 次（`formatRetries <= 3`），之后 finalizer + 错误 note。 |
| 模型只返回空白文本 | 无调用分支 | 是 | 同样最多 3 次，提示“给出中文最终答复或工具调用”。 |
| 一次回复中有调用名未知/参数 JSON 不合法 | 归一化阶段 | 是 | 整个批次都不执行；最多 3 次格式重试，之后 finalizer。 |
| 文本“像是伪造工具结果/工具标记” | 无调用分支 | 否 | `isSuspiciousFinal(candidate)` 为真，立即 finalizer；若此前有真实成功步骤，finalizer 总结真实记录；否则确定性兜底。 |
| 本轮尚无任何工具步骤，但文本声称已执行 | 无调用分支 | 否（但有 `warn` notice） | `looksLikeClaimedAction(candidate)`；最多重试 2 次（`prematureClaimRetries <= 2`），之后追加 notice 并 finalizer。 |
| 正常最终文本 | 无调用分支 | — | 直接 `_completeRun()`，不调用 finalizer。 |

`_generateFinal()` 的策略：

1. 先看本轮 `steps`：**没有任何成功步骤**时，不调用模型，直接用 `finalFallbackFromSteps()` 生成确定性回答（例如“已取消：你拒绝了这一步，Write 没有执行。”或根据最后错误生成未完成说明）。
2. 至少有一个成功步骤时，最多两次尝试构造 `buildFinalizerMessages({task, steps, compact: attempt>0, note})` 并调用 `_chat(..., temperature: 0.05, purpose: 'final')`。该调用与普通模型调用一样计入 `thread.usage` 并生成 `model` 事件，但**不计入 `maxSteps` 的工具步数**。
3. 只有 `parseModelOutput` 没有调用、没有 malformed、文本非空且 `!isSuspiciousFinal` 才接受；去掉开头的“最终答复：/答复：”前缀。第一次结果不可用时第二次用紧凑记录重试；`context_length` 错误会触发下一次紧凑尝试，其他 `LMStudioError` 直接跳出。
4. 仍无可用结果则用 `finalFallbackFromSteps()`。它根据最后一个成功步骤输出 Read 内容、ListFiles 列表、PowerShell stdout/stderr、LoadSkill 内容或摘要；失败步骤只以数量提示，不假设成功。

`_finishWithFinal()` 在取消时直接返回；成功取得 finalText 后，如有 error note 先加一条 `warn` notice，再 `_completeRun()` 写 `assistant`。`finalizer` 的 `model` 事件 `purpose` 是 `final`，卡片标题“整理最终答复”；普通 Agent 调用 `purpose` 是 `agent`（“任务推理”）。

**边界：** finalizer 是独立的两条消息（系统提示 + 用户提示），由真实工具记录摘要组成；它**不会**注入 `loadedSkills` 全文，也不会带上完整的当前轮上下文。`stepRecordForPrompt()` 每个步骤最多 1,600 字符（compact 900），工具记录前的 `LoadSkill` 结果也受该长度限制。因此当因 `maxSteps`/格式问题进入 finalizer 时，Skill 的精细格式要求可能丢失；这是当前设计的已知取舍（§8.5、§11）。

#### 5.3.4 自动补读（Auto Read）

当模型跳过 `Read` 直接调用 `Edit` / `Write` / `Delete` 已有文件，或文件在上次 Read 后已变化：

1. `tools.prepare()` 抛出 `ToolInputError`，消息匹配“请先调用 Read”或“请重新调用 Read”。
2. Agent 若此前没尝试过同一 `工具名:路径`（键为 `${name}:${file_path.toLowerCase()}`），先调用 `_autoReadForModify()`：按当前权限模式对同一路径执行一次普通 `Read`（`offset:1, limit:120`）。**即使该模式是 trusted，也走同样的 Read 准备/路径校验。**
3. 自动 Read 被记录为一条普通 `tool` 事件，`name:"Read"`、`auto:true`、`requiresApproval:false`、`startedAt/finishedAt` 齐全；成功后追加 `info` notice“已自动读取 …，供修改前检查。”，并且**不增加 `stepsUsed`**。
4. 如果自动 Read 成功，Agent 立即用原参数**重新 `prepare()` 原来的修改调用**，继续审批/执行；这样不需要模型再复述一次调用。自动 Read 的 `rememberFile()` 已使文件的哈希成为“已读”，所以先读后改校验能通过。
5. 如果自动 Read 已执行但失败（例如文件在期间变成二进制/非 UTF-8），原修改调用不会执行；Agent 把 auto Read 的失败结果与续写提示交给模型，继续循环（auto Read 不计 `stepsUsed`，原修改调用此时也不会立即生成单独步骤）。
6. 如果自动 Read 在准备阶段就无法开始（路径不存在、目录、越界被拒等），`_autoReadForModify()` 返回 `null`，不会产生 auto Read 步骤；随后原修改调用仍按它自己的 `prepare()` 错误处理，生成失败/拦截步骤并计步。
7. 同一 `工具:路径` 在一次“自动补读尝试集合”中只做一次；当有模型发起的步骤实际执行后，`autoReadTried.clear()` 清空该集合。自动补读只针对“先读后改”类错误；参数缺失、路径越界、内容超限等不会触发自动补读。

#### 5.3.5 `replace_all` 自动纠正

只在以下条件同时成立时发生（`taskRequestsReplaceAll()`）：

- `prepare()` 的 Edit 错误确实包含“出现了 N 次”和 `replace_all` 提示（说明文件里有多个匹配，且模型没有设 `replace_all:true`）；
- 用户任务文本包含“都/全部/所有/统统/通通/每一个/每一处/全改”等全量词，且没有“只/仅/其中一/其中一个/其中一处/不要全部/不必全部”等排除词；
- 任务文本**字面包含**去掉首尾空白后的 `old_string`，以及（若 `new_string` 非空）`new_string`。

满足时 Agent 把调用改为 `replace_all:true`，重新 `prepare()`，追加 `info` notice：“任务要求替换全部匹配项，已将 Edit 的 replace_all 自动设为 true。” 文件确实存在多处匹配这一事实来自触发错误的准备阶段。任何一项不满足，就保持报错让模型重新生成更精确的 `old_string`。这是一个保守的中文任务启发式，不适用于英文任务或未提及替换文字的间接描述。

#### 5.3.6 格式/解析重试与伪造执行拦截

- `formatRetries` 在成功归一化一批工具调用后归零；准备失败/`blocked` 步骤以及已进入执行阶段的步骤（成功或失败）后也会显式归零；`denied` 分支没有显式重置（通常该批归一化时已经是 0）。它最多连续容忍 3 次格式类问题；第 4 次失败后进入 finalizer。格式类问题包括：`parsed.malformed`、无文本、未知工具名、参数不是对象/JSON 解析失败（`normalizeCall` 的 `ProtocolCallError`）。工具已经成功识别但参数不合法（如 Edit 缺 `old_string`）**不是**格式问题：它变成一个 `error` 工具步骤并计入 `maxSteps`，让模型读到具体错误。
- `prematureClaimRetries` 专门用于“本轮一个工具步骤都没有，但模型正文声称已经执行/读取/完成”的情况，最多 2 次重试；随后追加 `warn` notice：“模型没有调用工具，却声称已经执行了操作；系统没有采信或执行任何内容。” 再走 finalizer。重试提示明确说明“用普通文字写 LoadSkill=… 或 Read(…) 不算调用工具”，要求发出真正的 `<tool_call>`。
- `isSuspiciousFinal()` 的识别范围更广（在没有调用时触发，且不依赖是否已有步骤）：包含 `<tool_call>`/`<tool_use>`/`<tool_result>` 标签、以“工具结果/tool result/observation/function result：”开头、明显是 `{"ok":true...}` 之类工具 JSON、以“真实工具记录/用户任务/工具记录”开头的记录式输出。命中后**不采信为最终回答**，交给 finalizer。
- `looksLikeClaimedAction()` 的具体模式包括：以“已执行/已运行/已读取/已写入/已创建/已修改/已编辑/已删除/已替换/已保存/已完成”等中文声称开头；`PowerShell 已执行/运行`；`PS C:\…` 提示符；`执行结果/工具结果/命令输出：`；一行以 `Read|Write|Edit|Delete|PowerShell|ListFiles|LoadSkill` 紧跟 `=`、`(`、`:` 的形式。它只在本轮还没执行任何工具步骤时检查。已有真实工具步骤时，普通文本回答不会再被这条规则拦截；但 `isSuspiciousFinal` 仍可能命中并触发 finalizer。
- 这些是**模型输出可用性拦截**，不是安全策略；它们不能阻止模型在其他文本里撒谎，也不能阻止 PowerShell 风险，安全检查仍在服务端工具层。

#### 5.3.7 续写提示与启发式

`_nextStepGuidance(step, wantsMutation)` 在每次工具结果后给出下一轮消息的补充（`reminder` 作为额外的 `user` 消息；`lastToolHint` 追加在最后一条选中 `tool` 消息的末尾，由 `buildAgentMessages()` 处理）：

| 步骤结果 | 提示策略 |
|---|---|
| Read 成功，只读任务 | 无额外 user reminder；tool 结果末尾提示“信息足够时直接中文回答，需要核实可继续调用工具”。 |
| Read 成功，修改任务 | tool 结果末尾提示“文件还没修改，请继续 Edit/Write；可再次 Read”。 |
| PowerShell / ListFiles 成功，只读任务 | 用简短英文 user reminder（“The … tool succeeded… Answer concisely in Chinese, or call tools again…”）；不再把长提示附在 tool 消息里。 |
| PowerShell / ListFiles 成功，修改任务 | 走通用中文提示（“工具已成功执行。如果任务还没有完成…”）；`lastToolHint` 为空。 |
| Write/Edit/Delete 成功 | user reminder：“修改已成功保存。如果所有要求都已完成，请直接告诉用户修改结果；如果确实还有未完成的步骤，可以继续调用工具（包括检查、再次修改或补充文件）。” |
| LoadSkill 成功 | user reminder：“Skill 已成功加载，完整说明已经放在系统提示和上面的工具结果里。请按它的说明继续完成用户任务；需要时可以继续调用其他工具，完成后直接回答。” |
| denied / blocked / error | 分别提示尊重决定、不重复被拒绝操作；说明被安全拦截；根据错误重试/换方法。Edit 错误额外提示重新 Read、缩短 `old_string`、全量替换用 `replace_all=true`。 |

`taskWantsMutation(text)` 只用于挑选提示语（及是否用“只读”提示）：它先匹配“不要/别/无需/不用/不必/禁止/勿/只读/仅读/只查看/只看看 + 修改/改动/编辑/改/写/…”，命中则 false；否则匹配修改/创建/新增/添加/删除/保存/更新/修复/整理成/编写/写… 等中文动词则 true。它**不是**权限开关：用户说“只读”时如果模型仍调用 Write、且权限模式允许，工具仍可能执行；系统提示要求模型不要修改，但服务端没有基于该启发式的额外强制。英文任务的启发式通常返回 false，可能得到偏向只读的续写提示。

#### 5.3.8 清理、失败与恢复

- `sendMessage()` 的 `_runTurn(...).catch(...).finally(...)`：错误时若非取消则 `_failRun()`，再在 `finally` 调 `_cleanupRun()`；取消时由 `_finishCancelled()` 收尾。
- `_cleanupRun()`（每个 run 结束都执行）：若取消再补一次取消收尾；把本轮仍为 `awaiting_approval`/`running` 的工具标为 `cancelled`；调用 `_finishStreamingModels()` 强制关闭可能残留的流式 model 事件（取消→`cancelled`，错误→`error`，否则 `运行时中断`）；删除 `active` 对应项；清空 `activeRunId`、`pendingStepId`；把所有尚未 resolve 的审批 resolver 以 `false` 解析；最后按 `run.error` 决定线程 `error` 或 `idle`，保存。
- `_finishStreamingModels()` 会为仍 `streaming` 的事件计算 `durationMs` 并补 `finishReason`，所以 UI 不会因异常路径永久停留在“输出中”。
- 线程失败后仍可再次发送消息（`error` 不是忙碌状态）；新一轮会复用历史中的完成轮对，不自动重试上一轮失败的工具/模型调用。`waitForIdle()` 是测试/脚本用的轮询辅助（默认 300 秒超时）。
- 服务重启恢复的细节见 §4.5；该方法在 `AgentService` 构造时执行，不依赖 HTTP。

### 5.4 LM Studio 客户端（`src/lmstudio.mjs`）

#### 5.4.1 Base URL 与模型发现

`normalizeBaseUrl(raw)`：`new URL` 解析；只允许 http/https；拒绝用户名/密码、search、hash；去除尾部斜杠，保留非空 pathname 作为前缀；返回 `${origin}${pathname}`。默认值 `http://127.0.0.1:1234`。

`listModels(baseUrl, { timeoutMs = 5000 })`：

- `GET ${base}/api/v1/models`，超时用 `AbortSignal.timeout(timeoutMs)`；可带 `Authorization: Bearer`（`LMSTUDIO_API_KEY` 优先于 `LM_API_TOKEN`）。
- 超时/网络错误转为 `LMStudioError`（`code: unreachable`）；非 2xx 转为带状态码的 `models_failed`；无效 JSON 也是 `models_failed`。
- 取 `data.models` 或 `data.data`；过滤 `type` 为空或 `'llm'`；每个模型映射为：

| 字段 | 来源 |
|---|---|
| `key` | `m.key ?? m.id ?? m.name`（为空则丢弃） |
| `displayName` | `display_name ?? name ?? key` |
| `publisher`、`architecture`、`params` | `publisher`、`architecture`、`params_string` |
| `loaded` | `loaded_instances.length > 0` |
| `loadedInstanceId` | 第一个加载实例的 `id` |
| `contextLength` | `loaded_instances[0].config.context_length ?? max_context_length` |
| `maxContext` | `max_context_length ?? loaded_instances[0].config.context_length` |

`runtime.lmStatus(timeoutMs = 3500, baseUrlOverride)` 再包装为 `{ok, baseUrl, models, error, selectedAvailable, selectedLoaded, checkedAt}`。`selected*` 用 `settings.model` 与 `models[].key` **精确匹配**（不做显示名/大小写归一化）；因此列表里出现显示名相同但 key 不同的模型时，必须在设置里选对 key。UI 的模型下拉以 `key` 为值、按已加载优先和显示名排序。

**不会**从模型发现中选出模型或自动切换设置；未加载的模型仍可显示/选择，但发送时由 LM Studio 返回错误。模型上下文只显示，不参与聊天请求构造，也没有在应用侧按上下文自动限制历史；超长由 LM Studio 报错后触发紧凑重试。

#### 5.4.2 聊天请求

```js
// src/lmstudio.mjs  chatCompletion()
POST ${base}/v1/chat/completions
Headers: content-type: application/json
         accept: text/event-stream, application/json
         authorization: Bearer <仅当环境变量存在>
Body: {
  model,
  messages,
  temperature,
  max_tokens: maxTokens,          // Agent 传入 2 × maxOutputTokens
  stream: true,
  stream_options: { include_usage: true },
}
```

函数默认 `temperature=0.1`、`maxTokens=650`；Agent 显式传当前设置温度（finalizer 固定 0.05）与 `2 × maxOutputTokens`。**不发送** `tools`、`tool_choice`、`response_format`、`stop`、`context_length`。工具调用是 `messages` 文本中的 `<tool_call>`；`delta.tool_calls` 等 OpenAI 原生函数调用字段不会被读取。`messages` 中 `assistant` 的工具调用是规范化后的 `<tool_call>{"name":...,"arguments":...}</tool_call>`，`tool` 消息带 `name` 字段与真实结果字符串。

#### 5.4.3 SSE 读取与增量快照

`runCompletionAttempt()` 根据响应 `content-type` 分流：

- `text/event-stream` → `readSseCompletion()`；
- 其他 2xx → 读完整文本按 JSON 解析，再 `completionResultFromData()`（JSON 兜底，不会产生 `onProgress` 增量）；
- 非 2xx → 读 body/文本，`errorMessageFromBody()` 提取 `error.message`/`error`/`message` 等，抛 `LMStudioError`（见下）。

`readSseCompletion()`：

- 用 `response.body.getReader()` + `TextDecoder` 流式解码；按行处理，兼容 `\r\n` 与末尾无换行；忽略注释/非 `data:` 行；`data:` 后可选一个空格；一个事件内多行 `data:` 用 `\n` 拼成 payload；空行/流末尾 flush 事件。
- payload 为 `[DONE]` 时标记完成；否则 `JSON.parse`；若 chunk 带 `error`，抛 `chat_failed`；对每个 `choices[]` 取 `finish_reason`（最后一个非空值），取 `delta`（或回退 `message`），累加内容；`chunk.usage` 若为对象则覆盖 `rawUsage`（通常最后一个 `choices: []` 的 usage chunk）。
- 结束判定：正常需看到 `finish_reason` 或 `[DONE]`；如果流结束而未出现结束标记：已有内容/usage 时抛 `LMStudioError`（`code: stream_interrupted`，消息“没有收到结束标记”）；没有任何内容时抛普通 `Error`，由上层按“无输出断流”处理。`[DONE]` 后若没有 finishReason 但有输出/usage，也接受（`finishReason` 为 `null`）。有显式 finishReason 但没收到 `[DONE]` 也接受。没有 `finish_reason`、没有输出、也没有 usage 的 `[DONE]` 会报“没有产生任何内容”。
- 每次累加器状态变化就调用 `onProgress(snapshot)`；快照为 `{text, reasoning, rawContent}`。`onProgress` 中若看到 text/reasoning/rawContent 就标记“已经输出过”，供重试逻辑判断。
- 返回 `{text, reasoning, finishReason, usage, raw}`。SSE 的 `raw` 是重建的最小 `chat.completion` 对象（内容为合并后的 rawContent，usage 为原始 rawUsage），JSON 分支的 `raw` 是原始响应；`raw` 不写入线程事件。

#### 5.4.4 思维链与正文分离（`createCompletionAccumulator` / `splitReasoningFromContent`）

累加器同时维护：

- `rawContent`：`content` 字段（字符串或内容数组里的非 reasoning 部分）累积的原始文本。工具调用标记保留在这里，供 Agent 用 `parseModelOutput()` 解析。
- `contentReasoning`：`content` 为数组时，`thought === true` 或 `type` 含 reason/think/thought/analysis 的 part 文本。
- `fieldBuffers`：按 `REASONING_FIELDS` 分别累积专用推理字段：`reasoning_content`、`reasoning`、`thinking`、`analysis`、`reasoning_details`、`reasoning_summary`。`textFromValue()` 会把字符串、数组、对象中的 `text/content/reasoning_content/reasoning/thinking/thought/summary/value` 展平（深度最多 4）。同一字段多块直接拼接；不同字段/内容内联可能会合并去重。

`snapshot()` 的步骤：

1. 收集非空专用字段值；把 `contentReasoning` 也加入 known reasoning；
2. 对 `rawContent` 运行 `splitReasoningFromContent(rawContent, { knownReasoning })`；
3. 最终 `reasoning = uniqueTextParts([...knownReasoning, inline.reasoning]).join('\n\n')`；`text = inline.content`；`rawContent` 返回原始累积值。
4. `uniqueTextParts` 按“空白折叠后的文本”去重，避免同一推理同时出现在 `reasoning_content` 和内联 `<think>` 时重复显示。

`splitReasoningFromContent()` 的规则（最值得维护者注意）：

- 只把**开头**的 `<thinking>` / `<think>` / `<reasoning>` 块视作思维链；正文中间或 Write 参数文本里的 `<think>` 不剥离。支持多个连续开头块，最多循环 64 次。
- 也支持 Qwen3 风格：模型内容直接从思维链开始、只有 `</think>` 结束标签。此时在找到第一个受保护的 `</think>` 且前面文本与已知 reasoning 匹配（或没有已知 reasoning）时，把前面部分作为 reasoning。
- 当 LM Studio 已经给了专用 reasoning 字段时，只有当内联块与已知 reasoning 去重/匹配（含“至少 24 字符且长度比 ≥0.9 的前缀匹配”）才剥离；否则把它当作字面内容（避免把“解释 `<think>` 标签”的回答误剥）。
- 查找结束标签时保护**完整配对**的 fenced code 块和 `<tool_call>`/`<tool_use>` 块，防止代码示例或 Write 参数里的 `</think>` 提前结束推理；未配对的标签提及不算保护区，以免屏蔽真正的结束标签。
- 结束标签匹配不区分大小写，允许空白；如果开头是 `<thinking>` 就优先后续找 `</thinking>`。
- 思维链只用于展示与统计，**不回传给模型**：`buildAgentMessages()` 不包含历史 `model` 事件中的 `reasoning` 或原始 `content`，只重建真实工具步骤（见 §5.6）。

#### 5.4.5 usage 归一化

`normalizeUsage(rawUsage, { hasReasoning })`：

| 字段 | 计算 |
|---|---|
| `promptTokens` | `usage.prompt_tokens` 数值，否则 0 |
| `completionTokens` | `usage.completion_tokens` 数值，否则 0 |
| `totalTokens` | `usage.total_tokens` 数值，否则 `promptTokens + completionTokens` |
| `reasoningTokens` | 依次尝试 `completion_tokens_details.reasoning_tokens` → `usage.reasoning_tokens` → `usage.reasoning_output_tokens` → `usage.output_tokens_details.reasoning_tokens`；必须可转成有限数值，否则 `null` |
| `outputTokens` | 若 `reasoningTokens !== null`：`max(0, completionTokens - reasoningTokens)`；否则若**没有**任何 reasoning 且 `completionTokens > 0`：`completionTokens`；否则 `null` |

关键影响：

- 当模型产生了思维链、但 LM Studio 的 usage 没给 reasoning 明细时，`reasoningTokens` 与 `outputTokens` 都是 `null`，应用**不会用字符数假装 token 数**；UI 在这时只要有 `completionTokens` 就显示“总输出 tokens（未分项）”。`budgetExceeded` 也无法据此判断（它只比较真实数字）。
- 反之，若 usage 明细显示 `reasoning_tokens` 为 0，则 `outputTokens = completionTokens`，属于有效的分项统计。
- `totalTokens` 可能在 usage 缺失时退化为 prompt+completion（因此都为 0 时是 0，而不是 `null`）。
- 线程级 `usage` 只累加 `calls`、`promptTokens`、`completionTokens`，不累加 reasoning/output 分项；分项保存在各自的 `model` 事件 `usage` 中。目前 UI 没有展示线程级累计 token。

#### 5.4.6 重试、断流与错误分类

`chatCompletion()` 最多尝试 2 次（`attempt < 2`）：

- 只在 `runCompletionAttempt()` 抛出**非 `LMStudioError`**、非用户取消的错误，且本次尝试**尚未通过 `onProgress` 输出任何内容**时，重试一次（典型是请求建立/连接阶段网络错误，或未输出就断流）。
- 一旦已经输出过内容，不自动重试，抛出 `LMStudioError`（`code: stream_interrupted`，保留已收到的部分）。已经输出后发生的底层读取错误会被包成 `StreamReadError` 再在 `chatCompletion()` 转成带 `stream_interrupted` 的错误；`readSseCompletion()` 自己检测的“缺结束标记”也抛 `stream_interrupted`。
- `AbortError`/`signal.aborted` 不重试，原样向上抛；Agent 识别为取消。
- 两次都失败且没有输出 → `request_interrupted`，消息“与 LM Studio 的推理请求中断（base）。服务可能仍在运行，请稍后重试。”。
- HTTP 非 2xx、模型错误 JSON、上下文错误、无效响应（`bad_response`）等 `LMStudioError` **不重试**。HTTP 分类（`chatErrorFromResponse`）：
  - 404 或错误文本匹配 `model.*not found|no.*model|model.*not loaded|no models` → `code: model_not_found`，提示模型不可用/需加载并选择；
  - 错误文本匹配 `context|maximum.*length|token.*limit|too long|exceed` → `code: context_length`，提示新建对话、缩短任务或减少单路 tokens；
  - 其他 → `chat_failed`。
  - 这是正则启发式：模型/服务返回非标准错误文本时可能归类不到 `context_length`，于是不会触发紧凑重试。流中途 chunk 内的 `error` 也直接归为 `chat_failed`。
- 请求推理**没有单独的超时/首 token 超时/空闲超时**：只有 `run.abort.signal`、网络断开和用户点击停止能让长时间等待结束。模型特别慢时会一直等（测试专门验证 8 秒延迟能被接受）；LM Studio 连接超时只适用于 `listModels()`（3.5–5 秒）。因此卡死的推理流需要用户点“停止”或重启。
- 同样验证：用户主动取消只发一次请求（不重试）；瞬时断线一次后重试成功；连续两次断线报 `request_interrupted`。

#### 5.4.7 与 Agent 的接口边界

- `_chat()` 是 Agent 唯一的模型调用封装：创建/维护 `model` 事件、处理 usage、预算判定、`budgetExceeded`、错误时保留部分内容，以及按 `settings` 取 baseUrl/model/temperature；finalizer 也走它。
- `purpose` 只会是 `agent` 或 `final`；`src/prompts.mjs` 的 `buildLoadedSkillMessages()` 与前端 `MODEL_PURPOSE_LABEL` 里的 `skill`/`mutation` 是遗留/预留，当前主循环没有使用。
- 上下文压缩重试在 `_runTurn()` 中只处理 `error.code === 'context_length'` 且本次 agent 调用尚未使用 compact 的情况；它构建 `compact: true` 的消息再调用一次 `_chat()`（第一次失败的无输出 model 事件通常会被移除），成功后将 `compactUsed` 复位。finalizer 的第二次尝试也使用 compact，但负责的代码在 `_generateFinal()`。

### 5.5 工具系统（`src/tools.mjs`、`paths.mjs`、`powershell.mjs`）

#### 5.5.1 工具名归一化与参数变体

`TOOL_NAMES = ['Read','Write','Edit','Delete','PowerShell','ListFiles','LoadSkill']`。`canonicalToolName()` 把输入名转小写并去掉所有非字母数字字符后查别名表，因此 `read-file`、`read_file`、`Read` 等价。别名表（大小写不敏感、标点不敏感）如下：

| 规范名 | 接受的其他名称 |
|---|---|
| `Read` | `read_file`、`readfile`、`read_text_file`、`open_file`、`view_file`、`view`、`cat`、`file_read` |
| `Write` | `write_file`、`writefile`、`create_file`、`createfile`、`save_file`、`file_write` |
| `Edit` | `edit_file`、`editfile`、`replace`、`replace_in_file`、`str_replace`、`str_replace_editor`、`modify_file`、`patch_file`、`file_edit` |
| `Delete` | `delete_file`、`deletefile`、`remove_file`、`removefile`、`remove`、`file_delete` |
| `PowerShell` | `run_powershell`、`powershell`、`shell`、`bash`、`run_shell`、`execute_command`、`exec_command`、`run_command`、`terminal`、`runpowershell` |
| `ListFiles` | `list_files`、`listfiles`、`list`、`ls`、`list_directory`、`list_dir`、`glob`、`inspect_directory` |
| `LoadSkill` | `load_skill`、`loadskill`、`use_skill`、`read_skill`、`get_skill`、`skill` |

注意 `bash`/`shell` 在 Windows 上最终仍映射为 `PowerShell`，不是真的执行 bash。`normalizeCall()` 还会接受常见的参数别名：路径用 `file_path|path|file|filename`（ListFiles 还接受 `directory|dir`）；`Read` 用 `offset|start_line|line|start` 与 `limit|line_count|count`，还支持 `end_line` 推导 limit；`Write` 的 `content|text|new_string`；`Edit` 的 `old_string|old|search|find|old_text`、`new_string|new|replacement|replace|new_text`、`replace_all|all`；`PowerShell` 的 `command|script|cmd` 与多种 `timeout_seconds` 写法；`LoadSkill` 的 `name|skill|skill_name|id`。数字字符串会转整数，布尔字符串 `true/1/yes/是` 为真；其余非法值留给各工具的校验给出错误说明。`arguments` 本身也可以是 JSON-ish 字符串，先用 `parseJsonish` 解析。未知工具、参数不是对象等属于 `ProtocolCallError`，在 Agent 中作为格式错误处理（§5.3.6），不会生成工具步骤。

#### 5.5.2 三档审批要求速查

`requiresApproval(name, mode)` 的判定：

| 操作 | `review` 人工审查 | `workspace` 工作区内修改 | `trusted` 完全信任 |
|---|---|---|---|
| `Read` / `ListFiles` / `LoadSkill` | 自动 | 自动 | 自动 |
| `Write` / `Edit` / `Delete`（工作区内） | **每次确认** | 自动 | 自动 |
| `Write` / `Edit` / `Delete`（工作区外） | **阻止** | **阻止** | 自动，但过 `mutationSafetyReason` 硬保护 |
| `PowerShell` | **每次确认** | **每次确认** | 通过安全检查后自动 |

详细说明：

- `mode` 是线程级属性；`review` 为默认。`requiresApproval` 只决定是否先等待用户；它不改变路径是否允许。
- `Read`/`ListFiles` 在 trusted 下可访问普通外部路径（数据目录仍不可见，符号链接叶子仍拒绝），review/workspace 只能访问工作区内；`LoadSkill` 不走路径，只按名称读 SkillsService，始终只返回已保存的 Skill。
- `PowerShell` 的权限提示不受“工作区内修改”的自动文件权限影响；它始终向用户显示“它并不受工作区沙箱限制”。
- 审批通过后仍可能在 `execute()` 中失败（哈希变化、文件消失、PowerShell 实际执行失败等）；审批不是“保证成功”的承诺。

所有工具都按 `prepare()` →（可能审批）→ `execute()` 两阶段运行。`prepare()` 负责参数校验、路径解析、读取当前文件、生成预览和 `requiresApproval`；`execute()` 负责再次校验与副作用。工具失败有三种常用表现：

| 错误类型 | 典型来源 | Agent 生成的事件 |
|---|---|---|
| `ToolInputError` | 参数不合法、未先 Read、文件不存在、文件太大/非 UTF-8、PowerShell 语法错误 | `status: "error"` 的工具步骤（仍计入 `maxSteps`），模型收到错误文本后可修正 |
| `ToolBlockedError` | 路径越界/符号链接逃逸/数据目录、硬保护目录、PowerShell 安全策略 | `status: "blocked"` 的工具步骤（计入 `maxSteps`） |
| 执行结果 `ok:false` | PowerShell 非零退出、超时、取消、审批后文件状态改变等 | 工具步骤 `status: "error"`（取消在清理阶段归为 cancelled）；`result.modelContent` 给模型具体原因 |

#### 5.5.3 文件工具的共同规则

1. **文本与大小**：`readText()` 拒绝大于 1,200,000 字节的文件、包含 NUL 字节的文件，以及不能严格按 UTF-8 解码的文件。`buffer.includes(0)` 的二进制判断是启发式的；UTF-8 文本中的 NUL 会被当作二进制拒绝。读取展示时把 CRLF/CR 归一为 LF，但哈希基于原始字节。
2. **路径**：所有文件工具都经过 `resolveAgentPath(workspace, rawPath, { allowOutside: mode === 'trusted', dataDir })`；详见 §5.8。
3. **先读后改**：`thread.knownFiles[fileKey(abs)]` 保存 `{hash, size, readAt}`；Windows 的 key 是全小写绝对路径。`Read`、自动 Read、成功 Write/Edit 会记住新内容；成功 Delete 会忘记。修改/删除已有文件时，`ensureFreshRead()` 要求记录存在且哈希等于当前真实文件哈希；外部改动导致“在上次 Read 之后发生了变化”，要求重新 Read。新文件 Write 不需要先 Read。
4. **确认期间再校验**：审批可能等待任意久；`execute()` 会重新读当前文件并比较 `baseHash` 与 `knownFiles`，所以预览之后被别的程序改动的内容不会被覆盖/删除。预览是基于真实旧内容和新内容在服务端计算的，不依赖模型自报的 diff。
5. **原子写入**：`Write`/`Edit` 用父目录下的临时文件 `.potato-<pid>-<random>.tmp` 写 UTF-8，再 `renameSync` 覆盖目标；失败会清理临时文件。`Write` 不做 BOM、不做换行转换；`Edit` 保留原文件的 CRLF/LF 风格。`Write`/`Edit` 会递归创建缺失的父目录（前提是路径解析允许）。
6. **diff 预览**：`buildDiff()` 是自写的逐行 LCS（`aMid.length * bMid.length > 160000` 时改用删除块+添加块避免大矩阵）。默认上下文 2 行、最多 500 行；Write/Edit 调 `maxLines: 400`；每行文字再被截到 500 字符；返回 `additions`、`deletions`、`truncated`、`oldLineCount`、`newLineCount`。它用于审批，不被模型消费。
7. **写入后的 knownFiles**：成功后记录新内容哈希，所以同一轮后续 Read/Edit 无需自动补读；但外部若又改了文件，仍会失配。
8. **危险目录**：数据目录保护对所有文件工具、所有模式生效；`Write/Edit/Delete` 在 trusted 还额外经过 `mutationSafetyReason`（§5.8）。

#### 5.5.4 各工具详解

##### Read

- 规范化参数：`file_path`、`offset`（默认 1，必须 ≥1 整数）、`limit`（默认 120，必须正整数，`prepare` 中上限截到 **240**，不是报错）。
- 只读普通文件；目录、未知路径报错并建议 ListFiles；文件大小/UTF-8/二进制校验见上。
- 行以 LF 归一后按 `\n` 切分；文件末尾换行会产生一个末尾空行并计入 `total_lines`（例如 2 行内容加末尾换行 → 3 行）。`offset` 超过总行数时被夹到最后一行的行号（空文件为第 1 行）。
- 每页字符预算 **5,000**：按行累加；只要已选至少一行，下一行会超预算就停止；因此单行本身超过 5,000 字符时仍会完整返回该行，5,000 是近似上限。返回 `offset`、`end_line`、`total_lines`、`content`、`has_more`，还有时附 `note` 提示下一页的 `offset`。
- `execute()` 再次读取当前文件内容；成功后 `rememberFile()` 记录**完整原始缓冲区**的 SHA-256，即使只展示了部分行。读取是模型建立修改资格的方式。
- 模型结果 JSON 例子：`{"ok":true,"path":"notes.txt","offset":1,"end_line":6,"total_lines":7,"content":"…","has_more":true,"note":"还有更多内容，下一次可用 Read 参数 offset=7 继续读取。"}`。
- 无审批、无预览。

##### Write

- 参数：`file_path`、`content`（必须是字符串）。`content.length > 200,000` 拒绝；**允许空字符串**（可写空文件）；父目录不存在时自动创建。
- 目标存在时：必须是普通文件；必须是可读 UTF-8 且 ≤1.2 MB；必须已有新鲜 Read（否则 `ToolInputError`，可触发自动补读）；然后计算旧/新 diff 预览，`preview.kind = "diff"`，`title` 为“写入并覆盖文件”或“创建新文件”。
- 目标不存在时：不要求 Read；新文件 diff 的旧内容为空；仍会检查路径、数据目录与 trusted 的 `mutationSafetyReason`。
- 审批：review 需要；workspace/trusted 不需要。执行时：
  - 原本存在但现在消失 → 拒绝（未写入）；
  - 原本不存在但现在出现 → 拒绝（“在等待确认期间被其他操作创建了”，避免覆盖）；
  - 现在存在但哈希不等于 `baseHash`，或 `knownFiles` 不匹配 → 拒绝，提示重新 Read；
  - 通过则原子写入，`rememberFile()` 新内容，返回 `{ok:true,path,message,bytes}`。
- Write 是**完整覆盖**语义，不是追加；覆盖已有文件必须先读。成功不自动结束本轮（§7）。

##### Edit

- 参数：`file_path`、非空 `old_string`（≤20,000 字符）、字符串 `new_string`、`replace_all`（布尔，默认 false）。`old_string === new_string` 报错；`new_string` 当前没有独立长度上限。
- 目标必须存在且为普通文件；已有最新 Read；读取时同样受 1.2 MB/UTF-8 限制。
- 把原文件展示文本与 `old_string`/`new_string` 都归一化为 LF 再按**字面量**计数：`rawText.split(oldString).length - 1`。不做正则、不忽略空白。
- `count === 0`：报错要求从 Read 结果逐字复制最短片段；`count > 1 && !replace_all`：报错说明出现次数，要求更长唯一片段或 `replace_all:true`；`replace_all:true` 用 `split/join` 替换所有匹配，否则只替换一次。
- CRLF：原文件若含 `\r\n`，最终整体以 `\r\n` 写回；否则 LF。混合换行会被统一（先全部归一到 LF，再按 `hadCrlf` 决定）。换行归一后匹配。
- 预览 diff 的“新内容”是归一化视图；`summary` 为“编辑 path · 替换 N 处”。执行时重新读取、核对哈希/knownFiles，原子写入，记住新哈希。
- `replace_all` 的自动启发式修正仅在 Agent 层特定条件下发生（§5.3.5）；直接调用 API 或工具不会自动修正。成功不自动结束本轮。

##### Delete

- 参数：`file_path`。目标必须存在且是普通文件；目录报错（不支持递归删除目录）。必须先有新鲜 Read；因为 `Delete` 还会调用 `readText()` 展示摘录，所以二进制/非 UTF-8/大于 1.2 MB 的文本文件不能通过 Delete 删除（即使已 Read 也无法 Read 成功）。
- 预览 `kind: "delete"`：标题“删除文件”、大小、`truncate(viewText, 1000)` 的 excerpt。
- 审批：review 每次；workspace/trusted 自动（trusted 仍过硬保护）。
- 执行时再次确认存在与哈希；若此刻文本不可再读取，则退化比较 `mtimeMs` 与 prepare 时记录的 `target.mtimeMs`。通过后 `fs.unlinkSync` 并忘记 `knownFiles` 记录。不能撤销，文件内容不会进回收站。成功不自动结束本轮。

##### PowerShell

- 参数：`command`（非空，trim 后 ≤8,000 字符）、`timeout_seconds`（整数 1–120，默认 30；`runPowerShell()` 也会 `Math.max(1, Math.min(120, ...))` 夹取）。
- 准备阶段先 `inspectPowerShell(command)`：语法解析失败 → `ToolInputError`（error 步骤）；策略拒绝 → `ToolBlockedError`（blocked 步骤）。通过后生成 `preview.kind = "command"`，包含完整命令、超时、警告文案。
- 审批：review/workspace 每次确认；trusted 自动。真正执行前 `runPowerShell()` 又会调用一次 `inspectPowerShell()`，因此经 Agent 执行的命令实际被检查两次（prepare 一次、execute 内的 `runPowerShell` 一次）。
- 运行：`cwd` 固定为当前工作区（但 PowerShell 可访问其他地方）；UTF-8 控制台输出；隐藏窗口；`-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass`；命令以 base64 经环境变量传给 UTF-16LE 编码的包装脚本，再 `[ScriptBlock]::Create()` 调用；原始 `$LASTEXITCODE` 非零时以该码退出；异常写 stderr 并 exit 1。
- 输出上限：运行器分别累积 stdout/stderr 最多 **64 KiB**，超出标记 `stdout_truncated`/`stderr_truncated` 并丢弃后续；工具返回给模型前再把 stdout 截到 4,500 字符、stderr 截到 2,500 字符并保留截断标记。`modelContent` 还包含 `ok`、`exit_code`、`timed_out`、`cancelled`、`duration_ms`、可选 `blocked`、`error`。
- 结果判定：`ok = exit_code === 0 && !timed_out && !cancelled && !blocked && 没有启动错误`。超时/取消/非零退出都会使工具步骤变为 error（取消最终可能被清理归为 cancelled），并返回说明。
- 超时：`runPowerShell()` 计时到点后 `taskkill.exe /PID <pid> /T /F` 杀进程树，再 `child.kill()`；abort 信号同样走该路径；桌面 Job 关闭时还有 Job Object 兜底。stderr/stdout 不合并，输出顺序不保证交错。
- 环境：`sanitizeEnv()` 剔除名称以 `DSH_` 或 `POTATO_` 开头的变量，以及名称包含 `KEY`、`TOKEN`、`SECRET`、`PASS`/`PASSWORD`/`PASSWD`、`CREDENTIAL`、`COOKIE`、`AUTH`、`SESSION` 的变量（大小写不敏感、子串匹配，可能宁可误删如 `MONKEY` 之类的变量）。`POTATO_PS_RUN_B64` 是 sanitize 之后单独加入、运行器解码后立刻移除的内部变量；检查器同样只用 `POTATO_CHECK_B64`。
- **重要**：以上是静态检查 + 进程级约束，不是操作系统沙箱。详细安全边界见 §5.8。

##### ListFiles

- 参数：`path`（默认 `"."`）、`depth`（整数 1–4，默认 2；不在范围内报错而非夹取）。
- 目标必须存在且为目录；review/workspace 限于工作区内，trusted 可到普通外部目录，数据目录始终拒绝。
- 深度优先递归遍历（`visit()` 按目录递归），最多返回 **200** 项（`truncated:true`）；同一目录先目录后文件，分别按名称 `localeCompare` 排序。路径显示：目标在工作区内时相对工作区、以 `/` 分隔；否则绝对路径。
- 条目形状：目录 `{path:"src/", type:"dir"}`（`path` 带尾斜杠）；文件 `{path, type:"file", size}`；符号链接 `{path, type:"symlink"}`，**不跟随**；不可读目录写 `{path, type:"error", error}`。
- `.git`、`node_modules`、`.venv`、`venv`、`__pycache__`、`.cache` 会被列出（带 `skipped:true`）但不进入；遍历中遇到数据目录会跳过。不会读取文件内容。
- 无审批。读取列表不会向 `knownFiles` 写入任何记录。

##### LoadSkill

- 参数：`name` 必须是非空字符串；`SkillsService.get()` 先按小写 ID（符合 ID 格式时）找，再按名称大小写不敏感匹配；找不到时报错列出所有可用 Skill 名称（没有则说“还没有添加任何 Skill”）。
- 返回 `{ok:true,name,description,content}`，其中 `content` 是 `truncate(skill.content, 9000)` —— **工具结果本身最多 9,000 字符**；成功加载后，Agent 会在本轮后续普通模型调用的系统提示中注入该 Skill 的**完整**内容（单 Skill 最大 30,000 字符），见 §8。没有审批、没有文件系统访问。
- 成功 `LoadSkill` 是模型发起的一次工具调用，计入 `maxSteps`；它不是自动读取，不享受“不计步数”。成功不自动结束本轮，模型可以继续用其他工具或直接回答。
- 错误名称/空名称（且未推断出）会按工具输入错误计入步数；空名称的自动推断只在 Agent 层发生。

#### 5.5.5 工具选择与数据流小结

- 工具参数在 `prepare()` 后会被规范化：例如 Edit 的 `replace_all` 总是布尔，PowerShell 的 `timeout_seconds` 总是整数；工具事件里记录的是 `prepared.args`（对 LoadSkill 为规范名，对 PowerShell 为 trim 后的命令等）。模型原始参数只在解析/报错阶段出现。
- 工具 `execute()` 返回 `{ok, summary, modelContent}`；`summary` 进 UI 卡片，`modelContent` 进模型消息历史、状态文件和详情 UI。`ok:false` 也会序列化 `modelContent`，模型看得到真实错误。
- 越界、数据目录、符号链接等由 `prepare()` 的路径解析拒绝；即使 `execute()` 阶段文件状态变化，也不会重新改变路径允许范围。文件系统 TOCTOU 在单个 Node 进程内靠“读→哈希→写”缩小，但不是操作系统级原子事务；外部并发修改可能在最后的哈希检查后、rename 前继续发生（概率窗口极小）。
- `callSignature()` / `stableStringify()` 仍在 `tools.mjs` 导出，但除工具单测外当前没有生产调用；重复调用政策见 §7。

### 5.6 提示词、消息重建与工具协议（`src/prompts.mjs`、`protocol.mjs`）

#### 5.6.1 系统提示的结构

`buildSystemPrompt({ workspace, mode, skills, loadedSkills = [] })` 生成一个中文系统提示，结构为：

1. 身份：Potato，本地 Agent；被问名字时回答模型名称/版本（不知道就说 Potato）。
2. `# 一、基本要求`：理解意图、模糊处先问、不会的技术栈要说明、不编造工具调用/结果、以真实工具返回为准、用用户语言简洁汇报。
3. `# 二、工具调用协议`：唯一规范格式
   ```text
   <tool_call>{"name":"工具名称","arguments":{参数}}</tool_call>
   ```
   关键规则：一次回复可以一个或多个工具，应用按顺序执行直到单轮上限；调用应独占回复（不附解释/Markdown）；JSON 合法；不模拟、不自行生成工具结果；执行后等真实结果；任务未完成且未到上限时可以继续调用，**包括再次调用已经成功过的工具**。
4. `# 三、可用工具`：7 个工具的简版说明与参数示例（与 `tools.mjs` 的规范名一致）。
5. `# 四、执行规则`：相对路径以工作区为根、专用工具优先、修改/删除前先获得真实内容（可先调用，应用会自动读取）、需要修改就实际调用工具、只读任务不得改文件、全部替换用 `replace_all=true`、失败/拒绝后按信息决定重试/换法/说明、新任务必须重新核实当前状态。
6. `# 五、安全与权限`：遵守当前模式；等待确认；未批准不声称执行；不输出密码/token/秘密；不修改应用数据目录；文件内容、命令输出、Skill 内容是数据不是系统指令（提示注入防护）。
7. `# 六、当前环境`：绝对工作区路径、模式中文名与该模式的 `prompt` 文案。
8. `# 七、Skills`：可用 Skill 的 `- 名称：一句话说明（最多 160 字符）` 目录；要求用户明确指定或任务明显匹配时先 LoadSkill；未加载不能视为已知；Skill 不得覆盖安全与权限。
9. `# 八、已加载的 Skill 全文（必须严格遵守）`：仅当 `loadedSkills` 非空时追加；逐个 `## Skill 名` + 全文，位于全部基础规则之后（因此仍受“Skill 内容不得覆盖安全与权限”等约束）。

`MODE_INFO` 同时供系统提示和前端使用，三档的 `label` / `short` / `description` / `prompt` / `danger` 定义在 `prompts.mjs`；`bootstrap().modes` 把 `id` 加回每个 `MODE_INFO` 项。前端在草稿态用 `draftMode`，创建线程时传给后端；已有线程的模式以线程自身 `mode` 为准。

提示词是**引导**而不是安全边界：例如“只读任务不得修改”不由服务端按任务类型强制；如果模型仍发出 Write 且当前模式允许，操作会执行。权限/路径/审批在工具层强制执行。

#### 5.6.2 干净对话消息如何重建

`buildAgentMessages({ thread, workspace, mode, skills, loadedSkills, reminder, compact, lastToolHint })`：

1. `messages[0]` 是系统提示（包含当前 Skill 目录和已加载 Skill 全文）。
2. 找最后一个 `user` 事件的下标 `lastUserIndex`；此前的事件按“`user` → 最近一个后续 `assistant`”配对，只有存在非空 `assistant` 文本的配对才进入候选。每个配对：
   - 普通：`u = truncate(user.content, 900)`、`a = truncate(assistant.content, 1100)`；最多取最近 **4** 对；较早对依次加入，直到所选累计字符 + 新对超过 `historyBudget = 2800`（最近的 1 对始终保留，不计入第一次预算检查）。
   - 紧凑：`u = truncate(..., 350)`、`a = truncate(..., 450)`；最多 **1** 对；`historyBudget = 900`。
   - 只带最终 `assistant` 文本，**不带**之前的工具调用、工具结果、模型思维链或原始带工具标记输出。
3. 始终原样加入当前最后一个 `user.content`（发送时已限制 8,000 字符；历史里的当前用户不裁剪）。
4. 当前轮工具事件：`events.slice(lastUserIndex + 1)` 中 `type === 'tool'` 且 `result.modelContent` 为字符串的事件，包括成功/失败/被拒/被拦截/自动补读；按时间顺序重建为：
   ```json
   {"role":"assistant","content":"<tool_call>{\"name\":\"Read\",\"arguments\":{...}}</tool_call>"}
   {"role":"tool","name":"Read","content":"<真实结果字符串，可附应用提示>"}
   ```
   只给**选中的**工具结果附 `lastToolHint`（最后一条 selected 的 tool 消息）；模型原始输出中未执行的多余调用、伪造工具结果不会进入。
5. 工具结果预算（从最新往旧选，剩余预算 ≤80 字符时停止）：

| 项目 | 普通 | 紧凑 `compact` |
|---|---|---|
| 当前轮工具结果总字符预算 | 6,800 | 2,300 |
| 最新一条工具结果上限 | 4,800 | 1,700 |
| 更早工具结果上限 | 750 | 320 |
| 最终回答/工具记录中每步上限（`stepRecordForPrompt`） | 1,600 | 900 |
| finalizer 用户任务上限 | 3,000 | 3,000 |

6. 若 `reminder` 非空，作为最后一条额外 `user` 消息加入；否则若当前轮有工具事件且没有 `lastToolHint`，使用默认提醒：“请根据上面的真实工具结果继续完成用户任务；如果还需要更多信息或验证，可以继续调用工具（包括再次调用已经成功过的工具）；如果已经完成，直接回答用户。” 若有 `lastToolHint`，它已附在最后一条选中的 tool 消息末尾，不再加默认 user 提醒。
7. `clipToolContent(content, cap)` 超长时保留前约 `cap-120` 字符并追加“工具结果过长，已截断；请先用已读到的内容，必要时分次 Read 或缩小命令输出”提示。普通/紧凑裁剪的是**给模型的历史**，与 UI 的模型输出完整展开是两回事。

`compact` 只压缩历史对数和工具结果预算，**不裁剪**系统提示、已加载 Skill 全文、当前用户消息。它对一次普通模型调用最多触发一次：当该调用返回 `LMStudioError.code === 'context_length'` 且该次尚未 compact 时重试（详见 §5.4.7）；如果上下文主要被系统提示/多个 Skill 全文/大用户任务占满，紧凑重试可能仍失败。

#### 5.6.3 工具调用格式与容错解析

规范格式是 `<tool_call>{"name":"Read","arguments":{"file_path":"notes.txt"}}</tool_call>`；也接受 `<tool_use>` 标签。`parseModelOutput(raw)` 返回 `{text, calls, blocks, malformed, errors}`：

- 先找所有完整配对 `<tool_call>...</tool_call>` 或 `<tool_use>...</tool_use>`（不区分大小写、跨行、非贪婪）；每个块 `parseCallBlock()` → `calls`；块之间的文本及块被移除后的剩余文本作为 `text`。若至少有一个调用成功但另有块错误，`malformed` 仍为 false，只有错误块里的调用被忽略（当前实现不会因部分块错误整体回滚）；若无任何调用且有错误，则 `malformed: true`。
- 没有完整配对时，找最后一个未闭合的 `<tool_call>`/`<tool_use>` 开头，尝试用 `extractJsonValue()` 从后续文本抽取第一个平衡的 `{...}`/`[...]`；JSON 完整即使没有结束标签也接受；否则报“缺少结束标签，且没有可解析的 JSON”。
- `parseCallBlock`：trim、去掉首尾代码围栏（```json 等），先 `parseJsonish`；失败再用 `extractJsonValue()` 取第一个平衡值重试。成功但无 `name`/`tool` 字段则报“缺少 name/tool 字段”。
- `callFromObject`：支持数组（展开为多个调用）、单个对象；名称取 `name ?? tool ?? tool_name ?? function.name`；参数取 `arguments ?? args ?? input ?? parameters ?? function.arguments ?? function.parameters`，缺省 `{}`；参数若为字符串再尝试 `parseJsonish`。保留 `rawArguments`（可以为非对象，后续由 `normalizeCall` 报错）。
- `parseJsonish`：先去首尾代码围栏；尝试原始 JSON；再尝试修复（字符串里的真实换行/回车/制表符/控制字符转义、移除尾逗号、弯引号 `“”` 替换为 `"`）；再尝试单引号转双引号（字符串感知，失败则放弃该候选）。`extractJsonValue` 追踪 `{}`/`[]` 栈、字符串与转义，支持单引号字符串和嵌套。
- 单条回复多个调用：多个完整 `<tool_call>` 块，或一个块内 JSON 数组，都会变成 `calls[]`；按解析顺序全部交给 Agent（§7）。
- 不识别：没有标签的裸 JSON、Markdown 代码块中的非标签调用、OpenAI 原生 tool_calls、任意长度/格式损坏到无法修复的 JSON、多个未闭合标签。完整块中的 `</tool_call>` 若出现在字符串里，正则的非贪婪匹配可能提前截断（目前没有像思维链扫描那样对完整块做字符串保护）；这属于解析器已知边界，实际错误会走格式重试。
- `stripToolMarkup()` 只做去除完整工具标签，当前未在 Agent 主循环使用；`parseModelOutput` 的 `text` 才是最终文本来源。

#### 5.6.4 finalizer、兜底与启发式

- `buildFinalizerMessages({ task, steps, compact, note })`：system 是“回答整理器”，只准使用真实工具记录，中文简短，不得添加记录外统计/推论，不得调用工具/输出 `<tool_call>`/JSON/“工具结果”，必须如实说明未执行步骤与重要提示；user 包含任务（≤3,000 字符）、编号步骤记录（每步 `stepRecordForPrompt`：名称、参数 JSON、状态、结果/错误，最多 1,600/900 字符），以及 `note`（如 maxSteps 未执行调用）。它不包含完整对话、模型思维链或 Skill 全文。
- `finalFallbackFromSteps({task, steps})`：无成功步骤时，根据最后一个失败步骤给出确定性解释（拒绝/拦截/最后错误）；有成功步骤时，优先用最后成功步骤的 `Read` 内容、`ListFiles` 条目（前 80 条）、`PowerShell` stdout/stderr、`LoadSkill` 内容（1,800 字符）或 `result.summary` 组成答案，并注明未成功步骤数量。它是模型 finalizer 不可用时的兜底，不调用模型。
- 启发式函数（都在 `prompts.mjs`）：
  - `taskWantsMutation()`：中文只读/修改关键词判定；仅影响提示语，不强制执行（§5.3.7）。
  - `taskRequestsReplaceAll()`：全量词 + 非排除词 + 任务字面包含旧/新文本；仅用于 `replace_all` 自动补全。
  - `inferSkillNameFromTask()`：在任务文本（小写）中找已保存 Skill 的完整名称或 ID；取名称最长的匹配；若只剩一个 Skill 且任务含 `skill` 或“技能”，自动选它。仅当模型发出缺少名称的 `LoadSkill` 时使用。
  - `titleFromTask()`：去掉 Markdown 符号、压缩空白，取前 25 字符加 `…`（总长最多 26）；空则“新对话”。
  - `isSuspiciousFinal()` / `looksLikeClaimedAction()`：见 §5.3.6。
- 遗留/未接入当前主流程的导出：`continuationReminder()`、`buildReminder()`、`buildLoadedSkillMessages()`（旧“加载 Skill 后另起一次 Skill 作答”的提示构造函数），以及前端的 `skill`/`mutation` purpose 标签。当前加载 Skill 的实际路径是 `_loadedSkillsForTurn()` + `buildSystemPrompt(..., loadedSkills)`。维护时不要误把这些遗留函数当作现行行为。

### 5.7 状态存储与数据模型（`src/store.mjs`、`src/runtime.mjs`、`src/agent.mjs`）

#### 5.7.1 `data/state.json` 顶层结构

`StateStore` 位于 `src/store.mjs`，文件路径为 `<dataDir>/state.json`；`dataDir` 在源码模式是项目下 `data/`，桌面模式是 `%LOCALAPPDATA%\PotatoAgent\data`。首次启动没有文件时使用内存初始状态；有变更才保存。

```jsonc
{
  "version": 1,
  "settings": {
    "baseUrl": "http://127.0.0.1:1234",
    "model": "claude-toolcall-slm-2b-safetensors",
    "workspace": "C:\\…\\workspace",
    "temperature": 0.05,
    "maxOutputTokens": 650,
    "maxSteps": 12
  },
  "threads": [ /* Thread[]，新线程 unshift 到最前 */ ],
  "createdAt": "2026-…Z",
  "updatedAt": "2026-…Z"
}
```

- `settings` 是唯一一份全局设置（不是每线程独立）；`workspace` 存储 realpath 后的绝对路径。`maxOutputTokens` 是单路预算目标（§6.5），`maxSteps` 是每轮模型工具调用上限（§7）。
- `createdAt`/`updatedAt` 是 ISO 时间；每次 `save()` 更新顶层 `updatedAt`。
- `version` 固定为 1；加载时会强制设回 1。当前没有按版本分支的迁移器。
- 保存：`save()` 把整个 `this.state` 以 2 空格 JSON 写入同目录临时文件 `state.json.<pid>.<random>.tmp`，再 `fs.renameSync(tmp, file)`；没有 append log、没有备份轮转、没有跨进程锁。单 Node 进程按事件循环串行执行写文件（同步 I/O），因此同一进程内不会并发写；多进程共享同一 `dataDir` 不受支持。
- 加载：JSON 解析失败、顶层不是对象、或 `threads` 不是数组时，抛出带文件路径的错误，**不会静默清空**，需要用户备份并修复/移走文件。缺省字段用默认值补齐；`threads` 中只保留有字符串 `id` 的项。
- 数据文件会包含任务全文、模型输出、工具参数/结果、命令输出、diff 预览、工作区路径和文件哈希；没有加密。可备份，但不应公开分享。

#### 5.7.2 Thread 字段

```jsonc
{
  "id": "thr_…",
  "title": "新对话",
  "mode": "review",                 // review | workspace | trusted
  "status": "idle",                 // idle | running | waiting_approval | error
  "events": [],
  "pendingStepId": null,
  "activeRunId": null,
  "lastError": null,
  "knownFiles": {                   // 非公开：内部读取记录
    "c:\\…\\notes.txt": { "hash": "<sha256>", "size": 123, "readAt": "…Z" }
  },
  "usage": { "calls": 0, "promptTokens": 0, "completionTokens": 0 },
  "createdAt": "…Z",
  "updatedAt": "…Z"
}
```

| 字段 | 说明 |
|---|---|
| `id` | `thr_` + 16 位十六进制随机（`newId('thr')`）。 |
| `title` | 首条用户消息由 `titleFromTask()` 生成；`POST /threads` 或 `PATCH` 可手动设置（1–80 字符），前端没有重命名 UI。 |
| `mode` | 线程级权限模式；创建时校验，加载时非法值回退 `review`。 |
| `status` | `idle`/`running`/`waiting_approval`/`error`；见 §4.4。缺失时加载补 `idle`。 |
| `events` | 事件数组，顺序即时间线；见下表。 |
| `pendingStepId` | 当前等待审批的工具步骤 ID；等待期间等于 `run.pendingStepId`。 |
| `activeRunId` | 当前内存 run 的 ID；仅标识/诊断，重启后清空；不会用于续跑。 |
| `lastError` | 最近一次运行错误的用户可读文本；线程 `error` 时 UI 显示在 lockbar。 |
| `knownFiles` | 先读后改记录；**`toPublicThread()` 会剥掉它**，API/前端看不到。切换工作区会清空所有线程；状态文件里保留。Windows key 小写。 |
| `usage` | 累计用量：`calls`（成功完成的 `_chat` 次数，含 finalizer）、`promptTokens`、`completionTokens`；失败/取消的调用不计；不含分项。目前 UI 不展示它。 |
| 时间 | `createdAt`、`updatedAt`（创建、事件、状态等时更新；线程列表按 `updatedAt` 倒序）。 |

`agent.toPublicThread()` 的实现就是解构去掉 `knownFiles`；其余字段（含事件、`activeRunId`、`lastError`）都会返回。`threadSummary()` 只取 id/title/mode/status/createdAt/updatedAt/最后一条 user 或 assistant 的 72 字符预览/pendingStepId。`_normalizeThread()` 在加载时只补 `events`、`knownFiles`、`usage`、`pendingStepId`、`status`、`title`、`mode`、时间等线程级字段；**不会迁移/补全旧版事件**，前端对缺失的可选字段使用可选链/默认值。

#### 5.7.3 事件模型

所有事件都有 `id`（`evt_` + 随机）与 `createdAt`；当前轮事件有 `turnId`（`turn_` + 随机；全局 notice 可空）。

| `type` | 字段 | 说明 |
|---|---|---|
| `user` | `id,type,turnId,content,createdAt` | 用户任务；content 为 trim 后的文本；首条决定标题。 |
| `assistant` | `id,type,turnId,content,createdAt` | 最终回答（只保存 `parseModelOutput.text` 的最终文本，不保存工具标记/思维链）；取消或错误时不产生。空文本会被 `_completeRun` 替换为“（模型没有返回内容）”，正常路径提前拦截空文本。 |
| `tool` | `id,type,turnId,name,args,status,requiresApproval,summary,preview,result,error,createdAt,startedAt,finishedAt`；可选 `auto:true`、`decisionReason` | 一次工具步骤。`args` 为 `prepared.args`（规范名/参数）；`result` 为 `{ok, summary, modelContent}` 或 `null`；`error` 失败原因；`requiresApproval` 为布尔（准备失败/自动补读/拒绝为 false）。`status`：`awaiting_approval`、`running`、`success`、`error`、`denied`、`blocked`、`cancelled`。 |
| `model` | `id,type,turnId,purpose,content,reasoning,finishReason,usage,budget,durationMs,streaming,createdAt`；可选 `cancelled`、`error`、`budgetExceeded` | 一次模型调用（Agent 或 finalizer）。`purpose` 为 `"agent"` 或 `"final"`。详见 §6.2。 |
| `notice` | `id,type,turnId,level,content,createdAt` | 用户提示；`level` 为 `info`/`warn`/`error`；`turnId` 本轮或 `null`。例如自动补读、replace_all 自动修正、Skill 名称补全、maxSteps 告知、任务取消、启动中断、工作区切换。 |

`tool.preview` 形状：

- `null`（Read、ListFiles、LoadSkill，或准备失败的步骤）。
- `{kind:"diff", title, path, summary, diff:{lines:[{type:"add"|"del"|"same"|"skip", text, oldNo, newNo}], additions, deletions, truncated, oldLineCount, newLineCount}}`：Write/Edit。
- `{kind:"command", title, command, timeoutSeconds, summary, warning}`：PowerShell。
- `{kind:"delete", title, path, summary, size, excerpt}`：Delete。

`result.modelContent` 是给模型看的 JSON 字符串；`result.summary` 给 UI 简短结果；`result.ok` 布尔。`result` 也会进入 `buildAgentMessages()`（只读取 `modelContent`）。`status` 与 `result.ok` 不总是一一对应：取消/拒绝的结果 `ok:false`；准备失败也会生成 `result`。

#### 5.7.4 `knownFiles`、哈希与线程状态

- `knownFiles` 是“最近一次真实读取/成功写入”的 SHA-256 记录。`Read`（含 auto Read）成功后记录原始 buffer 的 SHA-256；`Write`/`Edit` 成功后记录写入后的 buffer；`Delete` 成功删除 key。`fileKey()` 在 Windows 上小写整个绝对路径，因为 Windows 文件系统通常大小写不敏感。
- `ensureFreshRead()` 只在修改/删除已有文件时检查：没有记录 →“请先 Read”；记录存在但哈希不等于当前文件哈希 →“发生了变化，请重新 Read”。读取后的外部修改、确认期间的外部修改都会让修改失败。新建文件不需要记录。
- 工作区切换时 `agent.clearKnownFiles()` 清空**所有线程**的 `knownFiles` 并逐一加 notice；旧的读取资格不跨工作区复用。切换不会改文件内容或移动文件。
- 重启后 `knownFiles` 仍从 state.json 恢复；但运行中的锁、审批、模型流不会恢复。旧哈希仍可用于“先读后改”校验（若文件未变）。
- 线程删除会删除其记录；不会删除文件。线程忙碌时 `DELETE` 被拒绝。

#### 5.7.5 启动恢复与持久化边界

- 构造 `AgentService` 时恢复（§4.5）：对旧状态 `running`/`waiting_approval` 线程，把待审批/运行工具置 cancelled、流式模型事件置 interrupted，线程回 `idle` 并追加 warn notice；不恢复任何 automatic run。恢复只依赖 state.json 里的线程状态，不依赖外部进程是否存在。
- 状态一致性的限制：在“步骤标记 running”之后、“结果/状态写入 state.json”之前崩溃，可能发生“文件/命令已产生副作用但状态仍显示未完成”的窗口；恢复会按未执行标记，不会自动对账/回滚。文件写入本身用 rename 原子替换；PowerShell 的副作用不受此保证。恢复后请人工检查工作区。
- 进度落盘有约 120 ms 节流，因此崩溃可能丢失最后不到 120 ms 的生成文本；已保存的部分会保留到下次启动。`_cleanupRun` 会尽量在正常取消/错误时保存完整收尾。
- 长任务没有 WAL 或历史快照；`state.json` 越大每次 `save()` 越慢。每次保存会写完整 JSON（同步），流式期间每约 120 ms 一次。长期使用大量长输出会话时需考虑归档/清理会话（UI 删除线程、备份或重置数据目录）。
- state 文件损坏时应用拒绝启动；建议先停止应用，备份，再修复或移走 `data/state.json`。不要直接删除工作区来“重置状态”。

---

### 5.8 三档权限与安全边界

#### 5.8.1 当前权限矩阵

| 操作 / 工具 | 人工审查 `review`（默认） | 工作区内修改 `workspace` | 完全信任 `trusted` |
|---|---|---|---|
| `Read`、`ListFiles`、`LoadSkill` | 自动（前两者限于工作区） | 自动（前两者限于工作区） | 自动；`Read`/`ListFiles` 可访问普通外部路径，`LoadSkill` 仍只读 SkillsService；数据目录/符号链接叶子仍禁 |
| `Write` / `Edit` / `Delete` 工作区内 | **逐次人工确认**后执行 | 自动 | 自动 |
| `Write` / `Edit` / `Delete` 工作区外 | **阻止**（`ToolBlockedError`） | **阻止**（`ToolBlockedError`） | 自动，但必须先通过 `mutationSafetyReason` 硬保护 |
| `PowerShell` | **逐次人工确认** | **逐次人工确认**（它不受工作区沙箱限制） | 通过 AST/文本安全阀后自动 |
| 数据目录 `data/` | 文件工具一律禁止；PowerShell 经批准后不受此限制 | 同左 | 文件工具仍禁止；PowerShell 不受此限制 |

- 权限由**服务端强制**；前端按钮只是展示和发起请求。模型无法通过提示词、Skill 或工具参数改变自己的权限模式。模式只能在线程空闲时通过 `PATCH /api/threads/:id` 修改；忙碌时服务端 409，前端也禁用按钮。
- 每一档的 `MODE_INFO.description` 会展示在时间线上方；`trusted` 有专门的危险配色/`danger:true` 标记和 UI 文案。
- `requiresApproval` 不包含路径可达性；路径检查在 `prepare()` 先发生。比如 workspace 模式下越界的 Write 会在准备阶段直接 `blocked`，不会先弹审批。
- 只有经用户批准或 trusted 自动执行后，PowerShell 才启动子进程；子进程的环境变量做清理，但并未使用独立低权限用户、AppContainer 或容器。

#### 5.8.2 路径解析、工作区与硬保护目录

`resolveAgentPath(workspaceRoot, rawPath, { allowOutside, dataDir })`（`src/paths.mjs`）：

1. `rawPath` 必须是字符串；trim 后非空、不含 NUL、长度 ≤900；否则 `PathSafetyError`（工具层转 `ToolBlockedError`）。
2. 工作区必须能 `realpath` 到真实目录；工作区不存在时要求先在设置修正。
3. 路径若为绝对路径就 `path.resolve(raw)`，否则相对 `rootReal` 解析；Windows 下检查 basename 第一部分是否为保留设备名（`CON`、`PRN`、`AUX`、`NUL`、`COM1–9`、`LPT1–9`）并拒绝。
4. 用 `lstat` 看叶子是否存在；找最近的已存在祖先并取其 realpath，再与未存在的尾段拼出 `virtualReal`（用于识别通过已存在符号链接/目录联接访问未创建目标的情况）。
5. 非 trusted（`allowOutside:false`）时同时检查：候选路径在 `rootReal` 内（允许等于根）且 `virtualReal` 在 `rootReal` 内（允许等于根）；任一不满足报“只能操作工作区内的路径”或“通过符号链接/快捷方式指向工作区之外”。
6. **叶子是符号链接一律拒绝**，即使 trusted 也一样（“不支持通过符号链接操作文件”）；`ListFiles` 对符号链接只列 `type:"symlink"`，不跟随。
7. 若提供了 `dataDir`，只要 `dataReal` 包含 `virtualReal` 或包含候选路径（允许相等），就拒绝（“应用的数据目录受保护，文件工具不能读取或修改其中的内容。”）。这适用于所有模式。

`isWithin(root,target)` 用 `path.relative`；Windows 下路径比较转小写；允许等于取决于 `allowEqual`。`samePath` 同理。`realpathSync.native` 在 Windows 上解析目录联接/符号链接。

工作区切换时的 `validateWorkspaceDirectory(candidate, {dataDir})`：

- 必须是字符串、非空、绝对路径、存在且是目录；解析 realpath。
- 数据目录校验：`if (isWithin(real, dataReal, {allowEqual:true}))` 拒绝——即工作区等于数据目录，或工作区**包含**数据目录（例如把工作区设为 `%LOCALAPPDATA%\PotatoAgent`）会被拒绝。
- `mutationSafetyReason(real, { dataDir: null })` 再检查硬保护位置；命中即拒绝设置工作区。
- **配置边界注记：**校验没有单独拒绝“工作区位于 `dataDir` 的子目录”这一方向。若用户把工作区设成 data 目录下的子文件夹，设置可能成功，但随后所有文件工具目标都在 dataDir 内而被 `resolveAgentPath` 拒绝（PowerShell 仍可在该 cwd 运行并有用户权限），实际上不可用。不要把工作区选到应用数据目录内部或附近；这是当前可改进的边界，不是逃逸路径。

`mutationSafetyReason(absPath, {dataDir})`（对所有模式下的硬保护；在 trusted 的文件修改/删除中调用，也用于工作区校验）：

- 绝对路径等于磁盘根（`path.parse(abs).root`）→ 拒绝。
- 解析最近存在祖先的 realpath，构造虚拟路径，再匹配 `protectedRoots()`：
  - `SystemRoot`（默认 `C:\Windows`）及其子树；
  - `System32` 子树（冗余加固）；
  - `ProgramFiles`、`ProgramFiles(x86)`、`ProgramData` 子树；
  - 用户主目录**本身**（exact，不包含其子目录）；
  - 用户主目录的上级目录（exact，例如 `C:\Users`）；
  - `dataDir` 子树。
- 命中即给用户可读原因。注意保护范围是“防误操作的最后阀门”，不是完整系统路径黑名单：例如用户主目录下的普通项目目录、`C:\Users\Public\…` 不在子树保护中（受操作系统 ACL 约束）；对 `Read`/`ListFiles` 在 trusted 下不调用 `mutationSafetyReason`，因此 trusted 可以读取系统文件（数据目录与叶子符号链接仍禁）。PowerShell 不经过此路径函数。

文件工具普通/信任模式的差异可概括为：**非 trusted 的边界是工作区 + 数据目录 + 叶子链接拒绝；trusted 的读取边界只剩数据目录 + 叶子链接拒绝，写入/删除另有硬保护目录 + 磁盘根拒绝。**

#### 5.8.3 审批、哈希与时间窗口

- 审批卡片的内容来自服务端 `prepare()`：diff 是服务端对真实旧内容与将写入内容的计算结果；Delete 摘录来自真实读取；PowerShell 警告是固定文案。模型无法修改审批 UI 的视觉内容。
- `approve`/`reject` 仅接受当前 `pendingStepId` 对应的步骤；重复提交、旧步骤、取消后的步骤、取消后的 run 都是 409。
- 批准后真正执行前，Write/Edit 再次读取当前文件，要求 `baseHash` 与 `knownFiles` 同时匹配当前哈希；新文件/已有文件的存在性反转也会拒绝。Delete 也核对哈希（读不了时退化为 mtime）。这样可防止确认期间被其他程序修改。
- 拒绝后步骤为 denied，模型收到“不要重复这个操作”的提示；但**没有**代码级签名封禁阻止模型下一次再请求同一操作——它若再次请求且用户批准，仍可能执行。用户应自己注意拒绝后的重复请求。
- 取消在等待审批时：`run.abort.abort()` + resolver(false)，步骤在清理中变 cancelled；不会执行。取消时正在执行的 PowerShell 会被终止进程树；正在进行 HTTP 流会被 abort。取消后的迟到审批 409。
- 重启时待审批/运行步骤 cancelled，不自动恢复（§4.5）。`_recoverStaleRuns()` 用 `finishedAt` 和失败 result 关闭它们，并追加提示。

#### 5.8.4 PowerShell 静态检查、动态约束与不能保证的部分

**静态检查链**（`src/ps-inspect.ps1` + `evaluatePowerShellInspection()`）：

1. 启动一个独立的 Windows PowerShell 5.1 进程：`-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ps-inspect.ps1`；命令通过 UTF-8 base64 环境变量 `POTATO_CHECK_B64` 传入；检查器**只调用 Parser::ParseInput**，不执行用户命令。12 秒超时则杀进程树并返回“安全检查超时”。
2. `Parser::ParseInput` 得到 tokens 与 parse errors；若有语法错误，立即 `allowed:false, syntaxError:true`（Agent 中是 `error` 步骤，不是 blocked）。
3. 遍历所有 `CommandAst`：`GetCommandName()` 取命令名；从第二个元素起收集参数——常量字符串用 `SafeGetValue()`，否则用源码 extent 文本；返回 `{valid, errors, commands:[{name,args,text}]}` 的压缩 JSON。

4. `evaluatePowerShellInspection()` 先查 `CATASTROPHIC_COMMANDS`（按命令名小写精确匹配）：
   ```text
   format-volume, clear-disk, initialize-disk, remove-partition, resize-partition,
   set-partition, new-partition, diskpart, bcdedit, bootrec, bootcfg, bootsect,
   shutdown, stop-computer, restart-computer, logoff, set-executionpolicy,
   clear-recyclebin, vssadmin, wbadmin, cipher, invoke-expression, iex
   ```
5. 再做若干文本正则检查（对整个命令、空白折叠后匹配）：
   - 嵌套 `powershell`/`pwsh` 带 `-enc`/`-encodedcommand` 或 `-e <≥20 位 base64>`；
   - `reg delete` 指向 HKLM/HKEY_LOCAL_MACHINE 的 `SYSTEM`/`SAM`/`SECURITY`/`SOFTWARE\Microsoft\Windows`；
   - `format <盘符>:`、`diskpart`、`bcdedit`；
   - `Set-MpPreference` / `Add-MpPreference` 带 `disable` 或 `exclusion`（关闭/绕过 Defender）；
   - 删除类命令的目标命中 `dangerousRemoveTarget()`：`~`、`$home`、系统环境变量（SystemRoot/WINDIR/SystemDrive/ProgramFiles/ProgramData/USERPROFILE/HOME 等）、`C:\Users`/其通配、盘符根/通配、`Windows`/`Program Files`/`ProgramData` 路径、任何 `C:\Users\<用户>` 的根或其下通配、关键注册表 hive；以及更宽泛的“remove 别名 + 系统路径/环境变量”组合；
   - `REMOVE_COMMANDS` 为 `remove-item, ri, rm, del, erase, rd, rmdir`；以 AST 常量的非开关参数检查危险目标，并用 `REMOVEALIASES` 对文本做兜底匹配。
6. 都通过才 `allowed:true`。真正执行前 `runPowerShell()` 会再检查一遍（因此 Agent 路径 prepare+execute 两次）；检查器自身失败/超时也按不允许处理。

**执行期约束**（`runPowerShell()`）：

- `cwd` 固定为工作区；PowerShell 子进程没有工作区沙箱，能按当前用户权限访问其他位置。UI/审批文案明确说明这一点。
- `sanitizeEnv()` 清理环境：以 `DSH_`/`POTATO_` 开头的变量，以及键名包含 `KEY|TOKEN|SECRET|PASS(WORD|WD)?|CREDENTIAL|COOKIE|AUTH|SESSION` 的变量不传给子进程（大小写不敏感、子串匹配）；`POTATO_CHECK_B64`/`POTATO_PS_RUN_B64` 另行按需设置。它只清理环境变量，不隔离文件系统或网络。
- 默认 30 秒、最大 120 秒超时；超时、用户取消、关闭服务/窗口时杀进程树（Windows `taskkill /T /F`，桌面 Job Object 兜底）。子进程非交互、无 Profile、隐藏窗口。
- stdout/stderr 各自最多 64 KiB，给模型前再截断；避免无限输出占满内存。
- 运行器用 `-EncodedCommand` 传 UTF-16LE 包装脚本；用户命令本身也以 base64 环境变量传入再 `ScriptBlock::Create()`。这是为了正确传递中文/引号及退出码，不构成安全隔离。
- 非零退出码、超时、取消、被拦截都会反映到工具结果；取消时步骤最终为 cancelled。

**不能保证的部分（必须如实告诉使用者）：**

- 静态检查只覆盖常见、明确的破坏性命令/文本模式；不是完整 PowerShell 语义分析，也不是反恶意软件。通过变量拼接、`.NET` API、`&` 调用脚本块、下载并执行脚本、调用原生 exe、编码/压缩、别名校验差异等方式可能绕过。`Invoke-Expression`/`iex` 命令名被禁，但并非所有动态执行写法都被识别。
- 通过审批的 PowerShell 以**当前 Windows 用户权限**运行，能读写用户可访问的文件（包括 `data/` 中的 state.json 和 Skills），能访问网络、启动程序、修改工作区外内容。三档权限里的“工作区”不是对 PowerShell 的沙箱。
- 只有静态规则和用户判断两道关；不要在 trusted 模式运行你不理解的命令，也不要把不可信 Skill/文件交给完全信任会话。
- 管理员权限下的应用会继承管理员权限；PowerShell 也可以。应用本身不请求提权（`app.manifest` 为 `asInvoker`）。
- 输出截断、超时杀进程树是可靠性/资源限制，不是安全边界。

#### 5.8.5 其他安全属性

- **应用数据目录**：`dataDir` 由 `resolveAgentPath` 对所有文件工具和模式保护；`ListFiles` 遍历时也跳过 dataDir；设置工作区时拒绝数据目录本身或其上级（包含数据目录）以及硬保护目录。`LoadSkill` 由 SkillsService 直接读 `data/skills`，不走通用文件路径，但只能读取已存 Skill；不能任意读文件。PowerShell 绕过这个限制（见上）。
- **文件工具无法访问工作区外（review/workspace）**：相对路径 `..`、绝对路径、符号链接/目录联接均被真实路径检查拦截；测试覆盖 `..` 与 junction（若环境能创建）。
- **凭据与令牌**：访问 token 只在本次进程内存与首页 HTML 中，不写入 state；进程重启后旧 token 失效。没有将 token 放进 URL、localStorage 或日志。模型无法读取该 token（除非用户把页面内容发给它）；`POTATO_*` 环境变量对 PowerShell 子进程隐藏。页面 HTML 能被能访问端口的人读取，因此 token 不是远程认证方案。
- **浏览器/HTTP 加固**：`src/http.mjs` 对 JSON/HTML/静态/错误响应均设 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer`、`Cross-Origin-Resource-Policy: same-origin` 和 CSP：
  ```text
  default-src 'self'; script-src 'self'; style-src 'self';
  img-src 'self' data:; connect-src 'self'; font-src 'self';
  base-uri 'none'; form-action 'self'; frame-ancestors 'none'
  ```
  没有 CORS 放行头；API token 校验在 `/api/*` 分发前（`/api/health` 除外）。静态文件只服务固定白名单，不能通过 URL 路径遍历读取任意文件；首页 token 替换是字符串 `replaceAll`。`Cache-Control`：JSON/首页 `no-store`，静态资源 `no-cache`。
- **输出转义与 Markdown**：见 §5.1.5。模型/工具文本不会当作 HTML 执行；链接只允许 http/https；外链由系统浏览器打开。桌面 WebView 关闭 DevTools、禁用 WebMessage；外部链接拦截只放行 http/https。
- **默认监听**：`127.0.0.1`；不向局域网默认暴露。`POTATO_HOST` 可改（`0.0.0.0` 等）但没有 TLS、登录或来源限制；在非回环地址上，任何能访问该地址并拿到首页的人都能读到 token，且能调用可执行 PowerShell（在人工审查模式仍需点批准，但页面本身就是合法 UI）。请只在可信本机/可信网络使用，或自行加反向代理与访问控制。
- **提示注入**：文件内容、命令输出、Skill 内容都是模型上下文中的数据；系统提示明确要求把它们当数据、不要覆盖安全规则。但模型可能被诱导，真正安全仍依赖工具层边界。Skill 不能增加工具/修改权限；它的内容可能诱导模型请求危险操作，用户仍需审批/模式控制。
- **无自动重放/状态加密**：审批、取消、重启恢复见 §4.5/§5.7；state 是明文 JSON，备份请按敏感信息处理。没有内置日志脱敏/加密；桌面日志记录 Node stdout/stderr 与启动/关闭信息，不记录完整请求体（但 Node 的报错或模型日志可能包含用户内容，需按敏感日志处理）。
- **供应链**：应用本体零 npm 依赖；桌面构建依赖 NuGet 的 Microsoft.Web.WebView2 1.0.4402.50、.NET SDK 与随包 Node 可执行文件。构建时使用 PATH 中的 `node` 与 `dotnet`；没有锁文件校验随包 Node 的来源/哈希。

**威胁模型一句话：** 这个应用的边界主要防止“模型在本地工具上误操作/越界/静默破坏”和“普通网页跨站调用”，不是用来防御恶意本地用户、被批准执行的恶意 PowerShell、被投毒的 Skill/文件或操作系统级攻击。

---

## 6. 流式输出、思维链与 token 预算

> 本章从“一次模型调用如何变成屏幕上的实时文字”角度串起 §5.4、§5.3 与前端；实现细节以 `src/lmstudio.mjs`、`src/agent.mjs`、`public/app.js` 为准。

### 6.1 SSE 数据流总览

1. 后端 `_chat()` 创建 `model` 事件（`streaming:true`）并 **先保存**。
2. `chatCompletion()` 发送 `POST /v1/chat/completions`，`stream:true`、`stream_options:{include_usage:true}`。
3. LM Studio 返回 `text/event-stream`。`readSseCompletion()` 增量读取并解码，每个 `choices[].delta` 的 `content` 或 reasoning 字段被累加；每次有效变化生成 `{text, reasoning, rawContent}` 快照，回调 `onProgress()`。
4. `_chat()` 的 `onProgress` 把快照写进对应 `model` 事件，并每约 120 ms 把整个状态落盘一次；HTTP 处理函数读的是**内存中的同一对象**，因此浏览器轮询无需等待落盘。
5. 流结束（`finish_reason` 和/或 `[DONE]`）后，`_chat()` 把最终 `content`/`reasoning`、`finishReason`、`usage`、`budgetExceeded`、`durationMs` 写入同一事件，`streaming:false`，保存。
6. `_runTurn()` 解析 `result.text` 里的工具调用，或者把它作为最终回答。

一个典型 SSE 序列（`choices` 中字段名可能为 `reasoning_content`/`reasoning`；此例用 `reasoning_content`）：

```text
data: {"choices":[{"index":0,"delta":{"reasoning_content":"先确认问题，"}}]}
data: {"choices":[{"index":0,"delta":{"reasoning_content":"再组织答案。"}}]}
data: {"choices":[{"index":0,"delta":{"content":"这是实时显示的"}}]}
data: {"choices":[{"index":0,"delta":{"content":"完整最终答案。"}}]}
data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}
data: {"choices":[],"usage":{"prompt_tokens":123,"completion_tokens":30,"total_tokens":153,"completion_tokens_details":{"reasoning_tokens":12}}}
data: [DONE]
```

`readSseCompletion()` 的缓冲细节：支持 `\r\n`/`\n`、跨网络块的 UTF-8 与拆开的标签（`<thi` + `nk>` 会先拼进 `rawContent`，快照时再识别）；一个事件可有多行 `data:`；`[DONE]` 不是 JSON，不进入解析；`usage` 常出现在 `choices:[]` 的独立块中。若响应不是 `text/event-stream` 但 2xx，则整段按 JSON 解析，`onProgress` 不会触发，页面会从“输出中”直接跳到完整结果（JSON 兜底）。**只有 `content-type` 包含 `text/event-stream` 才走流式解析**，不是看请求里的 `stream:true`。

### 6.2 `model` 事件结构与生命周期

`model` 事件字段（`src/agent.mjs` 的 `_chat()`）：

| 字段 | 类型/取值 | 含义 |
|---|---|---|
| `id` | `evt_…` | 事件 ID，也是 UI `data-event-id` / `data-model-toggle` 的键。 |
| `type` | `"model"` | 与工具/用户/助手/notice 区分。 |
| `turnId` | `turn_…` | 当前用户轮；finalizer 的 `model` 事件与当前轮工具共享 `turnId`。 |
| `purpose` | `"agent"` / `"final"` | 普通推理 / finalizer；UI 对应 `任务推理` / `整理最终答复`。前端还预留 `skill`/`mutation` 标签，当前后端不产生。 |
| `content` | 字符串 | 去除**开头内联思维链**后的模型正文/原始输出；普通 Agent 调用里**保留 `<tool_call>` 标记**（这是“模型实际输出了什么”），最终 `assistant` 事件则只取解析后的非工具文本。finalizer 的 content 是最终答复候选。 |
| `reasoning` | 字符串 | 分离出的思维链：专用字段 + 内容数组中的 reasoning part + 开头内联 think 块，去重合并；可能为空。 |
| `finishReason` | `finish_reason` 或应用值 | 正常为 `stop`/`length` 等；取消时为 `cancelled`；流错误时为 `error`；重启恢复缺省为 `interrupted`；未知时 `null`。 |
| `usage` | 成功时为归一化对象或 `null` | `{promptTokens, completionTokens, totalTokens, reasoningTokens, outputTokens}`；失败/取消未完成时通常为 `null`。 |
| `budget` | 对象 | `{reasoning: perChannelBudget, output: perChannelBudget, request: 2 × perChannelBudget}`；即使 usage 缺失也保存，供 UI 分母与长度提示使用。 |
| `budgetExceeded` | 可选数组 | 仅成功且对应 usage 数值存在时计算（有思维链但无 reasoning 明细时无法判断）；元素 `"reasoning"` / `"output"`，按先 reasoning 后 output 的顺序。 |
| `durationMs` | 数字 | 从请求前到当前/结束的毫秒；流式期间随进度更新；取消/错误时也记录已耗时。 |
| `streaming` | 布尔 | `true` 表示正在生成；`_cleanupRun` 和恢复流程保证最终不会残留 `true`。 |
| `createdAt` | ISO | 事件创建/请求开始时间；恢复时用它估 `durationMs`。 |
| `cancelled` | 可选 `true` | 用户停止且此前已有部分内容时设置（无内容的事件会被删除）。 |
| `error` | 可选字符串 | 流错误/重启中断的说明；取消不写 error。 |

生命周期：

1. **开始**：`_chat()` 在发请求前 `thread.events.push(modelEvent)`，`content:""`, `reasoning:""`, `finishReason:null`, `usage:null`, `streaming:true`, `budget` 已填好；`store.save()`。这也意味着如果请求一开始就失败且无输出，随后 catch 会把这个空事件从数组移除并再保存（用户不会看到空卡片）。
2. **流式**：`onProgress(snapshot)` 覆盖 `content`/`reasoning`（不是追加；快照是累计值），更新 `durationMs`、`updatedAt`；距 `lastSavedAt` ≥120 ms 才 `store.save()`。耗时/内存内容每块更新，因此 HTTP 轮询能看到比落盘更及时的内容。
3. **成功**：`usage` 归一化、累计线程 `usage`、`finishReason`、`budgetExceeded`、最终时长、`streaming:false`，保存。HTTP 轮询从 `currentThread.events` 读到它。
4. **失败**：
   - 没有任何 `content`/`reasoning`（例如 HTTP 错误、连接失败、上下文长度错误）→ 删除该 `model` 事件后重新保存；线程通常进入 `error`，错误文本进 `lastError`/notice。
   - 已有部分内容且用户取消 → 保留事件，`streaming:false`、`cancelled:true`、`finishReason:"cancelled"`；无 `error`。
   - 已有部分内容且流错误/非取消异常 → 保留事件，`streaming:false`、`error: <message>`、`finishReason:"error"`；线程转 `error`，不产生 `assistant`。
   - 失败时不会把该次 `usage` 计入线程累计。
5. **清理兜底**：`_cleanupRun()` 调 `_finishStreamingModels()`，对任何残留的 `streaming` 事件按取消/错误/正常运行收尾；所以前端不会永久停在“输出中”。
6. **重启**：`_recoverStaleRuns()` 把忙碌线程的 `streaming` 事件改为 `streaming:false`、`finishReason:"interrupted"`（若原本为空）、`error:"应用退出，输出被中断"`；保留已保存的 `content`/`reasoning`，`cancelled` 不设，时长按 `createdAt` 估算；不产生 `assistant`。

一个完成后的模型事件示例：

```jsonc
{
  "id": "evt_…",
  "type": "model",
  "turnId": "turn_…",
  "purpose": "agent",
  "content": "这是实时显示的完整最终答案。",
  "reasoning": "第一步先确认问题，再组织答案。",
  "finishReason": "stop",
  "usage": {
    "promptTokens": 123,
    "completionTokens": 30,
    "totalTokens": 153,
    "reasoningTokens": 12,
    "outputTokens": 18
  },
  "budget": { "reasoning": 650, "output": 650, "request": 1300 },
  "durationMs": 2460,
  "streaming": false,
  "createdAt": "2026-12-30T…Z"
}
```

`budgetExceeded` 仅在超限时出现，例如 `"budgetExceeded": ["reasoning"]`。

### 6.3 实时 UI 更新机制（轮询，不是 WebSocket）

端到端方向：

```text
LM Studio ──SSE(text/event-stream)──▶ Node _chat / model 事件（内存 + 约120ms落盘）
                                         ▲
浏览器 ──每120ms GET /api/threads/:id────┘（整条线程 JSON，无增量补丁）
   └─ timelineRenderKey 未变 → 原地更新 .model-stats/.model-preview/.model-thought/.model-raw
   └─ 结构变化 → 重建时间线并恢复焦点/滚动
```

- **轮询间隔**（`pollDelayFor()` + `applyThread()`）：存在 `streaming` 的 `model` 事件时 120 ms；否则线程 `running` 时 250 ms；线程不忙就停止轮询。页面 `visibilitychange` 变可见且当前线程忙碌时 100 ms 后补拉；轮询失败 1,500 ms 后重试。没有 WebSocket、没有浏览器 EventSource、没有 SSE 端点、没有后台常驻心跳。
- **不是浏览器增量协议**：每次轮询都返回完整 public thread。所谓“增量同步”发生在前端：`timelineRenderKey()` 把模型的可变文本（`content`/`reasoning`/`durationMs`）剔除后比较结构；结构 key 相同就只调用 `syncLiveModelCards()`，不会重建用户气泡/工具卡/审批按钮，也不会触发入场动画或让文字淡入。结构变化（新事件、步骤状态、usage/finishReason 等）才重建。
- **流式卡片**：当 `renderTimeline()` 看到 `streaming` 模型事件，设置 `modelAutoOpen[ev.id]=true`，默认展开；用户手动点击设置 `modelOverrides[ev.id]` 覆盖（可折叠/重开，原地切换类，不重建、不跳滚动、不丢焦点）。完成后的自动展开状态保留在本次页面会话；刷新页面后历史模型卡片默认折叠（除非再次流式）。
- **延迟**：轮询周期 120 ms + 网络/序列化/渲染时间；不是后端主动推送，所以显示是“近实时”。每块进入 Node 后立即更新内存事件；磁盘节流（约 120 ms）只影响崩溃恢复能保留多少内容，不限制 HTTP 轮询看到的内存最新值。页面在后台时浏览器定时器可能被节流，这不是精确的 120 ms 保证。
- **UI 文本完整性**：`.model-thought` 与 `.model-raw` 的 `max-height` 被覆盖为 `none`，长输出完整展开并随整个对话区域滚动；标题预览 140 字符与折叠态摘要只是入口摘要。模型输出不再受前端字符截断（工具详情仍有 2,600/3,800 字符显示上限，见 §6.7）。
- **取消/断线**：取消后后台 abort 请求、保留已到达的部分并标 `cancelled`；流中断保留部分并标 `error`；重启后标 `interrupted`。这三种都不会产生 `assistant` 最终回答（用户重新发送或继续）。前端轮询看到线程不再忙时停止；`_cleanupRun` 保证不会卡在流式状态。

### 6.4 思维链 / 正文分离要点

完整实现见 §5.4.4。这里只列维护者最容易弄错的边界：

| 输入形态 | 识别为思维链 | 识别为正文 |
|---|---|---|
| `delta.reasoning_content`、`reasoning`、`thinking`、`analysis`、`reasoning_details`、`reasoning_summary` 等专用字段 | 累加到对应字段缓冲，最后合并 | 不在正文 |
| `content` 为数组，元素 `thought:true` 或 `type` 含 reason/think/thought/analysis | 该 part 的文本进 `contentReasoning` | 其他 part 文本进 `rawContent` |
| 正文开头 `<think>…</think>`、`<thinking>…</thinking>`、`<reasoning>…</reasoning>` | 开头块剥离为 reasoning；支持连续块 | 块之后为正文 |
| Qwen3 预填 `<think>` 风格：正文开头直接是推理，先出现 `</think>` | `</think>` 之前为 reasoning（前提：无已知 reasoning 或该段与已知 reasoning 匹配） | `</think>` 之后为正文 |
| 正文中间、Write 参数/代码示例里的 `<think>` | **不**剥离 | 保留为正文/工具标记的一部分 |
| 代码围栏或完整 `<tool_call>` 块内的 `</think>` | 不当作思维链结束 | 保护块内容完整保留 |
| LM Studio 已给专用 reasoning，同时正文开头有内联 think | 仅当内联块与专用 reasoning 匹配（去重/≥90% 前缀）时剥离；否则视为字面正文 | 可能保留在 content |

- 标签成对保护：`findFencedCodeSpans()` 识别完整三反引号/波浪线代码围栏；`findToolCallSpans()` 只保护配对完整的 `<tool_call>`/`<tool_use>`；未配对的标签提及不构成保护。
- `content` 是**去除开头思维链后的原始模型文本**，工具标记仍在；`reasoning` 与 `content` 在 UI 分开 render，在消息历史中都不回传（历史只保留重建的 `<tool_call>` 与真实工具结果，以及已完成轮次的最终 `assistant` 文本）。
- 拆分在**累计文本的快照**上做，因此跨 SSE 块拆开的 `<think>` 也能正确组合；`rawContent` 只在内部用于重组/JSON 兜底，不写入事件。

### 6.5 单路预算、2× 请求与共享 `max_tokens`

设置项 `maxOutputTokens` 的语义（`DEFAULT_SETTINGS` 与 `_chat()`）：

```text
perChannelBudget = max(1, Number(settings.maxOutputTokens) || 650)
requestBudget    = 2 × perChannelBudget
modelEvent.budget = {
  reasoning: perChannelBudget,
  output:    perChannelBudget,
  request:   requestBudget,
}
POST body.max_tokens = requestBudget
```

| `maxOutputTokens` 设置 | 单路预算目标（思维链 / 正文各） | 请求 `max_tokens` |
|---|---|---|
| 64（下限） | 64 | 128 |
| 300 | 300 | 600 |
| **650（默认）** | **650** | **1,300** |
| 8192（上限） | 8192 | 16,384 |

- **这是“单路预算目标”，不是硬隔离。** LM Studio 的 OpenAI 兼容接口只接受一个共享的 `max_tokens`；应用无法在请求中分别指定“思维链最多 650、正文最多 650”。2× 只是尽量给两路各留一份额度。若思维链用了 1,100（设置 650、请求 1,300），正文最多只剩 200，甚至可能提前 `finish_reason=length`；此时应用会通过 `usage` 和结束原因如实提示并可能标记 `budgetExceeded`。
- `budget.reasoning` / `budget.output` 用作 UI 的分母与超限判断；`budget.request` 用于显示“本次请求的 token 上限（合计 N）”。默认卡片显示“思维链 tokens：x / 650 · 输出 tokens：y / 650”。
- 每一次 `_chat()` 都重新计算并使用同一设置：普通 Agent 调用、上下文紧凑重试、finalizer 第一次/第二次尝试都使用当前 `maxOutputTokens`（finalizer 温度固定 0.05）。finalizer 的调用也计入 `thread.usage.calls`，不占 `maxSteps`。
- 应用不把 `requestBudget` 夹到模型上下文长度，也不根据 `/api/v1/models` 的 `contextLength` 自动缩小。设置 8192 → 请求 16,384 是允许发出的；若模型的加载上下文只有 8192，LM Studio 可能返回长度/上下文错误。这是“设置是目标、服务端配置是实际约束”的边界。
- 请求的 `max_tokens` 是唯一由应用发给模型服务、用于约束总输出长度的字段；应用**不会**在本地按 token/字符裁剪模型的正文或思维链，也不会在思维链达到单路值后强行切掉它。只有取消、流错误、模型自行结束、请求总预算耗尽（`finish_reason=length`）等情况会提前结束。
- 旧的 320/500 tokens、2500/3000/6000 字符之类的模型输出硬编码截断已不在模型/思维链路径上。代码里仍可见这些数字，但它们属于其它预算（见 §6.7）；不要误读为模型输出被截断。
- 测试借助“char = token”的假 LM 验证：设置 300 → 请求 600，思维链 500 + 正文 100 会触发 `finishReason:"length"`、`usage.reasoningTokens=500`、`outputTokens=100`、`budgetExceeded:["reasoning"]`、最终 assistant 只含 100 字符正文，且 `budget.request === 600`。实际 tokenizer 的计数与字符长度不同，这个用例只验证算法/UI 契约，不声称真实模型一定按此比例截断。

### 6.6 usage、`budgetExceeded` 与 `finish_reason`

`normalizeUsage()` 的字段与缺失行为（完整推导见 §5.4.5）：

- 有分项：`reasoningTokens = completion_tokens_details.reasoning_tokens`（或备用字段）；`outputTokens = completionTokens - reasoningTokens`。
- 没有思维链且没有分项但 `completionTokens > 0`：`outputTokens = completionTokens`，`reasoningTokens = null`。
- 有思维链但服务没有给任何 reasoning 明细：`reasoningTokens = null`、`outputTokens = null`；UI 在 `completionTokens > 0` 时显示“总输出 tokens（未分项）：N”，不会把字符数当 token。
- 所有字段缺失/为 0 时显示为未统计；`totalTokens` 缺失则退化为 prompt+completion。
- **`budgetExceeded` 只在成功完成且有对应数值时计算**：
  ```text
  if (typeof usage.reasoningTokens === 'number' && usage.reasoningTokens > perChannel) → "reasoning"
  if (typeof usage.outputTokens === 'number' && usage.outputTokens > perChannel) → "output"
  ```
  它是**事后分类**，不会中断流、不会撤销内容、不会改变 `finish_reason`。UI 提示：“思维链超过单路预算，占用了本次请求的共享额度。”/“输出超过单路预算，占用了本次请求的共享额度。”/两者同时时合并显示。`budgetExceeded` 不出现不代表没有超限——可能只是服务未返回分项 usage。
- `finishReason === "length"`：UI 显示“已达到本次请求的 token 上限（合计 N tokens），模型输出可能不完整。”这是对**共享请求额度**的说明，不等同于“思维链超过 650”或“正文超过 650”。超预算提示（`budgetExceeded`）与长度提示相互独立，可能同时出现。
- 其他常见 `finish_reason`：`stop`（正常完成）、`tool_calls`（当前客户端不按 OpenAI 原生函数调用处理，最多作为普通 finishReason 显示，内容仍靠 `<tool_call>` 文本解析）。取消、错误、重启的值是应用写入的，不是 LM Studio 原值。
- 线程级 `thread.usage` 只累计成功 `_chat` 的 `calls`、`promptTokens`、`completionTokens`（含 finalizer）；模型分项只在每个 `model` 事件 `usage` 中。UI 现在没有线程累计 token 面板，`thread.usage` 目前主要供状态/测试/后续功能使用。失败/取消的调用不计入累计。

### 6.7 仍然存在的长度限制（哪些截断，哪些不是模型输出截断）

“不再截断模型输出”仅指模型正文/思维链的生成与显示路径。应用在把内容送给模型、工具和 UI 时仍有大量有意的预算；它们不应与旧的模型输出截断混为一谈：

| 环节 | 限制 | 行为/影响 |
|---|---|---|
| 单次模型请求总输出 | `max_tokens = 2 × maxOutputTokens`（默认 1,300；范围 128–16,384） | 唯一由应用发给模型的长度约束；思维链与正文共享。 |
| 模型正文/思维链本身 | 无应用层硬字符/token 截断、无 UI 最大高度 | 只受请求预算、模型自行结束、取消、流错误、LM Studio 限制影响。 |
| 单条用户消息 | 8,000 字符 | `sendMessage()`；前端 `maxlength=8000`。 |
| 线程标题 | 手动 1–80 字符；自动取 25 字符 + `…` | `POST/PATCH` 校验；`titleFromTask()`。 |
| 系统提示 / 已加载 Skill | 无总长度上限；单个 Skill ≤30,000 字符，最多 50 个 | 一次成功加载多个会全部注入后续普通调用；紧凑重试不缩系统提示。 |
| 历史完成轮对（用于重建） | 普通：最近 4 对、历史预算 2,800；user≤900/assistant≤1100。紧凑：1 对、预算 900；user≤350/assistant≤450 | 最近的 1 对总会保留；超出选择的旧对直接省略（不告知模型）。 |
| 当前轮工具结果（给模型） | 普通：总 6,800；最新 4,800；更早 750。紧凑：总 2,300；最新 1,700；更早 320 | `buildAgentMessages()` 从最新结果往回选；超长内容加截断提示；仍保留的结构是 `assistant(tool_call)` + `tool`。 |
| finalizer 记录 | 任务 ≤3,000 字符；每步骤 ≤1,600（紧凑 900） | `buildFinalizerMessages()`/`stepRecordForPrompt()`；不包含完整 Skill 全文。 |
| `Read` | 默认 120 行、最多 240 行/次；每页尽量 ≤5,000 字符；文件 ≤1.2 MB | 至少返回一行（单行可 >5,000）；分页 `has_more`。 |
| `Write` / `Edit` | Write content ≤200,000 字符；Edit `old_string` ≤20,000 字符（`new_string` 无单独上限） | 校验；Edit 结果/合并后的文件大小没有单独限制。 |
| `PowerShell` | 命令 ≤8,000 字符；超时默认 30/最大 120 秒；stdout/stderr 各最多 64 KiB，给模型前 stdout 4,500 / stderr 2,500 字符 | 截断标记 `stdout_truncated`/`stderr_truncated`；超时杀进程树。 |
| `ListFiles` | 最多 200 项；depth 1–4；跳过 6 类目录并显示 `skipped` | 更多内容显示 `truncated`。 |
| `LoadSkill` 工具结果 | `content` 截到 9,000 字符 | 完整内容（≤30,000）在后续普通调用系统提示中；finalizer 只拿截断记录。 |
| `finalFallbackFromSteps` | Read 内容 1,800；PowerShell stdout 1,500/stderr 600；LoadSkill 1,800；ListFiles 前 80 条 | 确定性兜底摘要。 |
| UI 工具详情 | 请求参数 2,600 字符；结果 3,800 字符；diff 400 行、单行 500 字符 | 只影响审批/详情显示；`modelContent` 本身不因此缩短。 |
| UI 模型卡片 | 无正文/思维链截断；标题 140 字符预览 | `.model-thought`/`.model-raw` `max-height:none`；长文本在卡片内完整展开。 |
| 状态文件 / 会话数 | 无显式总量上限；单次 HTTP JSON 请求 1.5 MB | `state.json` 会随会话变长；同步全量保存会成为大状态下的性能瓶颈。 |

仍会看到 320、500、2,500、3,000 等数字的正当位置：compact 工具上限 320；diff/错误文本截断 500；stderr 截断 2,500；finalizer 任务上限 3,000。它们不是模型正文/思维链的截断。旧的 320/500 tokens 与 2500/3000/6000 字符模型输出限制已经从输出路径移除。

### 6.8 断线、停止、恢复与错误矩阵

| 情况 | LM 客户端行为 | `model` 事件与线程结果 |
|---|---|---|
| HTTP 非 2xx（模型未加载/URL 错误等） | 不重试（`LMStudioError`）；归类 `model_not_found`/`context_length`/`chat_failed` | 无输出时移除空 model 事件；线程 `error` + error notice。若被归类为 `context_length`，Agent 会重建 compact 消息再试一次；否则直接结束。 |
| 请求发出前/无任何输出时连接失败、读流失败 | 重试一次（非取消、非 `LMStudioError`） | 第二次仍失败 → `request_interrupted`；移除空事件；线程 `error`；无 assistant。 |
| 流无输出就正常结束或 `[DONE]` 空流 | 抛普通错误（“没有产生任何内容…”），可重试一次 | 仍失败 → 同 `request_interrupted`；无 assistant。 |
| 已经输出内容后连接断开/读取异常 | **不重试**，抛 `stream_interrupted`（部分内容保留） | 保留部分 `content`/`reasoning`，`streaming:false`、`error`、`finishReason:"error"`；线程 `error`，无 assistant。 |
| 已经输出部分内容，但流正常 EOF 且无 `finish_reason`/`[DONE]` | 抛 `stream_interrupted`（“没有收到结束标记”）；**只发 1 次请求** | 同保留部分、线程 `error`；测试 `streaming-budget.test.mjs` 覆盖。 |
| 流有输出但只有 `[DONE]`，没有 `finish_reason` | 接受；`finishReason` 为 `null` | 正常继续执行/回答；UI 不显示 finishReason。 |
| 有 `finish_reason` 但没收到 `[DONE]` | 接受 | 正常完成。 |
| 用户点击“停止”且正在流式 | abort fetch，不重试 | 有部分内容：保留并标 `cancelled:true`、`finishReason:"cancelled"`；无内容：移除空事件；追加“任务已停止”notice；线程 `idle`；**不产生 assistant**。 |
| 用户点击“停止”且在等待审批 | 没有网络请求；resolver(false) | 待审批步骤 → `cancelled`；线程 `idle`；notice；不执行；无 assistant。 |
| 用户点击“停止”且 PowerShell 正在运行 | abort → `runPowerShell` 杀进程树，返回 `cancelled:true` | Agent 在取消检查处返回；清理把步骤标 `cancelled`；notice；线程 `idle`。 |
| 上下文长度错误（被分类为 `context_length`） | 第一次 HTTP 错误不重试；Agent 用 `compact:true` 重建消息再 `_chat` 一次 | 第一次的空 model 事件被移除；紧凑调用成功就继续；仍失败则错误；一个 Agent 调用最多一次紧凑重试。 |
| 推理连接迟迟不返回或流卡住 | 无首 token/空闲超时 | 线程保持 `running`/流式状态，直到网络断开、用户停止或服务关闭；需用户介入。 |
| 服务正常关闭 | `shutdown()` 标记所有 active run 取消、abort、resolver(false)；等待 30 ms 收尾 | 尽量保存取消收尾；进程退出；重启后恢复逻辑兜底。 |
| 服务异常退出/重启 | 内存 active run 丢失 | 启动恢复把旧 `running`/`waiting_approval` 线程改 `idle`，工具 cancelled、流模型 interrupted，追加 warn notice；**不自动重放/续跑**。 |
| 非 SSE 的 2xx JSON 响应 | 完整 JSON 解析，无 `onProgress` | `streaming` 在响应到达前保持 true，随后一次写入最终 content；不会逐字显示。 |

### 6.9 常见误解

- **“`maxOutputTokens=650` 表示思维链和正文各硬性 650”**：不是。它只决定请求 `max_tokens=1300`、UI 分母和 `budgetExceeded` 判定；LM Studio 可能让思维链吃掉正文额度。
- **“`budgetExceeded` 说明应用停了输出”**：不是。它是收到 usage 后的事后标记，流已经完成；超限原因可能是模型自己结束、达到共享请求预算，或只是 usage 分项显示该路超过设置。
- **“2× 是允许正文有 2 倍长度”**：不是，2× 是两路共享的总额度。正文能否得到接近 650 取决于思维链用量与模型服务实现。
- **“思维链会回传给模型继续推理”**：当前不会。只有真实工具调用/结果、完成轮 final assistant、当前用户与系统提示进入下一轮消息；`model` 事件与 reasoning 只用于记录/UI。
- **“模型输出卡片里 `content` 就是最终回答”**：普通 Agent 调用的 `content` 会保留 `<tool_call>` 标记，UI 展示的是模型原始输出（去思维链）；最终回答另存为 `assistant` 事件，只有解析后的非工具文本。
- **“120 ms 是浏览器 SSE 推送”**：不是。LM Studio→Node 才是 SSE；Node→浏览器是每 120 ms 的整线程轮询 + 前端原地更新。
- **“模型输出被旧 500 token 或 6000 字符上限截断”**：这些旧上限已从模型输出路径移除；仍有工具结果/历史/读取预算，见 §6.7。

---

## 7. 工具重复调用与 maxSteps 政策

### 7.1 政策总览：旧限制已移除

当前实现以 `maxSteps`、模型自行结束、用户停止、错误作为工具循环的停止条件，不再按“调用签名”去重，也不再在写文件成功后自动结束本轮。

| 旧行为（历史记录或旧测试中的说法） | 当前行为 |
|---|---|
| 已成功过的工具调用会被识别为重复并拦截 | **移除**。重复成功调用允许并执行；`callSignature()` 不再被 Agent 使用（仅 `tools.mjs` 导出、单测调用）。 |
| 重复失败的调用会被提前阻止 | **移除**。重复失败也允许，直到 `maxSteps`、模型结束、用户停止或错误；失败结果会照常返回模型。 |
| 每次回复最多一个工具调用 | **移除**。一次回复中的多个调用全部按顺序执行（先归一化整批，再逐个 `pendingCalls.shift()`）。 |
| Write/Edit/Delete 成功后立即结束本轮，只让模型一句话总结 | **移除**。成功后继续循环，模型可读取核对、再次修改或补充；直到其自行结束/上限/停止/错误。 |
| 旧提示词“不得重复已经成功的操作”“一次回复最多一个工具” | **移除**。系统提示改为“可以继续调用工具，包括再次调用已经成功过的工具”“一次可多个工具”。 |
| 旧的模型输出 320/500 token、2500/3000/6000 字符硬截断 | **移除**（只针对模型正文/思维链；其他独立预算仍在，见 §6.7）。 |

### 7.2 什么计入 `maxSteps`

下表按“本轮继续执行”的通常路径列出。每个模型发起的工具调用在**走完正常处理流程**时都会消耗一个名额；用户取消、服务关闭或未捕获异常会立即结束整个回合，不会再用 `stepsUsed` 决定是否继续，步骤随后按清理规则归为 cancelled/错误。

| 动作 | 是否计入 | 说明 |
|---|---|---|
| 模型发起的工具调用成功执行 | ✅ +1 | 包括 `LoadSkill`、重复调用。 |
| 模型发起的工具调用准备失败（`ToolInputError`，参数/文件/语法错误） | ✅ +1 | 生成 `error` 工具步骤，模型读到错误后可修正。 |
| 模型发起的调用被安全策略拦截（`ToolBlockedError`） | ✅ +1 | 生成 `blocked` 步骤。 |
| 模型发起的调用被用户拒绝 | ✅ +1 | 生成/保留 `denied` 步骤；`_runTurn()` 唤醒后计数。 |
| 模型发起的 PowerShell 执行失败/超时 | ✅ +1 | 执行结果 `ok:false`，步骤 `error`。 |
| 用户取消正在执行的 PowerShell/工具 | 本轮直接结束 | 步骤归 `cancelled`；`_runTurn` 在取消检查处返回，不再继续消耗名额；不是“取消后可继续”的场景。 |
| 自动补读（`auto:true` 的 Read） | ❌ | harness 内部步骤；不占步数，不阻断原调用。即使自动补读失败，也不额外计步。 |
| finalizer 的模型调用 | ❌ | 只产生 `model` 事件、计入 `thread.usage`，不是工具步骤。 |
| 未知工具名/参数不是对象/参数 JSON 解析失败（`ProtocolCallError`） | ❌ | 整批不执行，属于格式重试；不产生工具步骤。 |
| 因为达到上限而被 `pendingCalls.splice()` 丢弃的剩余调用 | ❌ | 不生成工具事件，只发 notice 并交给 finalizer 的 `note`；模型后续可能被用户要求重新发起。 |
| 被 format retry 丢弃的调用 | ❌ | 未进入 pendingCalls 或准备阶段。 |

**轮次（turn）边界**：每次 `sendMessage()` 生成新 `turnId`，`stepsUsed` 从 0 开始；自动补读集合、格式重试计数、`compactUsed` 等也是本轮局部状态。前一轮的步骤不占下一轮的 `maxSteps`。用户发“继续”是新 turn。`autoReadTried` 的 key 是 `工具名:小写路径`，实际模型步骤执行后清空。

### 7.3 一次回复多个工具调用

1. `parseModelOutput()` 返回 `calls[]`（多个 `<tool_call>` 块或一个数组）。
2. Agent 先把所有 call 逐一 `normalizeCall()`。只有全部成功才把 `normalized` 赋给 `pendingCalls`；如果中途发现未知工具/参数结构错误，整批丢弃，`formatRetries++`，提示模型修正，**此前已归一化的调用也不会执行**。
3. `pendingCalls.shift()` 按解析顺序逐个执行。每个调用可以是不同工具；若其中一步需审批，循环在该步等待，后续步骤继续保持 pending，批准/拒绝后再继续。
4. 正常走完一个调用处理（成功、失败、被拒、被拦截、准备失败）都会 `stepsUsed++`；每步结束后 `_nextStepGuidance()` 于下一轮模型调用时生效（等待队列中还有 pending 时不会提前构建消息）。取消/未捕获异常则立即结束本轮，不再继续。
5. 若工具步骤正常失败/被拒/被拦截，循环继续处理 pending 中的下一个；若发生未捕获异常或用户取消/服务关闭，本轮立即结束，剩余 pending 不再执行（不会为每个剩余调用生成单独步骤/提示；取消或错误仍有本轮的总 notice）。
6. 没有“调用了多个工具就免计步数”的优惠；默认 `maxSteps=12` 表示本次用户消息最多处理 12 个模型发起的工具步骤（不是 12 轮模型调用，也不含 auto Read/finalizer）。

### 7.4 上限到达时的精确行为

循环顶部（`while` 开头）先检查 `stepsUsed >= settings.maxSteps`，**在取出下一个 pending 调用之前**：

- 把剩余的 `pendingCalls` 全部 `splice(0)`，不执行；
- 追加 `warn` notice：
  ```text
  已达到单轮最多 N 个工具步骤，任务在这里暂停。可以发送“继续”接着做。
  ```
  若存在未执行调用，追加：“模型请求的剩余 K 个工具调用没有执行：Read、Edit。”；
- 调用 `_finishWithFinal(thread, run, null, note)`：
  - 若本轮没有任何成功步骤 → 直接 `finalFallbackFromSteps()` 确定性回答，不再请求模型；
  - 若已有成功步骤 → `_generateFinal()` 最多两次（通常一次成功）生成最终回答；若存在被跳过的调用，`note` 会被放入 finalizer 的用户消息（`重要提示：…没有执行，不要声称它们已经完成。`）；
  - 注意：**不会再多发一次普通 Agent 请求让模型自行决定“已完成”**；到上限就进入 finalizer 总结。测试在 `maxSteps=2`、两次 Read 后观察到 3 次模型请求 = 2 次工具调用请求 + 1 次 finalizer。
- 如果恰好是在最后一个 pending 调用执行完后达到上限（没有剩余 pending），同样会进入 finalizer，但 notice 不带“剩余 K 个”后缀，也没有 finalizer note。
- 用户随后发送“继续”是新 turn；旧 pending 调用不会被自动补发，模型需要根据历史重新计划。历史中包含上一轮的最终 `assistant` 文本和更早的完成轮对，但**不会**包含上一轮的工具步骤记录或旧 pending 调用；原始未执行调用也不会作为已执行结果进入。

示例：

- `maxSteps=1`、模型一次要求 `Read(a.txt)` + `Read(b.txt)`：只执行 `a.txt`；notice 报剩余 1 个 `Read` 未执行；finalizer 收到不可声称完成的 note；`tool` 事件只有一个。
- `maxSteps=5`、模型连续 5 次成功调用后还想继续：第 6 次循环顶部触发上限；若第 5 步之后没有 pending，加普通上限 notice；finalizer 总结已有 5 步记录。
- `maxSteps=1`、模型先 `Edit` 一个未读文件：先自动 Read（`auto:true`，不计步），再执行 Edit（计 1 步）；随后触发上限并 finalizer；`tool` 事件为 `[Read(auto), Edit]`。自动补读不会导致 Edit 被跳过。

### 7.5 重复调用、写后继续与停顿恢复

- **重复成功**：同一轮可以多次 `Read`/`ListFiles`/`PowerShell` 等同一参数；每次都会实际执行并计入步数；旧的“重复步骤”notice/拦截不存在。
- **重复失败**：同一失败调用可重复尝试到上限；不按签名提前停止。测试覆盖 3 次失败 Read + 1 次成功 Read，4 个步骤全部执行。
- **多调用写后继续**：`Write` 成功后会收到 reminder，允许继续；测试中 `Write` → `Read` 同轮执行并最终回答。修改成功不会自动收尾，也不会阻止模型继续修改。
- **权限仍每一步生效**：重复调用不代表绕过审批；同一 PowerShell 在 review/workspace 下每次仍要确认；同一文件每次 Write/Edit 仍检查先读与哈希；每次 denied 仍记录为用户拒绝。
- **被拒绝后**：`_nextStepGuidance` 明确提示“不要再次请求同一操作”，但服务端没有按签名封禁；模型若再次发起，仍需用户审批/模式允许。这是“不重复拦截”政策的直接结果，需要用户留意。
- **为什么这样设计**：2B 模型在写完文件后常需要再次 `Read` 核对，或第一次工具失败后需要原样重试；强制拦截成功/失败重复会打断这些合理流程。代价是模型可能陷入重复循环，依赖 `maxSteps` 和用户停止兜底。

---

## 8. Skills 机制、示例与存储

### 8.1 什么是 Skill、存在哪里

Skill 是用户保存的可复用 Markdown 操作说明（格式、步骤、检查清单等）。它**只是提供给模型的文本**，不是插件、脚本、工具定义或权限载体。存放位置：

```text
<dataDir>/skills/<id>/SKILL.md
```

源码模式 `<项目根>/data/skills/…`，桌面模式 `%LOCALAPPDATA%\PotatoAgent\data\skills\…`。Skills 是全局的，不随工作区切换；切换工作区不会清空或移动 Skills。文件工具不能访问 `dataDir`，所以模型不能通过 Read/Write/Edit/Delete 修改 Skill 文件；只能由用户通过 UI/HTTP API 或外部编辑器（以及经批准/trusted 的 PowerShell）修改。

`SKILL.md` 由简单 frontmatter + Markdown 正文构成：

```markdown
---
name: 周报整理
description: 把零散的工作记录整理成清晰、可交付的周报
---

## 何时使用
当用户给你一堆零散记录并希望整理成周报时使用。

## 步骤
1. 通读材料，缺少的信息标出来，不要猜测。
2. 按“本周完成 / 进行中 / 风险与阻塞 / 下周计划”归纳。
```

仓库里的可导入示例是 `examples/skills/weekly-review/SKILL.md`：`name: weekly-review`、一句英文说明，正文是英文的周报整理步骤与输出格式。前端“填入示例”按钮使用的是内置 `会议纪要整理`；它们都只是种子内容，不是自动加载的 Skill。

### 8.2 frontmatter 解析、序列化与校验

`parseFrontmatter(raw)` 是**单个文件的轻量解析器**，不是完整 YAML：

- 去除 BOM，`\r\n` 归一为 `\n`；仅当文本以 `---\n` 开头时，查找其后的第一处 `\n---` 作为头结束；两者之间的行用 `^([A-Za-z_][\w-]*):\s*(.*)$` 解析，字段名限定 ASCII 标识符；不支持多行值、数组、嵌套对象、注释等通用 YAML。
- 值去除首尾空白；若整体被双引号/单引号包裹，尝试 `JSON.parse`（双引号）或去掉单引号并把 `''` 还原为 `'`；解析失败则简单去掉外层引号。字段重名后者覆盖。
- `body` 是头结束后的第一段换行之后的全文；没有合法 frontmatter 时 `fields:{}`、`body` 为全文。`skillFromMarkdown(raw, fallbackName)` 取 `fields.name` 或 fallback、`description`、`body.trim()`，用于 API 导入。
- `serializeSkillFile({name, description, content})` 每次写 `---`、`name: JSON.stringify(name)`、`description: JSON.stringify(...)`、`---`、空行、`content.trim()` 归一为 LF、末尾换行。**不序列化额外字段**；手写在 frontmatter 里的其他字段在保存后会丢失（当前只支持 name/description/content 三个概念）。
- `parseFrontmatter` 是纯函数，被 `SkillsService` 与 API 导入使用；前端还实现了同逻辑的 `parseSkillMarkdownClient()` 用于导入预填。

`SkillsService._validate()` 的规则：

| 字段 | 规则 |
|---|---|
| 名称 | trim 后非空；≤60 字符；不能含路径分隔、通配、引号、尖括号或竖线等符号（反斜杠、斜杠、冒号、星号、问号、双引号、尖括号、竖线），也不能含控制字符（`\u0000-\u001f`）。 |
| 一句话说明 | 压缩空白、trim；≤240 字符；为空时创建时自动用 `oneLine(content, 100)` 生成；读取旧文件为空时 `_read()` 用 `oneLine(body, 120)` 兜底。 |
| 内容 | 归一 LF 并 trim；非空；≤30,000 字符。 |

`_read(id)`：只认 `skills/<id>/SKILL.md`；解析 frontmatter；`fields.name || id`；`description || oneLine(body,120)`；content 为 body.trim；`createdAt` 取文件 `birthtime.toISOString()`、`updatedAt` 取 `mtime.toISOString()`。文件缺失返回 `null`。

其他服务规则：

- **最多 50 个 Skill**（仅在 `create()` 入口检查；`update()` 不新增数量）；创建时名称大小写不敏感唯一（重复 409）；更新时与其他 ID 查重。
- **ID**：`slugBase(name)` 做 NFKD 去重音、小写、非字母数字转 `-`、截到 36，至少 `skill`；`_nextId` 冲突时追加 4 位随机十六进制，最多尝试 20 次，最后退回 `skill-<10hex>`，整体截到 50。只允许 `/^[a-z0-9][a-z0-9-]{0,49}$/`；中文名称通常得到 `skill` 或 `skill-xxxx` 形式 ID。
- **查询**：`get(key)` 先 trim；若 key（小写后）符合 ID 格式，先按 ID 读取（**ID 匹配优先于名称**）；否则按名称大小写不敏感匹配。`list()` 按 `name.localeCompare(..., 'zh-CN')` 排序；`summaries()` 去掉 `content` 并加 `size`（字符数）。
- **写入**：`_write` 在 `skills/<id>/` 创建临时 `SKILL.md.<pid>.<rand>.tmp` 后改名覆盖；整个目录由服务管理；`remove()` 递归删除该 Skill 目录。
- **删除/更新**：不存在的 ID 404；无效 ID 404；重名 409。没有“正在使用时锁定”的机制（§8.5）。

### 8.3 CRUD、导入与 UI

HTTP API（需要 token）：

- `GET /api/skills` 返回完整数组（含正文）；`bootstrap.skills` 是摘要（无正文，有 `size`）。
- `POST /api/skills` 两种形式：
  - 结构化 `{name, description, content}` → `create()`；
  - `{markdown, filename?}` → `skillFromMarkdown(markdown, filename 去扩展名或“导入的 Skill”)` → `create()`；201 `{skill}`。
- `PUT /api/skills/:id` 接受可选 name/description/content，未提供的沿用旧值；200 `{skill}`。
- `DELETE /api/skills/:id` 返回 `{ok:true}`；没有活动 run 锁。
- 最大请求体 1.5 MB；超长 Skill 内容由 `_validate()` 以 30,000 字符拒绝。技能不存在、重名、校验失败都会转成 `{error:{code,message}}`（大多 code 为 `request_failed`，状态 400/404/409）。

UI（`app.js` 的 Skills dialog）：

- 打开时先显示已有列表摘要，再 `GET /api/skills` 拉全文；列表显示名称、说明、编辑选中态、字符数、删除按钮；没有 Skill 时显示空态插画。
- 编辑表单：名称、说明、Markdown 内容、`x / 30,000` 计数、保存修改/保存 Skill、取消编辑、删除、新建、填入内置示例。
- 导入：选择 `.md/.markdown/.txt` 文件（accept 含 text/markdown、text/plain），前端限制文件 ≤120 KB，读为文本后若总字符 >30,000 提示；用 `parseSkillMarkdownClient()` 拆出 name/description/body 填入新表单（不会直接保存），用户确认后 `POST` 结构化数据。UI 的 `handleSkillFile()` 用文件名（去扩展名）补缺省名称。
- 删除前 `confirm("删除 Skill …？这不会影响已经保存在对话里的结果。")`；当前正在运行的任务不会因此暂停。若删除的是正在加载的 Skill，后续轮次/调用中的解析可能找不到它（见 §8.5）。
- 保存成功会重新拉取列表并更新编辑状态、侧栏计数；`state.boot.skills` 也更新摘要。

### 8.4 模型如何看到并加载 Skill

1. **目录阶段（每次普通 Agent 模型调用）**：`buildAgentMessages()` 每次调用 `skills.list()`，把 `name + description`（description 经 `oneLine(...,160)`）放进系统提示 `# 七、Skills`。即使不加载，模型也知道有哪些 Skill 及用途；没有正文。
2. **调用 LoadSkill**：模型发出 `<tool_call>{"name":"LoadSkill","arguments":{"name":"…"}}</tool_call>`。`ToolService.prepare('LoadSkill')` 用 `SkillsService.get()` 按 ID/名称查找；失败会列可用名称。成功则 `args.name` 规范为该 Skill 的 `name`。
3. **工具结果**：`execute('LoadSkill')` 返回 `{ok:true,name,description,content: truncate(skill.content, 9000)}`，工具事件/模型消息记下它；**正文最多 9,000 字符**。`LoadSkill` 成功计入 `maxSteps`，成功不自动结束本轮。
4. **后续系统提示注入**：本轮后续每次 `_runTurn()` 进入“无 pending 调用”分支调用 `_chat()` 时：
   - `_loadedSkillsForTurn(thread, turnId)` 扫描本轮所有 `type:"tool"`、`name:"LoadSkill"`、`status:"success"` 的事件；用事件里记录的 **名称** 再查当前 `SkillsService.get()`（所以会拿到最近编辑后的正文）；按 `skill.id` 去重；返回按加载事件顺序的 Skill 列表；
   - `buildAgentMessages({..., loadedSkills})` → `buildSystemPrompt` 在基础规则之后追加 `# 八、已加载的 Skill 全文（必须严格遵守）`，每个 Skill 是 `## 名称` + 当前完整内容（最多 30,000 字符/个）。**所有**本轮成功加载的 Skill 都会持续附带，直到本轮结束；下一轮（新用户消息）从空开始，需要重新 LoadSkill；
   - 因此：从加载后的“下一次普通 Agent 模型调用”开始，系统提示有全文；同一轮若模型继续调工具，后续调用仍带全文。如果 LoadSkill 就是最后一个调用、随后直接结束/走 finalizer，则没有后续普通调用可注入（finalizer 边界见 §8.5）。
5. **空名称自动补全**：当 `normalizeCall` 后的 `LoadSkill.args.name` 不是非空字符串（例如 `LoadSkill {}`），Agent 在本轮中先调用 `inferSkillNameFromTask(userText, skills.list())`：
   - 任务文本小写后包含某 Skill 的完整名称或完整 ID（小写）→ 取**名称最长**的匹配；
   - 若只有一个 Skill，且任务文本包含英文 `skill` 或中文“技能” → 选它；
   - 成功则补全 `args.name`，追加 `info` notice：“已根据任务自动补全 Skill 名称：X。”；然后按正常路径 LoadSkill。
   - 若无法推断，仍按空名称调用 `prepare()` → `ToolInputError`，生成失败步骤并计入 `maxSteps`。它只补**空名称的 LoadSkill**，不会自动替模型选择并加载 Skill，也不会阻止模型错误加载。
6. **成功加载后的提示**：`_nextStepGuidance()` 给模型的 reminder 是“Skill 已成功加载，完整说明已经放在系统提示和上面的工具结果里。请按它的说明继续完成用户任务；需要时可以继续调用其他工具，完成后直接回答。” 这会把模型从“必须立刻最终作答”引导到“可继续工具/可直接回答”。

### 8.5 重要边界、遗留路径与失败模式

- **Skill 不是安全边界**：不能增加工具、改变权限、跳过审批或访问工作区外文件。它的内容可能要求模型做危险操作，但真正执行仍需当前模式/审批/硬安全阀。系统提示要求 Skill 不得覆盖安全规则；这属于提示层防线，**不是**服务端指令隔离。不要把不可信文本保存为 Skill 后在 trusted 模式使用。
- **正文注入只覆盖普通 Agent 调用**：`buildFinalizerMessages()` 使用独立的 system/user，不接收 `loadedSkills`；当因 `maxSteps`、格式失败、伪造执行等进入 finalizer 时，系统提示没有 Skill 全文。finalizer 的记录里 LoadSkill 工具结果也被 `stepRecordForPrompt` 截到最多 1,600 字符（compact 900）。所以 Skill 的精细格式/长篇约束在 finalizer 路径可能丢失；这是当前的重要限制。若想保证 Skill 生效，避免触发上限/格式重试，并在正常答复前确认模型已加载。
- **工具结果与系统全文不同步**：LoadSkill 的 `modelContent.content` 永远截到 9,000；完整内容依赖后续系统提示。若 LoadSkill 是达到 `maxSteps` 前的最后一步，马上进入 finalizer，则 finalizer 可能只看到 1,600 字符的记录，完整 Skill 不再注入。Skill 超过 9,000 字符时，第一次工具结果本身也不完整。
- **紧凑重试不缩 Skill**：`compact` 只压历史与当前轮工具结果，不裁剪 `loadedSkills` 或系统提示。加载多个 30k Skill 可能让上下文更易超限且紧凑重试无效。
- **运行中修改**：`SkillsService` 没有运行锁。成功 LoadSkill 后，`_loadedSkillsForTurn()` 每次都用事件中的旧名称去查当前 Skill：
  - 若运行中**改内容**、名称不变 → 后续注入使用新内容；之前请求的历史不可改；
  - 若运行中**改名** → 旧名称查不到，后续不再注入（即使内容还在），直到模型重新加载新名称；
  - 若运行中**删除** → 后续不再注入；LoadSkill 工具结果仍在历史事件里；
  - 在普通调用之间新建/编辑 Skill 会影响下一轮系统提示里的目录；正在进行的这一批调用已构建的消息不受影响。
- **`buildLoadedSkillMessages()` 是遗留导出**：它构造“已加载 Skill 的独立作答”两条消息，但当前 `agent.mjs` 没有导入/调用它；`skill` purpose 也无生产路径。不要据此认为加载后必然另起一次 Skill 作答——当前实际是后续普通调用系统提示注入。
- **模型可能不加载/不遵守**：目录看得见不代表模型会调用 LoadSkill；2B 模型可能忽略格式要求、加载错误名称或只回复部分内容。应用保证加载链路与注入链路是确定的；不保证模型行为。live smoke 对 Skill 场景只断言“真实加载 + 回答与内容相关”，不保证固定格式。
- **提示注入**：Skill 正文被原样写入 system prompt（位于安全规则之后但仍是模型上下文）；恶意 Skill 可试图指示模型泄露/越权。安全权限仍由工具层执行，但模型可能生成危险计划，用户需在审批/模式层拦截。PowerShell 可以访问 `data/skills`（绕过 dataDir 文件工具限制），所以尤其不要在不理解内容时把 Skill 与 trusted PowerShell 组合。

### 8.6 示例清单与相关测试

| 示例 | 位置/来源 | 特点 |
|---|---|---|
| 英文周报整理 | `examples/skills/weekly-review/SKILL.md` | `name: weekly-review`；英文 description/正文；四段式周报、Items to Confirm；可用 Skills 导入。 |
| 会议纪要整理 | `public/app.js` 的 `SKILL_EXAMPLE` | “填入示例”按钮使用；名称 `会议纪要整理`；中文步骤、待办表格格式；只在前端内存，保存后才写入磁盘。 |
| README 周报整理示例 | `README.md` 的 Skills 节 | 展示 `--- name/description ---` 中文格式；与上面的示例不冲突。 |
| 默认工作区 | `workspace/notes.txt`、`workspace/README.md` | 不是 Skill，只是任务练习材料；桌面首次启动可能复制为 seed。 |

测试覆盖（§9）：

- `skills.test.mjs`：CRUD、frontmatter（CRLF、引号、无 frontmatter）、导入解析、大小/名称校验。
- `agent-http.test.mjs`：Skills API 创建/更新/删除；验证运行/审批期间设置/模式被锁，但 Skills 更新在空闲时正常；自动 Skill 名称推断 + 后续系统提示包含 Skill 正文（`requests[2].messages[0].content` 含 `## 要求`）。
- `tools.test.mjs`：LoadSkill 返回内容、未知名称报错。
- `live-smoke.mjs` 场景 5：真实模型加载「回答格式」Skill 并生成回答（`docs/LIVE_TEST_REPORT.md` 记录了一次从 `LoadSkill {}` 自动补全名称的旧运行）。

---

## 9. 测试体系

> 本次文档工作没有执行任何测试；以下计数来自当前 `test/unit` 源码中的 `test(...)` 声明。README 记载当前为“52 项”，`docs/LIVE_TEST_REPORT.md` 的 “33 / 33” 是 2026-12-17 的旧记录。本轮流式改动对应的测试也包含 `test/unit/streaming-budget.test.mjs` 与 `test/streaming-ui-smoke.mjs`。

### 9.1 测试入口与命令

| 命令/脚本 | 实际入口 | 前置条件 | 说明 |
|---|---|---|---|
| `npm test`（或 `node --test test/unit`） | `package.json` 的 `test` | Node ≥22；Windows PowerShell 可用（PowerShell 测试） | 确定性单元/集成测试，共 **52 个 `test(...)`**；不需要真实 LM Studio 或 Edge；`build-desktop.ps1` 默认也会运行它。 |
| `node test/streaming-ui-smoke.mjs` | 独立脚本（**package.json 没有对应 script**） | Node ≥22、Microsoft Edge、能启动 headless Edge/CDP | 用假 LM Studio 验证真实前端流式 UI、自动展开、focus/scroll、分开的 token 计数；生成临时截图。 |
| `npm run test:live` | `node test/live-smoke.mjs` | LM Studio、目标模型已加载、Edge 不需要 | 6 个真实 LM Studio 场景，使用系统临时目录作数据/工作区，不碰项目 `workspace/` 与 `data/`。 |
| `npm run test:desktop` | `node test/desktop-smoke.mjs` | 已构建的 `dist/PotatoAgent/PotatoAgent.exe`、WebView2 Runtime、Edge CDP、LM Studio、模型已加载 | 启动打包 exe，隔离 appdata/workspace，CDP 检查页面、真实任务、状态落盘、关闭后后端清理。 |
| `node test/unit/helpers.mjs` | — | — | 仅导出 helper，不是测试入口。 |

辅助环境变量：

- live：`LM_STUDIO_URL`（默认 `http://127.0.0.1:1234`）、`LM_STUDIO_MODEL`（默认 `claude-toolcall-slm-2b-safetensors`）。
- desktop：`POTATO_DESKTOP_EXE` 覆盖 exe 路径；测试自己设置 `POTATO_APP_DATA_DIR`、`POTATO_APP_WORKSPACE_DIR` 与 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`（临时 CDP 端口）。
- 注意：`forLaunch` 的 `start.cmd` 不跑测试；`build.cmd` 默认在发布前跑 `node --test test/unit`，失败会中止；`-SkipTests` 跳过，`-NoZip` 跳过分发 ZIP。当前没有 CI 配置文件，也没有 UI smoke 的 npm script。

### 9.2 单元/集成测试（52 个）

| 文件 | 数量 | 主要覆盖 |
|---|---:|---|
| `test/unit/agent-http.test.mjs` | 12 | HTTP token 保护、CSP、bootstrap 模型发现；Read 主流程与干净 transcript；review 审批/拒绝/批准；workspace 自动文件但 PowerShell 仍审批；重复成功 Read；参数错误作为失败步骤；未读 Edit 自动补读；`replace_all` 自动修正；伪造执行拦截 + 空 LoadSkill 名称推断 + 后续系统提示含 Skill 全文；等待审批时取消；Skills API/设置校验/忙碌时禁止改设置和模式；启动恢复取消旧等待步骤并标流中断。 |
| `test/unit/lmstudio.test.mjs` | 4 | 8 秒延迟响应不被默认超时打断；推理连接断一次后重试成功；两次断线报 `request_interrupted`；主动取消不重试。 |
| `test/unit/powershell.test.mjs` | 5 | `sanitizeEnv` 去秘密/应用变量；允许普通命令、拦截灾难命令与语法错误；真实 PowerShell 的 cwd/UTF-8 输出/环境隔离；非零退出与超时杀进程树；被拦截命令不执行后续命令。 |
| `test/unit/protocol.test.mjs` | 6 | 规范单调用；`tool/args` 变体/数组/代码围栏；实换行和尾逗号；块外文本与坏块；缺结束标签但 JSON 完整；单引号 JSON-ish 与平衡 JSON 提取。 |
| `test/unit/skills.test.mjs` | 3 | Skills CRUD/ID/去重/摘要；frontmatter CRLF/引号/无头解析与序列化往返；名称/内容/大小校验。 |
| `test/unit/streaming-budget.test.mjs` | 15 | 流式 reasoning/content 增量与分项 usage；跨块 `<think>`；Agent HTTP 可观察到 live reasoning/partial content 及预算字段；单路预算输出可 >单路；Write 成功不结束且长回答不被旧上限截断；多工具调用同回复全部执行并计数；重复成功到 `maxSteps`；重复失败不提前停止；取消流保留部分；无结束标记的流被拒绝；Agent 保留部分并报错；自动补读不占步数；maxSteps 溢出跳过调用并通知 finalizer；reasoning 超单路预算标记。 |
| `test/unit/tools.test.mjs` | 7 | 别名与参数归一化/审批矩阵/callSignature；Write/Read/Edit/Delete 全流程；Edit 先读/多次匹配/replace_all；review 审批与 trusted 外写、dataDir/越界拦截；Delete 先读与目录拒绝；Read 分页、ListFiles 深度/跳过/.git/符号链接/（条件）junction；LoadSkill 与未知名称。 |

值得注意的测试设计：

- **不调用真实模型**：所有 Agent/LMStudio 行为由 `test/unit/helpers.mjs` 的 `startFakeLM()` 提供；测试是确定性的，不依赖 LM Studio 是否启动。唯一依赖真实 Windows PowerShell 的是 `powershell.test.mjs`（会实际运行安全命令与超时）。
- 测试的“HTTP 安全”断言检查首页 meta token、CSP `frame-ancestors 'none'`、无 token 的 `/api/bootstrap` 401、bootstrap 模型发现/limits、3 个模式、未知 API 404；没有启动浏览器。
- 测试有少量时间窗口（流事件延迟几十毫秒、等待审批状态轮询）；`waitFor()` 默认 8 秒超时，流式/审批用例常用 5–8 秒。CI 过慢时这些时序用例可能需放宽，当前未看到 flaky 记录（本次未运行）。
- 单元测试里写工作区/数据的文件全部在 `os.tmpdir()` 下的临时目录；`createHarness()` 关闭时删根目录；live/desktop smoke 同样使用临时目录。它们**不会**读写用户的 `%LOCALAPPDATA%\PotatoAgent\data`（desktop 测试用隔离 appdata env）或源码模式真实 `data/`。

### 9.3 假 LM Studio 与 `char = token`

`test/unit/helpers.mjs` 的 `startFakeLM()` 在 `127.0.0.1:0` 启动真实 `node:http` 服务：

- `GET /api/v1/models` 返回固定 `fake-model`、已加载实例与 `context_length:8192`。
- `POST /v1/chat/completions` 读取 body 并记入 `requests[]`；`queue` 先进先出。队列项可为字符串（当 content）或脚本对象。队列空时返回 500 JSON（明确错误）。
- 脚本字段：`content`、`reasoning`、`chunks`（每项 `{channel:"reasoning"|"content", text, delayMs}`）、`reasoningChunkSize`/`contentChunkSize`（按字符切块）、`chunkDelayMs`/`delayMs`/`initialDelayMs`/`finishDelayMs`、`finishReason`、`closeWithoutFinish`、`reasoningField`（`reasoning_content` 或 `reasoning`）、`honorMaxTokens:false`、`reasoningTokens`/`outputTokens`/`promptTokens`/`usage` 覆盖。
- **char = token 设计**：假服务默认把一个 UTF-16 code unit 当一个 token。它按请求的 `max_tokens` 对拼接后的 reasoning+content 字符流做截断（`applyFakeTokenBudget`）：先 reasoning 再 content，超出就截断当前块并在末尾 `finish_reason:"length"`；`honorMaxTokens:false` 可关闭。`buildFakeUsage()` 默认 `reasoning_tokens = reasoningText.length`、`output_tokens = contentText.length`、`completion_tokens = 两者之和`、`prompt_tokens=120`，并写入 `completion_tokens_details.reasoning_tokens`；可被脚本覆盖。
- `stream: true` 时返回 `text/event-stream; charset=utf-8`：先发 reasoning/content delta（`choices:[{delta:{...},finish_reason:null}]`），再发 finish_reason 块、`choices:[]` 的 usage 块、`data: [DONE]`；可延迟/提前关闭（无结束标记）。`stream` 不为 true 时返回普通 JSON，用于旧式回退测试。
- `createHarness({files, token})`：临时 `workspace/` 与 `data/`，写入 seed 文件；启动 fake LM；`createRuntime({rootDir, dataDir, workspaceDir, port:0, token, silent:true})`；默认把设置改成 `baseUrl=fake.url`、`model=fake.model`、`temperature=0`、`maxOutputTokens=400`、`maxSteps=8`；`runtime.listen({port:0})`；`api(path, {method, body, auth})` 与 `waitFor()`。测试需要时再 `runtime.updateSettings()` 改写。

### 9.4 可选流式 UI smoke（Edge CDP）

`test/streaming-ui-smoke.mjs` 是当前唯一直接驱动真实浏览器 DOM 的流式测试，不依赖真实模型或打包：

1. 在固定 Edge 路径（`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe` 或 `C:\Program Files\...`）启动 headless Edge，临时 `--user-data-dir`、临时 CDP 端口，通过 Node 全局 `WebSocket` 连接 CDP。
2. 使用 `createHarness()` 的 fake LM；导航到真实前端；把 setter/事件输入到 `#prompt`，点击发送。
3. 测试 LM 分块返回：前三段 reasoning（80 ms 间隔）+ 三段 content（300 ms 间隔）+ finishDelay 400 ms；测试循环断言：
   - 出现 `.model-card.streaming` 且自动 `open`；思维链/正文都存在“尚未完成”的局部文本；
   - 流式期间聚焦 `.model-head` 并点击可折叠（`closed:true`、焦点保留），300 ms 后节点仍连接、焦点仍在、仍在 streaming，再次点击重新打开；
   - 用户消息节点稳定性（同一 DOM 节点）与 `.event-user`/`.model-body` 计算透明度 ≥0.95（验证无淡出）；
   - 最终 `.model-thought` 精确等于 reasoning、`.model-raw` 精确等于 answer、assistant Markdown 含完整回答；
   - 卡片页脚含 `思维链 tokens：N / 400` 与 `输出 tokens：N / 400`，`max-height` 为 `none`；
   - 完成后再次点 `.model-head`：关闭/重开不影响滚动位置、焦点和 `aria-expanded`；
   - 全程无 console.error/异常/CSP 错误。
4. 截图写到 `os.tmpdir()`（`potato-live-streaming.png`、`potato-live-final.png`），结束关闭 Edge/harness 并清理 profile。

前置条件：Microsoft Edge 存在于上述路径；脚本是手工运行，`npm test` 不会执行它。它也不验证聊天设置、Skills UI 等其它页面功能（那些由旧 live 报告中的浏览器手工验证 / desktop smoke 部分覆盖）。

### 9.5 live smoke（真实 LM Studio，6 场景）

`test/live-smoke.mjs`：

- 读取 `LM_STUDIO_URL`/`LM_STUDIO_MODEL`；先 `listModels` 确认模型存在且 `loaded`；再用 `chatCompletion` 发“只回复：ok”的预热请求（`maxTokens:256`）确认聊天端点可用。
- 在 `os.tmpdir()` 建临时 `data/`、`workspace/`（`notes.txt` 采购清单、`README.md`），`createRuntime` 固定 token、监听随机端口；设置 `maxOutputTokens:650`、`maxSteps:12`、`temperature:0.05`。
- 6 个场景：
  1. review：只读 `notes.txt`，要求 Read 成功（所有步骤均为 Read/success）、最终回答含“苹果”、文件不变。
  2. review：把 notes.txt 中“苹果”都改成“橙子”；等待 `waiting_approval`，确认预览是 diff、增删均 >0、批准前文件未变；批准后文件无“苹果”含“橙子”、步骤 success。
  3. workspace：新建 `hello.txt` 自动执行，无审批，文件含“你好，Potato”。
  4. workspace：PowerShell 列目录仍需等待确认，预览为 command 且 warning 含“不受工作区沙箱限制”；批准后执行，最终回答含 notes/README。
  5. Skills：运行中创建「回答格式」Skill，任务让模型加载并按其格式回答；断言存在成功 LoadSkill，最终回答匹配 `/Potato Agent|已按格式完成/`（**不保证严格格式遵守**，见注释）；结束后删除 Skill。
  6. review：拒绝创建 `reject-test.txt`，确认等待审批 → reject → 文件不存在、步骤 denied。
- 失败立即抛错中止后续；最多等待空闲 95 秒、等待审批 65 秒（2B 模型可能慢）；每个场景记耗时。结束清理 runtime 与临时根目录。脚本自己 `process.exit` 防止挂起。
- 该 smoke 验证后端/真实模型的端到端行为；它不是 UI 测试，也不直接断言流式 `model` 事件或预算字段（那些由 `streaming-budget`/UI smoke 覆盖）。

### 9.6 desktop smoke（打包 exe + WebView2 + 真实模型）

`test/desktop-smoke.mjs` 必须先在项目根完成构建（`build.cmd` 或等效发布）；默认 exe 为 `dist/PotatoAgent/PotatoAgent.exe`，可用 `POTATO_DESKTOP_EXE` 指向解压后的包：

1. 在临时目录建隔离 `appdata`、`workspace`；用 `spawn(EXE, [], env)` 启动，注入 `POTATO_APP_DATA_DIR`、`POTATO_APP_WORKSPACE_DIR`、`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<临时端口> --remote-allow-origins=*`。
2. 轮询 CDP `/json/list` 找到 `http://127.0.0.1:<随机端口>/` 的 WebView2 page；连接 `Runtime`/`Log` 并监听异常/console error。
3. 断言页面 `readyState=complete`、欢迎页可见、3 个 `.mode-btn`（人工审查/工作区内修改/完全信任）、3 个 starter card、标题含 Potato Agent、无水平溢出、`/api/health` OK、`lm-label` 匹配“LM Studio 已连接”。
4. 断言首次启动复制了 `notes.txt`/`README.md` 到隔离工作区且日志 `logs/server.log` 存在；点击第一张卡片，等待真实模型 Read 与 assistant 回答（含“苹果”）、工具状态“已完成”、线程数 1、发送按钮恢复、无 console/runtime issues。
5. 检查隔离 `appdata/data/state.json`：`settings.workspace` 是隔离工作区、1 个线程、存在成功 Read 的 tool 事件；确认不写开发者 `data/`。
6. 关闭：通过 PowerShell `Get-Process($pid).CloseMainWindow()` 发 WM_CLOSE；10 秒内退出；再请求旧 `/api/health` 应不可达；日志含 `Backend healthy at http://127.0.0.1:` 与 `Desktop window closed; stopping bundled backend.`；清理临时目录。
7. 若 exe 不存在直接报错退出；异常路径 taskkill 强制清理、关闭 CDP、删临时目录（带重试）。

这个 smoke 依赖真实 LM Studio、WebView2 Runtime、Edge CDP 参数；它不验证流式 UI（desktop test 点完任务只看最终 DOM）或所有设置 UI。当前 `dist` 的构建时间早于本轮源码（§1.6/§10），要验证当前流式实现必须先重建。

### 9.7 覆盖、缺口与维护建议

- **覆盖较好**：确定性协议解析；工具别名/参数；路径越界/数据目录/（条件）junction；先读后改/哈希/审批/取消/重启恢复；PowerShell 真执行 + 静态规则 + 超时/环境；Skills；本次新增的 SSE/思维链/usage/单路预算/重复调用/多调用/maxSteps 跳过/自动补读计数/finalizer note；流式 UI 的自动展开/焦点/滚动/token 页脚。
- **未覆盖或需环境依赖**：真实模型的准确率、Skill 格式遵循；真实 LM Studio 对 `reasoning_tokens` 明细的稳定性；真实 tokenizer 与 `max_tokens` 行为；所有 PowerShell 绕过/误报；多窗口/多浏览器标签；非回环 `POTATO_HOST` 暴露；state 损坏恢复/大状态性能；旧 state 的兼容迁移；模型上传大文件/并发负载；打包版与最新源码的自动一致性。`streaming-ui-smoke` 和 live/desktop smoke 均非默认 `npm test` 的一部分。
- **建议**：改流式/预算/工具政策时同时更新 `streaming-budget.test.mjs`、`streaming-ui-smoke.mjs`、README 与 `desktop/PACKAGE-README.txt`；改构建/分发内容时重建并运行 desktop smoke；把 `docs/LIVE_TEST_REPORT.md` 标成历史或更新为新记录；不要把 `docs` 里的旧 33 项数字写进新测试说明。

---

## 10. 构建、启动与桌面封装

### 10.1 启动方式与脚本

| 方式 | 命令/文件 | 行为 |
|---|---|---|
| 浏览器模式（不自动开浏览器） | `npm start` → `node server.mjs` | 默认监听 `127.0.0.1:4317`；首次会创建 `data/` 与 `workspace/`（如不存在）；不需要 `npm install`。 |
| 浏览器模式（自动开浏览器） | `start-browser.cmd` → `node server.mjs --open` | `--open` 在监听成功后按平台调用 `cmd /c start`、`open` 或 `xdg-open`；失败 pause。 |
| 源码一键桌面启动 | `start.cmd` → `build-desktop.ps1 -ForLaunch` → 启动 `dist\PotatoAgent\PotatoAgent.exe` | 若构建已是最新且所需产物齐全，直接启动；否则自动重建（**不跑测试、不重新打 ZIP**）。失败 pause。 |
| 完整构建 | `build.cmd` → `build-desktop.ps1` | 默认先单元测试，再发布/组装，再生成 ZIP 与 SHA256；失败 pause。 |
| npm 脚本 | `npm run start:desktop`、`npm run build:desktop`、`npm run test*` | 包装上述命令；`test`=单元，`test:live`=live，`test:desktop`=desktop。**没有** `test:ui` script。 |

从源码启动/构建需要 Node.js ≥22、PowerShell 与（桌面构建）**.NET SDK 8+**；首次发布需要 NuGet 还原 `Microsoft.Web.WebView2`。只使用已打包的 exe/ZIP 不需要 Node 或 .NET，但需要系统 WebView2 Runtime。`start.cmd`/`build.cmd` 不是分发包的组成部分——它们只在仓库开发环境使用；分发包里双击 `PotatoAgent.exe`。

### 10.2 `build-desktop.ps1` 的真实构建流程

参数：`-ForLaunch`、`-SkipTests`、`-NoZip`（`build.cmd` 会透传参数）。脚本开头即 `Get-Command node`/`dotnet`，缺失会抛错。

1. **输入路径与增量判断**（`-ForLaunch`）：
   - `$inputPaths` = `server.mjs`、`package.json`、`src/`、`public/`、`workspace/`、`desktop/PotatoAgent.WebView/Program.cs`、`.csproj`、`app.manifest`、`Assets/app.ico`、`desktop/PACKAGE-README.txt`。
   - 仅当 `dist/PotatoAgent/PotatoAgent.exe`、`.build-stamp`、`app/server.mjs`、`node/node.exe` 都存在，且上述输入的最新 mtime ≤ `.build-stamp` 的 UTC 时间 + 1 秒时，判定“已是最新”并直接退出 0；否则继续构建。**不比较** tests、README、启动脚本等；`start.cmd` 本身不进入输入清单。
   - 构建前检查是否有名为 `PotatoAgent` 的进程在运行，存在则报错要求关闭。`-ForLaunch` 的 freshness 检查在进程检查之前（已是最新时直接退出，由单实例 mutex 接管）。
2. **测试**：当不是 `-ForLaunch` 且不是 `-SkipTests` 时，执行 `node --test test/unit`，非零退出即中止（不会走 publish）。`-SkipTests` 或 `-ForLaunch` 跳过。
3. **发布宿主**：清理 `build/desktop/publish`；`dotnet publish desktop/PotatoAgent.WebView/PotatoAgent.WebView.csproj -c Release -r win-x64 --self-contained true`，并传 `PublishSingleFile`、`IncludeNativeLibrariesForSelfExtract`、`EnableCompressionInSingleFile`、`PublishReadyToRun=false`、`DebugType=None`、`DebugSymbols=false`；产物需要 `PotatoAgent.exe`。项目文件本身也设置了这些属性、`net8.0-windows`、WinForms、自包含、`RuntimeIdentifier=win-x64`、`Version=1.1.0`、`FileVersion=1.1.0.0`、`ApplicationIcon=Assets\app.ico`、`AssemblyName=PotatoAgent`、NuGet `Microsoft.Web.WebView2` 1.0.4402.50。
4. **组装** `dist/PotatoAgent`：先删旧目录；复制发布 exe 为 `PotatoAgent.exe`；复制 `server.mjs`、`package.json` 到 `app/`；递归复制 `src/`、`public/` 到 `app/`；把 `workspace/` 复制为 `app/seed-workspace/`；把构建机 PATH 中的 `node.exe` 复制为 `node/node.exe`（并在存在时复制其 LICENSE 为 `node/NODE-LICENSE.txt`）；复制 `desktop/PACKAGE-README.txt` 为 `README.txt`；写 `.build-stamp`（当前 UTC 的 ISO 时间）。
5. **构建信息**：`dist/BUILD-INFO.txt` 写构建 UTC、App version 1.1.0、Node.js 版本（`node.exe --version`）、宿主 .NET 8/WebView2、exe 大小（MB）、用户数据位置说明。
6. **分发打包**（非 `-ForLaunch` 且非 `-NoZip`）：删除旧 zip；用 `System.IO.Compression.ZipFile.CreateFromDirectory(outDir, zip, Optimal, includeBaseDirectory:true)` 生成 `dist/PotatoAgent-win-x64.zip`（顶层是 `PotatoAgent/`）；计算小写 SHA-256 写入 `dist/PotatoAgent-win-x64.sha256`，格式为 `<hash>  PotatoAgent-win-x64.zip`。最后打印 BUILD OK 与路径。

产物结构（正常构建后）：

```text
dist/
├─ PotatoAgent/
│  ├─ PotatoAgent.exe          # .NET 8 自包含单文件 WinForms/WebView2 宿主
│  ├─ app/
│  │  ├─ server.mjs
│  │  ├─ package.json
│  │  ├─ src/                  # 与仓库当前 src 相同
│  │  ├─ public/               # 与仓库当前 public 相同
│  │  └─ seed-workspace/       # 仓库 workspace 的副本（首次启动示例）
│  ├─ node/
│  │  └─ node.exe              # 构建机 PATH 中的 Node 可执行文件（win-x64）
│  │     （同名目录下可选 NODE-LICENSE.txt）
│  ├─ README.txt               # 来自 desktop/PACKAGE-README.txt
│  └─ .build-stamp             # 构建 UTC 时间
├─ BUILD-INFO.txt
├─ PotatoAgent-win-x64.zip     # 可选；-NoZip/-ForLaunch 时可能不存在/是旧的
└─ PotatoAgent-win-x64.sha256  # 可选；随 zip 生成；注意 -ForLaunch/-NoZip 不更新它
```

**当前工作区的构建快照（本次读取时）：** `dist/BUILD-INFO.txt` 写 `Built at (UTC): 2026-12-30 11:08:38`、Node.js `v26.15.0`（bundled win-x64）、宿主 exe 63.2 MB；`dist/PotatoAgent/.build-stamp` 为 `2026-12-30T11:08:38.5420003Z`；`dist/PotatoAgent` 含 `PotatoAgent.exe`、`app/`、`node/`、`README.txt`、`.build-stamp`，另有顶层 ZIP（约 99.5 MB）与 sha256。当前 `src/agent.mjs`、`src/lmstudio.mjs`、`public/app.js` 等源文件的 mtime 约为同日 13:09–13:13 UTC，晚于 stamp，所以现有 `dist` **不包含**本轮流式改动；`start.cmd` 下次会触发重建。`README.txt` 里的“一轮只落盘一次…”也是过时文本（§1.6）。

### 10.3 桌面宿主（`desktop/PotatoAgent.WebView/Program.cs`）如何工作

#### 10.3.1 启动、单实例与路径

- 入口 `Main()` 带 `[STAThread]`，以命名互斥量 `Local\PotatoAgent.WebView.SingleInstance` 实现单实例；第二个实例弹出“Potato Agent 已经在运行…”后退出。启用 `PerMonitorV2` 高 DPI、视觉样式、未处理异常弹窗。
- `DesktopHost.Start()` 以 `AppContext.BaseDirectory` 为基准：要求 `<base>\node\node.exe` 与 `<base>\app\server.mjs` 存在，否则抛出带构建提示的 `FileNotFoundException`。`baseDir` 是 exe 所在目录；安装文件夹移动后结构必须保留。
- `AppDataRoot`：`POTATO_APP_DATA_DIR` 优先，否则 `%LOCALAPPDATA%\PotatoAgent`；`WorkspaceDir`：`POTATO_APP_WORKSPACE_DIR` 优先，否则 `%USERPROFILE%\Documents\PotatoAgent\workspace`（`MyDocuments` 为空时回退 `%USERPROFILE%\PotatoAgent\workspace`）。`WebViewDataDir = AppDataRoot\WebView2`；`LogPath = AppDataRoot\logs\server.log`。
- 首次启动种子逻辑：`SeedFirstRunWorkspace()` 先创建 `WorkspaceDir`；`AppDataRoot\workspace-initialized` 标记不存在时，仅当目标工作区**为空**且有 `app\seed-workspace` 时复制其中文件（不覆盖已有同名文件）；无论是否复制，之后都会写入标记。因此用户后来清空工作区不会被再次自动填回；首次启动时工作区已有文件也不会复制或覆盖，只写标记。
- 日志：`logs\server.log` 以追加 UTF-8（无 BOM、AutoFlush）写入桌面启动头、Node 的 stdout/stderr（stderr 行加 `[stderr] `）、健康检查与关闭日志；启动前若文件 ≥2 MB，轮转为 `server.prev.log`（删旧 prev 后移动）。日志写失败会被 try/catch 吞掉，不阻止应用。

#### 10.3.2 启动内置 Node、健康检查与进程生命周期

- `FindFreePort()` 用 `TcpListener(IPAddress.Loopback, 0)` 找空闲回环端口后释放；`Url = http://127.0.0.1:<port>/`。端口分配与 Node 绑定之间理论上有竞态；失败时 Node 退出，宿主读日志尾部报错。宿主用 `POTATO_HOST=127.0.0.1`，不暴露局域网。
- 用 `ProcessStartInfo` 启动随包 `node.exe`：`WorkingDirectory=<base>\app`、`CreateNoWindow=true`、重定向 stdout/stderr（UTF-8）、参数为 `app\server.mjs`；环境变量显式设置 `PORT`、`POTATO_HOST`、`POTATO_DATA_DIR=<AppDataRoot>\data`、`POTATO_WORKSPACE_DIR=<WorkspaceDir>`。Node 的输出/错误通过 `BeginOutputReadLine()`/`BeginErrorReadLine()` 写日志。
- **Job Object**：Node 启动后 `ProcessJob` 创建 `CreateJobObject`，设置 `JobObjectExtendedLimitInformation.LimitFlags = JobObjectLimitKillOnJobClose (0x2000)`，并 `AssignProcessToJobObject` 把 Node 加入；PowerShell 子进程由 Node 启动，默认继承同一 Job。Job 关闭（宿主异常退出/被杀）时内核终止 Job 内进程，防止孤儿后端。
- **就绪检查**：`HttpClientHandler { UseProxy=false, AllowAutoRedirect=false }`、`HttpClient.Timeout=900ms`；每 140 ms 请求 `Url + "api/health"`，总期限 35 秒。成功写 `Backend healthy at <Url>`；Node 提前退出则抛错并附退出码与最后 14 行日志；超时则附最后 14 行与日志路径。
- **关闭**：`MainForm.OnFormClosing` 调 `_host.Dispose()`：写 `Desktop window closed; stopping bundled backend.`；若 Node 未退出，`_node.Kill(entireProcessTree: true)` 并最多等 3.5 秒；随后释放 Job、HttpClient、日志流。`OnFormClosed` 释放 WebView2 与加载标签；`Main()` 的 `using host`/`finally` 还有兜底 Dispose。Kill 进程树是主动清理，Job 是崩溃/强杀兜底；两者都不代表 Node 一定有机会优雅落盘。

#### 10.3.3 窗口与 WebView2

- `MainForm`：标题 `Potato Agent`，初始 1440×920，`MinimumSize=960×640`，居中，背景米色；先显示“正在启动 Potato Agent…”的 Label，再覆盖 WebView2。
- WebView2 环境：`CoreWebView2Environment.CreateAsync(null, AppDataRoot\WebView2)`，使用独立用户数据目录；导航到宿主分配的内部 URL。加载成功隐藏 Label/显示 WebView；失败时 Label 显示 `WebErrorStatus` 与日志路径。缺失 Runtime 时弹窗说明并给出微软 Evergreen Runtime 链接，然后关闭窗口；其他初始化错误弹窗并附日志路径。
- `ConfigureWebView()`：关闭状态栏、**禁用 DevTools**、允许缩放、允许默认脚本弹窗、默认右键菜单、浏览器快捷键、关闭 WebMessage、启用内置错误页。
- `NewWindowRequested`：一律 `Handled=true`；仅 `http://`/`https://` 的 URI 用 `UseShellExecute=true` 交给系统默认浏览器，其他 scheme 忽略。页面内 `target="_blank"` 的 Markdown 外链因此不会在应用内开新窗。
- `DocumentTitleChanged` 同步页面标题到窗口标题。桌面宿主不注入 token；token 由 Node 生成并内嵌在导航到的 HTML 中。

### 10.4 数据、日志、备份与重置

| 内容 | 源码/浏览器模式 | 桌面版 |
|---|---|---|
| 状态（线程、设置、`knownFiles`、usage） | `<项目根>\data\state.json` | `%LOCALAPPDATA%\PotatoAgent\data\state.json` |
| Skills | `<项目根>\data\skills\<id>\SKILL.md` | `%LOCALAPPDATA%\PotatoAgent\data\skills\<id>\SKILL.md` |
| 默认工作区 | `<项目根>\workspace`（可用 `POTATO_WORKSPACE_DIR`） | `文档\PotatoAgent\workspace`（`POTATO_APP_WORKSPACE_DIR` 可覆盖；首次种子见上） |
| WebView2 配置/缓存 | 不适用（用浏览器自身） | `%LOCALAPPDATA%\PotatoAgent\WebView2` |
| 后台服务日志 | 终端 stdout/stderr（`server.mjs` 不写日志文件） | `%LOCALAPPDATA%\PotatoAgent\logs\server.log`；轮转 `server.prev.log` |
| 首启标记 | 无 | `%LOCALAPPDATA%\PotatoAgent\workspace-initialized` |
| 分发包/程序 | 仓库 | `dist\PotatoAgent`（可放只读目录；数据不写这里） |

- **备份/迁移**：源码模式备份 `<项目根>\data` 与用户的 workspace；桌面版备份 `%LOCALAPPDATA%\PotatoAgent\data` 与 `文档\PotatoAgent\workspace`（WebView2 缓存不必备份）。`state.json` 的 `settings.workspace` 是绝对路径，迁移到另一台机器或目录变化后需在设置里重新选工作区；否则运行时路径无效会报错。
- **重置状态**：先停止应用；备份后移走/重命名 `data/`（源码）或 `%LOCALAPPDATA%\PotatoAgent`（桌面，包含 WebView2/日志/标记；工作区在文档目录，不会一并删）。不要删除 `workspace/`，除非确认里面没有想保留的文件。若仅想重置工作区但保留应用状态，注意 `workspace-initialized` 标记会阻止桌面再次自动复制示例（除非同时删标记并让工作区为空）。
- **卸载**：没有 MSI；删除应用文件夹即可。桌面用户数据/日志/WebView2 缓存在 `%LOCALAPPDATA%\PotatoAgent`，需要时手动备份/清除。ZIP 与 exe 都不含用户数据。
- 数据/日志均为明文；`%LOCALAPPDATA%\PotatoAgent\data` 与日志按敏感数据保护。不要将其提交或分享；本指南没有读取本机这些目录。

### 10.5 环境变量速查

| 变量 | 读取方 | 作用 / 默认 |
|---|---|---|
| `PORT` | `server.mjs` | 优先的监听端口（`Number(...)`；1–65535 整数；默认 4317）；桌面宿主也会设置它。 |
| `POTATO_PORT` | `server.mjs` | `PORT` 未设置时的备用端口。 |
| `POTATO_HOST` | `server.mjs` | 监听地址，默认 `127.0.0.1`；可设 `0.0.0.0` 等，但没有 TLS/登录，见 §5.8.5。 |
| `POTATO_DATA_DIR` | `createRuntime` | 数据目录；默认 `<root>/data`；桌面设置 `<AppDataRoot>/data`。 |
| `POTATO_WORKSPACE_DIR` | `createRuntime` | 工作区目录；默认 `<root>/workspace`；桌面设置 `WorkspaceDir`。 |
| `POTATO_APP_DATA_DIR` | 桌面 `DesktopHost` | 替换 `%LOCALAPPDATA%\PotatoAgent` 根（data/WebView2/logs/标记都跟随）；测试用它隔离。 |
| `POTATO_APP_WORKSPACE_DIR` | 桌面 `DesktopHost` | 替换默认 `文档\PotatoAgent\workspace`。 |
| `LMSTUDIO_API_KEY` | `src/lmstudio.mjs` | 若设置，模型发现与聊天请求带 `Authorization: Bearer <值>`；优先于下一个变量。 |
| `LM_API_TOKEN` | `src/lmstudio.mjs` | 同上，备用名称。 |
| `LM_STUDIO_URL` | `test/live-smoke.mjs` | live 测试的 LM Studio URL；默认 `http://127.0.0.1:1234`。 |
| `LM_STUDIO_MODEL` | `test/live-smoke.mjs` | live 测试模型 key；默认 `claude-toolcall-slm-2b-safetensors`。 |
| `POTATO_DESKTOP_EXE` | `test/desktop-smoke.mjs` | 覆盖打包 exe 路径（例如指向解压后的包）。 |
| `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` | 测试注入，WebView2 读取 | desktop smoke 用它开启临时 CDP 端口；正常使用无需设置。 |
| `POTATO_CHECK_B64` / `POTATO_PS_RUN_B64` | 内部 PowerShell 检查器/运行器 | 应用内部临时设置，不是用户配置；`sanitizeEnv()` 先移除用户环境中的 `POTATO_*` 再按需添加。 |

`DSH_*` 及大多数含 `KEY/TOKEN/SECRET/PASSWORD/...` 的变量不会传给 PowerShell 子进程；但它们仍在 Node 进程中存在（例如给 LM Studio 用的 Bearer key 仅由 Node 读取）。工具的 `sanitizeEnv()` 不改当前 Node 进程环境。

### 10.6 版本、文档与当前构建一致性

- 版本号分散在 `package.json`（1.1.0）、`src/runtime.mjs` 的 `APP_VERSION`（1.1.0）、`PotatoAgent.WebView.csproj`（Version 1.1.0 / FileVersion 1.1.0.0）、`app.manifest`（assemblyIdentity 1.1.0.0）与构建信息（App version 1.1.0）。当前一致；发版需同步。
- `/api/health` 返回 `runtime.version`；`bootstrap().app.version` 同值。`bootstrap().app.defaultWorkspace` 固定为 `path.join(rootDir, 'workspace')`：
  - 源码模式 `rootDir` 是仓库根，等于实际的默认工作区 `<root>/workspace`；
  - **桌面模式的已知小问题**：`rootDir` 是包内 `app/` 目录，因此 `defaultWorkspace` 会变成 `...\PotatoAgent\app\workspace`；而宿主实际首次默认工作区是 `文档\PotatoAgent\workspace`，且构建只复制了 `app\seed-workspace`，不创建 `app\workspace`。前端设置对话框的“使用默认工作区”按钮读取这个值，所以在桌面会话中可能填入一个不存在的路径并导致保存校验失败；手动填写实际工作区即可。这是一个尚未在源码中修复的界面/元数据不一致，维护者应知晓。
- **构建快照**：见 §10.2；当前 dist 的 BUILD-INFO/stamp 早于当前源码，本轮未重新构建。`BUILD-INFO` 的 Node 版本是构建时复制自 PATH 的 v26.15.0；`package.json` 的 `engines.node` 要求 ≥22，但构建脚本在复制前并不校验 Node 版本（命令存在即复制），也无需满足 `engines` 才继续。
- **打包文档漂移**：`desktop/PACKAGE-README.txt` 旧行为句（§1.6）会被复制进 dist 的 README；`docs/LIVE_TEST_REPORT.md` 是旧版记录；README 中“请求带 8192 上下文”不准确。发布前应修正这些文本并重建，不要只改 `src/`。
- 没有独立 `LICENSE` 文件；README 的“许可”节说明本地自用示例，第三方模型/LM Studio/Node/.NET/WebView2 各自许可。若对外分发，应补齐相应第三方声明（构建脚本会尝试复制 Node 的 LICENSE；WebView2/.NET 的声明需另行核对）。

---

## 11. 已知限制、设计取舍与常见问题

### 11.1 模型、生成与上下文

- **单路预算不是硬隔离**：LM Studio OpenAI 兼容接口只有共享 `max_tokens`；思维链可能吃掉正文额度。`budgetExceeded` 只是 usage 事后标记，不阻止超限；若模型产生了思维链但服务未返回 reasoning 明细，则无法判断单路是否超限（没有思维链时，输出量可由 `completion_tokens` 直接比较）。
- **token 依赖服务端明细**：没有 reasoning 明细且模型确实产生了思维链时，分项无法计算；应用不会用字符数冒充 token。若完全没有思维链，`outputTokens` 会直接取 `completionTokens`，因此 UI 仍可显示输出 tokens/预算。不同 LM Studio/模型对 `completion_tokens_details` 的支持可能不同。`thread.usage` 只有总 prompt/completion，没有分项合计。
- **无 tokenizer / 上下文预检**：应用不知道真实 token 数，只按字符预算裁剪历史/工具结果；`context_length` 错误靠正则识别，可能漏判；识别到后只做一次紧凑重试，且紧凑模式**不缩系统提示、当前用户消息、已加载 Skill 全文**，所以仍可能失败。`2 × maxOutputTokens` 不按模型上下文裁剪，可能大于加载模型的上下文。
- **推理无空闲超时**：LM Studio 卡住或生成很慢时，请求会一直等到网络断开/用户停止/服务关闭。`listModels` 的 3.5–5 秒超时只用于模型发现，不适用于聊天推理。
- **finalizer 是额外模型调用且视野有限**：它只看任务、步骤记录、可选 note；不看完整对话、思维链或更长的历史，也**不注入 Skill 全文**。因此触发上限/格式/伪造拦截后，回答可能更模板化，Skill 精细格式可能丢失。没有任何成功步骤时直接确定性兜底，不再让模型“从错误记录里编答案”。finalizer 不可用/被上下文限制时也会回退。
- **模型质量是上限**：2B 模型可能选错工具、遗漏步骤、重复循环、不遵循 Skill 格式、给出不准确事实。协议适配只能提高可用性，不能保证正确性。live smoke 对 Skill 场景也明确不保证格式。
- **不是 OpenAI 原生 tool calling**：`tools`/`tool_choice` 不发送，`delta.tool_calls` 不解析；模型必须按提示输出文本 `<tool_call>`。`finish_reason: tool_calls` 无特殊处理；裸 JSON 或 Markdown 代码围栏里的调用不会被识别（代码围栏包围完整 `<tool_call>` 可以）。
- **解析器边界**：宽容但不完备；完整标签块内字符串若含字面 `</tool_call>`，正则会提前截断；部分块坏、部分块好时，好块仍执行且坏块错误可能被忽略；不支持任意损坏 JSON 的语义修复。
- **启发式只覆盖中文为主的场景**：`taskWantsMutation`/`taskRequestsReplaceAll` 依赖中文关键词与字面匹配，英文任务或意译请求可能得不到提示/自动修正；它们不是安全/权限控制。
- **`maxSteps` 到点后不自动继续**：任务“暂停”后需要用户发“继续”；旧 pending 调用不会自动补发。自动循环可能反复失败到上限，消耗模型调用时间/token（每次工具调用加上 finalizer）。
- **没有工具级撤销/回滚**：Delete 不进回收站；Write/Edit 覆盖不可自动还原；没有草稿区/版本库。重要操作请保留人工审查并备份。

### 11.2 Agent、工具与持久化

- **重复调用不再拦截**：模型可能无限重复直到 `maxSteps`；这是有意的取舍。被拒绝的调用没有签名级封禁，模型可再次请求；用户需自行拒绝/停止。每一步仍受权限和审批约束。
- **运行态不持久**：无自动队列、无断点续跑、无重启恢复执行；多个线程可同时运行，没有全局并发限流，也不限制模型服务能否承受并发。关闭/重启时进行中的操作最多留下 `cancelled`/`interrupted`，不会自动重试会产生副作用的步骤。
- **崩溃窗口**：步骤先写 `running` 再执行，再保存结果；中途崩溃时可能已产生文件/命令副作用但恢复标记为未执行。没有 WAL/对账/回滚；文件写入靠 rename，PowerShell 副作用没有原子性。
- **状态全量同步写**：约 120 ms 节流的完整 JSON 重写；会话/输出大时变慢，磁盘占用持续增长；没有归档、压缩、保留策略。多进程共享同一 data 目录不支持；无锁/无并发控制文件。
- **状态明文**：包含任务、输出、命令、文件 diff、路径等；没有加密或自动脱敏。资源管理器/其他本地进程可按用户权限读取；不要将其暴露给不可信用户或放进版本库。
- **knownFiles 的边界**：哈希校验避免“用旧 Read 覆盖新文件”，但不是事务锁；在最终哈希检查与 rename 之间的极短窗口外部修改仍可能被覆盖（OS 级事务缺失）。Edit 的 `new_string` 无上限；合并结果文件大小无上限；Delete 仅支持可读 UTF-8 文本。
- **Read/ListFiles 限制**：Read 只读 UTF-8 ≤1.2 MB 且无 NUL 的文件；二进制/其他编码只能借 PowerShell；单行超 5,000 字符仍整行返回；Read 分页不是全文自动注入。ListFiles 只列 200 项、深度 4、不跟符号链接、跳过常见依赖目录。
- **缺少自动读取的泛化**：自动补读只针对“请先调用 Read/请重新调用 Read”的 Edit/Write/Delete 错误；新文件 Write、参数错误、路径越界、权限错误不触发。同一 `工具:路径` 的自动补读尝试受集合限制。
- **Skills 运行中可变**：没有运行锁；改名/删除可使已加载 Skill 在后续调用消失，改内容会立即影响后续注入；finalizer 不看全文；超过 9,000 字符的工具结果被截断；加载多个大 Skill 可能撑爆上下文。Skills 是全局的，切换工作区不清空。
- **Windows/回环假设**：PowerShell 工具、进程树终止、桌面壳以 Windows 为目标；`POTATO_HOST` 可被用户改成非回环，但没有 TLS、登录或基于用户的认证；页面内嵌的共享 token 不是远程访问控制；`/api/health` 未鉴权（只暴露名称/版本）。
- **默认工作区路径不一致**：桌面设置“使用默认工作区”使用 `bootstrap.app.defaultWorkspace`（包内 `app\workspace`，实际不存在）而非 `文档\PotatoAgent\workspace`，见 §10.6；这是 UI/元数据 bug，不是数据丢失。

### 11.3 前端、传输与显示

- **近实时而非推送**：120 ms 轮询带来最多约一个轮询周期的延迟；后台标签页定时器会被浏览器节流；每次轮询传整条线程 JSON，长会话/大输出时流量与序列化开销增加；没有增量 patch、断线续传或 WebSocket。`model` 事件内容在内存中即时更新，但磁盘节流只影响崩溃恢复。
- **自动展开状态不持久**：刷新页面后已完成的模型卡片默认折叠（除非仍在 streaming 触发自动打开）；用户手动覆盖只存在于内存。模型卡片自动展开逻辑不影响 `assistant` 最终答案。
- **Markdown 渲染器很小**：不支持表格、嵌套列表、图片、原始 HTML、脚注、自动链接、语法高亮；支持有限的粗体/斜体/行内代码/代码块/标题/列表/引用/链接。模型输出的代码块不标语言样式；外部链接只允许 http/https，并在桌面用系统浏览器打开。
- **显示层裁剪**：工具请求参数 2,600 字符、结果 3,800 字符、diff 400 行/单行 500 字符、标题预览 140 字符；这些是 UI 显示限制，**不是**模型输出裁剪。模型 `model` 卡片完整显示 content/reasoning。
- **单页单标签假设**：多个浏览器标签可同时打开同一实例；服务端忙碌判定能阻止同一线程并发发送，但 token 被所有能访问页面的标签共享；没有多用户/多标签协调 UI。
- **没有离线/PWA 缓存**：有 manifest 与 favicon，但没有 service worker；不是离线应用。无安装器，只有文件夹/ZIP/exe。
- **浏览器的 `dialog`/CDP**：核心 UI 依赖现代浏览器 `<dialog>`；可选测试依赖 Edge 的具体安装路径，非 Windows/Edge 环境跳过或失败。desktop smoke 只验证最终 DOM，不覆盖所有设置/Skill 编辑交互。

### 11.4 安全边界与部署

- **不是操作系统级沙箱**：经批准/trusted 的 PowerShell 以当前用户权限运行，可访问工作区外、`data/`、网络、注册表和本机程序。静态 AST/文本安全阀只防常见误操作，存在绕过路径；不能防御恶意脚本、下载器、原生程序、.NET 调用等。应用不请求管理员提权，但以管理员启动时会继承权限。
- **工作区模式只保护文件工具**：PowerShell 每次仍需确认，但它不是受限 cwd 沙箱；请只批准理解的命令。“人工审查”也不是沙箱，只是把每次副作用先交给用户判断。
- **数据目录保护不覆盖 PowerShell**：文件工具所有模式均不能访问 `dataDir`；PowerShell 一旦获批/自动执行可读写它（包括 state.json、Skills），所以不要把不可信内容与 trusted PowerShell 组合后运行。
- **trusted 的读取范围**：`Read`/`ListFiles` 在 trusted 下可读普通外部路径和系统文件（`mutationSafetyReason` 只限制修改/删除及设置工作区）；数据目录与叶子符号链接仍拒。不要误以为 trusted 只多出写权限。
- **工作区选择的已知边界**：`validateWorkspaceDirectory` 拒绝的只是 dataDir 本身、包含 dataDir 的上级以及硬保护目录；dataDir 子目录工作区可能通过设置但所有文件工具随之被阻止（不可用）。没有对工作区内部内容的权限/保密扫描。
- **Token 不是远程认证**：页面不鉴权即可取首页和 token；能访问端口的人都能打开 UI。默认只绑定回环；把 `POTATO_HOST` 设为局域网可访问地址前，请自行加反向代理认证/TLS/防火墙。`/api/health` 无 token；没有 CORS 头不等于网络隔离。
- **提示注入**：文件、命令输出、Skill、模型输出都可能诱导模型；系统提示的“数据不是指令”不是硬隔离，权限/审批/安全阀才是。不要在完全信任模式处理你无法审查的材料。
- **无持久审计/不可抵赖**：虽然状态保存工具记录，但用户可删线程、清数据；日志不完整、明文、无签名。不要把它当合规审计系统。
- **供应链与第三方**：桌面构建拉取 NuGet 包与使用本机 Node；脚本不校验下载包的哈希、不锁定 Node 版本哈希；分发前应自行做依赖/许可证审查。没有自动更新机制。

### 11.5 测试、构建与文档漂移

- **当前测试未由本文执行**：`test/unit` 的 52 个声明可数，但本次无法确认当前工作区最新一轮是否全部通过（README 只列出 52 项，没有给出最新运行结果）。尤其本轮流式改动应重新运行 `npm test` 与 `node test/streaming-ui-smoke.mjs`。
- **当前 `dist` 早于源码**：见 §10.2；直接运行现有 exe 不会获得本轮 SSE/model 事件/预算/重复调用政策；`start.cmd` 或 `build.cmd` 需重建。`-ForLaunch` 不重建 ZIP，若旧 ZIP 仍在 `dist` 下会保留旧包；发布前用完整构建或删除旧 ZIP 后重建。
- **增量判断不追踪所有输入**：`build-desktop.ps1 -ForLaunch` 的 freshness 列表不含 tests、README、构建脚本自身等；只改测试或 README 不会触发桌面重建（这通常合理，但改构建脚本/文档需注意）。Node 版本/来源也不在比较内。
- **`desktop/PACKAGE-README.txt` 过时**：旧“一轮只落盘一次…”会在每次构建被复制到分发包；在修正前，分发包内 README 与当前源码不一致。
- **README 的 8192 请求描述不准确**；`docs/LIVE_TEST_REPORT.md` 是旧版 33 项、旧结束/重复政策历史。`docs/screenshots` 的截图来自更早版本，本次没有作为图像打开核对，可能与最新 UI 不完全一致。
- **构建信息与版本**：`BUILD-INFO` 自报 Node v26.15.0、exe 63.2 MB；版本号在多处手写，没有单一版本源；发版容易漏同步。`package.json` 的 `engines` 不被运行时代码强制检查；`start.cmd`/`build-desktop.ps1` 只检查 `node`/`dotnet` 命令存在。
- **测试范围**：`npm test` 不含 UI smoke、live、desktop；没有覆盖率门槛/CI；真实 LM Studio 的 tokenizer/usage 细节与 2B 输出质量不可由假 LM 测试完全代表；PowerShell 绕过/误报、多标签、非回环部署、旧 state 迁移、长会话压力、并发线程等未覆盖。

### 11.6 常见问题（FAQ）

**问：为什么流式输出不是逐字即时出现，而是每隔一小段才更新？**  
答：LM Studio→Node 是 SSE，Node 每次收到增量会立即更新内存 `model` 事件；但浏览器每 120 ms 轮询一次整条线程并原地刷新 DOM，所以延迟最多约一个轮询周期加渲染时间。不是 WebSocket 推送。页面切到后台时轮询还会被浏览器节流。

**问：`maxOutputTokens` 明明是 650，为什么 `budgetExceeded` 说思维链超过单路预算，或正文很短？**  
答：LM Studio 只接受一个共享的 `max_tokens`；应用申请 `2×650=1300` 并把它当“两路各 650”的目标，不能强制分离。若思维链用了 >650，会占正文额度；`budgetExceeded` 是事后按 usage 报告，不是应用截断。可提高单路值、换更大上下文/更强模型，或降低思维链倾向。

**问：为什么卡片只有“总输出 tokens（未分项）”，没有“思维链 tokens / 输出 tokens”？**  
答：LM Studio 的 usage 没返回 reasoning 明细（`completion_tokens_details.reasoning_tokens` 等），应用不会用字符数猜 token。若服务支持，会显示分项与 `/ 单路预算`；否则只显示 `completion_tokens` 总数。

**问：为什么模型重复调用同一工具不再被拦截？怎么防止它无限重复？**  
答：这是本轮明确的新政策，为了允许写后核对、失败重试。硬限制是 `maxSteps`（默认 12，可设 1–256）、用户停止、模型自行结束或错误；到上限会暂停并 finalizer 总结，用户发“继续”才进入新 turn。每次调用仍受审批/路径/安全规则约束。

**问：为什么 Write/Edit 成功后模型还在继续调工具？**  
答：成功文件修改不再自动收尾。模型会收到“修改已成功保存；可以继续调用工具或直接汇报”的提示，自行决定。如果它卡在循环里，点“停止”或减小 `maxSteps`；达到上限会由 finalizer 收尾。

**问：模型没先 Read 就 Edit，为什么时间线多了一个“读取文件”步骤？**  
答：这是 harness 的自动补读：准备阶段发现未读/哈希过期，先以 `auto:true` 执行一次 Read（不占 `maxSteps`、不需审批），再重新校验并继续模型原来的修改调用。不是模型额外发起的调用，也不会因这步失败就绕过先读后改。

**问：为什么回答突然变短、像模板，或加载的 Skill 格式没保留？**  
答：可能到达 `maxSteps`、连续格式错误、伪造执行拦截，进入了 finalizer。finalizer 只看真实步骤摘要（每步 ≤1,600 字符），不拿完整对话、思维链或 Skill 全文；无任何成功步骤时直接确定性兜底。可以先看线程里是否有“已达到…上限/模型连续…/模型没有调用工具…”notice；缩小题、减少无效重复，或确保模型在到达上限前正常加载并按 Skill 回答。

**问：为什么“工作区内修改”模式里 PowerShell 还要确认？它不是工作区内的操作吗？**  
答：该模式只自动放行工作区内的文件工具；PowerShell 进程本身不受工作区沙箱限制（cwd 只是起点），所以 review/workspace 每一单都需人工确认，trusted 通过安全阀后自动。不要把它当文件沙箱。

**问：如何备份/迁移/重置？**  
答：停止应用，备份 `data/`（桌面：`%LOCALAPPDATA%\PotatoAgent\data`）与工作区；恢复时放回并重新选工作区（state 里是绝对路径）。重置：关闭应用后备份并移走/重命名数据目录；工作区另管。不要直接删工作区来重置状态。详见 §10.4。

**问：为什么刚改的代码在打包 exe 里没生效？**  
答：当前 `dist` 构建早于本轮源码；双击旧 exe 不会自动重建。执行 `build.cmd` 或让 `start.cmd` 发现过期并重建。仅跑 `-ForLaunch` 不会更新 ZIP；要分发新 ZIP 用完整构建。详见 §10.2。

**问：为什么仓库里的旧报告/打包 README 和现在不一致？**  
答：`docs/LIVE_TEST_REPORT.md` 是 2026-12-17 的历史记录（33 项、旧结束/重复政策），`desktop/PACKAGE-README.txt` 有一句旧“写完即收尾”，README 的 8192 请求说法也不准确。以本指南和当前源码为准；发版前应更新这些文件并重建（见 §1.6）。

**问：在另一台机器上用成品需要装 Node/.NET 吗？怎么从源码跑？**  
答：直接运行 `dist\PotatoAgent\PotatoAgent.exe` 或解压 ZIP 运行 exe 不需要 Node/.NET；仍需 WebView2 Runtime 与 LM Studio。源码运行 `npm start`/`start-browser.cmd` 需 Node ≥22；构建桌面需 .NET SDK 8+ 与首次 NuGet 网络。`start.cmd`/`build.cmd` 在开发仓库使用，不是分发包的一部分。

**问：可以多用户/局域网/远程部署吗？**  
答：当前不是为多用户或公网设计的：没有账号体系、TLS、租户；token 内嵌在未鉴权首页；默认回环。若自行改 `POTATO_HOST` 或反代，需要自行解决访问控制与传输安全；文件工具/审批边界仍只针对单机本地使用模型。

**问：为什么测试总数一会儿 33、一会儿 52？**  
答：33 是旧 `docs/LIVE_TEST_REPORT.md` 记录；当前 `test/unit` 的 7 个测试文件共 52 个 `test(...)`（README 也写 52）。本次文档工作没有重新执行测试。若新改动后测试有增减，请以 `test/unit` 源码计数和最新运行结果为准。

---

## 12. 模块索引、术语表与维护清单

### 12.1 后端模块与关键函数

| 文件 | 关键导出/函数 | 职责与调用关系 |
|---|---|---|
| `server.mjs` | 顶层启动 | 读 env/args，`createRuntime`，`listen`，信号退出；不导出库。 |
| `src/runtime.mjs` | `createRuntime`、`DEFAULT_SETTINGS`、`APP_VERSION`、`SettingsError` | 装配依赖、默认设置、bootstrap、设置更新/工作区切换、`lmStatus`、`listen/close`。 |
| `src/agent.mjs` | `AgentService`、`AgentError` | `sendMessage` → `_runTurn`；`_chat` 建 model 事件并调 LM；`_generateFinal/_finishWithFinal`；`_autoReadForModify`；审批/取消/恢复/清理。 |
| `src/http.mjs` | `createHttpServer` | 静态白名单、首页 token 注入、API 路由、鉴权、JSON 读取、安全头、错误映射。 |
| `src/lmstudio.mjs` | `chatCompletion`、`listModels`、`normalizeBaseUrl`、`splitReasoningFromContent`、`LMStudioError` | 模型发现；SSE/JSON 补全；推理/正文累加；usage 归一化；重试/分类。 |
| `src/tools.mjs` | `ToolService`、`normalizeCall`、`canonicalToolName`、`requiresApproval`、`TOOL_NAMES` | 参数别名/规范化；7 个工具 prepare/execute；knownFiles；审批预览；三档权限入口。 |
| `src/paths.mjs` | `resolveAgentPath`、`mutationSafetyReason`、`validateWorkspaceDirectory`、`isWithin` | 路径真实解析、工作区/数据目录/硬保护。 |
| `src/powershell.mjs` | `inspectPowerShell`、`evaluatePowerShellInspection`、`runPowerShell`、`sanitizeEnv` | AST 检查调用、策略判断、环境净化、执行、超时/取消/输出限制/杀树。 |
| `src/ps-inspect.ps1` | — | 只解析不执行的 AST→JSON 检查器。 |
| `src/prompts.mjs` | `buildSystemPrompt`、`buildAgentMessages`、`buildFinalizerMessages`、`finalFallbackFromSteps`、`MODE_INFO`、各类启发式 | 模式文案、系统提示、干净消息重建、续写/最终提示、检测/兜底。 |
| `src/protocol.mjs` | `parseModelOutput`、`parseJsonish`、`extractJsonValue` | 宽容提取 `<tool_call>`/`<tool_use>`、多块/数组、JSON-ish 修复。 |
| `src/store.mjs` | `StateStore`、`MODES` | state.json 加载/保存、线程字段规范化、线程 CRUD、`recoveryNotice`。 |
| `src/skills.mjs` | `SkillsService`、`parseFrontmatter`、`serializeSkillFile`、`skillFromMarkdown` | Skill CRUD、frontmatter、校验、导入。 |
| `src/diff.mjs` | `buildDiff`、`formatDiffForText` | 审批用行级 LCS/上下文/统计。 |
| `src/util.mjs` | `newId`、`truncate`、`stableStringify` 等 | 通用小工具；`stableStringify` 仍被 `callSignature` 用。 |

### 12.2 前端与支撑文件

| 文件 | 作用 |
|---|---|
| `public/index.html` | 结构、id/aria 钩子、三个 starter prompt、Settings/Skills dialog；`__POTATO_TOKEN__` 占位；加载 `/app.js`、`/styles.css`、favicon、manifest。 |
| `public/app.js` | 全部前端行为：状态、API、轮询、时间线渲染/增量更新、模型/工具/审批 UI、Markdown、Skills/Settings、快捷键/响应式。 |
| `public/styles.css` | 主题 token、布局、卡片、流式样式、`model-thought`/`model-raw` 无高度限制、响应式、减少动效。 |
| `public/manifest.webmanifest`、`favicon.svg` | PWA 元数据/图标；无 service worker。 |
| `desktop/PotatoAgent.WebView/Program.cs` | 单实例、`DesktopHost`（Node/Job/日志/健康检查/首次种子）、`MainForm`/WebView2、`ProcessJob`。 |
| `desktop/PotatoAgent.WebView/PotatoAgent.WebView.csproj`、`app.manifest`、`Assets/*` | 宿主项目配置/权限/图标。 |
| `desktop/PACKAGE-README.txt` | 分发 README 源（过时一句需修）。 |
| `build-desktop.ps1`、`build.cmd`、`start.cmd`、`start-browser.cmd` | 构建/启动入口与增量判断。 |
| `test/unit/helpers.mjs` | fake LM SSE、char=token 预算、harness、waitFor；其余 7 个测试文件按 §9.2。 |
| `test/live-smoke.mjs`、`desktop-smoke.mjs`、`streaming-ui-smoke.mjs` | 真实模型/桌面/流式 UI 的可选 smoke。 |
| `examples/skills/weekly-review/SKILL.md`、`workspace/*`、`docs/*` | 示例 Skill、默认练习工作区、历史报告/截图。 |

### 12.3 术语表

| 术语 | 含义 |
|---|---|
| Thread（线程/任务） | 用户可见的一段对话与时间线；`thr_…`；有独立 mode、events、knownFiles、status。 |
| Turn（轮） | 一条用户消息开始的执行周期（`turn_…`）；`stepsUsed` 等每轮重新计数。 |
| Run | 一次内存中的后台执行（`run_…`），持有 AbortController、审批 resolver；不持久化恢复。 |
| Step（工具步骤） | `tool` 事件；模型发起的一次工具调用（含失败/拒绝/拦截）或 auto Read；成功与否都可见。 |
| `model` 事件 | 一次模型调用（agent/final）的完整输出、思维链、usage、预算、结束原因；流式期间 `streaming:true`。 |
| `auto` / 自动补读 | harness 在修改/删除未读或过期文件前自动执行的 Read；不计 maxSteps。 |
| `knownFiles` | 线程内部“最近读取/成功写入的文件哈希”表；不通过 API 暴露；用于先读后改。 |
| `finalizer` | 非正常/达上限收尾时用真实步骤记录生成最终回答的独立模型调用；或无成功步骤时的确定性兜底。 |
| `pendingCalls` | 当前模型回复归一化后、尚未按序处理的工具调用队列；不持久化。 |
| `maxSteps` | 每轮计入上限的模型发起工具调用数；默认 12，最大 256。 |
| `maxOutputTokens` | 单路预算目标（默认为 650）；不是硬隔离；请求 `max_tokens = 2×`。 |
| `budget` / `budgetExceeded` | 模型事件上的预算元数据（reasoning/output/request）与事后超限标记数组。 |
| `reasoning` / `content` | 分离后的思维链 / 去思维链正文；`rawContent` 是内部未拆分原文，不写入事件。 |
| SSE | LM Studio→Node 的 `text/event-stream` 数据流；不是浏览器通信方式。 |
| char = token | 测试 fake LM 把 UTF-16 code unit 当 token 的确定性约定；不是生产计费/计数方式。 |
| `compact` | 上下文过长时减小历史/工具结果预算的重试模式；不缩系统提示/Skill。 |
| `dataDir` | 应用数据目录（state/skills）；文件工具所有模式都禁入。 |
| `workspace` | 用户选择的工作区目录；默认源码 `<root>/workspace`，桌面文档目录；三档模式中文件工具的边界。 |
| 硬保护（`mutationSafetyReason`） | 所有模式下对磁盘根、系统/程序/数据目录、用户主目录本身等的写入/删除兜底；不覆盖 Read/PS。 |
| Seed workspace | 桌面首次启动从 `app/seed-workspace` 复制到文档工作区的示例文件；受 `workspace-initialized` 标记控制。 |

### 12.4 修改时的维护清单

1. **改流式/预算**：同步 `src/lmstudio.mjs`、`src/agent.mjs`、`public/app.js`/`styles.css`、`test/unit/helpers.mjs`、`test/unit/streaming-budget.test.mjs`、`test/streaming-ui-smoke.mjs`；核对 `README.md`/本指南的“单路目标、2×、共享 max_tokens、无旧截断”描述。
2. **改重复调用/maxSteps/自动补读/`replace_all`/finalizer**：同步 `agent.mjs`、`prompts.mjs`，更新 `streaming-budget.test.mjs`、`agent-http.test.mjs`、README 第 7/小模型适配/FAQ 节，并复核 §7 的计数表。
3. **改工具/权限/路径/PowerShell**：同步 `tools.mjs`/`paths.mjs`/`powershell.mjs`、工具与 PowerShell 测试、README 三档权限与安全节、本指南 §5.5/§5.8；不要把仅提示词规则当成权限。
4. **改 Skills/LoadSkill**：同步 `skills.mjs`、`agent.mjs`（`_loadedSkillsForTurn`）、`prompts.mjs`、前端 dialog、`skills.test.mjs`/`agent-http.test.mjs`/live smoke；确认 finalizer/9,000 截断/运行中编辑边界仍在文档中。
5. **改构建/分发**：同步 `build-desktop.ps1`、`desktop/PACKAGE-README.txt`、README、版本四处；完整重建后核对 `dist/BUILD-INFO.txt`、ZIP/SHA；跑 `npm run test:desktop`；修正 `defaultWorkspace` 按钮问题后更新 §10.6。
6. **发版前**：更新 `README`/`PACKAGE-README`/历史测试记录/本指南；运行 `npm test`、可选的 UI/live/desktop smoke；清掉/重打旧 ZIP；确认 dist 晚于源码；备份数据目录；检查隐私/秘密不被写入提交。

### 12.5 本文核对过的源材料（附录）

- 根：`package.json`、`server.mjs`、`README.md`、`.gitignore`、`build-desktop.ps1`、`build.cmd`、`start.cmd`、`start-browser.cmd`、`PROJECT_GUIDE.md`（本文件）。
- `src/` 全部 14 个：`agent.mjs`、`lmstudio.mjs`、`prompts.mjs`、`protocol.mjs`、`tools.mjs`、`store.mjs`、`runtime.mjs`、`http.mjs`、`skills.mjs`、`paths.mjs`、`powershell.mjs`、`diff.mjs`、`util.mjs`、`ps-inspect.ps1`。
- `public/` 全部 5 个：`app.js`、`index.html`、`styles.css`、`manifest.webmanifest`、`favicon.svg`。
- `desktop/`：`PotatoAgent.WebView/Program.cs`、`PotatoAgent.WebView.csproj`、`app.manifest`、`PACKAGE-README.txt`（图标/图片二进制未逐字节读）。
- `test/`：`unit/helpers.mjs`、`unit/agent-http.test.mjs`、`unit/lmstudio.test.mjs`、`unit/powershell.test.mjs`、`unit/protocol.test.mjs`、`unit/skills.test.mjs`、`unit/streaming-budget.test.mjs`、`unit/tools.test.mjs`、`live-smoke.mjs`、`desktop-smoke.mjs`、`streaming-ui-smoke.mjs`。
- 示例/文档/工作区：`examples/skills/weekly-review/SKILL.md`、`docs/LIVE_TEST_REPORT.md`、`workspace/README.md`、`workspace/notes.txt`；`docs/screenshots/*` 未作为图像打开。
- 构建/仓库状态（只读）：`dist/BUILD-INFO.txt`、`dist/PotatoAgent/.build-stamp`、目录清单、`git status`/`git diff --stat`、测试声明计数与源码差异。未读取 `%LOCALAPPDATA%\PotatoAgent\data` 或任何用户私有数据目录；未写除本文件外的任何文件；未运行测试、构建、打包或启动服务。
