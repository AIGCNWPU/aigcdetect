import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import { parsePreviewOptions, buildSshArguments, assertLocalPortsAvailable, probeHealth, waitForTextServices, startTextPreview } from '../scripts/preview-text-server.mjs';

const validArgs = ['--host', 'example.org', '--user', 'preview-user'];
const listen = async server => { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return server.address().port; };
const close = server => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
async function freeOptions() {
  const servers = Array.from({ length: 3 }, () => net.createServer());
  const ports = await Promise.all(servers.map(listen));
  await Promise.all(servers.map(close));
  return { ...parsePreviewOptions(validArgs), port: ports[0], egtePort: ports[1], parserPort: ports[2] };
}
function fakeSsh() {
  const child = new EventEmitter(); child.exitCode = null; child.signalCode = null; child.kills = [];
  child.kill = signal => {
    child.kills.push(signal);
    queueMicrotask(() => { child.signalCode = signal; child.emit('exit', null, signal); });
    return true;
  };
  return child;
}

test('preview CLI rejects missing identities, option injection and conflicting local ports', () => {
  assert.deepEqual(parsePreviewOptions(validArgs), { host: 'example.org', user: 'preview-user', sshPort: 22, port: 4174, egtePort: 18112, parserPort: 18113 });
  assert.equal(parsePreviewOptions(['--host', '::1', '--user', 'preview_user', '--ssh-port', '22022']).host, '::1');
  for (const args of [[], ['--host', 'example.org'], ['--host', '-oProxyCommand=bad', '--user', 'user'], ['--host', 'example.org/path', '--user', 'user'], ['--host', 'example.org', '--user', 'user name'], [...validArgs, '--password', 'never-accepted'], [...validArgs, '--port', '1023'], [...validArgs, '--port', '0'], [...validArgs, '--port', '65536'], [...validArgs, '--ssh-port', '22.5'], [...validArgs, '--host', 'second.example'], [...validArgs, '--port', '18112']]) {
    assert.throws(() => parsePreviewOptions(args));
  }
});

test('SSH invocation uses inherited terminal authentication and only explicit loopback forwards', () => {
  const args = buildSshArguments(parsePreviewOptions(validArgs));
  const optionValues = args.filter((_, index) => args[index - 1] === '-o');
  assert.deepEqual(args.slice(0, 2), ['-F', 'none']);
  assert.ok(args.includes('-N'));
  for (const required of ['StrictHostKeyChecking=yes', 'ExitOnForwardFailure=yes', 'PubkeyAuthentication=no', 'PreferredAuthentications=password,keyboard-interactive', 'NumberOfPasswordPrompts=1', 'ForwardAgent=no', 'PermitLocalCommand=no']) assert.ok(optionValues.includes(required));
  assert.deepEqual(args.filter((_, index) => args[index - 1] === '-L'), ['127.0.0.1:18112:127.0.0.1:8012', '127.0.0.1:18113:127.0.0.1:8013']);
  assert.deepEqual(args.slice(-2), ['--', 'example.org']);
});

test('occupied ports are rejected and temporary reservations are released', async () => {
  const blocker = net.createServer(), port = await listen(blocker);
  try { await assert.rejects(assertLocalPortsAvailable([port]), /无法使用/); }
  finally { await close(blocker); }
  await assertLocalPortsAvailable([port]);
  await assertLocalPortsAvailable([port]);
});

test('health checks require a healthy JSON response and both service lanes', async () => {
  let response = { status: 200, body: { status: 'ok', ready: true } };
  const server = http.createServer((request, reply) => { reply.writeHead(response.status); reply.end(typeof response.body === 'string' ? response.body : JSON.stringify(response.body)); });
  const port = await listen(server);
  try {
    assert.equal(await probeHealth(port), true);
    for (const bad of [{ status: 200, body: { status: 'ok', ready: false } }, { status: 503, body: { ready: true } }, { status: 200, body: 'not json' }, { status: 200, body: {} }]) {
      response = bad; assert.equal(await probeHealth(port), false);
    }
  } finally { await close(server); }
  for (const failing of [18112, 18113]) {
    await assert.rejects(waitForTextServices({ egtePort: 18112, parserPort: 18113 }, { probe: async candidate => candidate !== failing, timeoutMs: 20, intervalMs: 1 }), /超时/);
  }
});

test('web listener waits for real service readiness and closes when its SSH child exits', async () => {
  const options = await freeOptions(), child = fakeSsh(), logs = [];
  let ready, factoryCalls = 0, spawnArgs;
  const gate = new Promise(resolve => { ready = resolve; });
  const starting = startTextPreview(options, {
    spawnSsh: (...args) => { spawnArgs = args; return child; },
    probe: async () => gate,
    createWebServer: async () => { factoryCalls++; return http.createServer((request, response) => response.end('connected')); },
    log: value => logs.push(value),
  });
  // Poll only local scheduling; no network or model request occurs before readiness.
  for (let count = 0; !spawnArgs && count < 30; count++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(spawnArgs); assert.equal(factoryCalls, 0);
  assert.equal(spawnArgs[2].shell, false); assert.equal(spawnArgs[2].stdio, 'inherit');
  ready(true);
  const preview = await starting;
  try {
    assert.equal(factoryCalls, 1); assert.equal(preview.server.address().address, '127.0.0.1');
    assert.match(logs.join('\n'), /健康检查通过/);
    child.exitCode = 255; child.emit('exit', 255, null);
    const result = await preview.done;
    assert.match(result.error.message, /SSH 连接已结束/);
    assert.equal(preview.server.listening, false);
    assert.deepEqual(child.kills, []);
  } finally { await preview.close(); }
});

test('failed health checks close only the spawned SSH child without creating a web server', async () => {
  const options = await freeOptions(), child = fakeSsh(); let factoryCalls = 0;
  await assert.rejects(startTextPreview(options, { spawnSsh: () => child, probe: async () => false, timeoutMs: 20, createWebServer: async () => { factoryCalls++; return http.createServer(); }, log: () => {} }), /超时/);
  assert.equal(factoryCalls, 0); assert.deepEqual(child.kills, ['SIGTERM']);
  await assertLocalPortsAvailable([options.port, options.egtePort, options.parserPort]);
});
