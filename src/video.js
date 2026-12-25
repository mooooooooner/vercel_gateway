// Vercel AI Gateway 视频生成（Video）代理、异步任务追踪与大文件流式下载。
// 上游协议：/v{1..4}/ai/video-model、/video-model/start、/video-model/status、/video-model/content?token=...
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { config } from './config.js';
import { store, maskKey } from './store.js';
import { proxyKeyStore } from './proxy-keys.js';
import { forward, forwardWithFailover } from './gateway.js';
import { upstreamFetch } from './upstream-fetch.js';
import { extractUsage } from './usage.js';
import { log } from './logger.js';

const JOBS_FILE = path.join(config.dataDir, 'video-jobs.json');
const MAX_STORED_JOBS = 200;

function isPlainObject(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function ensureDir() {
  if (!fs.existsSync(config.dataDir)) fs.mkdirSync(config.dataDir, { recursive: true });
}

function writeJsonAtomic(file, data) {
  ensureDir();
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

function loadJobs() {
  try {
    if (!fs.existsSync(JOBS_FILE)) return [];
    const data = JSON.parse(fs.readFileSync(JOBS_FILE, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

class VideoJobStore {
  constructor() {
    this.items = loadJobs();
  }

  save() {
    if (this.items.length > MAX_STORED_JOBS) {
      this.items.splice(0, this.items.length - MAX_STORED_JOBS);
    }
    try {
      writeJsonAtomic(JOBS_FILE, this.items);
    } catch (err) {
      log.warn('video', `保存视频任务记录失败：${err.message}`);
    }
  }

  add(job) {
    this.items.push(job);
    this.save();
    return job;
  }

  getById(id) {
    return this.items.find((j) => j.id === id) || null;
  }

  findKeyIdByOperation(operation) {
    if (!operation) return null;
    const opKey = extractOperationKey(operation);
    if (!opKey) return null;
    for (let i = this.items.length - 1; i >= 0; i--) {
      if (this.items[i].operationKey === opKey && this.items[i].keyId) {
        return this.items[i].keyId;
      }
    }
    return null;
  }

  update(id, patch) {
    const job = this.getById(id);
    if (!job) return null;
    Object.assign(job, patch, { updatedAt: Date.now() });
    this.save();
    return job;
  }
}

export const videoJobStore = new VideoJobStore();

function extractOperationKey(operation) {
  if (!operation) return '';
  if (typeof operation === 'string') return operation.trim();
  if (isPlainObject(operation)) {
    const candidate = operation.id ?? operation.operationId ?? operation.jobId ?? operation.name;
    if (typeof candidate === 'string' || typeof candidate === 'number') return String(candidate);
    try { return JSON.stringify(operation); } catch { return ''; }
  }
  return '';
}

function getGatewayOrigin() {
  return config.gatewayBaseUrl.replace(/\/v\d+$/, '');
}

function collectForwardHeaders(req) {
  const extra = {};
  for (const [name, value] of Object.entries(req.headers || {})) {
    const lower = name.toLowerCase();
    if (typeof value !== 'string' || !value) continue;
    if (lower.startsWith('ai-')) {
      extra[lower] = lower === 'ai-gateway-auth-method' ? 'api-key' : value;
    } else if (lower === 'idempotency-key') {
      extra['idempotency-key'] = value;
    }
  }
  return extra;
}

function mergeVideoModelParams(clientBody, modelId) {
  const src = isPlainObject(clientBody) ? clientBody : {};
  if (!modelId) return src;
  const defaults = store.getSettings().modelParams?.[modelId];
  if (!isPlainObject(defaults)) return src;
  const out = { ...src };
  for (const [k, v] of Object.entries(defaults)) {
    if (!(k in src)) out[k] = v;
  }
  return out;
}

function buildVideoHeaders(model, extra = {}, specVersion = '4') {
  return {
    ...extra,
    'ai-gateway-protocol-version': extra['ai-gateway-protocol-version'] || '0.0.1',
    'ai-video-model-specification-version': extra['ai-video-model-specification-version'] || String(specVersion),
    ...(model ? { 'ai-model-id': model } : {}),
  };
}

/**
 * 优先使用创建该任务时的同一上游 Key 查询状态，避免多 Key 池查不到跨账号任务。
 */
async function forwardVideoStatus(pathName, body, { keyId, baseUrl, extraHeaders, modelName, timeoutMs = 60000 }) {
  const pinned = keyId ? store.getById(keyId) : null;
  if (pinned && pinned.enabled && pinned.status !== 'invalid') {
    const label = pinned.name || maskKey(pinned.key);
    try {
      const upstream = await forward(pinned.key, pathName, body, {
        method: 'POST',
        extraHeaders,
        baseUrl,
        timeoutMs,
      });
      log.info('video', `状态查询 key「${label}」 model=${modelName || '?'} → ${upstream.status}`);
      return { ok: true, status: upstream.status, response: upstream, key: pinned };
    } catch (err) {
      log.warn('video', `绑定 key「${label}」查询视频状态异常：${err.message}`);
      return { ok: false, status: 502, message: String(err.message || err) };
    }
  }
  return forwardWithFailover(pathName, body, {
    extraHeaders,
    baseUrl,
    modelName: modelName || 'video-status',
    scope: 'video',
    timeoutMs,
  });
}

/**
 * 安全代理 /v{ver}/ai/video-model/content?token=...（无 Authorization 头，防止 SSRF）。
 */
export async function proxyVideoContent(req, res, version = 'v4') {
  const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
  if (!token) {
    return res.status(400).json({ error: { message: '缺少 token 查询参数', type: 'invalid_request_error' } });
  }
  const safeVer = /^v[1-4]$/.test(version) ? version : 'v4';
  const targetUrl = `${getGatewayOrigin()}/${safeVer}/ai/video-model/content?token=${encodeURIComponent(token)}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 300000);
  res.on('close', () => {
    if (!res.writableEnded) ctrl.abort();
  });

  try {
    const upstream = await upstreamFetch(targetUrl, { method: 'GET', signal: ctrl.signal });
    res.status(upstream.status);
    const ct = upstream.headers.get('content-type');
    if (ct) res.setHeader('Content-Type', ct);
    const disp = upstream.headers.get('content-disposition');
    if (disp) res.setHeader('Content-Disposition', disp);

    if (upstream.body) {
      const nodeStream = Readable.fromWeb(upstream.body);
      res.on('close', () => nodeStream.destroy());
      nodeStream.on('error', (err) => {
        log.warn('video', `视频内容流式传输中断：${err.message}`);
        if (!res.writableEnded) res.end();
      });
      nodeStream.pipe(res);
      return;
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    return res.send(buf);
  } catch (err) {
    if (res.headersSent) return res.end();
    const status = err.name === 'AbortError' ? 504 : 502;
    return res.status(status).json({ error: { message: String(err.message || err), type: 'gateway_error' } });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 便捷 REST：提交异步视频生成任务（POST /v1/videos 或 POST /v1/videos/generations）。
 */
export async function handleCreateVideoJob(req, res) {
  const src = isPlainObject(req.body) ? req.body : {};
  const model = String(src.model || '').trim();
  if (!model) {
    return res.status(400).json({ error: { message: '缺少 model 字段', type: 'invalid_request_error' } });
  }
  const hasPrompt = typeof src.prompt === 'string' && src.prompt.trim();
  if (!hasPrompt && !src.image && !src.images && !src.video) {
    return res.status(400).json({ error: { message: '缺少 prompt（或参考媒体）字段', type: 'invalid_request_error' } });
  }

  const gatewayBody = mergeVideoModelParams({ ...src }, model);
  delete gatewayBody.model;

  const extraHeaders = buildVideoHeaders(model, collectForwardHeaders(req), '4');
  if (!extraHeaders['idempotency-key']) {
    extraHeaders['idempotency-key'] = crypto.randomUUID();
  }
  const baseUrl = `${getGatewayOrigin()}/v4/ai`;

  const result = await forwardWithFailover('/video-model/start', gatewayBody, {
    extraHeaders,
    proxyLabel: req.proxyKeyLabel,
    baseUrl,
    modelName: model,
    scope: 'video',
    timeoutMs: 120000,
  });

  if (!result.ok) {
    if (req.proxyKeyId) proxyKeyStore.recordFailure(req.proxyKeyId);
    return res.status(result.status).json({ error: { message: result.message, type: 'gateway_error' } });
  }

  res.setHeader('X-Gateway-Key-Id', result.key.id);
  const rawBuffer = Buffer.from(await result.response.arrayBuffer());
  let payload = null;
  try {
    payload = JSON.parse(rawBuffer.toString('utf8'));
  } catch {
    if (req.proxyKeyId) proxyKeyStore.recordFailure(req.proxyKeyId);
    return res.status(502).json({ error: { message: '上游返回的不是有效 JSON', type: 'gateway_error' } });
  }

  if (!result.response.ok) {
    if (req.proxyKeyId) proxyKeyStore.recordFailure(req.proxyKeyId);
    return res.status(result.status).json(payload);
  }

  const usage = extractUsage(payload);
  if (req.proxyKeyId) proxyKeyStore.recordUsage(req.proxyKeyId, usage);

  const id = crypto.randomUUID();
  const operation = payload?.operation ?? payload;
  videoJobStore.add({
    id,
    model,
    keyId: result.key.id,
    status: payload?.status || 'pending',
    operation,
    operationKey: extractOperationKey(operation),
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  log.info('video', `任务已提交 id=${id} model=${model} keyId=${result.key.id}`);
  return res.status(result.status >= 200 && result.status < 300 ? 202 : result.status).json({
    id,
    model,
    status: payload?.status || 'pending',
    keyId: result.key.id,
    operation,
    ...(payload?.warnings ? { warnings: payload.warnings } : {}),
    ...(payload?.providerMetadata ? { providerMetadata: payload.providerMetadata } : {}),
  });
}

/**
 * 便捷 REST：查询异步视频任务状态（GET /v1/videos/:id）。
 */
export async function handleGetVideoJob(req, res) {
  const job = videoJobStore.getById(req.params.id);
  if (!job) {
    return res.status(404).json({ error: { message: '未找到该视频任务', type: 'invalid_request_error' } });
  }

  const baseUrl = `${getGatewayOrigin()}/v4/ai`;
  const extraHeaders = buildVideoHeaders(job.model, collectForwardHeaders(req), '4');
  const body = isPlainObject(job.operation) && 'operation' in job.operation
    ? job.operation
    : { operation: job.operation };

  const result = await forwardVideoStatus('/video-model/status', body, {
    keyId: job.keyId,
    baseUrl,
    extraHeaders,
    modelName: job.model,
  });
  if (!result.ok) {
    return res.status(result.status).json({ error: { message: result.message, type: 'gateway_error' } });
  }

  const rawBuffer = Buffer.from(await result.response.arrayBuffer());
  let payload = null;
  try {
    payload = JSON.parse(rawBuffer.toString('utf8'));
  } catch {
    const ct = result.response.headers.get('content-type');
    if (ct) res.setHeader('Content-Type', ct);
    return res.status(result.status).send(rawBuffer);
  }

  if (result.response.ok && typeof payload?.status === 'string') {
    videoJobStore.update(job.id, { status: payload.status });
  }
  res.setHeader('X-Gateway-Key-Id', result.key.id);
  return res.status(result.status).json({
    id: job.id,
    model: job.model,
    ...payload,
  });
}

/**
 * AI SDK 透传：POST /v{ver}/ai/video-model/start（记录 operation → keyId 映射供 status 绑定）。
 */
export async function handleAiSdkVideoStart(req, res, version = 'v4') {
  const model = req.get('ai-model-id') || '';
  const body = mergeVideoModelParams(req.body || {}, model);
  const extraHeaders = collectForwardHeaders(req);
  if (!extraHeaders['idempotency-key']) {
    extraHeaders['idempotency-key'] = crypto.randomUUID();
  }
  const baseUrl = `${getGatewayOrigin()}/${version}/ai`;

  const result = await forwardWithFailover('/video-model/start', body, {
    extraHeaders,
    proxyLabel: req.proxyKeyLabel,
    baseUrl,
    modelName: model || 'video-start',
    scope: 'video',
    timeoutMs: 120000,
  });
  if (!result.ok) {
    if (req.proxyKeyId) proxyKeyStore.recordFailure(req.proxyKeyId);
    return res.status(result.status).json({ error: { message: result.message, type: 'gateway_error' } });
  }

  res.setHeader('X-Gateway-Key-Id', result.key.id);
  const ct = result.response.headers.get('content-type');
  if (ct) res.setHeader('Content-Type', ct);
  const rawBuffer = Buffer.from(await result.response.arrayBuffer());
  try {
    const payload = JSON.parse(rawBuffer.toString('utf8'));
    if (result.response.ok) {
      const op = payload?.operation ?? payload;
      const opKey = extractOperationKey(op);
      if (opKey) {
        videoJobStore.add({
          id: crypto.randomUUID(),
          model,
          keyId: result.key.id,
          status: payload?.status || 'pending',
          operation: op,
          operationKey: opKey,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        });
      }
      if (req.proxyKeyId) proxyKeyStore.recordUsage(req.proxyKeyId, extractUsage(payload));
    } else if (req.proxyKeyId) {
      proxyKeyStore.recordFailure(req.proxyKeyId);
    }
  } catch {}
  return res.status(result.status).send(rawBuffer);
}

/**
 * AI SDK 透传：POST /v{ver}/ai/video-model/status（若 operation 有记录则优先走原 Key）。
 */
export async function handleAiSdkVideoStatus(req, res, version = 'v4') {
  const model = req.get('ai-model-id') || '';
  const body = isPlainObject(req.body) ? req.body : {};
  const op = body.operation ?? body;
  const pinnedKeyId = videoJobStore.findKeyIdByOperation(op);
  const baseUrl = `${getGatewayOrigin()}/${version}/ai`;

  const result = await forwardVideoStatus('/video-model/status', body, {
    keyId: pinnedKeyId,
    baseUrl,
    extraHeaders: collectForwardHeaders(req),
    modelName: model || 'video-status',
  });
  if (!result.ok) {
    return res.status(result.status).json({ error: { message: result.message, type: 'gateway_error' } });
  }
  res.setHeader('X-Gateway-Key-Id', result.key.id);
  const ct = result.response.headers.get('content-type');
  if (ct) res.setHeader('Content-Type', ct);
  return res.status(result.status).send(Buffer.from(await result.response.arrayBuffer()));
}
