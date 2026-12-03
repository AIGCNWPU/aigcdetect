import { isIP } from 'node:net';

function privateAddress(hostname) {
  const version = isIP(hostname);
  if (version === 4) {
    const [a, b] = hostname.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
    return false;
  }
  if (version === 6) {
    const value = hostname.toLowerCase();
    return value === '::1' || value.startsWith('fc') || value.startsWith('fd') || value.startsWith('fe80:');
  }
  return false;
}

export function proxyUrlFromEnv(env = process.env) {
  return env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || '';
}

export function shouldBypassProxy(input, env = process.env) {
  const url = input instanceof URL ? input : new URL(String(input));
  const hostname = url.hostname.replace(/^\[|\]$/gu, '').toLowerCase();
  if (hostname === 'localhost' || privateAddress(hostname)) return true;
  const patterns = String(env.NO_PROXY || env.no_proxy || '').split(',').map(item => item.trim().toLowerCase()).filter(Boolean);
  return patterns.some(pattern => {
    if (pattern === '*') return true;
    const bare = pattern.replace(/^\*\.?/u, '').replace(/^\./u, '');
    return hostname === bare || hostname.endsWith(`.${bare}`);
  });
}

export function createOutboundFetch(env = process.env, { fetchImpl = globalThis.fetch, proxiedFetch } = {}) {
  const proxy = proxyUrlFromEnv(env);
  let agent;
  async function throughProxy(input, init) {
    if (proxiedFetch) return proxiedFetch(input, init);
    const undici = await import('undici');
    agent ||= new undici.ProxyAgent(proxy);
    return undici.fetch(input, { ...init, dispatcher: agent });
  }
  return async function outboundFetch(input, init) {
    const href = input instanceof URL ? input : typeof input === 'string' ? input : input?.url;
    if (!proxy || shouldBypassProxy(href, env)) return fetchImpl(input, init);
    return throughProxy(input, init);
  };
}
