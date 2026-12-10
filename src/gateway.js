import { config } from './config.js';
import { upstreamFetch } from './upstream-fetch.js';
import { store, maskKey } from './store.js';
import { log } from './logger.js';

/** 简单的并发池：对 items 逐个执行 worker，最多同时运行 concurrency 个。 */
export async function runPool(items, concurrency, worker) {
  const limit = Math.max(1, Math.min(Number(concurrency) || 1, 64));
  const results = new Array(items.length);
  let cursor = 0;
  async function runner() {
    while (true) {
      const i = cursor++;
      if (i >= items.length) return;
      try {
        results[i] = { ok: true, value: await worker(items[i], i) };
      } catch (err) {
        results[i] = { ok: false, error: err };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, runner));
  return results;
}

/**
 * 查询单个 key 的额度。返回 { balance, totalUsed, status, error }。
 * status: ok | low | invalid | error
 */
export async function fetchCredits(key, { timeoutMs = 15000 } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await upstreamFetch(config.creditsUrl, {
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      signal: ctrl.signal,
    });
    if (res.status === 401 || res.status === 403) {
      return { balance: null, totalUsed: null, status: 'invalid', error: `鉴权失败 (${res.status})` };
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return { balance: null, totalUsed: null, status: 'error', error: `HTTP ${res.status} ${body.slice(0, 200)}` };
    }
    const data = await res.json();
    const balance = toNumber(data.balance ?? data.available ?? data.remaining);
    const totalUsed = toNumber(data.total_used ?? data.totalUsed ?? data.used);
    const status = balance !== null && balance <= config.lowBalanceThreshold ? 'low' : 'ok';
    return { balance, totalUsed, status, error: '' };
  } catch (err) {
    const msg = err.name === 'AbortError' ? '请求超时' : String(err.message || err);
    return { balance: null, totalUsed: null, status: 'error', error: msg };
  } finally {
    clearTimeout(t);
  }
}

function toNumber(v) {
  if (v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

/**
 * 向上游转发 OpenAI 兼容请求。返回原始 fetch Response（便于流式透传）。
 * @param {string} key
 * @param {string} pathName 例如 /chat/completions
 * @param {object} body
 */
export async function forward(key, pathName, body, {
  method = 'POST',
  timeoutMs = 300000,
  extraHeaders = {},
  baseUrl = config.gatewayBaseUrl,
} = {}) {
  const url = `${baseUrl.replace(/\/$/, '')}${pathName}`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const headers = {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    };
    for (const [name, value] of Object.entries(extraHeaders || {})) {
      if (value == null || value === '') continue;
      headers[name] = value;
    }
    const res = await upstreamFetch(url, {
      method,
      headers,
      body: method === 'GET' ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
    return res;
  } finally {
    clearTimeout(t);
  }
}

const RETRYABLE = new Set([408, 409, 429, 500, 502, 503, 504]);
const COOLDOWN_MS = 90_000; // 429 限流后该 key 冷却 90 秒，期间不再优先选中

function markKey(k, status) {
  if (status === 401 || status === 403) return { status: 'invalid' };
  if (status === 402) return { status: 'low' };
  if (status === 429) return { cooldownUntil: Date.now() + COOLDOWN_MS };
  return {};
}

function snippet(text, max = 400) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/**
 * 从 Key 池选一个向上游转发，401/402/429/5xx 自动换下一个。
 * 成功返回 { ok, status, response, key, reqId }；失败返回 { ok:false, status, message, reqId }。
 */
export async function forwardWithFailover(pathName, body, {
  extraHeaders = {},
  method = 'POST',
  timeoutMs,
  scope = 'proxy',
  proxyLabel = '',
  baseUrl,
  modelName,
} = {}) {
  const reqId = Math.random().toString(36).slice(2, 8);
  const tried = new Set();
  const maxAttempts = Math.min(store.pickCandidates().length || 1, 5);
  let lastErr = null;
  const pkPrefix = proxyLabel ? `代理「${proxyLabel}」→ ` : '';
  const modelTag = `model=${modelName || body?.model || '?'}`;

  log.debug(scope, `${pkPrefix}${pathName} ← ${modelTag} stream=${body?.stream === true} [${reqId}]`);

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const k = store.nextKey(tried);
    if (!k) break;
    tried.add(k.id);
    const label = k.name || maskKey(k.key);
    log.debug(scope, `${pkPrefix}key「${label}」 ${modelTag} 尝试 #${attempt + 1} [${reqId}]`);
    try {
      const upstream = await forward(k.key, pathName, body, { method, extraHeaders, timeoutMs, baseUrl });

      if (!upstream.ok && (RETRYABLE.has(upstream.status) || upstream.status === 401 || upstream.status === 402 || upstream.status === 403)) {
        const patch = markKey(k, upstream.status);
        store.update(k.id, { failures: (k.failures || 0) + 1, lastError: `HTTP ${upstream.status}`, ...patch });
        lastErr = { status: upstream.status, body: await upstream.text().catch(() => '') };
        const note = patch.status ? { marked: patch.status } : (patch.cooldownUntil ? { cooldown: `${COOLDOWN_MS / 1000}s` } : undefined);
        log.warn(scope, `${pkPrefix}key「${label}」 ${modelTag} 返回 ${upstream.status}，切换下一个 [${reqId}]`, note);
        continue;
      }

      store.update(k.id, { requests: (k.requests || 0) + 1, lastUsed: Date.now() });
      log.info(scope, `${pkPrefix}key「${label}」 ${modelTag} → ${upstream.status} ${body?.stream ? '(流式)' : ''} [${reqId}]`);
      return { ok: true, status: upstream.status, response: upstream, key: k, reqId };
    } catch (err) {
      store.update(k.id, { failures: (k.failures || 0) + 1, lastError: String(err.message || err) });
      lastErr = { status: 502, body: String(err.message || err) };
      log.warn(scope, `${pkPrefix}key「${label}」 ${modelTag} 转发异常：${err.message} [${reqId}]`);
    }
  }

  const status = lastErr?.status || 503;
  const message = tried.size === 0
    ? '没有可用的 key（请在管理后台添加并刷新额度）'
    : `所有候选 key 均转发失败（尝试 ${tried.size} 个）。最后错误：${snippet(lastErr?.body || status)}`;
  log.error(scope, `${pathName} 失败 (${status})：${message} [${reqId}]`);
  return { ok: false, status, message, reqId, tried: tried.size };
}
