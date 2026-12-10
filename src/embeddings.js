// Vercel AI Gateway Embedding 模型元数据、请求归一化与后台调试接口。
import { forward, forwardWithFailover } from './gateway.js';
import { store } from './store.js';
import { extractUsage } from './usage.js';
import { log } from './logger.js';

export const DEFAULT_EMBEDDING_MODEL = 'cohere/embed-v5.0-pro';

// 离线/未配置上游 Key 时的内置 Embedding 模型目录（字段与 Vercel /v1/models 对齐）。
export const BUILTIN_EMBEDDING_MODELS = [
  {
    id: 'cohere/embed-v5.0-pro',
    object: 'model',
    owned_by: 'cohere',
    name: 'Embed 5 Pro',
    description: 'Cohere flagship multimodal embedding model (text, images, PDFs), 128K context, 256-2048 dimensions.',
    context_window: 128000,
    max_tokens: 0,
    type: 'embedding',
    pricing: { input: '0.00000012' },
    dimensions: [256, 512, 768, 1024, 1536, 2048],
    defaultDimensions: 2048,
  },
  {
    id: 'cohere/embed-v5.0-fast',
    object: 'model',
    owned_by: 'cohere',
    name: 'Embed 5 Fast',
    description: 'Cohere lightweight multimodal embedding model sharing vector space with Embed 5 Pro, 128K context, 256-2048 dimensions.',
    context_window: 128000,
    max_tokens: 0,
    type: 'embedding',
    pricing: { input: '0.00000008' },
    dimensions: [256, 512, 768, 1024, 1536, 2048],
    defaultDimensions: 2048,
  },
  {
    id: 'cohere/embed-v4.0',
    object: 'model',
    owned_by: 'cohere',
    name: 'Embed v4.0',
    description: 'Cohere multimodal embedding model for text, images, and mixed content, 128K context.',
    context_window: 128000,
    max_tokens: 0,
    type: 'embedding',
    pricing: { input: '0.00000012' },
    dimensions: [256, 512, 1024, 1536],
    defaultDimensions: 1536,
  },
  {
    id: 'openai/text-embedding-3-small',
    object: 'model',
    owned_by: 'openai',
    name: 'text-embedding-3-small',
    context_window: 8191,
    max_tokens: 0,
    type: 'embedding',
    pricing: { input: '0.00000002' },
  },
  {
    id: 'openai/text-embedding-3-large',
    object: 'model',
    owned_by: 'openai',
    name: 'text-embedding-3-large',
    context_window: 8191,
    max_tokens: 0,
    type: 'embedding',
    pricing: { input: '0.00000013' },
  },
  {
    id: 'openai/text-embedding-ada-002',
    object: 'model',
    owned_by: 'openai',
    name: 'text-embedding-ada-002',
    context_window: 8191,
    max_tokens: 0,
    type: 'embedding',
    pricing: { input: '0.0000001' },
  },
  {
    id: 'google/gemini-embedding-001',
    object: 'model',
    owned_by: 'google',
    name: 'Gemini Embedding 001',
    context_window: 0,
    max_tokens: 0,
    type: 'embedding',
    pricing: { input: '0.00000015' },
  },
  {
    id: 'google/gemini-embedding-2',
    object: 'model',
    owned_by: 'google',
    name: 'Gemini Embedding 2',
    context_window: 0,
    max_tokens: 0,
    type: 'embedding',
    pricing: { input: '0.0000002' },
  },
  {
    id: 'google/text-embedding-005',
    object: 'model',
    owned_by: 'google',
    name: 'Text Embedding 005',
    context_window: 0,
    max_tokens: 0,
    type: 'embedding',
    pricing: { input: '0.000000025' },
  },
  {
    id: 'alibaba/qwen3-embedding-8b',
    object: 'model',
    owned_by: 'alibaba',
    name: 'Qwen3 Embedding 8B',
    context_window: 32768,
    max_tokens: 32768,
    type: 'embedding',
    pricing: { input: '0.00000001' },
  },
  {
    id: 'alibaba/qwen3-embedding-4b',
    object: 'model',
    owned_by: 'alibaba',
    name: 'Qwen3 Embedding 4B',
    context_window: 32768,
    max_tokens: 32768,
    type: 'embedding',
    pricing: { input: '0.00000002' },
  },
  {
    id: 'alibaba/qwen3-embedding-0.6b',
    object: 'model',
    owned_by: 'alibaba',
    name: 'Qwen3 Embedding 0.6B',
    context_window: 32768,
    max_tokens: 32768,
    type: 'embedding',
    pricing: { input: '0.00000001' },
  },
  {
    id: 'voyage/voyage-4-large',
    object: 'model',
    owned_by: 'voyage',
    name: 'Voyage 4 Large',
    context_window: 32000,
    max_tokens: 0,
    type: 'embedding',
    pricing: { input: '0.00000012' },
  },
  {
    id: 'voyage/voyage-4',
    object: 'model',
    owned_by: 'voyage',
    name: 'Voyage 4',
    context_window: 32000,
    max_tokens: 0,
    type: 'embedding',
    pricing: { input: '0.00000006' },
  },
  {
    id: 'voyage/voyage-4-lite',
    object: 'model',
    owned_by: 'voyage',
    name: 'Voyage 4 Lite',
    context_window: 32000,
    max_tokens: 0,
    type: 'embedding',
    pricing: { input: '0.00000002' },
  },
  {
    id: 'perplexity/pplx-embed-v1-4b',
    object: 'model',
    owned_by: 'perplexity',
    name: 'Embed v1 4b',
    context_window: 32000,
    max_tokens: 0,
    type: 'embedding',
    pricing: { input: '0.00000003' },
  },
  {
    id: 'perplexity/pplx-embed-v1-0.6b',
    object: 'model',
    owned_by: 'perplexity',
    name: 'Embed v1 0.6b',
    context_window: 32000,
    max_tokens: 0,
    type: 'embedding',
    pricing: { input: '0.000000004' },
  },
  {
    id: 'mistral/mistral-embed',
    object: 'model',
    owned_by: 'mistral',
    name: 'Mistral Embed',
    context_window: 0,
    max_tokens: 0,
    type: 'embedding',
    pricing: { input: '0.0000001' },
  },
  {
    id: 'mistral/codestral-embed',
    object: 'model',
    owned_by: 'mistral',
    name: 'Codestral Embed',
    context_window: 0,
    max_tokens: 0,
    type: 'embedding',
    pricing: { input: '0.00000015' },
  },
  {
    id: 'amazon/titan-embed-text-v2',
    object: 'model',
    owned_by: 'amazon',
    name: 'Titan Text Embeddings V2',
    context_window: 0,
    max_tokens: 0,
    type: 'embedding',
    pricing: { input: '0.00000002' },
  },
];

const COHERE_TOP_LEVEL_ALIASES = ['input_type', 'inputType', 'truncate', 'embedding_type', 'embeddingType', 'output_dimension', 'outputDimension', 'content', 'texts'];

/**
 * 归一化 /v1/embeddings 请求体：
 * - 兼容 Cohere 风格的顶层便捷字段（input_type / inputType / truncate / embedding_type / output_dimension / texts / content），
 *   自动映射到 Vercel AI Gateway 要求的根字段 dimensions / input 与 providerOptions.cohere。
 * - 若客户端未传相关别名则原样返回。
 */
export function normalizeEmbeddingBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const model = String(body.model || '').trim().toLowerCase();
  const isCohere = model.startsWith('cohere/');
  const hasAlias = COHERE_TOP_LEVEL_ALIASES.some((k) => k in body);
  if (!isCohere || !hasAlias) return body;

  const out = { ...body };
  const cohereOpts = { ...(out.providerOptions?.cohere || {}) };
  let touchedCohere = false;

  if (out.input === undefined && out.texts !== undefined) {
    out.input = out.texts;
  }
  delete out.texts;

  const dim = out.output_dimension ?? out.outputDimension;
  if (out.dimensions === undefined && dim !== undefined) {
    out.dimensions = dim;
  }
  delete out.output_dimension;
  delete out.outputDimension;

  const inputType = out.input_type ?? out.inputType;
  if (inputType !== undefined && cohereOpts.inputType === undefined) {
    cohereOpts.inputType = inputType;
    touchedCohere = true;
  }
  delete out.input_type;
  delete out.inputType;

  if (out.truncate !== undefined && cohereOpts.truncate === undefined) {
    cohereOpts.truncate = out.truncate;
    touchedCohere = true;
  }
  delete out.truncate;

  const embeddingType = out.embedding_type ?? out.embeddingType;
  if (embeddingType !== undefined && cohereOpts.embeddingType === undefined) {
    cohereOpts.embeddingType = embeddingType;
    touchedCohere = true;
  }
  delete out.embedding_type;
  delete out.embeddingType;

  if (out.content !== undefined && cohereOpts.content === undefined) {
    cohereOpts.content = out.content;
    touchedCohere = true;
  }
  delete out.content;

  if (touchedCohere) {
    out.providerOptions = { ...(out.providerOptions || {}), cohere: cohereOpts };
  }
  return out;
}

function l2Norm(vec) {
  if (!Array.isArray(vec) || vec.length === 0) return null;
  let sum = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = Number(vec[i]);
    if (!Number.isFinite(v)) return null;
    sum += v * v;
  }
  return Math.sqrt(sum);
}

function normalizeInputList(raw) {
  if (typeof raw === 'string') {
    const s = raw.trim();
    return s ? [s] : [];
  }
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x ?? '').trim()).filter(Boolean);
  }
  return [];
}

async function fetchUpstreamEmbeddingModels() {
  const map = new Map(BUILTIN_EMBEDDING_MODELS.map((m) => [m.id, m]));
  const k = store.nextKey();
  if (!k) return [...map.values()];
  try {
    const res = await forward(k.key, '/models', null, { method: 'GET', timeoutMs: 15000 });
    const ct = res.headers.get('content-type') || '';
    if (res.ok && ct.includes('application/json')) {
      const data = await res.json();
      for (const m of Array.isArray(data?.data) ? data.data : []) {
        if (m?.id && m?.type === 'embedding') {
          const fallback = map.get(m.id);
          map.set(m.id, fallback ? { ...fallback, ...m } : m);
        }
      }
    }
  } catch (err) {
    log.warn('embeddings', `拉取上游 embedding 模型列表失败，使用内置目录：${err.message}`);
  }
  return [...map.values()];
}

export function attachEmbeddingRoutes(router) {
  router.get('/embeddings/models', async (req, res) => {
    const items = await fetchUpstreamEmbeddingModels();
    res.json({ defaultModel: DEFAULT_EMBEDDING_MODEL, items });
  });

  router.post('/embeddings/generate', async (req, res) => {
    const model = String(req.body?.model || DEFAULT_EMBEDDING_MODEL).trim() || DEFAULT_EMBEDDING_MODEL;
    const inputs = normalizeInputList(req.body?.input);
    if (inputs.length === 0) {
      return res.status(400).json({ error: { message: '请输入至少一条待嵌入文本' } });
    }
    if (inputs.length > 128) {
      return res.status(400).json({ error: { message: '单次最多支持 128 条文本' } });
    }

    const body = {
      model,
      input: inputs.length === 1 ? inputs[0] : inputs,
    };

    const dimRaw = req.body?.dimensions;
    if (dimRaw !== undefined && dimRaw !== null && dimRaw !== '') {
      const dim = Math.floor(Number(dimRaw));
      if (!Number.isFinite(dim) || dim < 1) {
        return res.status(400).json({ error: { message: 'dimensions 必须为正整数' } });
      }
      body.dimensions = dim;
    }

    const encodingFormat = String(req.body?.encoding_format || '').trim();
    if (encodingFormat === 'float' || encodingFormat === 'base64') {
      body.encoding_format = encodingFormat;
    }

    const inputType = String(req.body?.inputType || req.body?.input_type || '').trim();
    const truncate = String(req.body?.truncate || '').trim();
    if (model.toLowerCase().startsWith('cohere/') && (inputType || truncate)) {
      const cohere = {};
      if (inputType) cohere.inputType = inputType;
      if (truncate) cohere.truncate = truncate;
      body.providerOptions = { cohere };
    }

    const t0 = Date.now();
    const result = await forwardWithFailover('/embeddings', body, {
      scope: 'embeddings',
      timeoutMs: 120000,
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
    const rows = (Array.isArray(payload?.data) ? payload.data : []).map((row, idx) => {
      const emb = row?.embedding;
      const isVec = Array.isArray(emb);
      return {
        index: row?.index ?? idx,
        text: inputs[row?.index ?? idx] ?? '',
        dimensions: isVec ? emb.length : null,
        norm: isVec ? l2Norm(emb) : null,
        embedding: emb,
      };
    });

    log.info('embeddings', `生成成功 model=${model} items=${rows.length} dim=${rows[0]?.dimensions ?? 'b64'} tokens=${usage?.promptTokens ?? '—'} cost=${usage?.cost ?? '—'}`);
    res.json({
      model: payload?.model || model,
      keyId: result.key.id,
      elapsedMs,
      usage,
      data: rows,
      providerMetadata: payload?.providerMetadata ?? null,
    });
  });
}
