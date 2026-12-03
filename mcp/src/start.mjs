import { pathToFileURL } from 'node:url';
import { integerEnv, loadEnvFile, requiredToken } from './env.mjs';
import { createHttpServer } from './http.mjs';
import { createProxyServer } from './proxy.mjs';
import { createRuntime } from './runtime.mjs';

export function startServices({ env = process.env } = {}) {
  requiredToken(env);
  const host = env.SERVICE_HOST || env.API_HOST || '127.0.0.1';
  const port = integerEnv(env, ['SERVICE_PORT', 'API_PORT'], 8088, { min: 1, max: 65535 });
  const proxyHost = env.SERVICE_PROXY_HOST || env.API_PROXY_HOST || env.MCP_HOST || '127.0.0.1';
  const proxyPort = integerEnv(env, ['SERVICE_PROXY_PORT', 'API_PROXY_PORT', 'MCP_PORT'], 8080, { min: 1, max: 65535 });
  const runtime = createRuntime({ env });
  const httpServer = createHttpServer({ env, runtime });
  const proxy = createProxyServer({ env, upstream: `http://${host}:${port}` });
  httpServer.listen(port, host, () => {
    proxy.listen(proxyPort, proxyHost, () => {
      console.error(`对外代理 http://${proxyHost}:${proxyPort}，内部服务 http://${host}:${port}`);
    });
  });
  return {
    httpServer,
    proxy,
    close() {
      proxy.close();
      httpServer.close();
    },
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  loadEnvFile();
  try {
    const services = startServices();
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => services.close());
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
