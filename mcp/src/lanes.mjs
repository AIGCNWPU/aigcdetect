export const STATUS_PATH = '/api/v1/text/status';

export const REST_PATHS = Object.freeze([
  STATUS_PATH,
  '/api/v1/text/news/import',
  '/api/v1/text/news/ai-risk',
  '/api/v1/text/news/proofreading',
  '/api/v1/text/novel/import',
  '/api/v1/text/novel/ai-risk',
  '/api/v1/text/novel/quality',
  '/api/v1/text/novel/rewrite',
  '/api/v1/text/news',
  '/api/v1/text/novel',
]);

const PATH_LANES = Object.freeze({
  [STATUS_PATH]: [],
  '/api/v1/text/news/import': ['import'],
  '/api/v1/text/news/ai-risk': ['egte'],
  '/api/v1/text/news/proofreading': ['model'],
  '/api/v1/text/novel/import': ['import'],
  '/api/v1/text/novel/ai-risk': ['egte'],
  '/api/v1/text/novel/quality': ['model'],
  '/api/v1/text/novel/rewrite': ['model'],
});

export const MCP_PATH = '/mcp';

export function isPublicPath(pathname) {
  return pathname === MCP_PATH || REST_PATHS.includes(pathname);
}

export function lanesFor(pathname, payload) {
  if (Object.hasOwn(PATH_LANES, pathname)) return PATH_LANES[pathname];
  if (pathname.endsWith('/import')) return ['import'];
  const checks = Array.isArray(payload?.checks) ? payload.checks : [];
  const lanes = [];
  if (payload?.action === 'rewrite' || checks.some(check => ['proofreading', 'repetition', 'padding'].includes(check))) lanes.push('model');
  if (checks.includes('ai-risk')) lanes.push('egte');
  return lanes.length ? lanes : ['model'];
}
