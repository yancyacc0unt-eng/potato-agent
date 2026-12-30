# Potato Agent

**一个为 LM Studio 本地小模型设计、每一步都看得见的权限型 Agent 工作台。**

Potato 把“小模型容易跑偏”当作产品设计的起点：支持一次调用一个或多个工具、在步数上限内重复调用、自动补读文件、纠正明显遗漏、拦截编造的执行结果，并把写入、编辑、删除与 PowerShell 都放到清晰的三档权限之下。它默认连接截图里的 LM Studio 环境：

```text
LM Studio 本地服务： http://127.0.0.1:1234
默认模型：          claude-toolcall-slm-2b-safetensors
模型上下文：        8,192 tokens
```

如果你的电脑上有其他模型，也可以进行切换。

![Potato Agent 欢迎页](docs/screenshots/welcome.png)

> 应用本体没有第三方 npm 依赖。它既可以作为本地 Web 服务运行，也可以一键打包成原生 **WebView2 桌面应用**（内嵌 Node 运行时，双击 exe 即可打开）。LM Studio 继续在后台提供本地模型服务。

## 目录

- [快速开始](#快速开始)
- [WebView2 桌面版与一键构建](#webview2-桌面版与一键构建)
- [三档权限](#三档权限)
- [内置工具](#内置工具)
- [小模型适配设计](#小模型适配设计)
- [Skills](#skills)
- [安全设计与边界](#安全设计与边界)
- [本地 HTTP API](#本地-http-api)
- [项目结构](#项目结构)
- [测试](#测试)
- [常见问题](#常见问题)

## 快速开始

### 环境要求

- Windows 10 / 11（PowerShell 工具基于 Windows PowerShell 5.1）
- LM Studio 已启动本地服务器，并加载了 `claude-toolcall-slm-2b-safetensors`（或其他模型）
- **从源码构建/运行**：Node.js ≥ 22（测试使用 Node 26）。要构建 WebView2 桌面版，还需要 .NET SDK 8 或更新版本（本机用 .NET SDK 11 构建通过）以及首次还原 NuGet 包的网络。
- **只运行已打包的 `dist\PotatoAgent` 或 ZIP**：不需要安装 Node.js 或 .NET；Windows 需要 Microsoft Edge WebView2 Runtime（Windows 11 通常自带，本机为 159.0）。

在 LM Studio 的 **Developer → Local Server** 页面确认：

1. Status 为 **Running**；
2. Reachable at 为 `http://127.0.0.1:1234`；
3. 目标模型出现在 Loaded Models 中。

### 启动

**推荐：双击 `start.cmd`**。它会检查桌面宿主、前端和内置 Node 是否已是最新构建；如果缺失或源码有更新，会先自动完成一次 WebView 构建（不跑测试、不重新打 ZIP），然后启动 `dist\PotatoAgent\PotatoAgent.exe`。第一次构建需要 .NET SDK 和网络来还原 WebView2 包，之后启动通常是秒开。

如果要生成完整的可分发 ZIP（会先跑全部测试）：

```powershell
cd C:\Users\yancy\Documents\MyProjects\potato-agent
.\build.cmd
```

输出：

```text
dist\PotatoAgent\PotatoAgent.exe        # 直接运行
dist\PotatoAgent-win-x64.zip            # 可分发包（含 app、node、exe、README）
dist\PotatoAgent-win-x64.sha256         # ZIP 校验值
dist\BUILD-INFO.txt                     # 构建信息
```

`build.cmd` 的运行流程：单元测试 → `dotnet publish`（.NET 8 自包含、单文件 WebView2 宿主）→ 组装 `dist\PotatoAgent`（复制 `server.mjs`、`src/`、`public/`、内置 `node.exe`、示例工作区、README）→ 生成 ZIP 和 SHA256。可传 `-SkipTests` 或 `-NoZip`，例如 `build.cmd -SkipTests`。

不想用桌面壳时仍可运行浏览器版：

```powershell
.\start-browser.cmd        # = node server.mjs --open，打开 http://127.0.0.1:4317
```

也可以 `npm start`（不自动打开浏览器）。不需要 `npm install`。

第一次打开会看到欢迎页和三个可以直接点击的练习任务。源码/浏览器模式使用项目里的 `workspace/notes.txt` 和 `workspace/README.md` 作为练习材料；桌面版首次启动会把它们复制到“文档\PotatoAgent\workspace”。

### 换模型或换工作区

点击左下角 **设置**：

- 修改 LM Studio 地址并“刷新模型列表”；
- 从已加载模型中选择；
- 输入一个**已存在的绝对路径**作为工作区；
- 调整温度（默认 `0.05`）、单路最大 tokens（默认 `650`；思维链与输出分别计算）和单轮最多工具步数（默认 `12`）。

切换工作区不会移动或删除文件，但会清空所有对话里的“已读取”状态，之后的修改会重新读取文件。

## WebView2 桌面版与一键构建

桌面版是一个原生 WinForms 窗口 + Microsoft Edge WebView2 控件，启动的是随包附带的 Node 后端。它**不是**把 `http://127.0.0.1:4317` 简单用浏览器打开：程序会自动分配空闲端口、启动随包附带的 `node.exe`，等待 `/api/health` 就绪后导航到 WebView2；关闭窗口时，终止 Node 及其 PowerShell 子进程。Node 进程被放入带 `KILL_ON_JOB_CLOSE` 的 Windows Job Object，因此即使桌面壳异常退出，后端也不会变成孤儿进程。

### 一键脚本

| 脚本 | 用途 |
|---|---|
| `start.cmd` | 一键启动桌面应用；若尚未构建或源码比上次构建新，会先自动构建（对应 `build-desktop.ps1 -ForLaunch`） |
| `build.cmd` | 一键完整构建：测试 → 发布 WebView2 宿主 → 组装 → ZIP + SHA256 |
| `build-desktop.ps1` | 构建逻辑本体；支持 `-ForLaunch`、`-SkipTests`、`-NoZip` |
| `start-browser.cmd` | 原来的浏览器开发模式（Node 直接监听 4317） |
| `npm run test:desktop` | 启动已打包的 exe，在独立数据目录下通过临时 CDP 端口检查 WebView2 页面、真实模型任务、关闭后的后端清理 |

### 桌面版目录

桌面版把用户数据写到固定位置，不写入安装包目录（因此包可以放在只读目录或解压到任意位置）：

| 内容 | 位置 |
|---|---|
| 会话、设置、Skills | `%LOCALAPPDATA%\PotatoAgent\data` |
| WebView2 缓存/配置 | `%LOCALAPPDATA%\PotatoAgent\WebView2` |
| 后台服务日志 | `%LOCALAPPDATA%\PotatoAgent\logs\server.log` |
| 默认工作区 | `文档\PotatoAgent\workspace`（首次启动且为空时复制示例文件） |

桌面版首次启动会写入 `%LOCALAPPDATA%\PotatoAgent\workspace-initialized` 标记，之后即使用户清空工作区也不会再次自动填回示例文件。分发包里的 `README.txt` 包含这些说明。

### 桌面壳的细节

- 单实例：再次双击时提示“Potato Agent 已经在运行”。
- 缺少 WebView2 Runtime 时弹窗说明并给出微软官方安装链接。
- 外链（Markdown 里的 http/https 链接）用系统默认浏览器打开，不在应用里新开 WebView。
- 关闭窗口先 `Kill(entireProcessTree: true)` 并立即关闭 Job 对象，不会留下 `node.exe`、PowerShell 或 `msedgewebview2` 数据锁。
- WebView2 使用独立的用户数据目录，开发/测试可用环境变量覆盖数据与工作区：
  - `POTATO_APP_DATA_DIR` → 替换 `%LOCALAPPDATA%\PotatoAgent`
  - `POTATO_APP_WORKSPACE_DIR` → 替换默认工作区
  - `POTATO_DATA_DIR` / `POTATO_WORKSPACE_DIR` → 传给 Node 后端（桌面壳会自动设置）
- 分发包不携带 WebView2 Runtime 安装器；Windows 11 和绝大多数已更新 Windows 10 已自带。若没有，可从微软官网安装 Evergreen Runtime。

### 分发包里有什么

```text
PotatoAgent/
├─ PotatoAgent.exe        # 约 63 MB，.NET 8 自包含单文件宿主，内嵌 WebView2Loader
├─ app/
│  ├─ server.mjs          # 本地 Agent 后端
│  ├─ src/                # 与源码仓库相同的后端模块
│  ├─ public/             # 无框前端
│  ├─ seed-workspace/     # 首次启动复制到文档工作区的示例
│  └─ package.json
├─ node/node.exe          # 约 95 MB，随包附带的 Node.js（免安装）
├─ README.txt             # 中文使用说明
└─ .build-stamp
```

**不要把 `workspace-initialized`、`%LOCALAPPDATA%\PotatoAgent\data` 与应用包混在一起当成应用安装目录**；升级只需替换应用文件夹，用户数据会保留。

## 三档权限

权限由服务端强制执行，不由模型“自觉”遵守。每个对话右上角都可以切换模式，运行中或等待确认时会禁用切换。

| 工具 / 操作 | 人工审查 | 工作区内修改 | 完全信任 |
|---|---|---|---|
| `Read` / `ListFiles` / `LoadSkill` | 工作区内自动 | 工作区内自动 | 自动（普通路径） |
| `Write` / `Edit` / `Delete`（工作区内） | **每次确认** | 自动 | 自动 |
| `Write` / `Edit` / `Delete`（工作区外） | **阻止** | **阻止** | 自动（仍受硬安全阀限制） |
| `PowerShell` | **每次确认** | **每次确认** | 通过硬安全阀后自动 |

### 人工审查（review，默认）

适合第一次使用，或你不完全确定模型会做什么时。读取在工作区内自动执行；任何写入、编辑、删除和 PowerShell 都会先显示一个审批卡片：

- 文件改动显示逐行差异（`+` / `−`）、旧文件和新文件行数；
- 删除显示文件大小和内容摘录；
- PowerShell 显示完整命令、超时时间，并明确提示它并不受工作区沙箱限制。

批准前不会执行任何改动；拒绝或取消后该步骤不会重试。

![人工审查的差异确认卡片](docs/screenshots/approval.png)

### 工作区内修改（workspace）

适合在练习场或你信任的项目目录内连续工作。工作区内的文件读写改删自动执行，使用相对路径、绝对路径、`..` 和符号链接跳出工作区的尝试都会被服务端拦截。

**重要：** PowerShell 的当前目录只是工作区，但 PowerShell 进程本身可以访问电脑上的其他位置。所以在这个模式下，**PowerShell 每次仍然需要你确认**，不会被“工作区内修改”自动放行。

### 完全信任（trusted）

所有通过校验的工具都会自动执行，文件工具可以离开工作区访问普通路径。这一档只建议用于你信得过的任务。

即使在这里，下面这些“硬安全阀”也始终生效：

- 不允许把文件写到驱动器根目录、Windows 系统目录、Program Files、ProgramData、整个用户主目录（或其上级目录）；
- 不允许文件工具读取或修改 Potato 的 `data/` 目录（设置、Skills、会话记录）；
- PowerShell 中的磁盘格式化/分区、启动配置修改、关机重启、删除系统目录或整个用户目录、动态执行 `iex`、破坏性注册表操作等会被 AST 静态检查拦截；
- 所有 PowerShell 都有超时（默认 30 秒，最多 120 秒），超时会终止进程树；输出有大小上限。

这些是“防误操作”的最后一道阀，不是操作系统级沙箱，也无法证明覆盖所有写法。见[安全设计与边界](#安全设计与边界)。

## 内置工具

模型看到的工具定义偏向这个 2B 模型在训练里见过的 Claude 风格签名。服务端也接受 `read_file` / `write_file` / `edit_file` / `delete_file` / `run_powershell` / `list_files` / `load_skill` 等别名和常见参数变体。

| 工具 | 参数 | 行为 |
|---|---|---|
| `Read` | `file_path`，可选 `offset`、`limit` | 读取 UTF-8 文本，默认显示 120 行、最多 240 行、约 5000 字符；支持分页。记录文件哈希。 |
| `Write` | `file_path`、`content` | 新建或完整覆盖文件（≤200,000 字符），原子写入，无 BOM。覆盖已有文件前必须读过它，或由系统自动补读。 |
| `Edit` | `file_path`、`old_string`、`new_string`、`replace_all` | 按字面精确替换；保留原文件的 CRLF/LF 风格；默认只允许唯一匹配，`replace_all:true` 替换全部。 |
| `Delete` | `file_path` | 只删除普通文件，不删目录；删除前必须读过当前内容。 |
| `PowerShell` | `command`、可选 `timeout_seconds` | 在 Windows 上非交互运行 PowerShell；固定以工作区为当前目录；先做安全检查；清除敏感环境变量。 |
| `ListFiles` | `path`，可选 `depth`（1–4，默认 2） | 列出最多 200 项；跳过 `.git`、`node_modules` 等大目录（会显示为 skipped）。 |
| `LoadSkill` | `name` | 读取 `data/skills/<id>/SKILL.md` 的完整说明，返回给模型。 |

### 文件工具的共同规则

- **先读后改（含自动补读）：** 修改或删除已有文件必须先 `Read` 并保持哈希一致。小模型经常直接调 `Edit/Write/Delete`，这时应用会自动先发一个可见的 `Read` 步骤（带“自动读取”提示），再把模型刚才请求的同一个修改重新校验并继续，而不是把错误丢回给模型。
- **拒绝盲写：** 文件在读取后发生了外部变化，`Write/Edit/Delete` 会拒绝执行并要求重新读取。
- **差异确认：** 审批卡片里的差异是服务端根据“真实旧内容”和“将要写入的新内容”计算出来的；批准执行前会再次核对文件哈希，防止确认期间文件被别的程序改动。
- **应用数据保护：** 文件工具在目标路径落在 `data/` 内时一律拒绝；符号链接/目录联接也不能绕过工作区边界。
- **成功的修改不会结束本轮：** `Write`、`Edit` 或 `Delete` 成功后，模型可以继续读取、核对、补充或再次修改；每个实际工具调用都计入单轮工具调用上限。只有模型自行结束、用户点击“停止”，或达到单轮上限才会停止调用工具。

## 小模型适配设计

### 为什么使用 `/v1/chat/completions` 而不是有状态的 `/api/v1/chat`

应用确实调用了截图里显示的 LM Studio 接口：

1. `GET /api/v1/models` 用来发现模型、读取加载状态和上下文长度；
2. 对话执行使用同一服务的 OpenAI 兼容端点 `POST /v1/chat/completions`（截图里也标明了“与 OpenAI 兼容的格式”），并在请求中带上同一个模型标识和 8192 上下文。

在实现前，我们对加载中的 `claude-toolcall-slm-2b-safetensors` 做了多轮接口实测，发现：

- `/api/v1/chat` 只接受无角色的 `input` 文本/图片项，不能传入 `assistant` / `tool` 消息；它的有状态 `previous_response_id` 会保存模型原始的、有时夹带“伪造工具结果”的输出。下一轮模型会继续模仿这些脏上下文，出现复述旧结果、重复调用、忘记修改任务等现象。
- 使用 `/v1/chat/completions` 由应用维护经过清洗的 `system → user → assistant(<tool_call>) → tool` 消息，可以把每次实际工具结果和模型原始输出隔离开来；配合下面这些设计后，同一个 2B 模型能稳定完成读写、改文件、PowerShell 和 Skill 流程。

所以 **模型发现用 LM Studio REST API，推理使用 LM Studio 的 OpenAI 兼容端点**；两者都在截图所示的本机服务器上，没有把数据发到外部。

### 让 2B 模型“驾驭”得住的几件事

1. **Claude 风格工具名和一行调用协议**
   `Read / Write / Edit / Delete / PowerShell / ListFiles / LoadSkill` 以及 `<tool_call>{"name":"...","arguments":{...}}</tool_call>`，与模型训练数据里的 Claude 工具风格一致。解析器同时容忍 `tool/args`、`input`、数组、代码块、单个 JSON 缺结束标签、单引号、尾逗号、字符串里的真实换行等常见小模型格式问题。
2. **一次可调用多个工具，历史由应用重建**
   模型一次输出多个调用时会按顺序全部执行，每个模型请求的工具调用都计入单轮上限（自动补读是应用内部步骤，不占用户额度）；已经成功过的工具也可以再次调用，直到达到 `maxSteps`、模型自行结束或用户点击停止。下一次给模型的历史只包含真实的工具步骤，不包含模型自己编造的工具结果。
3. **短而具体的续写提示**
   实测这个模型对长指令不敏感，反而容易被“Edit/工具结果/重复”等词带偏。因此：
   - 只读任务 `Read` 成功后，在 tool 消息末尾提示信息已足够时可以直接回答，也允许继续调用工具核实；
   - 修改任务 `Read` 成功后，用很短的句子提示继续修改，同时允许再次 `Read`；
   - 成功的 `PowerShell` / `ListFiles` 只读任务用简洁英文提示，模型更稳定地给出简短中文总结；
   - 文件修改成功后提示“可以继续调用工具或直接汇报结果”，不再自动结束本轮。
4. **伪造执行拦截**
   模型没有调用任何工具却写“PowerShell 已执行…”、“LoadSkill=…”时，不采信该文字，而是用指出具体错误的短提示让它重新发出真正的 `<tool_call>`，多次后交给确定性的兜底回答。重复成功或重复失败的调用不再被提前拦截。
5. **`replace_all` 自动纠正（仅在语义明确时）**
   当用户明确说“都 / 全部 / 所有”，任务里同时提到了要替换的旧文字和新文字，而模型忘了 `replace_all:true` 且文件里确实有多个匹配时，应用会把标志补上并在对话里显示提示。其他情况仍会报错让模型重新生成更精确的 `old_string`。
6. **Skill 名称自动补全与已加载 Skill 提示**
   模型发出空的 `LoadSkill {}`，但任务里恰好提到某个已保存 Skill 的名字时，会自动补全这个名字。加载成功后，本轮后续每次模型调用都会在系统提示中附带已加载 Skill 的全文，并允许模型继续调用工具或直接回答。Skill 格式的遵从程度仍取决于模型本身。
7. **输出预算：思维链与回答分开统计**
   `maxOutputTokens` 是**单路**预算目标：思维链和最终输出分别统计、分别显示用量，单次请求的 `max_tokens` 按它的 2 倍申请，尽量让两路各用一份额度。LM Studio 的 OpenAI 兼容接口只接受一个共享的 `max_tokens`，因此若思维链本身超过单路上限，仍会占用回答额度；此时卡片会提示“超过单路预算”，并可能以 `finish_reason=length` 结束。应用不再附加 320/500 tokens 或 2500/3000/6000 字符之类更小的硬编码截断；只有点击“停止”、模型自行结束，或达到本次请求总预算时输出才会中断。默认最多 12 个工具步骤；历史按字符预算裁剪；如果触发上下文长度错误，会用紧凑模式自动重试一次；超出上下文时提示新建对话或调整设置。
8. **实时记录每步与全部模型输出**
   UI 把每个工具调用显示为一张可展开的卡片：请求参数、执行结果、失败原因、是否自动补读、是否等待确认。每次模型调用都会实时保存为一张“模型输出”卡片，流式输出期间自动展开并边生成边显示思维链和正文；支持 LM Studio 的 `reasoning_content` / `reasoning` 字段以及内联 `<think>` 标签。思维链和正文分别统计；完成后还会显示各自独立的 `思维链 tokens / 上限` 与 `输出 tokens / 上限`（来自 LM Studio 的 usage 明细，某一路超过单路上限时会如实显示并提示）、耗时和结束原因。思维链只保存用于查看，不会回传给模型；长输出在界面中完整展开，不再被高度或字符上限截断。

> 这些是提示词与可用性层面的适配；权限、路径边界、审批、危险命令拦截都在服务端独立执行，不依赖提示词。

## Skills

点击左下角 **Skills 库** 可以新建、编辑、删除，或从一个 Markdown 文件导入。Skill 用带 YAML frontmatter 的 `SKILL.md` 保存：

```markdown
---
name: 周报整理
description: 把零散的工作记录整理成清晰、可交付的周报
---

## 何时使用
当用户给你一堆零散记录并希望整理成周报时使用。

## 步骤
1. 通读全部材料，缺少的信息标出来，不要猜测。
2. 按“本周完成 / 进行中 / 风险与阻塞 / 下周计划”归纳。
```

可以直接导入仓库里的示例：`examples/skills/weekly-review/SKILL.md`。

存储位置是 `data/skills/<id>/SKILL.md`；最多 50 个 Skill，单个内容最多 30,000 字符。模型每次请求都会看到 Skill 的**名称 + 一句话说明**，调用 `LoadSkill` 后才拿到全文；只读任务加载后，应用会把全文放进下一轮系统提示并要求模型按它完成回答。

注意：

- Skill 只是用户写的说明，**不能改变权限**；它不能给模型增加工具、绕过审批或访问工作区外的文件。
- 2B 模型有时能很好地遵循 Skill（例如浏览器实测时输出了要求的“已按格式完成：…”），有时会忽略格式要求。加载链路和提示注入是确定的，格式遵从度则取决于模型能力。
- 文件工具不能修改 `data/skills`；但“完全信任”模式下被批准的任意 PowerShell 命令不在这个限制内，所以不要把不可信内容写进 Skill，也不要在完全信任模式下运行你看不懂的命令。

![Skills 库](docs/screenshots/skills.png)

## 安全设计与边界

### 已经做的事情

- **仅监听本机：** 默认绑定 `127.0.0.1:4317`，不向局域网暴露。
- **请求令牌：** 页面内嵌每次启动随机生成的 token，所有 `/api/*` 请求必须带 `X-Potato-Token`；没有 CORS 放行头。
- **浏览器加固：** CSP（`default-src 'self'`、禁止内联脚本、`frame-ancestors 'none'`）、`X-Frame-Options: DENY`、`nosniff`、`Referrer-Policy: no-referrer`。页面不加载任何外部字体、脚本或图片。
- **路径边界：** 在工作区允许模式下，路径解析、真实路径（realpath）和符号链接都会检查；不允许通过 `..`、绝对路径或目录联接跳出工作区。
- **敏感位置保护：** 文件写入/删除对系统目录、磁盘根、用户主目录等硬拒绝；`data/` 对文件工具永远不可见。
- **先读后改与乐观校验：** 改动前核对文件哈希，确认/执行前再核对一次，避免用过期内容覆盖。
- **审批状态持久化且不会自动恢复执行：** 服务重启时，所有正在运行/等待确认的步骤会被标为“已取消”，并追加提示；不会自动重放之前的操作。
- **PowerShell 防护：**
  - 所有命令先解析为 AST，再做语法检查和高风险名称/目标检查；
  - 危险命令不执行；
  - 子进程只拿到去掉 `*KEY*`、`*TOKEN*`、`*SECRET*`、`*PASSWORD*`、`*CREDENTIAL*`、`*COOKIE*`、`*AUTH*`、`*SESSION*`、`DSH_*`、`POTATO_*` 后的环境变量副本；
  - 无交互、无用户 Profile、超时可终止整个进程树；stdout/stderr 有上限。
- **原子持久化：** `data/state.json` 用临时文件 + 重命名写入；`SKILL.md` 同理。状态文件损坏时会拒绝启动，而不是静默清空。
- **工作区限制：** 工作区必须是已存在的绝对目录，不能是应用数据目录、其父级，或系统关键目录。

### 明确的边界

- **这不是虚拟机或操作系统级沙箱。** 人工审查和工作区内修改模式里，经你批准的 PowerShell 具有当前 Windows 用户的权限，可以修改工作区外的东西；完全信任模式更是如此。
- **PowerShell 静态规则不可能覆盖所有编码方式。** 硬安全阀拦截的是常见、明确的破坏性操作，不能保证阻止所有间接执行、脚本文件、下载器或原生程序。请只批准你理解的命令，不要给不受信任的人使用完全信任模式。
- “完全信任”模式允许文件工具访问普通外部路径（硬保护目录除外）。如果只想改项目，优先用“工作区内修改”。
- 文件工具只读取 UTF-8 文本（≤1.2 MB）；二进制或其它编码请用 PowerShell（需要你批准/信任）。`Write` 最大 200,000 字符；`Edit` 的 `old_string` 最大 20,000 字符。
- **成功修改不再自动结束本轮**：模型可以在同一轮继续调用工具，直到模型自己结束、用户停止或达到 `maxSteps`（默认 12）。每个工具调用都会单独显示并可展开详情。
- 目前是单用户本地应用；没有登录系统；服务若绑定到非回环地址，请自行承担网络风险。
- LM Studio 模型可能很慢或输出不稳定（实测同一任务 10–20 秒左右，首轮或异常时可能更久）。应用会做重试、流式记录、预算控制和兜底，但最终回答的事实准确性仍需你检查。重要操作请留在人工审查模式。
- UI 在模型流式输出时约每 120 ms 轮询并刷新时间线，因此是近实时显示，不是 WebSocket 推送；完全空闲时停止轮询。

## 本地 HTTP API

所有 `/api/*`（除 `/api/health`）都需要 `X-Potato-Token` 请求头。Token 在首页 HTML 的 `<meta name="potato-token">` 中，每次启动会变，刷新页面即可。

| 方法与路径 | 用途 |
|---|---|
| `GET /api/bootstrap` | 设置、模式说明、Skills 摘要、对话摘要、LM Studio 连接与模型 |
| `GET /api/models` | 查询 LM Studio；`?baseUrl=...` 可临时探测其他地址 |
| `PATCH /api/settings` | 修改 `baseUrl`、`model`、`workspace`、`temperature`、`maxOutputTokens`、`maxSteps` |
| `GET/POST /api/threads` | 列出摘要 / 新建对话 |
| `GET/PATCH/DELETE /api/threads/:id` | 读取完整时间线 / 改标题或模式 / 删除 |
| `POST /api/threads/:id/messages` | 发送用户消息（`content`），立即返回 202，运行在后台继续 |
| `POST /api/threads/:id/approve`、`/reject` | 批准或拒绝：请求体 `{"stepId":"step_..."}` |
| `POST /api/threads/:id/cancel` | 停止本轮；会终止正在运行的 PowerShell 进程树并取消待确认操作 |
| `GET/POST /api/skills`、`PUT/DELETE /api/skills/:id` | Skill 增删改查 |

示例（PowerShell）：

```powershell
$html = (Invoke-WebRequest http://127.0.0.1:4317 -UseBasicParsing).Content
$token = [regex]::Match($html, 'name="potato-token" content="([^"]+)"').Groups[1].Value
$headers = @{ 'X-Potato-Token' = $token }
Invoke-RestMethod http://127.0.0.1:4317/api/bootstrap -Headers $headers
```

## 项目结构

```text
potato-agent/
├─ server.mjs                 # 启动入口
├─ start.cmd                  # 一键构建（如需）并启动 WebView2 桌面版
├─ src/
│  ├─ agent.mjs               # Agent 循环、审批等待、取消、小模型适配
│  ├─ runtime.mjs             # 服务装配、设置、bootstrap
│  ├─ http.mjs                # HTTP API、静态文件、安全头
│  ├─ tools.mjs               # Read/Write/Edit/Delete/ListFiles/LoadSkill/PowerShell 编排
│  ├─ paths.mjs               # 工作区边界、真实路径/符号链接、硬保护目录
│  ├─ powershell.mjs          # AST 安全检查、执行、超时、进程树终止、环境清理
│  ├─ ps-inspect.ps1          # PowerShell 解析器（只解析，不执行）
│  ├─ prompts.mjs             # 系统提示、干净消息构造、Skill/最终回答提示、启发式
│  ├─ protocol.mjs            # 宽容的工具调用解析与 JSON 修复
│  ├─ lmstudio.mjs            # /api/v1/models 与 /v1/chat/completions 客户端
│  ├─ skills.mjs              # SKILL.md 存储、frontmatter 解析
│  ├─ store.mjs               # data/state.json 原子读写、重启恢复
│  ├─ diff.mjs                # 审批用逐行差异
│  └─ util.mjs
├─ public/                    # 无框架前端：index.html / styles.css / app.js / favicon
├─ workspace/                 # 默认工作区（notes.txt、README.md 演示文件）
├─ examples/skills/           # 可导入的示例 Skill
├─ test/
│  ├─ unit/                   # 52 项单元/集成测试（假 LM Studio + 真 PowerShell 安全沙盒）
│  ├─ live-smoke.mjs          # 对真实 LM Studio 的 6 个端到端场景
│  └─ desktop-smoke.mjs       # 已打包 WebView2 应用的桌面冒烟测试（隔离数据目录）
├─ desktop/
│  ├─ PotatoAgent.WebView/    # C# WinForms + WebView2 桌面宿主（.NET 8）
│  └─ PACKAGE-README.txt      # 分发包内置 README 的源文件
├─ build-desktop.ps1          # 一键构建逻辑（publish / 组装 / ZIP / SHA256）
├─ build.cmd                  # 一键完整构建入口
├─ start.cmd                  # 一键构建（如需）并启动桌面版
├─ start-browser.cmd          # 浏览器开发模式
├─ build/                     # 发布中间文件（已忽略）
├─ dist/                      # 桌面成品与 ZIP（已忽略）
└─ docs/                      # 截图与测试报告
```

源码/浏览器模式运行后会生成 `data/`（已加入 `.gitignore`）：`state.json`、`skills/`。桌面版的对应目录在 `%LOCALAPPDATA%\PotatoAgent\data`。想彻底重置源码模式状态，请先停止服务，再移走/重命名 `data/`；**不要删除 `workspace/`，除非你确认里面没有想保留的文件**。

## 测试

```powershell
# 52 项：协议解析、路径与工具安全、真实 PowerShell 防护、Skills、Agent/HTTP 审批与重启恢复、流式输出/预算/重复调用（假 LM Studio 会返回不同长度的流式内容）
npm test

# 可选：需要 Microsoft Edge；用假 LM Studio 在无头 Edge 中验证实时 UI、自动展开、分开的 token 计数与点击切换
node test/streaming-ui-smoke.mjs

# 6 个真实 LM Studio 场景；使用临时工作区，不会动你的 workspace/ 和 data/
npm run test:live

# 需要先执行 build.cmd；启动打包后的 exe，用独立数据目录完成一次真实模型任务并验证退出清理
npm run test:desktop
```

`npm run test:live` 默认连接：

- `LM_STUDIO_URL`（默认 `http://127.0.0.1:1234`）
- `LM_STUDIO_MODEL`（默认 `claude-toolcall-slm-2b-safetensors`）

测试前请先在 LM Studio 中加载模型。场景包括：

1. 只读任务：`Read` 成功并正确回答，文件保持不变；
2. 人工审查：`Edit` 等待批准，未批准前文件不变，批准后两处“苹果”都改成“橙子”；
3. 工作区内修改：新建 `hello.txt` 自动执行、无需确认；
4. 工作区内修改：PowerShell 仍需批准，批准后执行 `Get-ChildItem` 并正确列出文件；
5. Skills：加载用户在界面里添加的 Skill 后生成回答；
6. 人工审查：拒绝 `Write` 后文件没有出现。

`npm run test:desktop` 会自动：

- 在临时目录创建隔离的 appdata / workspace，并用文件系统确认首次启动正确复制了示例文件；
- 启动打包后的 `PotatoAgent.exe`，通过临时 CDP 端口连接 WebView2 页面，确认欢迎页、三档权限、LM Studio 连接状态和 `/api/health`；
- 真实点击第一张任务卡，等图中模型完成 `Read` 并返回含“苹果”的回答；
- 确认状态写入隔离 appdata（不写入开发者 `data/`）；
- 发送 `WM_CLOSE` 正常关闭窗口，并验证内置后端端口不再可访问、日志出现停服记录。

最近一次真实测试记录见 [docs/LIVE_TEST_REPORT.md](docs/LIVE_TEST_REPORT.md)。

## 常见问题

**左下角显示“LM Studio 未连接”**

确认 LM Studio 的 Developer → Local Server 正在运行，地址是否与设置一致；点击左下角刷新按钮。若模型显示“未加载”，在 LM Studio 中加载它。

**模型列表里有模型，但发送后报“模型不可用”**

LM Studio 只允许调用当前已加载的实例。在设置里刷新模型列表并选择“已加载”的那个；模型标识要和已加载的实例一致。

**关于上下文长度**

默认模型上限 8192 tokens。系统提示 + 历史 + 工具结果如果过长，应用会先尝试紧凑上下文重试；仍不够时会在对话里给出错误。此时可新建对话、把任务拆小，或减少“单路最大 tokens”/“单轮最多工具步数”。若模型经常耗尽推理预算，请提高单路最大 tokens 或换用更大的上下文。

**为什么模型没有直接修改，而是先自动读取了一次文件？**

这是给小模型的安全补丁：它经常跳过 Read 直接 Edit。自动读取是只读步骤，会显示在时间线里；之后仍按当前权限模式校验、审批/放行。自动读取本身不需要确认。

**为什么模型重复调用同一个工具不会再报“重复步骤”？**

重复调用已经成功（或失败）的工具都被允许，并正常计入 `maxSteps`。这是为了避免模型在写完文件后想再次读取核对、或需要重试时被提前打断；只有达到单轮工具调用上限、模型结束或点击“停止”才会停止。工具权限和审批规则仍然独立生效。

**端口 4317 被占用**

```powershell
$env:PORT = 4318
node server.mjs
```

**如何备份或迁移？**

源码/浏览器模式：备份项目下 `data/`（会话、设置、Skills）和你的 `workspace/`。桌面版：备份 `%LOCALAPPDATA%\PotatoAgent\data` 和“文档\PotatoAgent\workspace”。状态文件记录的是绝对工作区路径；迁移到另一台电脑后，请在设置里重新选择工作区。

**双击 `start.cmd` 后窗口没有出现 / 构建失败**

先看 PowerShell 输出。首次构建需要 Node.js ≥22、.NET SDK 8+，并能访问 NuGet 还原 `Microsoft.Web.WebView2`。构建脚本会在 `dist\PotatoAgent` 生成程序与日志；若提示 WebView2 Runtime 缺失，请安装微软 Evergreen Runtime。后台启动错误也会显示日志末尾并写入 `%LOCALAPPDATA%\PotatoAgent\logs\server.log`。

**会不会把我的电脑弄坏？**

应用的设计重点是降低这种风险：默认人工审查、工作区边界、先读后改、PowerShell 需确认、超时杀进程树、硬安全阀、敏感环境变量清理、不自动重放待确认操作。我们在整个开发与测试过程中都只使用临时目录，从未对系统目录或真实项目执行修改。**但没有任何本地 Agent 能保证绝对安全**：经你批准的 PowerShell 仍有你的用户权限，完全信任模式尤其要谨慎。请把它当作一个会犯错的助手，重要操作保留人工审查并检查差异。

## 许可

本项目为本地自用示例代码，可自由修改和扩展。第三方模型与 LM Studio 的使用受各自许可约束。Claude is not allowed to use/edit/check this project.
