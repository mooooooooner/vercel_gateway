// Vercel AI Gateway Rerank 模型元数据、请求归一化与后台调试接口。
import { config } from './config.js';
import { forward, forwardWithFailover } from './gateway.js';
import { store } from './store.js';
import { extractUsage } from './usage.js';
import { log } from './logger.js';

export const DEFAULT_RERANK_MODEL = 'cohere/rerank-v5-pro';

// 离线/未配置上游 Key 时的内置 Rerank 模型目录（字段与 Vercel /v1/models 对齐）。
export const BUILTIN_RERANK_MODELS = [
  {
    id: 'cohere/rerank-v5-pro',
    object: 'model',
    owned_by: 'cohere',
    name: 'Cohere Rerank 5 Pro',
    description: 'Cohere flagship multilingual text reranking model for complex queries and long or domain-specific documents, 32K context, 100+ languages.',
    context_window: 32768,
    max_tokens: 32768,
    type: 'reranking',
    pricing: { input: '0.00000005' },
  },
  {
    id: 'cohere/rerank-v5-fast',
    object: 'model',
    owned_by: 'cohere',
    name: 'Cohere Rerank 5 Fast',
    description: 'Multilingual text reranking model optimized for low latency and high throughput, 32K context, 100+ languages.',
    context_window: 32768,
    max_tokens: 32768,
    type: 'reranking',
    pricing: { input: '0.00000002' },
  },
  {
    id: 'cohere/rerank-v4-pro',
    object: 'model',
    owned_by: 'cohere',
    name: 'Cohere Rerank 4 Pro',
    description: 'Multilingual reranking model for documents and semi-structured data (JSON), optimized for quality and complex queries.',
    context_window: 32000,
    max_tokens: 32000,
    type: 'reranking',
    pricing: {},
  },
  {
    id: 'cohere/rerank-v4-fast',
    object: 'model',
    owned_by: 'cohere',
    name: 'Cohere Rerank 4 Fast',
    description: 'Lightweight multilingual reranking model for low latency and high throughput use-cases.',
    context_window: 32000,
    max_tokens: 32000,
    type: 'reranking',
    pricing: {},
  },
  {
    id: 'cohere/rerank-v3.5',
    object: 'model',
    owned_by: 'cohere',
    name: 'Cohere Rerank 3.5',
    description: 'Reranking model for documents and semi-structured data (JSON), 4K context.',
    context_window: 4096,
    max_tokens: 4096,
    type: 'reranking',
    pricing: {},
  },
  {
    id: 'voyage/rerank-3',
    object: 'model',
    owned_by: 'voyage',
    name: 'Voyage Rerank 3',
    description: 'General-purpose reranker optimized for retrieval accuracy, 32K context.',
    context_window: 32000,
    max_tokens: 32000,
    type: 'reranking',
    pricing: { input: '0.00000005' },
  },
  {
    id: 'voyage/rerank-3-lite',
    object: 'model',
    owned_by: 'voyage',
    name: 'Voyage Rerank 3 Lite',
    description: 'Fast, cost-effective reranker optimized for latency-sensitive retrieval, 32K context.',
    context_window: 32000,
    max_tokens: 32000,
    type: 'reranking',
    pricing: { input: '0.00000002' },
  },
  {
    id: 'voyage/rerank-2.5',
    object: 'model',
    owned_by: 'voyage',
    name: 'Voyage Rerank 2.5',
    description: 'Generalist reranker optimized for quality with instruction-following and multilingual support.',
    context_window: 32000,
    max_tokens: 32000,
    type: 'reranking',
    pricing: { input: '0.00000005' },
  },
  {
    id: 'voyage/rerank-2.5-lite',
    object: 'model',
    owned_by: 'voyage',
    name: 'Voyage Rerank 2.5 Lite',
    description: 'Generalist reranker optimized for latency and quality with instruction-following and multilingual support.',
    context_window: 32000,
    max_tokens: 32000,
    type: 'reranking',
    pricing: { input: '0.00000002' },
  },
];

// REST /v1/rerank 与 /v2/rerank 的常见别名 → Cohere 标准 snake_case 字段映射
const RERANK_FIELD_ALIASES = [
  ['topN', 'top_n'],
  ['top_k', 'top_n'],
  ['topK', 'top_n'],
  ['maxTokensPerDoc', 'max_tokens_per_doc'],
  ['maxChunksPerDoc', 'max_chunks_per_doc'],
  ['returnDocuments', 'return_documents'],
  ['rankFields', 'rank_fields'],
];

// 仅 /v1/rerank 支持、/v2/rerank 不支持的字段（从 modelParams 注入时对 v2 自动剔除）
export const RERANK_V1_ONLY_KEYS = ['return_documents', 'rank_fields', 'returnDocuments', 'rankFields'];

/**
 * 归一化 Cohere 兼容 /v1/rerank 与 /v2/rerank 请求体：
 * - 将 camelCase / Voyage 别名（topN、top_k、maxTokensPerDoc、returnDocuments、rankFields 等）
 *   映射为标准 snake_case 字段。
 * - 若客户端未传相关别名则原样返回。
 */
export function normalizeRerankBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const hasAlias = RERANK_FIELD_ALIASES.some(([from]) => from in body);
  if (!hasAlias) return body;

  const out = { ...body };
  for (const [from, to] of RERANK_FIELD_ALIASES) {
    if (from in out) {
      if (out[to] === undefined) out[to] = out[from];
      delete out[from];
    }
  }
  return out;
}

/**
 * 将 modelParams 中的 REST 风格默认参数适配到 Vercel AI SDK (/v*\/ai/reranking-model) 协议：
 * - top_n / top_k / topK → topN（仅客户端未传 topN 时）
 * - cohere/* 模型的 max_tokens_per_doc / maxTokensPerDoc → providerOptions.cohere.maxTokensPerDoc
 * - 忽略 REST 专有字段（return_documents、rank_fields、max_chunks_per_doc），避免污染 AI SDK 载荷
 */
export function adaptRerankDefaultsForAiSdk(defaults, modelId = '') {
  if (!defaults || typeof defaults !== 'object' || Array.isArray(defaults)) return {};
  const out = {};
  const isCohere = String(modelId || '').trim().toLowerCase().startsWith('cohere/');
  let cohereMaxTokens;

  for (const [key, value] of Object.entries(defaults)) {
    if (key === 'topN' || key === 'top_n' || key === 'top_k' || key === 'topK') {
      if (out.topN === undefined) out.topN = value;
      continue;
    }
    if (key === 'max_tokens_per_doc' || key === 'maxTokensPerDoc') {
      if (isCohere) cohereMaxTokens = value;
      continue;
    }
    if (key === 'return_documents' || key === 'returnDocuments'
      || key === 'rank_fields' || key === 'rankFields'
      || key === 'max_chunks_per_doc' || key === 'maxChunksPerDoc') {
      continue;
    }
    out[key] = value;
  }

  if (cohereMaxTokens !== undefined) {
    const existingProviderOpts = (out.providerOptions && typeof out.providerOptions === 'object' && !Array.isArray(out.providerOptions))
      ? out.providerOptions
      : {};
    const existingCohere = (existingProviderOpts.cohere && typeof existingProviderOpts.cohere === 'object' && !Array.isArray(existingProviderOpts.cohere))
      ? existingProviderOpts.cohere
      : {};
    if (existingCohere.maxTokensPerDoc === undefined) {
      out.providerOptions = {
        ...existingProviderOpts,
        cohere: { ...existingCohere, maxTokensPerDoc: cohereMaxTokens },
      };
    }
  }

  return out;
}

function getGatewayOrigin() {
  return config.gatewayBaseUrl.replace(/\/v\d+$/, '');
}

function normalizeDocuments(raw) {
  if (typeof raw === 'string') {
    const s = raw.trim();
    return s ? [s] : [];
  }
  if (!Array.isArray(raw)) return [];
  const docs = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      const s = item.trim();
      if (s) docs.push(s);
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      docs.push(item);
    }
  }
  return docs;
}

function normalizeRankFields(raw) {
  if (Array.isArray(raw)) {
    return raw.map((s) => String(s ?? '').trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    return raw.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

function extractSearchUnits(data) {
  const v = data?.meta?.billed_units?.search_units
    ?? data?.providerMetadata?.cohere?.meta?.billed_units?.search_units;
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

async function fetchUpstreamRerankModels() {
  const map = new Map(BUILTIN_RERANK_MODELS.map((m) => [m.id, m]));
  const k = store.nextKey();
  if (!k) return [...map.values()];
  try {
    const res = await forward(k.key, '/models', null, { method: 'GET', timeoutMs: 15000 });
    const ct = res.headers.get('content-type') || '';
    if (res.ok && ct.includes('application/json')) {
      const data = await res.json();
      for (const m of Array.isArray(data?.data) ? data.data : []) {
        if (m?.id && (m?.type === 'reranking' || m?.type === 'rerank')) {
          const fallback = map.get(m.id);
          map.set(m.id, fallback ? { ...fallback, ...m } : m);
        }
      }
    }
  } catch (err) {
    log.warn('rerank', `拉取上游 rerank 模型列表失败，使用内置目录：${err.message}`);
  }
  return [...map.values()];
}

export function attachRerankRoutes(router) {
  router.get('/rerank/models', async (req, res) => {
    const items = await fetchUpstreamRerankModels();
    res.json({ defaultModel: DEFAULT_RERANK_MODEL, items });
  });

  router.post('/rerank/run', async (req, res) => {
    const model = String(req.body?.model || DEFAULT_RERANK_MODEL).trim() || DEFAULT_RERANK_MODEL;
    const query = String(req.body?.query ?? '').trim();
    if (!query) {
      return res.status(400).json({ error: { message: '请输入查询文本（query）' } });
    }

    const documents = normalizeDocuments(req.body?.documents);
    if (documents.length === 0) {
      return res.status(400).json({ error: { message: '请提供至少一条候选文档（documents）' } });
    }
    if (documents.length > 500) {
      return res.status(400).json({ error: { message: '单次调试最多支持 500 条文档' } });
    }

    const hasObjectDocs = documents.some((d) => typeof d === 'object');
    const rankFields = normalizeRankFields(req.body?.rank_fields ?? req.body?.rankFields);
    const returnDocuments = Boolean(req.body?.return_documents ?? req.body?.returnDocuments);
    const requestedVersion = String(req.body?.apiVersion || '').trim().toLowerCase();
    // 对象文档、rank_fields、return_documents 仅 /v1/rerank 支持，自动切换到 v1
    const apiVersion = (requestedVersion === 'v1' || hasObjectDocs || rankFields.length > 0 || returnDocuments)
      ? 'v1'
      : 'v2';

    const body = { model, query, documents };

    const topNRaw = req.body?.top_n ?? req.body?.topN;
    if (topNRaw !== undefined && topNRaw !== null && topNRaw !== '') {
      const topN = Math.floor(Number(topNRaw));
      if (!Number.isFinite(topN) || topN < 1) {
        return res.status(400).json({ error: { message: 'top_n 必须为正整数' } });
      }
      body.top_n = topN;
    }

    const maxTokensRaw = req.body?.max_tokens_per_doc ?? req.body?.maxTokensPerDoc;
    if (maxTokensRaw !== undefined && maxTokensRaw !== null && maxTokensRaw !== '') {
      const maxTokens = Math.floor(Number(maxTokensRaw));
      if (!Number.isFinite(maxTokens) || maxTokens < 1) {
        return res.status(400).json({ error: { message: 'max_tokens_per_doc 必须为正整数' } });
      }
      body.max_tokens_per_doc = maxTokens;
    }

    if (apiVersion === 'v1') {
      if (rankFields.length > 0) body.rank_fields = rankFields;
      if (returnDocuments) body.return_documents = true;
    }

    const baseUrl = apiVersion === 'v1'
      ? config.gatewayBaseUrl
      : `${getGatewayOrigin()}/v2`;

    const t0 = Date.now();
    const result = await forwardWithFailover('/rerank', body, {
      scope: 'rerank',
      timeoutMs: 120000,
      baseUrl,
      modelName: model,
    });
    if (!result.ok) {
      return res.status(result.status).json({ error: { message: result.message, type: 'gateway_error' } });
    }

    let payload;
    try {
      payload = JSON.parse(Buffer.from(await result.response.arrayBuffer()).toString('utf8'));
    } catch {
      return res.status(502).json({ error: { message: '上游返回的不是有效 JSON' } });
    }

    if (!result.response.ok) {
      const msg = payload?.error?.message || payload?.message || `上游返回 HTTP ${result.status}`;
      return res.status(result.status).json({ error: { message: String(msg) } });
    }

    const elapsedMs = Date.now() - t0;
    const usage = extractUsage(payload);
    const searchUnits = extractSearchUnits(payload);
    const rawResults = Array.isArray(payload?.results) ? payload.results : [];
    const rows = rawResults.map((row, rankIdx) => {
      const idx = Number.isInteger(row?.index) ? row.index : rankIdx;
      const score = Number(row?.relevance_score ?? row?.relevanceScore ?? 0);
      const returnedDoc = row?.document !== undefined
        ? (typeof row.document === 'object' && row.document !== null && 'text' in row.document && Object.keys(row.document).length === 1
          ? row.document.text
          : row.document)
        : undefined;
      return {
        rank: rankIdx + 1,
        index: idx,
        relevance_score: Number.isFinite(score) ? score : 0,
        document: returnedDoc !== undefined ? returnedDoc : (documents[idx] ?? ''),
      };
    });

    log.info(
      'rerank',
      `重排成功 (${apiVersion}) model=${model} docs=${documents.length} returned=${rows.length} tokens=${usage?.promptTokens ?? '—'} units=${searchUnits ?? '—'} cost=${usage?.cost ?? '—'}`
    );
    res.json({
      id: payload?.id || null,
      model,
      apiVersion,
      keyId: result.key.id,
      elapsedMs,
      query,
      totalDocuments: documents.length,
      usage,
      searchUnits,
      results: rows,
      meta: payload?.meta ?? null,
    });
  });
}
