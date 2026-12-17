# Potato Agent 真实模型测试记录

- 测试日期：2026-12-17（Asia/Shanghai）
- LM Studio：0.4.24
- 本地服务：`http://127.0.0.1:1234`
- 模型：`claude-toolcall-slm-2b-safetensors`（显示名 Claude Toolcall Slm 2B Safetensors，2B，Q4_K_M，已加载）
- 模型上下文：8192 tokens
- 测试方式：自动化脚本（`npm run test:live`）+ 浏览器界面（headless Edge / CDP）人工逐步验证
- 安全边界：所有自动测试都在系统临时目录里的独立工作区运行；浏览器验证只改动 `workspace/` 的演示文件，并由测试脚本在结束后还原/清空。未向任何真实项目或系统目录写入。

## 1. 接口实测与决定

| 接口 | 实测结果 |
|---|---|
| `GET /api/v1/models` | 返回 6 个模型；目标模型 `claude-toolcall-slm-2b-safetensors` 为已加载，`loaded_instances[0].config.context_length = 8192`，`max_context_length = 8192`。 |
| `POST /v1/chat/completions` | 可用；支持完整的 `system/user/assistant/tool` 消息。用于所有对话执行。 |
| `POST /api/v1/chat` | 可用，但 `input` 只接受 `text` / `image`，传入 `role` 会被 400 拒绝；`previous_response_id` 保存原始模型回复（包括模型自己编造的“工具结果”），多轮后同一模型会复述旧结果或重复工具调用。 |

因此应用使用 `/api/v1/models` 发现模型，用 `/v1/chat/completions` 执行由应用清洗过的无状态消息链。这一选择直接来自上面的对比测试。

## 2. 自动化真实模型测试（最终通过）

命令：`node test/live-smoke.mjs`

```text
All 6 live scenarios passed with claude-toolcall-slm-2b-safetensors.
```

| # | 场景 | 实际观察 | 结果 |
|---|---|---|---|
| 1 | 人工审查，只读 notes.txt | `Read` 成功；模型回答含苹果、牛奶、面包、鸡蛋与备注；文件内容未变 | 通过 |
| 2 | 人工审查，把 notes.txt 的「苹果」都改成「橙子」 | 应用自动补读 → 自动把模型遗忘的 `replace_all` 设为 true → 请求等待确认；**批准前文件仍全为苹果**；批准后 `Edit` 成功、文件两处都变为橙子 | 通过 |
| 3 | 工作区内修改，新建 hello.txt | `Write` 自动执行成功，无确认步骤；`hello.txt` 内容为“你好，Potato！”（18 字节） | 通过 |
| 4 | 工作区内修改，PowerShell 列目录 | 依然等待确认；批准后真实执行 `Get-ChildItem`，模型最终回答列出 `hello.txt、notes.txt、README.md` | 通过 |
| 5 | 加载用户添加的「回答格式」Skill | 模型发出缺少名称的 `LoadSkill {}`，应用从任务文本自动补全为 `回答格式` 并成功加载；模型随后给出回答 | 通过* |
| 6 | 人工审查，拒绝创建 reject-test.txt | 出现等待确认；点“拒绝”后文件不存在，步骤为 `denied`，最终回复“已取消：你拒绝了这一步，Write 没有执行。” | 通过 |

\* 第 5 项验证了 **Skill 存储→系统提示目录→真实 LoadSkill 工具→全文进入模型上下文→最终回答** 的完整链路。该 2B 模型对 Skill 中固定输出格式的遵循并不稳定：同一天浏览器实测中它曾输出要求的 `已按格式完成：Potato Agent 已准备就绪。`，最终一轮自动化中则只回答了 `Potato Agent 已准备就绪。`。因此自动化测试只对“真实加载 + 给出台词相关回答”断言，不把格式遵从作为模型能力保证。

该次运行的场景耗时（仅供参考，模型速度波动明显）：67.4s（首次调用，多次被模型的重复调用拖慢）、13.7s、14.0s、11.3s、17.1s、19.3s。正常浏览器实测里简单任务约 5–18 秒。

## 3. 浏览器界面验证

用 headless Microsoft Edge 158 通过 CDP 实际操作界面（不是只看静态截图）：

- 桌面欢迎页、模式切换栏、工作区胶囊、连接状态均正常，没有 console 异常或 CSP 报错；
- 点击“先读一读”卡片后，真实模型 `Read` 成功并返回苹果清单；没有多余重复调用，文件未修改；
- 在“人工审查”模式点击“改一处文字”卡片：出现带行号/增删计数的差异确认卡片；批准后 Edit 成功并显示模型结果；文件内容变为橙子；
- 在“人工审查”模式输入创建 hello.txt：出现新文件差异卡片；批准后文件内容严格为“你好，Potato！”；
- 拒绝一个待确认的 Write：文件没有创建，卡片变成“已拒绝”；
- 点击“停止”取消一个待确认 Write：卡片变成“已取消”，文件没有创建，输入框恢复可用；
- 切到“工作区内修改”模式后，Edit 不再询问即执行；随后同一对话里发送 PowerShell 任务，仍出现带“PowerShell 不受工作区沙箱限制”警告的确认卡片，批准后执行成功并得到 `hello.txt、notes.txt、README.md` 列表；
- 打开 Skills 库，用界面表单创建「回答格式」Skill（带说明与 Markdown 内容）：列表、字符计数、侧栏计数实时更新；重新打开后已持久化；
- 打开设置：显示已加载模型、上下文 8192 tokens、5 个可用模型；实际通过界面把 `maxSteps` 从 12 改成 10 并保存成功；
- 在 390×844（mobile）和 1440×900（desktop）两种视口检查布局：无水平溢出；移动端侧栏变为抽屉，欢迎页、任务卡和底部输入框可滚动使用；
- 多行输入时输入框自动增高在 CSP 下正常工作；
- 生命周期：重启服务后，之前正在运行的任务被标记为“应用上次退出时任务被中断；未完成的操作没有自动执行”，没有自动重放；旧 token 失效、刷新页面后恢复。

## 4. 开发过程中发现并解决的小模型问题

| 观察 | 解决 |
|---|---|
| `/api/v1/chat` 多轮时模型会复述旧工具结果，或把旧结果当新指令 | 改用无状态 `/v1/chat/completions`，每次只给清洗后的真实记录。 |
| 模型在只读任务中 Read 成功后重复 Read，或尝试 Edit | 在最后一条 tool 消息中附短的应用提示；对重复/已失败调用计数并收尾。 |
| 模型跳过 Read 直接 Edit 已有文件 → 工具报错后陷入重复失败 | 对“未读/已过期”的修改，自动补一个可见 Read 步骤，再重新校验并继续同一请求。 |
| 用户说“都改成”，模型却发 `replace_all:false`；文件有多个匹配时反复重试 | 仅在任务明确含“都/全部/所有”且同时提到旧/新文字时，自动改正为 `replace_all:true` 并显示提示。 |
| Edit 成功后模型用上下文“改回去”，或产生交替编辑幻觉 | 成功的文件变更立即结束本轮，仅让模型用一句话总结；不执行其后的任何工具调用。 |
| 模型把 `LoadSkill={...}` 或 `PowerShell 已执行：...` 写在普通回答里，假装调用/执行 | 检测无工具步骤时的“声称已执行”；提示其发出真正的 `<tool_call>`，多次后使用确定性解释。只读任务加载 Skill 后，用干净的提示重新生成最终回答。 |
| 修复 Prompt 后，PowerShell/ListFiles 的 tool 消息附提示反而让模型重复命令 | 对这两种只读结果改用简洁的英文用户提示，模型更稳定地用中文总结。 |
| 复杂长续写提示反而增加重复调用与“改回” | 把续写提示缩短为一句；把工具约束放在系统提示与工具定义，仅在必要处做局部提醒。 |

## 5. 自动化单元/集成测试

`npm test`：**33 / 33 通过**。覆盖：

- 宽容工具调用解析（标准格式、数组、`tool/args`、代码围栏、单引号、尾逗号、字符串内真实换行、缺结束标签）；
- 工具别名与参数归一化；
- 工作区边界、`..` 越界、符号链接/目录联接、`data/` 保护、硬保护目录；
- 先读后改、文件哈希过期校验、`replace_all` 计数与 CRLF 保留；
- 审批/拒绝/取消、等待确认时的设置与模式修改拦截、服务重启后取消过期待确认操作且不执行（`startup recovery` 测试）；
- 只读与修改类续写提示；重复调用拦截；自动补读；`replace_all` 自动纠正；伪造执行拦截；Skill 名称自动补全与加载后回答；
- Skills CRUD、frontmatter 解析、导入、大小与重名校验；
- 真实 Windows PowerShell：UTF-8 输出、路径工作目录、退出码、超时杀进程树、敏感环境变量清理、格式化和系统目录删除类命令的 AST/文本拦截。

## 6. 仍未保证的事项

- 小模型输出的**事实准确性**与遵守 Skill 格式的稳定性不是应用层面能完全保证的；重要文件操作请保留人工审查并查看差异。
- PowerShell 的静态安全检查不是 OS 沙箱，无法覆盖所有混淆或间接执行方式。
- 尚未制作 MSI 安装器；当前提供免安装文件夹、ZIP 分发包和原生 WebView2 桌面程序。WebView2 Runtime 使用系统已有的 Evergreen Runtime，未随 ZIP 携带。

## 7. WebView2 桌面打包验证

在完成应用本体后，使用以下环境完成了打包和实机验证：

- .NET SDK 11.0.101；宿主目标 `net8.0-windows`，发布为 .NET 8 自包含单文件 win-x64 exe
- `Microsoft.Web.WebView2` 1.0.4402.50
- Microsoft Edge WebView2 Runtime 159.0.4402.55（系统已安装，未随包分发）
- Node.js v26.15.0（打包时复制其 `node.exe` 作为随包运行时）

### 7.1 `build.cmd` 结果

- 33 / 33 单元/集成测试通过；
- 生成 `dist\PotatoAgent\PotatoAgent.exe`（约 63.2 MB）、`app\`（后端 + 前端 + seed-workspace）、`node\node.exe`（约 95.3 MB）、`README.txt`；
- 生成 `dist\PotatoAgent-win-x64.zip`（99,529,736 字节，约 94.9 MiB）；
- ZIP SHA256：`ae79d28e955c8f90a4ce3c139b8573393e8dfeca2381c1612c6d9a85107bff9a`。

构建日志中 `MSB3277`（WebView2 包同时带入的 WPF `WindowsBase` 版本提示）为警告，不影响构建或运行；实际使用的是 WinForms 的 `Microsoft.Web.WebView2.WinForms` 控件。

### 7.2 `npm run test:desktop` 结果（打包后的 exe）

```text
DESKTOP SMOKE OK: packaged WebView2 app launched, seeded its workspace,
completed a real-model task, and cleaned up its backend.
```

具体验证：

- 使用隔离的 `POTATO_APP_DATA_DIR` 和 `POTATO_APP_WORKSPACE_DIR` 启动打包 exe；未使用开发者目录下的 `data/` 或 `workspace/`；
- 首次启动在临时工作区正确复制 `notes.txt`、`README.md`，`notes.txt` 含“苹果”；
- 通过 WebView2 的临时调试端口连接页面并检查 DOM：欢迎页可见、三档权限文案齐全、`/api/health` 返回 `version: 1.1.0`、LM Studio 显示已连接并选中 `claude-toolcall-slm-2b-safetensors`、无 console/运行时异常；
- 在该 WebView2 窗口中用 `Runtime.evaluate` 真实点击第一张任务卡，模型完成 `Read` 并回答“周末采购清单：- 苹果- 牛奶- 面包- 鸡蛋- 备注：苹果要挑脆一点的。”；页面无通知、工具状态“已完成”、发送按钮恢复，状态写入隔离的 appdata；
- 通过 `CloseMainWindow()` 发送 `WM_CLOSE` 正常关闭窗口；10 秒内进程退出，原后端端口 `/api/health` 不再可达，日志同时出现 `Backend healthy at ...` 与 `Desktop window closed; stopping bundled backend.`，确认随包 Node 后端没有被遗留。

另将最终 ZIP 解压到临时目录，把 `POTATO_DESKTOP_EXE` 指向解压后的 `PotatoAgent.exe`，再次运行同一桌面冒烟测试，全部通过——说明 ZIP 是自包含可运行的（只需系统现有的 WebView2 Runtime 和 LM Studio）。

### 7.3 `start.cmd` 一键启动验证

用隔离数据目录运行 `cmd.exe /c start.cmd`：脚本识别到构建已是最新，直接启动 `dist\PotatoAgent\PotatoAgent.exe`；约数秒内 WebView2 页面出现并连接到 LM Studio。随后用 `CloseMainWindow()` 关闭，窗口退出，随包 `node.exe`（独立 PID）同时消失，日志含停服记录。首次构建/源码变更时同一脚本会调用 `build-desktop.ps1 -ForLaunch` 自动重构建。
