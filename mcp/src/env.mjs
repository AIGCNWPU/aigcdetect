import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ALLOWED_KEY = /^(?:TEXT_MODEL|TEXT_IMPORT|EGTE|SERVICE|API|MCP)_[A-Z0-9_]+$/u;
const PROXY_KEYS = new Set(['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy']);

function decodeValue(raw) {
  const value = raw.trim();
  if (value.length >= 2 && value[0] === "'" && value.at(-1) === "'") return value.slice(1, -1);
  if (value.length >= 2 && value[0] === '"' && value.at(-1) === '"') {
    return value.slice(1, -1).replace(/\\n/gu, '\n').replace(/\\r/gu, '\r').replace(/\\"/gu, '"').replace(/\\\\/gu, '\\');
  }
  return value;
}

export function parseEnvText(text) {
  const values = {};
  for (const originalLine of String(text).replace(/^\uFEFF/u, '').split(/\r?\n/u)) {
    const line = originalLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/u.exec(line);
    if (!match) continue;
    if (!ALLOWED_KEY.test(match[1]) && !PROXY_KEYS.has(match[1])) continue;
    values[match[1]] = decodeValue(match[2]);
  }
  return values;
}

export function applyEnvText(text, target = process.env) {
  const values = parseEnvText(text);
  let applied = 0;
  for (const [key, value] of Object.entries(values)) {
    if (target[key] !== undefined) continue;
    target[key] = value;
    applied += 1;
  }
  return applied;
}

export function loadEnvFile(file = process.env.SERVICE_ENV_FILE || process.env.API_ENV_FILE || process.env.MCP_ENV_FILE || path.join(packageRoot, '.env'), target = process.env) {
  try {
    return applyEnvText(readFileSync(file, 'utf8'), target);
  } catch (error) {
    if (error?.code === 'ENOENT') return 0;
    throw error;
  }
}

export function integerEnv(env, keys, fallback, { min = 0, max = 10_000 } = {}) {
  const names = Array.isArray(keys) ? keys : [keys];
  for (const key of names) {
    if (env[key] === undefined || env[key] === '') continue;
    const value = Number(env[key]);
    if (!Number.isInteger(value) || value < min || value > max) return fallback;
    return value;
  }
  return fallback;
}

export function textEnv(env, keys) {
  for (const key of keys) {
    const value = env[key]?.trim();
    if (value) return value;
  }
  return '';
}

export function requiredToken(env = process.env) {
  const token = textEnv(env, ['SERVICE_AUTH_TOKEN', 'API_AUTH_TOKEN', 'MCP_AUTH_TOKEN']);
  if (!token) throw new Error('服务入口需要环境变量 SERVICE_AUTH_TOKEN。');
  return token;
}

// Kept for existing integrations that import the former stdio helpers.
export function packageRootDir() { return packageRoot; }
export function profileOf(env) { return env.MCP_PROFILE === 'provider' ? 'provider' : 'local'; }
