import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRuntime, PROJECT_ROOT } from './src/runtime.mjs';

const args = new Set(process.argv.slice(2));
const port = Number(process.env.PORT || process.env.POTATO_PORT || 4317);
const host = process.env.POTATO_HOST || '127.0.0.1';
const openBrowser = args.has('--open');

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('端口无效。请通过 PORT 环境变量指定 1–65535 的整数。');
  process.exit(1);
}

const runtime = await createRuntime({
  rootDir: PROJECT_ROOT,
  dataDir: process.env.POTATO_DATA_DIR || null,
  workspaceDir: process.env.POTATO_WORKSPACE_DIR || null,
  port,
  host,
});

try {
  const url = await runtime.listen({ port, host });
  console.log('');
  console.log('  🥔  Potato Agent 已启动');
  console.log(`  本机访问：${url}`);
  console.log(`  工作区：  ${runtime.store.settings.workspace}`);
  console.log(`  模型：    ${runtime.store.settings.model}`);
  console.log('  按 Ctrl+C 停止。');
  console.log('');
  if (openBrowser) {
    try {
      if (process.platform === 'win32') spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      else if (process.platform === 'darwin') spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
      else spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    } catch {}
  }
} catch (error) {
  console.error(`无法启动：${error.message}`);
  if (error.code === 'EADDRINUSE') console.error(`端口 ${port} 已被占用。请设置环境变量 PORT 换一个端口，例如：$env:PORT=4318; npm start`);
  process.exit(1);
}

let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`\n正在停止（${signal}）… 正在运行的命令会一并终止。`);
  await runtime.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
