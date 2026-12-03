import { TextAnalysisError } from './core/text-analysis-error.js';
import { integerEnv } from './env.mjs';

function busy() {
  return new TextAnalysisError('BUSY', '当前请求较多，请稍后重试。', 429);
}

export function createLimiter({ concurrency, queueLength, waitMs }) {
  let active = 0;
  const waiting = [];

  function start(job) {
    active += 1;
    Promise.resolve()
      .then(job.task)
      .then(job.resolve, job.reject)
      .finally(() => {
        active -= 1;
        pump();
      });
  }

  function pump() {
    while (active < concurrency && waiting.length) {
      const job = waiting.shift();
      job.clear();
      start(job);
    }
  }

  return function limit(task) {
    if (active < concurrency && waiting.length === 0) {
      return new Promise((resolve, reject) => start({ task, resolve, reject, clear() {} }));
    }
    if (waiting.length >= queueLength) return Promise.reject(busy());
    return new Promise((resolve, reject) => {
      const job = { task, resolve, reject, clear() { clearTimeout(timer); } };
      const timer = setTimeout(() => {
        const index = waiting.indexOf(job);
        if (index < 0) return;
        waiting.splice(index, 1);
        reject(busy());
      }, waitMs);
      waiting.push(job);
    });
  };
}

export function limiterSettings(env = process.env) {
  const local = env.MCP_PROFILE === 'local';
  const waitMs = integerEnv(env, ['SERVICE_QUEUE_WAIT_MS', 'API_QUEUE_WAIT_MS', 'MCP_QUEUE_WAIT_MS'], local ? 2_000 : 30_000, { min: 1, max: 600_000 });
  const lane = (name, concurrencyDefault, queueDefault) => ({
    concurrency: integerEnv(env, [`SERVICE_${name}_CONCURRENCY`, `API_${name}_CONCURRENCY`, `MCP_${name}_CONCURRENCY`], concurrencyDefault, { min: 1, max: 256 }),
    queueLength: integerEnv(env, [`SERVICE_${name}_QUEUE`, `API_${name}_QUEUE`, `MCP_${name}_QUEUE`], queueDefault, { min: 0, max: 10_000 }),
    waitMs,
  });
  return {
    egte: lane('EGTE', local ? 1 : 2, local ? 1 : 8),
    model: lane('MODEL', local ? 1 : 4, local ? 1 : 16),
    import: lane('IMPORT', local ? 1 : 4, local ? 1 : 16),
  };
}

export function createLimiters(env = process.env) {
  const settings = limiterSettings(env);
  return {
    settings,
    egte: createLimiter(settings.egte),
    model: createLimiter(settings.model),
    import: createLimiter(settings.import),
  };
}

const LANE_ORDER = ['egte', 'model', 'import'];

export function runWithLanes(limiters, lanes, task) {
  const selected = LANE_ORDER.filter(name => lanes.includes(name));
  const invoke = index => (index >= selected.length ? task() : limiters[selected[index]](() => invoke(index + 1)));
  return invoke(0);
}
