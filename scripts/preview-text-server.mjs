import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const LOOPBACK = '127.0.0.1';
const AUTH_TIMEOUT_MS = 10 * 60 * 1000;
const USAGE = 'node scripts/preview-text-server.mjs --host HOST --user USER [--ssh-port 22] [--port 4174] [--egte-port 18112] [--parser-port 18113]';

export function parsePreviewOptions(argv) {
  const names = new Map([['--host', 'host'], ['--user', 'user'], ['--ssh-port', 'sshPort'], ['--port', 'port'], ['--egte-port', 'egtePort'], ['--parser-port', 'parserPort']]);
  const values = { sshPort: 22, port: 4174, egtePort: 18112, parserPort: 18113 };
  const seen = new Set();
  if (argv.length === 1 && argv[0] === '--help') return { help: true };
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index], key = names.get(name), value = argv[index + 1];
    if (!key || seen.has(name) || !value || value.startsWith('--')) throw new Error('参数缺失、重复或不支持。' + USAGE);
    seen.add(name);
    if (key.endsWith('Port') || key === 'port') {
      if (!/^[1-9]\d{0,4}$/u.test(value) || Number(value) > 65535 || (key !== 'sshPort' && Number(value) < 1024)) throw new Error('SSH 端口应为 1–65535，本地端口应为 1024–65535。');
      values[key] = Number(value);
    } else values[key] = value;
  }
  const hostname = /^(?=.{1,253}$)[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?)*$/iu;
  if (!values.host || (!net.isIP(values.host) && !hostname.test(values.host))) throw new Error('请提供有效的 --host 主机名或 IP 地址。');
  if (!values.user || !/^[a-z_][a-z\d_.-]{0,63}$/iu.test(values.user)) throw new Error('请提供有效的 --user 用户名。');
  if (new Set([values.port, values.egtePort, values.parserPort]).size !== 3) throw new Error('网页、AI 和解析服务必须使用三个不同的本地端口。');
  return values;
}

export function buildSshArguments(options) {
  return ['-F', 'none', '-N', '-T', '-p', String(options.sshPort), '-l', options.user,
    '-o', 'StrictHostKeyChecking=yes', '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ControlMaster=no', '-o', 'ControlPath=none',
    '-o', 'PubkeyAuthentication=no', '-o', 'PreferredAuthentications=password,keyboard-interactive',
    '-o', 'NumberOfPasswordPrompts=1', '-o', 'PasswordAuthentication=yes', '-o', 'KbdInteractiveAuthentication=yes',
    '-o', 'ConnectionAttempts=1', '-o', 'ConnectTimeout=20',
    '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
    '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no', '-o', 'PermitLocalCommand=no',
    '-L', `${LOOPBACK}:${options.egtePort}:${LOOPBACK}:8012`,
    '-L', `${LOOPBACK}:${options.parserPort}:${LOOPBACK}:8013`, '--', options.host];
}

export async function assertLocalPortsAvailable(ports) {
  const reservations = [];
  try {
    for (const port of ports) {
      const server = net.createServer(); reservations.push(server);
      await new Promise((resolve, reject) => {
        server.once('error', () => reject(new Error(`本地端口 ${port} 无法使用，请选择空闲端口。`)));
        server.listen({ host: LOOPBACK, port, exclusive: true }, resolve);
      });
    }
  } finally {
    await Promise.all(reservations.map(server => new Promise(resolve => server.listening ? server.close(resolve) : resolve())));
  }
}

// Use node:http directly so proxy environment settings cannot intercept loopback health checks.
export function probeHealth(port, { signal, timeoutMs = 4000 } = {}) {
  return new Promise(resolve => {
    const request = http.get({ host: LOOPBACK, port, path: '/health', signal }, response => {
      let body = '', size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 65536) { response.destroy(); resolve(false); return; }
        body += chunk;
      });
      response.on('error', () => resolve(false));
      response.on('end', () => {
        try {
          const value = JSON.parse(body);
          resolve(response.statusCode === 200 && value.ready !== false && (value.ready === true || ['ok', 'healthy'].includes(value.status)));
        } catch { resolve(false); }
      });
    });
    request.on('error', () => resolve(false));
    request.setTimeout(timeoutMs, () => request.destroy());
  });
}

function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

export async function waitForTextServices(options, { signal, probe = probeHealth, timeoutMs = AUTH_TIMEOUT_MS, intervalMs = 1000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    const ready = await Promise.all([options.egtePort, options.parserPort].map(port => probe(port, { signal, timeoutMs: Math.min(4000, Math.max(1, deadline - Date.now())) })));
    signal?.throwIfAborted();
    if (ready.every(Boolean)) return;
    if (Date.now() >= deadline) break;
    await pause(Math.min(intervalMs, deadline - Date.now()), signal || new AbortController().signal);
  }
  throw new Error('等待 SSH 登录及 AI/解析健康检查超时；网页未启动，请检查终端提示和服务器连接权限。');
}

async function createSourceServer(options) {
  const { loadServerEnv } = await import('../src/server/env.js');
  process.env.NODE_ENV = 'development';
  process.env.NO_PROXY = 'localhost,127.0.0.1,::1';
  process.env.VERITAS_DATA_DIR = path.join(ROOT, 'tmp/local-text-preview/data');
  process.env.EGTE_API_URL = `http://${LOOPBACK}:${options.egtePort}/api/v1/infer/batch`;
  process.env.TEXT_IMPORT_PARSER_ENABLED = '1';
  process.env.TEXT_IMPORT_PARSER_URL = `http://${LOOPBACK}:${options.parserPort}/api/v1/html/parse`;
  process.env.TEXT_IMPORT_BROWSER_ENABLED = '0';
  let key;
  try { key = (await readFile(path.join(ROOT, 'api.txt'), 'utf8')).replace(/^\uFEFF/u, '').trim(); }
  catch { throw new Error('无法读取本机 api.txt，请检查本机模型配置。'); }
  if (!key || /\s/u.test(key)) throw new Error('api.txt 必须仅包含有效的模型 Key。');
  process.env.TEXT_MODEL_API_KEY = key;
  loadServerEnv(path.join(ROOT, '.env'));
  const { createTextModelClient } = await import('../src/modules/text/model-client.js');
  const textModelClient = createTextModelClient({ env: process.env });
  if (!textModelClient.configured) throw new Error('本机文本模型配置不完整，网页未启动。');
  const { createServer } = await import('./serve.mjs');
  return createServer({ proxy: false, enforceCredits: false, textModelClient });
}

export async function startTextPreview(options, { spawnSsh = spawn, createWebServer = createSourceServer, probe = probeHealth, timeoutMs = AUTH_TIMEOUT_MS, log = console.log } = {}) {
  const abort = new AbortController();
  let ssh, server, stopping = false, cleanup;
  let resolveDone;
  const done = new Promise(resolve => { resolveDone = resolve; });
  const onInterrupt = () => { void close(); };
  const close = error => {
    if (cleanup) return cleanup;
    stopping = true;
    abort.abort(error || Object.assign(new Error('预览已停止。'), { code: 'PREVIEW_STOPPED' }));
    cleanup = (async () => {
      process.removeListener('SIGINT', onInterrupt); process.removeListener('SIGTERM', onInterrupt);
      if (server) { server.closeAllConnections?.(); await new Promise(resolve => server.close(() => resolve())); }
      if (ssh && ssh.exitCode == null && ssh.signalCode == null) {
        await new Promise(resolve => {
          const timer = setTimeout(() => { ssh.kill('SIGKILL'); resolve(); }, 2000);
          ssh.once('exit', () => { clearTimeout(timer); resolve(); });
          ssh.kill('SIGTERM');
        });
      }
      resolveDone({ error });
    })();
    return cleanup;
  };
  process.once('SIGINT', onInterrupt); process.once('SIGTERM', onInterrupt);
  try {
    await assertLocalPortsAvailable([options.port, options.egtePort, options.parserPort]);
    abort.signal.throwIfAborted();
    log('请在系统 SSH 提示中输入密码（输入不回显，不会保存）。等待 AI 和解析服务连接成功后才启动网页。');
    const executable = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe') : 'ssh';
    ssh = spawnSsh(executable, buildSshArguments(options), { shell: false, stdio: 'inherit', windowsHide: false });
    ssh.once('error', () => { void close(new Error('系统 SSH 无法启动，请检查 OpenSSH 安装。')); });
    ssh.once('exit', () => { if (!stopping) void close(new Error('SSH 连接已结束，本地预览随之关闭。请查看终端中的 SSH 提示。')); });
    await waitForTextServices(options, { signal: abort.signal, probe, timeoutMs });
    abort.signal.throwIfAborted();
    server = await createWebServer(options);
    if (stopping) { server.closeAllConnections?.(); server.close(); abort.signal.throwIfAborted(); }
    server.requestTimeout = 1800000; server.headersTimeout = 1800000;
    server.on('error', () => { void close(new Error('本地网页监听失败，预览连接已关闭。')); });
    await new Promise((resolve, reject) => {
      const onAbort = () => reject(abort.signal.reason);
      abort.signal.addEventListener('abort', onAbort, { once: true });
      server.listen(options.port, LOOPBACK, () => { abort.signal.removeEventListener('abort', onAbort); resolve(); });
    });
    abort.signal.throwIfAborted();
    log(`AI 和解析服务健康检查通过。小说网页：http://${LOOPBACK}:${options.port}/#/text/novel`);
    log('保持本终端运行；按 Ctrl+C 同时关闭本地网页和本次 SSH 隧道。');
    return { server, ssh, close, done };
  } catch (error) { await close(error); throw error; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const options = parsePreviewOptions(process.argv.slice(2));
    if (options.help) console.log(USAGE);
    else {
      if (!process.stdin.isTTY) throw new Error('请在可交互的本机终端中运行，以便系统 SSH 安全接收密码。');
      const preview = await startTextPreview(options);
      const { error } = await preview.done;
      if (error) throw error;
    }
  } catch (error) { if (error.code !== 'PREVIEW_STOPPED') { console.error(error.message); process.exitCode = 1; } }
}
