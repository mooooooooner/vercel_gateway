// Vercel AI Gateway 语音合成（Speech / TTS）模型元数据、协议转换与后台调试接口。
// 上游文档：POST /v4/ai/speech-model（OpenAI 兼容入口 POST /v1/audio/speech 由本模块转换）。
import { config } from './config.js';
import { forward, forwardWithFailover } from './gateway.js';
import { store } from './store.js';
import { proxyKeyStore } from './proxy-keys.js';
import { extractUsage } from './usage.js';
import { log } from './logger.js';

export const DEFAULT_SPEECH_MODEL = 'fish-audio/s3-pro-free';

// 常见内置 Speech 模型元数据（上游 /models 返回时会用上游信息覆盖）。
export const BUILTIN_SPEECH_MODELS = [
  {
    id: 'fish-audio/s3-pro-free',
    object: 'model',
    owned_by: 'fish-audio',
    name: 'Fish Audio S3 Pro Free',
    type: 'speech',
    pricing: { output: '0' },
  },
  {
    id: 'openai/tts-1',
    object: 'model',
    owned_by: 'openai',
    name: 'OpenAI TTS-1',
    type: 'speech',
  },
  {
    id: 'openai/gpt-4o-mini-tts',
    object: 'model',
    owned_by: 'openai',
    name: 'GPT-4o mini TTS',
    type: 'speech',
  },
  {
    id: 'inworld/inworld-tts-2',
    object: 'model',
    owned_by: 'inworld',
    name: 'Inworld TTS 2',
    type: 'speech',
  },
  {
    id: 'elevenlabs/eleven-flash-v2',
    object: 'model',
    owned_by: 'elevenlabs',
    name: 'Eleven Flash v2',
    type: 'speech',
  },
];

const FORMAT_TO_MIME = {
  mp3: 'audio/mpeg',
  mpeg: 'audio/mpeg',
  wav: 'audio/wav',
  opus: 'audio/opus',
  ogg: 'audio/ogg',
  aac: 'audio/aac',
  flac: 'audio/flac',
  pcm: 'audio/pcm',
  webm: 'audio/webm',
};

const MIME_TO_EXT = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/opus': 'opus',
  'audio/ogg': 'ogg',
  'audio/aac': 'aac',
  'audio/flac': 'flac',
  'audio/pcm': 'pcm',
  'audio/webm': 'webm',
};

const ALLOWED_SPEECH_KEYS = new Set([
  'text',
  'voice',
  'outputFormat',
  'instructions',
  'speed',
  'language',
  'providerOptions',
]);

function isPlainObject(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function getGatewayOrigin() {
  return config.gatewayBaseUrl.replace(/\/v\d+$/, '');
}

export function mediaTypeForFormat(format) {
  const f = String(format || 'mp3').trim().toLowerCase();
  return FORMAT_TO_MIME[f] || 'audio/mpeg';
}

function extFromMediaType(mediaType, fallbackFormat = 'mp3') {
  const base = String(mediaType || '').split(';')[0].trim().toLowerCase();
  return MIME_TO_EXT[base] || String(fallbackFormat || 'mp3').toLowerCase() || 'mp3';
}

function collectAiHeaders(req) {
  const extra = {};
  for (const [name, value] of Object.entries(req.headers || {})) {
    const lower = name.toLowerCase();
    if (!lower.startsWith('ai-') || typeof value !== 'string' || !value) continue;
    extra[lower] = lower === 'ai-gateway-auth-method' ? 'api-key' : value;
  }
  return extra;
}

function buildGatewayHeaders(model, extra = {}, specVersion = '4') {
  return {
    ...extra,
    'ai-gateway-protocol-version': extra['ai-gateway-protocol-version'] || '0.0.1',
    'ai-speech-model-specification-version': extra['ai-speech-model-specification-version'] || String(specVersion),
    'ai-model-id': model,
  };
}

function mergeProviderOptions(base, override) {
  const out = {};
  if (isPlainObject(base)) {
    for (const [k, v] of Object.entries(base)) out[k] = isPlainObject(v) ? { ...v } : v;
  }
  if (isPlainObject(override)) {
    for (const [k, v] of Object.entries(override)) {
      out[k] = isPlainObject(out[k]) && isPlainObject(v) ? { ...out[k], ...v } : (isPlainObject(v) ? { ...v } : v);
    }
  }
  return out;
}

/**
 * 归一化并合并 SpeechModel 请求体（同时服务 OpenAI /v1/audio/speech 与 AI SDK /v*\/ai/speech-model）。
 * 客户端显式传入的字段始终优先于后台 modelParams 默认参数。
 */
export function buildAiSdkSpeechBody(clientBody, modelId = '', rawDefaults = null) {
  const src = isPlainObject(clientBody) ? clientBody : {};
  const defaults = isPlainObject(rawDefaults) ? rawDefaults : (store.getSettings().modelParams?.[modelId] || {});
  const out = {};

  const text = src.text ?? src.input ?? defaults.text ?? defaults.input;
  if (typeof text === 'string') out.text = text;

  const voice = src.voice ?? defaults.voice;
  if (typeof voice === 'string' && voice.trim()) out.voice = voice.trim();

  const outputFormat = src.outputFormat ?? src.output_format ?? src.response_format ?? defaults.outputFormat ?? defaults.output_format ?? defaults.response_format;
  if (typeof outputFormat === 'string' && outputFormat.trim()) out.outputFormat = outputFormat.trim().toLowerCase();

  const instructions = src.instructions ?? defaults.instructions;
  if (typeof instructions === 'string' && instructions.trim()) out.instructions = instructions;

  const language = src.language ?? defaults.language;
  if (typeof language === 'string' && language.trim()) out.language = language.trim();

  const speedRaw = src.speed ?? defaults.speed;
  if (speedRaw !== undefined && speedRaw !== null && speedRaw !== '') {
    const speed = Number(speedRaw);
    if (Number.isFinite(speed) && speed > 0) out.speed = speed;
  }

  const providerOptions = mergeProviderOptions(defaults.providerOptions, src.providerOptions);
  if (Object.keys(providerOptions).length) out.providerOptions = providerOptions;

  for (const key of ALLOWED_SPEECH_KEYS) {
    if (out[key] === undefined && src[key] !== undefined) out[key] = src[key];
  }
  return out;
}

export function normalizeAiSdkSpeechBody(body, modelId = '') {
  return buildAiSdkSpeechBody(body, modelId);
}

/**
 * 从上游 /v4/ai/speech-model 响应体中提取音频二进制与 MIME。
 * 兼容：直接返回 audio/* 二进制、JSON { audio: "<base64>" } 或 { audio: { base64/data } }。
 */
export function extractSpeechAudio(contentType, rawBuffer, fallbackFormat = 'mp3') {
  const ct = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (ct.startsWith('audio/') || ct === 'application/octet-stream') {
    const mediaType = ct.startsWith('audio/') ? ct : mediaTypeForFormat(fallbackFormat);
    return {
      buffer: rawBuffer,
      mediaType,
      payload: null,
    };
  }

  const payload = JSON.parse(rawBuffer.toString('utf8'));
  const rawAudio = payload?.audio;
  let b64 = '';
  let declaredMime = payload?.mediaType || payload?.mimeType || '';
  if (typeof rawAudio === 'string') {
    b64 = rawAudio;
  } else if (isPlainObject(rawAudio)) {
    b64 = rawAudio.base64 || rawAudio.data || '';
    declaredMime = declaredMime || rawAudio.mediaType || rawAudio.mimeType || '';
  } else if (typeof payload?.data === 'string') {
    b64 = payload.data;
  }

  const cleaned = String(b64).trim();
  const dataUrlMatch = cleaned.match(/^data:([^;,]+)?(?:;[^,]*)?;base64,([\s\S]+)$/i);
  const finalB64 = (dataUrlMatch ? dataUrlMatch[2] : cleaned).replace(/\s+/g, '');
  if (!finalB64) {
    throw new Error('上游响应未包含有效的 audio 数据');
  }
  const mediaType = declaredMime || (dataUrlMatch?.[1] || '') || mediaTypeForFormat(fallbackFormat);
  return {
    buffer: Buffer.from(finalB64, 'base64'),
    mediaType,
    payload,
  };
}

/**
 * OpenAI 兼容代理：POST /v1/audio/speech
 * 内部转为 Vercel AI Gateway POST /v4/ai/speech-model，并返回原始音频字节。
 */
export async function handleOpenAiSpeech(req, res) {
  const body = isPlainObject(req.body) ? req.body : {};
  const model = String(body.model || '').trim();
  if (!model) {
    return res.status(400).json({ error: { message: '缺少 model 字段', type: 'invalid_request_error' } });
  }
  const gatewayBody = buildAiSdkSpeechBody(body, model);
  if (typeof gatewayBody.text !== 'string' || !gatewayBody.text.trim()) {
    return res.status(400).json({ error: { message: '缺少 input（或 text）字段', type: 'invalid_request_error' } });
  }
  if (body.speed !== undefined && body.speed !== null && body.speed !== '') {
    const speed = Number(body.speed);
    if (!Number.isFinite(speed) || speed <= 0) {
      return res.status(400).json({ error: { message: 'speed 必须为正数', type: 'invalid_request_error' } });
    }
  }

  const format = gatewayBody.outputFormat || 'mp3';
  const baseUrl = `${getGatewayOrigin()}/v4/ai`;
  const extraHeaders = buildGatewayHeaders(model, collectAiHeaders(req), '4');

  log.debug('proxy', `/audio/speech → /v4/ai/speech-model model=${model} format=${format} chars=${gatewayBody.text.length}`);

  const result = await forwardWithFailover('/speech-model', gatewayBody, {
    extraHeaders,
    proxyLabel: req.proxyKeyLabel,
    baseUrl,
    modelName: model,
    timeoutMs: 180000,
  });

  if (!result.ok) {
    if (req.proxyKeyId) proxyKeyStore.recordFailure(req.proxyKeyId);
    return res.status(result.status).json({ error: { message: result.message, type: 'gateway_error' } });
  }

  res.setHeader('X-Gateway-Key-Id', result.key.id);
  const rawBuffer = Buffer.from(await result.response.arrayBuffer());
  const ct = result.response.headers.get('content-type') || '';

  if (!result.response.ok) {
    if (req.proxyKeyId) proxyKeyStore.recordFailure(req.proxyKeyId);
    if (ct) res.setHeader('Content-Type', ct);
    return res.status(result.status).send(rawBuffer);
  }

  let extracted;
  try {
    extracted = extractSpeechAudio(ct, rawBuffer, format);
  } catch (err) {
    if (req.proxyKeyId) proxyKeyStore.recordFailure(req.proxyKeyId);
    return res.status(502).json({ error: { message: String(err.message || err), type: 'gateway_error' } });
  }

  const usage = extracted.payload ? extractUsage(extracted.payload) : null;
  if (req.proxyKeyId) proxyKeyStore.recordUsage(req.proxyKeyId, usage);

  const ext = extFromMediaType(extracted.mediaType, format);
  res.status(result.status);
  res.setHeader('Content-Type', extracted.mediaType);
  res.setHeader('Content-Disposition', `inline; filename="speech.${ext}"`);
  return res.send(extracted.buffer);
}

async function fetchUpstreamSpeechModels() {
  const map = new Map(BUILTIN_SPEECH_MODELS.map((m) => [m.id, m]));
  const k = store.nextKey();
  if (!k) return [...map.values()];
  try {
    const res = await forward(k.key, '/models', null, { method: 'GET', timeoutMs: 15000 });
    const ct = res.headers.get('content-type') || '';
    if (res.ok && ct.includes('application/json')) {
      const data = await res.json();
      for (const m of Array.isArray(data?.data) ? data.data : []) {
        if (m?.id && m?.type === 'speech') {
          const fallback = map.get(m.id);
          map.set(m.id, fallback ? { ...fallback, ...m } : m);
        }
      }
    }
  } catch (err) {
    log.warn('speech', `拉取上游 speech 模型列表失败，使用内置目录：${err.message}`);
  }
  return [...map.values()];
}

export function attachSpeechRoutes(router) {
  router.get('/speech/models', async (req, res) => {
    const items = await fetchUpstreamSpeechModels();
    res.json({ defaultModel: DEFAULT_SPEECH_MODEL, items });
  });

  router.post('/speech/generate', async (req, res) => {
    const src = isPlainObject(req.body) ? req.body : {};
    const model = String(src.model || DEFAULT_SPEECH_MODEL).trim() || DEFAULT_SPEECH_MODEL;
    const gatewayBody = buildAiSdkSpeechBody(src, model);
    if (typeof gatewayBody.text !== 'string' || !gatewayBody.text.trim()) {
      return res.status(400).json({ error: { message: '请输入待合成文本' } });
    }
    if (src.speed !== undefined && src.speed !== null && src.speed !== '') {
      const speed = Number(src.speed);
      if (!Number.isFinite(speed) || speed <= 0) {
        return res.status(400).json({ error: { message: 'speed 必须为正数' } });
      }
    }

    const format = gatewayBody.outputFormat || 'mp3';
    const baseUrl = `${getGatewayOrigin()}/v4/ai`;
    const extraHeaders = buildGatewayHeaders(model, {}, '4');
    const t0 = Date.now();

    const result = await forwardWithFailover('/speech-model', gatewayBody, {
      scope: 'speech',
      timeoutMs: 180000,
      baseUrl,
      extraHeaders,
      modelName: model,
    });
    if (!result.ok) {
      return res.status(result.status).json({ error: { message: result.message, type: 'gateway_error' } });
    }

    const rawBuffer = Buffer.from(await result.response.arrayBuffer());
    const ct = result.response.headers.get('content-type') || '';
    if (!result.response.ok) {
      let msg = `上游返回 HTTP ${result.status}`;
      try {
        const errPayload = JSON.parse(rawBuffer.toString('utf8'));
        msg = errPayload?.error?.message || errPayload?.message || msg;
      } catch {}
      return res.status(result.status).json({ error: { message: String(msg) } });
    }

    let extracted;
    try {
      extracted = extractSpeechAudio(ct, rawBuffer, format);
    } catch (err) {
      return res.status(502).json({ error: { message: String(err.message || err) } });
    }

    const elapsedMs = Date.now() - t0;
    const usage = extracted.payload ? extractUsage(extracted.payload) : null;
    const ext = extFromMediaType(extracted.mediaType, format);

    log.info('speech', `合成成功 model=${model} format=${ext} chars=${gatewayBody.text.length} bytes=${extracted.buffer.length} cost=${usage?.cost ?? '—'}`);
    res.json({
      model,
      keyId: result.key.id,
      elapsedMs,
      format: ext,
      mediaType: extracted.mediaType,
      bytes: extracted.buffer.length,
      audioBase64: extracted.buffer.toString('base64'),
      usage,
      warnings: Array.isArray(extracted.payload?.warnings) ? extracted.payload.warnings : [],
      providerMetadata: extracted.payload?.providerMetadata ?? null,
    });
  });
}
