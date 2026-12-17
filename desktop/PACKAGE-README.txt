Potato Agent · WebView2 桌面版（Windows x64）
================================================

启动
----
双击 PotatoAgent.exe。

程序会自动：
1. 在后台启动随包附带的 Node 运行时（只监听 127.0.0.1 的随机端口）；
2. 创建/打开本地工作区：文档\PotatoAgent\workspace；
3. 在原生 WebView2 窗口中打开 Potato Agent 界面；
4. 关闭窗口时自动停止后台服务及它启动的命令进程。

第一次使用前请确认
------------------
- 已安装并启动 LM Studio，Local Server 地址为 http://127.0.0.1:1234；
- 已在 LM Studio 中加载模型：claude-toolcall-slm-2b-safetensors（或其他模型）；
- Windows 已安装 Microsoft Edge WebView2 Runtime（Windows 11 通常自带）。

数据在哪里
----------
- 会话、设置和 Skills：%LOCALAPPDATA%\PotatoAgent\data
- WebView2 数据：%LOCALAPPDATA%\PotatoAgent\WebView2
- 后台服务日志：%LOCALAPPDATA%\PotatoAgent\logs\server.log
- 默认工作区：文档\PotatoAgent\workspace
  （首次启动时若该目录为空，会复制示例文件 notes.txt、README.md）

权限小抄
--------
- 人工审查：写入、修改、删除和 PowerShell 都会先显示预览并等待你批准。
- 工作区内修改：工作区内的文件操作自动执行；越界文件操作被拦截；PowerShell 仍会先询问。
- 完全信任：工具自动执行；请只用于你信任的任务。硬安全阀仍会拦截明显的系统破坏性操作。

安全
----
- 文件工具在人工审查/工作区内修改模式下无法离开工作区，任何模式都无法访问应用数据目录。
- 在“人工审查”和“工作区内修改”模式下，只有你批准后 PowerShell 才会运行，
  并且它并不是操作系统级沙箱，拥有当前用户权限。请只批准你理解并信任的命令。
- 一轮只落盘一次成功的文件写入/编辑/删除，随后先汇报结果；复杂任务请分成多轮继续。

卸载/重置
---------
- 直接删除整个应用文件夹即可卸载程序。
- 想清空状态，请在程序关闭后删除 %LOCALAPPDATA%\PotatoAgent 文件夹。
- 工作区里的文件请自行保留或备份。
