import express from 'express';
import { Readable } from 'node:stream';
import { config } from './config.js';
import { store, maskKey } from './store.js';
import { modelCatalog } from './model-catalog.js';
import { proxyKeyStore } from './proxy-keys.js';
import { extractUsage, createSseUsageScanner } from './usage.js';
import { forward, forwardWithFailover } from './gateway.js';
import {
  SEARCH_PROVIDERS,
  FETCH_PROVIDERS,
  rewriteSearchAliasBody,
  buildSearchRequestBody,
  rewriteFetchAliasBody,
  buildFetchRequestBody,
} from './search.js';
import { BUILTIN_EMBEDDING_MODELS, normalizeEmbeddingBody } from './embeddings.js';
import {
  BUILTIN_RERANK_MODELS,
  RERANK_V1_ONLY_KEYS,
  normalizeRerankBody,
  adaptRerankDefaultsForAiSdk,
} from './rerank.js';
import {
  BUILTIN_TRANSCRIPTION_MODELS,
  handleOpenAiTranscription,
  normalizeAiSdkTranscriptionBody,
} from './transcription.js';
import {
  BUILTIN_SPEECH_MODELS,
  handleOpenAiSpeech,
  normalizeAiSdkSpeechBody,
} from './speech.js';
import {
  handleCreateVideoJob,
  handleGetVideoJob,
  handleAiSdkVideoStart,
  handleAiSdkVideoStatus,
  proxyVideoContent,
} from './video.js';
import { log } from './logger.js';

const rawMultipart = express.raw({ type: 'multipart/form-data', limit: '100mb' });

// 客户端代理鉴权：Authorization: Bearer 或 x-api-key。
// 代理 Key 由后台页面管理（data/proxy-keys.json，启动时用 .env 的 PROXY_API_KEYS 做种子）。
// 一个 key 都没有时保持旧行为：放行（/api/meta 会提示「代理无鉴权」）。
function proxyAuth(req, res, next) {
  if (proxyKeyStore.count() === 0) return next();
  const auth = req.get('authorization') || '';
  const bearer = /^Bearer\s+/i.test(auth) ? auth.replace(/^Bearer\s+/i, '').trim() : '';
  const token = bearer || req.get('x-api-key') || '';
  if (token) {
    const pk = proxyKeyStore.verify(token);
    if (pk) {
      req.proxyKeyId = pk.id;
      req.proxyKeyLabel = pk.name || maskKey(pk.key);
      return next();
    }
  }
  return res.status(401).json({ error: { message: '无效的 API Key', type: 'invalid_request_error', code: 'invalid_api_key' } });
}

function pickForwardHeaders(req) {
  const extra = {};
  for (const name of ['anthropic-version', 'anthropic-beta', 'idempotency-key']) {
    const val = req.get(name);
    if (val) extra[name] = val;
  }
  for (const [name, value] of Object.entries(req.headers || {})) {
    const lower = name.toLowerCase();
    if (!lower.startsWith('ai-') || typeof value !== 'string' || !value) continue;
    extra[lower] = lower === 'ai-gateway-auth-method' ? 'api-key' : value;
  }
  return extra;
}

function mergeModelParams(clientBody, modelOverride = '', { omitKeys, adaptDefaults } = {}) {
  const model = modelOverride || clientBody?.model;
  if (!model) return clientBody || {};
  const rawDefaults = store.getSettings().modelParams?.[model];
  if (!rawDefaults || typeof rawDefaults !== 'object') return clientBody || {};
  const defaults = typeof adaptDefaults === 'function' ? adaptDefaults(rawDefaults, model) : rawDefaults;
  if (!defaults || typeof defaults !== 'object') return clientBody || {};
  const omit = Array.isArray(omitKeys) && omitKeys.length ? new Set(omitKeys) : null;
  const out = { ...clientBody };
  for (const [key, value] of Object.entries(defaults)) {
    if (omit?.has(key)) continue;
    if (!(key in clientBody)) out[key] = value;
  }
  return out;
}

export { forwardWithFailover };

const EXTRA_MODELS = [
  {
    id: 'zai/glm-5.2',
    object: 'model',
    owned_by: 'zai',
    name: 'GLM 5.2',
    type: 'language',
  },
  // Vercel 内置搜索工具的模型别名（详见 src/search.js）。
  // 在后台「模型参数」页配置后即可出现在 /v1/models，客户端可将其作为
  // chat/completions 的 model 直接调用。
  ...Object.entries(SEARCH_PROVIDERS).map(([name, p]) => ({
    id: `${name}/search`,
    object: 'model',
    owned_by: name,
    name: p.label,
    type: 'search',
  })),
  ...Object.entries(FETCH_PROVIDERS).map(([name, p]) => ({
    id: `${name}/fetch`,
    object: 'model',
    owned_by: name,
    name: p.label,
    type: 'fetch',
  })),
  ...BUILTIN_EMBEDDING_MODELS,
  ...BUILTIN_RERANK_MODELS,
  ...BUILTIN_TRANSCRIPTION_MODELS,
  ...BUILTIN_SPEECH_MODELS,
];

// 仅保留可用且启用的模型（modelParams 键 ∪ 目录中受支持且启用的模型，再按 modelEnabled 过滤），
// 尽量用上游元数据补全字段；上游未返回时依次回退到内置定义、目录元数据或最小占位。
function buildModelList(ids, upstreamModels) {
  return ids.map((id) => {
    const upstream = upstreamModels.get(id);
    if (upstream) return upstream;
    const extra = EXTRA_MODELS.find((m) => m.id === id);
    if (extra) return extra;
    const entry = modelCatalog.getEntry(id);
    if (entry) {
      return {
        id,
        object: 'model',
        owned_by: id.includes('/') ? id.split('/')[0] : 'gateway',
        type: entry.type,
        ...(entry.pricing ? { pricing: entry.pricing } : {}),
      };
    }
    return {
      id,
      object: 'model',
      owned_by: id.includes('/') ? id.split('/')[0] : 'gateway',
    };
  });
}

function snippet(text, max = 400) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

async function handleForward(req, res, pathName, mergeDefaults, track = false, bodyOverride = null, opts = {}) {
  // bodyOverride：由 /v1/search 或搜索别名改写生成的请求体，替代客户端原始 body
  const clientBody = bodyOverride ?? req.body ?? {};
  const modelOverride = opts.modelOverride || '';
  let body = mergeDefaults
    ? mergeModelParams(clientBody, modelOverride, {
        omitKeys: opts.omitDefaultKeys,
        adaptDefaults: opts.adaptDefaults,
      })
    : clientBody;
  if (typeof opts.transformBody === 'function') {
    body = opts.transformBody(body);
  }
  const extraHeaders = pickForwardHeaders(req);
  const wantStream = body.stream === true;
  const injected = mergeDefaults && body !== clientBody
    ? Object.keys(body).filter((k) => !(k in clientBody))
    : [];
  if (injected.length) {
    log.debug('proxy', `${pathName} 注入字段`, { injected });
  }
  // 流式 chat 请求且客户端未指定时注入 include_usage，保证最后一个 chunk 带上 usage 供统计。
  if (track && pathName === '/chat/completions' && wantStream && !body.stream_options?.include_usage) {
    body = { ...body, stream_options: { ...(body.stream_options || {}), include_usage: true } };
    log.debug('proxy', `${pathName} 注入 stream_options.include_usage`);
  }

  const result = await forwardWithFailover(pathName, body, {
    extraHeaders,
    proxyLabel: req.proxyKeyLabel,
    baseUrl: opts.baseUrl,
    modelName: modelOverride || body?.model || '?',
    timeoutMs: opts.timeoutMs,
  });
  if (!result.ok) {
    if (track && req.proxyKeyId) proxyKeyStore.recordFailure(req.proxyKeyId);
    return res.status(result.status).json({ error: { message: result.message, type: 'gateway_error' } });
  }

  res.status(result.status);
  res.setHeader('X-Gateway-Key-Id', result.key.id);
  const ct = result.response.headers.get('content-type');
  if (ct) res.setHeader('Content-Type', ct);

  const isSse = wantStream || Boolean(ct && ct.includes('text/event-stream'));
  if (isSse && result.response.body) {
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    const nodeStream = Readable.fromWeb(result.response.body);
    res.on('close', () => nodeStream.destroy());
    nodeStream.on('error', (err) => {
      log.warn('proxy', `流式传输中断：${err.message} [${result.reqId}]`);
      if (!res.writableEnded) res.end();
    });
    // 旁路嗅探 SSE 中的 usage，结束时累计到代理 Key（客户端断开也会结算一次）。
    if (track && req.proxyKeyId) {
      const scanner = createSseUsageScanner();
      let settled = false;
      const finalize = () => {
        if (settled) return;
        settled = true;
        proxyKeyStore.recordUsage(req.proxyKeyId, scanner.result());
      };
      nodeStream.on('data', (chunk) => scanner.push(chunk.toString('utf8')));
      nodeStream.on('end', finalize);
      nodeStream.on('close', finalize);
    }
    nodeStream.pipe(res);
    return;
  }

  const buffer = Buffer.from(await result.response.arrayBuffer());
  if (track && req.proxyKeyId) {
    let usage = null;
    try {
      usage = extractUsage(JSON.parse(buffer.toString('utf8')));
    } catch {}
    proxyKeyStore.recordUsage(req.proxyKeyId, usage);
  }
  res.send(buffer);
}

export function createProxyRouter() {
  const router = express.Router();
  router.use(proxyAuth);

  // 聊天、嵌入、重排与语音转写接口开启按代理 Key 的用量统计；images / count_tokens 不统计。
  // model 为搜索/抓取别名（perplexity/search、deepseek/search、browserbase/fetch 等）时改写为「底层模型 + server tool」再转发。
  router.post('/chat/completions', (req, res) => {
    const rewrittenSearch = rewriteSearchAliasBody(req.body || {});
    if (rewrittenSearch?.error) {
      return res.status(400).json({ error: { message: rewrittenSearch.error, type: 'invalid_request_error' } });
    }
    if (rewrittenSearch) {
      log.debug('proxy', `搜索别名「${req.body.model}」→ ${rewrittenSearch.provider} + model=${rewrittenSearch.body.model} query=${snippet(rewrittenSearch.query, 120)}`);
      return handleForward(req, res, '/chat/completions', true, true, rewrittenSearch.body);
    }
    const rewrittenFetch = rewriteFetchAliasBody(req.body || {});
    if (rewrittenFetch?.error) {
      return res.status(400).json({ error: { message: rewrittenFetch.error, type: 'invalid_request_error' } });
    }
    if (rewrittenFetch) {
      log.debug('proxy', `抓取别名「${req.body.model}」→ ${rewrittenFetch.provider} + model=${rewrittenFetch.body.model} url=${snippet(rewrittenFetch.url, 120)}`);
      return handleForward(req, res, '/chat/completions', true, true, rewrittenFetch.body);
    }
    handleForward(req, res, '/chat/completions', true, true);
  });
  router.post('/completions', (req, res) => handleForward(req, res, '/completions', true, true));
  router.post('/embeddings', (req, res) =>
    handleForward(req, res, '/embeddings', true, true, null, { transformBody: normalizeEmbeddingBody })
  );
  router.post('/rerank', (req, res) =>
    handleForward(req, res, '/rerank', true, true, normalizeRerankBody(req.body || {}), {
      transformBody: normalizeRerankBody,
    })
  );
  router.post('/messages', (req, res) => handleForward(req, res, '/messages', true, true));
  router.post('/messages/count_tokens', (req, res) => handleForward(req, res, '/messages/count_tokens', true));
  router.post('/responses', (req, res) => handleForward(req, res, '/responses', true, true));
  router.post('/images/generations', (req, res) => handleForward(req, res, '/images/generations', true));
  router.post('/images/edits', (req, res) => handleForward(req, res, '/images/edits', true));
  router.post('/audio/transcriptions', rawMultipart, handleOpenAiTranscription);
  router.post('/audio/speech', handleOpenAiSpeech);

  // Vercel 搜索 API：POST /v1/search { query, provider?, model?, max_results?, ... }
  // 内部转成 chat/completions + vercel:<provider>_search server tool，返回标准 chat 响应。
  router.post('/search', (req, res) => {
    const built = buildSearchRequestBody(req.body || {});
    if (built.error) {
      return res.status(400).json({ error: { message: built.error, type: 'invalid_request_error' } });
    }
    log.debug('proxy', `/search provider=${built.provider} model=${built.model} query=${snippet(built.query, 120)}`);
    handleForward(req, res, '/chat/completions', true, true, built.body);
  });

  // Vercel 网页抓取 API：POST /v1/fetch { url, provider?, model?, format?, allow_redirects?, config?, ... }
  // 内部转成 chat/completions + vercel:<provider>_fetch server tool。
  router.post('/fetch', (req, res) => {
    const built = buildFetchRequestBody(req.body || {});
    if (built.error) {
      return res.status(400).json({ error: { message: built.error, type: 'invalid_request_error' } });
    }
    log.debug('proxy', `/fetch provider=${built.provider} model=${built.model} url=${snippet(built.url, 120)}`);
    handleForward(req, res, '/chat/completions', true, true, built.body);
  });

  // 异步视频生成（REST 封装，底层走 /v4/ai/video-model/start、/status 与 /content）
  // 注意：/videos/content 必须在 /videos/:id 之前注册。
  router.post('/videos', handleCreateVideoJob);
  router.post('/videos/generations', handleCreateVideoJob);
  router.get('/videos/content', (req, res) => proxyVideoContent(req, res, 'v4'));
  router.get('/videos/:id', handleGetVideoJob);

  // 模型列表：返回 modelParams 键 ∪ 目录中受支持且启用的模型（再按 modelEnabled 过滤）。
  // 尽量用上游元数据补全字段，但上游不可用时也照常返回本地配置/目录元数据。
  router.get('/models', async (req, res) => {
    const ids = store.enabledModelIds();
    const upstreamModels = new Map();
    const k = store.nextKey();
    if (k) {
      try {
        const upstream = await forward(k.key, '/models', null, { method: 'GET' });
        const ct = upstream.headers.get('content-type') || '';
        if (upstream.ok && ct.includes('application/json')) {
          const data = await upstream.json();
          for (const m of Array.isArray(data?.data) ? data.data : []) {
            if (m?.id) upstreamModels.set(m.id, m);
          }
        }
      } catch (err) {
        log.warn('proxy', `查询上游 /models 失败：${err.message}`);
      }
    }
    res.json({ object: 'list', data: buildModelList(ids, upstreamModels) });
  });

  return router;
}

/**
 * Cohere v2 兼容代理（POST /v2/rerank）：
 * 适配 Cohere v2 SDK（base_url / environment 指向网关根地址）与 Vercel AI Gateway /v2/rerank。
 */
export function createV2ProxyRouter() {
  const router = express.Router();
  router.use(proxyAuth);
  const gatewayOrigin = config.gatewayBaseUrl.replace(/\/v\d+$/, '');
  const baseUrl = `${gatewayOrigin}/v2`;

  router.post('/rerank', (req, res) =>
    handleForward(req, res, '/rerank', true, true, normalizeRerankBody(req.body || {}), {
      baseUrl,
      omitDefaultKeys: RERANK_V1_ONLY_KEYS,
      transformBody: normalizeRerankBody,
    })
  );

  return router;
}

/**
 * Vercel AI SDK (@ai-sdk/gateway) 原生协议代理：
 * 支持 baseURL 指向 /v1/ai、/v2/ai、/v3/ai 或 /v4/ai，覆盖 /embedding-model、/reranking-model、/transcription-model 与 /language-model。
 */
export function createAiSdkRouter(version = 'v4') {
  const router = express.Router();
  router.use(proxyAuth);
  const gatewayOrigin = config.gatewayBaseUrl.replace(/\/v\d+$/, '');
  const baseUrl = `${gatewayOrigin}/${version}/ai`;

  router.post('/embedding-model', (req, res) =>
    handleForward(req, res, '/embedding-model', true, true, null, {
      baseUrl,
      modelOverride: req.get('ai-model-id') || '',
    })
  );
  router.post('/reranking-model', (req, res) =>
    handleForward(req, res, '/reranking-model', true, true, null, {
      baseUrl,
      modelOverride: req.get('ai-model-id') || '',
      adaptDefaults: adaptRerankDefaultsForAiSdk,
    })
  );
  router.post('/transcription-model', (req, res) => {
    const modelId = req.get('ai-model-id') || '';
    handleForward(req, res, '/transcription-model', false, true, null, {
      baseUrl,
      modelOverride: modelId,
      timeoutMs: 600000,
      transformBody: (body) => normalizeAiSdkTranscriptionBody(body, modelId),
    });
  });
  router.post('/speech-model', (req, res) => {
    const modelId = req.get('ai-model-id') || '';
    handleForward(req, res, '/speech-model', false, true, null, {
      baseUrl,
      modelOverride: modelId,
      timeoutMs: 180000,
      transformBody: (body) => normalizeAiSdkSpeechBody(body, modelId),
    });
  });
  router.post('/video-model', (req, res) =>
    handleForward(req, res, '/video-model', true, true, null, {
      baseUrl,
      modelOverride: req.get('ai-model-id') || '',
      timeoutMs: 600000,
    })
  );
  router.post('/video-model/start', (req, res) => handleAiSdkVideoStart(req, res, version));
  router.post('/video-model/status', (req, res) => handleAiSdkVideoStatus(req, res, version));
  router.get('/video-model/content', (req, res) => proxyVideoContent(req, res, version));
  router.post('/language-model', (req, res) =>
    handleForward(req, res, '/language-model', true, true, null, {
      baseUrl,
      modelOverride: req.get('ai-model-id') || '',
    })
  );
  router.get('/config', async (req, res) => {
    const result = await forwardWithFailover('/config', null, {
      method: 'GET',
      baseUrl,
      extraHeaders: pickForwardHeaders(req),
      proxyLabel: req.proxyKeyLabel,
      modelName: 'config',
    });
    if (!result.ok) {
      return res.status(result.status).json({ error: { message: result.message, type: 'gateway_error' } });
    }
    res.status(result.status);
    const ct = result.response.headers.get('content-type');
    if (ct) res.setHeader('Content-Type', ct);
    res.send(Buffer.from(await result.response.arrayBuffer()));
  });

  return router;
}
