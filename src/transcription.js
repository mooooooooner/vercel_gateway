// Vercel AI Gateway 语音转写（Transcription）模型元数据、请求归一化、OpenAI 兼容转换与后台调试接口。
import { config } from './config.js';
import { forward, forwardWithFailover } from './gateway.js';
import { store } from './store.js';
import { proxyKeyStore } from './proxy-keys.js';
import { extractUsage } from './usage.js';
import { log } from './logger.js';

export const DEFAULT_TRANSCRIPTION_MODEL = 'google/gemini-transcribe-1';
export const MAX_AUDIO_BYTES = 70 * 1024 * 1024; // ~70MB 原始音频，Base64 编码后仍在 express 100MB 限制内

// 离线/未配置上游 Key 时的内置批量转写模型目录（字段与 Vercel /v1/models 对齐）。
export const BUILTIN_TRANSCRIPTION_MODELS = [
  {
    id: 'google/gemini-transcribe-1',
    object: 'model',
    owned_by: 'google',
    name: 'Gemini Transcribe 1',
    description: "Google's speech-to-text model for pre-recorded audio up to 8 hours long. It returns word-level timestamps, separates up to 8 speakers, accepts a custom vocabulary of up to 1,000 terms, and transcribes 93 languages.",
    type: 'transcription',
    supported_specifications: ['v2', 'v3', 'v4'],
    modalities: { input: ['audio'], output: ['text'] },
    reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'high'] }],
    pricing: {
      input: '0.00000125',
      output: '0.0000075',
      audio_input_token_cost: '0.00000125',
    },
  },
  {
    id: 'google/gemini-3.5-transcribe',
    object: 'model',
    owned_by: 'google',
    name: 'Gemini 3.5 Transcribe',
    description: 'Transcription by google',
    type: 'transcription',
    supported_specifications: ['v2', 'v3', 'v4'],
    modalities: { input: ['audio'], output: ['text'] },
    reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'high'] }],
    pricing: {
      input: '0.000002',
      output: '0.000012',
      audio_input_token_cost: '0.000002',
    },
  },
  {
    id: 'openai/gpt-transcribe',
    object: 'model',
    owned_by: 'openai',
    name: 'GPT Transcribe',
    description: 'High-accuracy speech-to-text model for completed audio files, streamed file transcripts, and committed turns in Realtime sessions. Priced by audio duration.',
    type: 'transcription',
    tags: ['websocket-transcription'],
    supported_specifications: ['v2', 'v3', 'v4'],
    modalities: { input: ['audio'], output: ['text'] },
    pricing: { input: '0', transcription_duration_cost_per_second: '0.000075' },
  },
  {
    id: 'openai/gpt-4o-transcribe',
    object: 'model',
    owned_by: 'openai',
    name: 'GPT-4o Transcribe',
    description: 'Speech-to-text model using GPT-4o to transcribe audio with improved word error rate and language recognition.',
    type: 'transcription',
    supported_specifications: ['v2', 'v3', 'v4'],
    modalities: { input: ['audio'], output: ['text'] },
    pricing: {
      input: '0.000006',
      output: '0.00001',
      audio_input_token_cost: '0.000006',
    },
  },
  {
    id: 'openai/gpt-4o-mini-transcribe',
    object: 'model',
    owned_by: 'openai',
    name: 'GPT-4o mini Transcribe',
    description: 'Cost-efficient speech-to-text model using GPT-4o mini to transcribe audio.',
    type: 'transcription',
    supported_specifications: ['v2', 'v3', 'v4'],
    modalities: { input: ['audio'], output: ['text'] },
    pricing: {
      input: '0.000003',
      output: '0.000005',
      audio_input_token_cost: '0.000003',
    },
  },
  {
    id: 'openai/whisper-1',
    object: 'model',
    owned_by: 'openai',
    name: 'Whisper',
    description: 'General-purpose speech recognition model for multilingual speech recognition, translation, and language identification.',
    type: 'transcription',
    tags: ['open-weights'],
    supported_specifications: ['v2', 'v3', 'v4'],
    modalities: { input: ['audio'], output: ['text'] },
    pricing: { input: '0.0000000001', transcription_duration_cost_per_second: '0.0001' },
  },
  {
    id: 'elevenlabs/scribe-v2',
    object: 'model',
    owned_by: 'elevenlabs',
    name: 'Scribe v2',
    description: 'Multilingual speech-to-text with speaker diarization, word-level timestamps, and audio event tagging.',
    type: 'transcription',
    supported_specifications: ['v3', 'v4'],
    modalities: { input: ['audio'], output: ['text'] },
    pricing: { input: '0', transcription_duration_cost_per_second: '0.000061112' },
  },
  {
    id: 'microsoft/mai-transcribe-2.5',
    object: 'model',
    owned_by: 'microsoft',
    name: 'MAI-Transcribe-2.5',
    description: 'Multilingual speech-to-text model from Microsoft AI and the successor to MAI-Transcribe 2.',
    type: 'transcription',
    supported_specifications: ['v2', 'v3', 'v4'],
    modalities: { input: ['audio'], output: ['text'] },
    pricing: { input: '0', transcription_duration_cost_per_second: '0.00002778' },
  },
  {
    id: 'microsoft/mai-transcribe-2',
    object: 'model',
    owned_by: 'microsoft',
    name: 'MAI-Transcribe 2',
    description: 'Multilingual speech-to-text model from Microsoft AI supporting 60 languages, diarization, timestamps, and keyword biasing.',
    type: 'transcription',
    supported_specifications: ['v2', 'v3', 'v4'],
    modalities: { input: ['audio'], output: ['text'] },
    pricing: { input: '0', transcription_duration_cost_per_second: '0.00002778' },
  },
  {
    id: 'assemblyai/stt-3.7',
    object: 'model',
    owned_by: 'assemblyai',
    name: 'STT-3.7',
    description: "AssemblyAI's flagship pre-recorded speech-to-text model with word-level timestamps in 32 languages.",
    type: 'transcription',
    supported_specifications: ['v3', 'v4'],
    modalities: { input: ['audio'], output: ['text'] },
    pricing: { input: '0', transcription_duration_cost_per_second: '0.00005834' },
  },
  {
    id: 'assemblyai/universal-2',
    object: 'model',
    owned_by: 'assemblyai',
    name: 'Universal-2',
    description: "AssemblyAI's broad-coverage pre-recorded speech-to-text model for 99 languages.",
    type: 'transcription',
    supported_specifications: ['v3', 'v4'],
    modalities: { input: ['audio'], output: ['text'] },
    pricing: { input: '0', transcription_duration_cost_per_second: '0.00004167' },
  },
  {
    id: 'mistral/voxtral-small-transcribe-3',
    object: 'model',
    owned_by: 'mistral',
    name: 'Voxtral Small Transcribe 3',
    description: "Mistral's flagship transcription model with speaker diarization and domain-specific vocabulary.",
    type: 'transcription',
    supported_specifications: ['v2', 'v3', 'v4'],
    modalities: { input: ['audio'], output: ['text'] },
    pricing: { input: '0', transcription_duration_cost_per_second: '0.00006667' },
  },
  {
    id: 'mistral/voxtral-mini-transcribe-3',
    object: 'model',
    owned_by: 'mistral',
    name: 'Voxtral Mini Transcribe 3',
    description: 'Fast, cost-efficient multilingual transcription with speaker diarization and vocabulary biasing.',
    type: 'transcription',
    supported_specifications: ['v2', 'v3', 'v4'],
    modalities: { input: ['audio'], output: ['text'] },
    pricing: { input: '0', transcription_duration_cost_per_second: '0.00005834' },
  },
  {
    id: 'inworld/inworld-stt-1',
    object: 'model',
    owned_by: 'inworld',
    name: 'STT-1',
    description: "Inworld's speech-to-text model for multilingual transcription with word-level timestamps.",
    type: 'transcription',
    supported_specifications: ['v3', 'v4'],
    modalities: { input: ['audio'], output: ['text'] },
    pricing: { input: '0', transcription_duration_cost_per_second: '0.0000416666' },
  },
  {
    id: 'spacexai/grok-stt',
    object: 'model',
    owned_by: 'spacexai',
    name: 'Grok STT',
    description: 'Transcribe audio to text in 25 languages with batch and streaming modes.',
    type: 'transcription',
    tags: ['websocket-transcription'],
    supported_specifications: ['v2', 'v3', 'v4'],
    modalities: { input: ['audio'], output: ['text'] },
    pricing: { input: '0', transcription_duration_cost_per_second: '0.000028' },
  },
];

const MIME_ALIASES = {
  'audio/mp3': 'audio/mpeg',
  'audio/x-mp3': 'audio/mpeg',
  'audio/mpeg3': 'audio/mpeg',
  'audio/x-mpeg-3': 'audio/mpeg',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/x-m4a': 'audio/mp4',
  'audio/m4a': 'audio/mp4',
  'audio/x-flac': 'audio/flac',
  'audio/x-aac': 'audio/aac',
  'audio/x-ogg': 'audio/ogg',
  'video/webm': 'audio/webm',
  'video/mp4': 'audio/mp4',
};

const EXT_TO_MIME = {
  mp3: 'audio/mpeg',
  mpeg: 'audio/mpeg',
  mpga: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  mp4: 'audio/mp4',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  flac: 'audio/flac',
  webm: 'audio/webm',
  aac: 'audio/aac',
  amr: 'audio/amr',
  aif: 'audio/aiff',
  aiff: 'audio/aiff',
  wma: 'audio/x-ms-wma',
  pcm: 'audio/pcm',
};

const ALLOWED_AI_SDK_KEYS = new Set(['audio', 'mediaType', 'providerOptions']);

function getGatewayOrigin() {
  return config.gatewayBaseUrl.replace(/\/v\d+$/, '');
}

function isPlainObject(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function normalizeMime(raw) {
  const base = String(raw || '').split(';')[0].trim().toLowerCase();
  if (!base || base === 'application/octet-stream') return '';
  return MIME_ALIASES[base] || base;
}

function sniffAudioMediaType(buf) {
  if (!buf || buf.length < 4) return '';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE') {
    return 'audio/wav';
  }
  if (buf.toString('ascii', 0, 4) === 'fLaC') return 'audio/flac';
  if (buf.toString('ascii', 0, 4) === 'OggS') return 'audio/ogg';
  if (buf.length >= 12 && buf.toString('ascii', 4, 8) === 'ftyp') return 'audio/mp4';
  if (buf.toString('ascii', 0, 3) === 'ID3') return 'audio/mpeg';
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) {
    // 区分 ADTS AAC (0xFFF0/0xFFF1/0xFFF8/0xFFF9) 与 MPEG Audio
    return (buf[1] & 0x06) === 0x00 ? 'audio/aac' : 'audio/mpeg';
  }
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'audio/webm';
  return '';
}

export function inferAudioMediaType(filename = '', declaredType = '', buffer = null) {
  const normalized = normalizeMime(declaredType);
  if (normalized.startsWith('audio/')) return normalized;
  const extMatch = String(filename || '').toLowerCase().match(/\.([a-z0-9]+)$/);
  if (extMatch && EXT_TO_MIME[extMatch[1]]) return EXT_TO_MIME[extMatch[1]];
  const sniffed = sniffAudioMediaType(buffer);
  if (sniffed) return sniffed;
  return normalized || 'audio/mpeg';
}

export function stripAudioBase64(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/^data:([^;,]+)?(?:;[^,]*)?;base64,([\s\S]+)$/i);
  if (m) {
    return {
      audio: m[2].replace(/\s+/g, ''),
      mediaType: normalizeMime(m[1] || ''),
    };
  }
  return {
    audio: s.replace(/\s+/g, ''),
    mediaType: '',
  };
}

function parseBool(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return undefined;
  if (['true', '1', 'yes', 'on'].includes(s)) return true;
  if (['false', '0', 'no', 'off'].includes(s)) return false;
  return undefined;
}

function parseStringList(raw) {
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x ?? '').trim()).filter(Boolean);
  }
  if (typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    try {
      const arr = JSON.parse(trimmed);
      if (Array.isArray(arr)) return arr.map((x) => String(x ?? '').trim()).filter(Boolean);
    } catch {}
  }
  return trimmed.split(/[\r\n,]+/).map((x) => x.trim()).filter(Boolean);
}

function deepMergeProviderOptions(base, override) {
  const out = {};
  if (isPlainObject(base)) {
    for (const [provider, opts] of Object.entries(base)) {
      out[provider] = isPlainObject(opts) ? { ...opts } : opts;
    }
  }
  if (isPlainObject(override)) {
    for (const [provider, opts] of Object.entries(override)) {
      if (isPlainObject(out[provider]) && isPlainObject(opts)) {
        out[provider] = { ...out[provider], ...opts };
      } else {
        out[provider] = isPlainObject(opts) ? { ...opts } : opts;
      }
    }
  }
  return out;
}

function extractGoogleOptionsFromFlat(source = {}, isGoogle = false) {
  if (!isGoogle || !isPlainObject(source)) return {};
  const g = {};
  const modeRaw = source.mode;
  if (typeof modeRaw === 'string' && modeRaw.trim()) {
    g.mode = modeRaw.trim().toUpperCase();
  }
  const diarization = parseBool(source.diarization);
  if (diarization !== undefined) g.diarization = diarization;

  const wordTs = parseBool(source.wordTimestamp ?? source.word_timestamp);
  if (wordTs !== undefined) {
    g.wordTimestamp = wordTs;
  } else {
    const grans = parseStringList(source.timestamp_granularities ?? source['timestamp_granularities[]'] ?? source.timestampGranularities);
    if (grans.some((x) => x.toLowerCase() === 'word')) g.wordTimestamp = true;
  }

  const langs = parseStringList(source.languageCodes ?? source.language_codes ?? source.language);
  if (langs.length > 0) g.languageCodes = langs;

  const vocab = parseStringList(source.customVocabulary ?? source.custom_vocabulary);
  if (vocab.length > 0) g.customVocabulary = vocab;

  return g;
}

/**
 * 将后台 modelParams 中配置的参数适配并合并到 AI SDK /v{3,4}/ai/transcription-model 请求体。
 * 客户端显式传入的字段始终优先于后台默认参数。
 */
export function buildAiSdkTranscriptionBody(clientBody, modelId = '', rawDefaults = null) {
  const src = isPlainObject(clientBody) ? clientBody : {};
  const defaults = isPlainObject(rawDefaults) ? rawDefaults : (store.getSettings().modelParams?.[modelId] || null);
  const isGoogle = String(modelId || '').trim().toLowerCase().startsWith('google/');

  const out = {};
  // 先保留协议允许的顶层字段（audio、mediaType）
  const rawAudio = src.audio;
  if (typeof rawAudio === 'string' && rawAudio.trim()) {
    const stripped = stripAudioBase64(rawAudio);
    out.audio = stripped.audio;
    if (!src.mediaType && stripped.mediaType) out.mediaType = stripped.mediaType;
  }
  if (typeof src.mediaType === 'string' && src.mediaType.trim()) {
    out.mediaType = normalizeMime(src.mediaType) || src.mediaType.trim();
  } else if (!out.mediaType && typeof defaults?.mediaType === 'string' && defaults.mediaType.trim()) {
    out.mediaType = normalizeMime(defaults.mediaType) || defaults.mediaType.trim();
  }

  // 合并 providerOptions：默认值（扁平别名 → providerOptions） < 默认 providerOptions < 客户端扁平别名 < 客户端 providerOptions
  let providerOptions = {};
  if (isPlainObject(defaults)) {
    const defGoogle = extractGoogleOptionsFromFlat(defaults, isGoogle);
    if (Object.keys(defGoogle).length) {
      providerOptions = deepMergeProviderOptions(providerOptions, { google: defGoogle });
    }
    if (isPlainObject(defaults.providerOptions)) {
      providerOptions = deepMergeProviderOptions(providerOptions, defaults.providerOptions);
    }
  }
  const clientGoogleFlat = extractGoogleOptionsFromFlat(src, isGoogle);
  if (Object.keys(clientGoogleFlat).length) {
    providerOptions = deepMergeProviderOptions(providerOptions, { google: clientGoogleFlat });
  }
  if (isPlainObject(src.providerOptions)) {
    providerOptions = deepMergeProviderOptions(providerOptions, src.providerOptions);
  }
  if (Object.keys(providerOptions).length) out.providerOptions = providerOptions;

  // 若是客户端直接透传的其他未知但属于 AI SDK 协议的字段则忽略，避免上游 Zod 报错
  for (const key of Object.keys(src)) {
    if (ALLOWED_AI_SDK_KEYS.has(key) && out[key] === undefined && src[key] !== undefined) {
      out[key] = src[key];
    }
  }
  return out;
}

/**
 * 供 /v{1,2,3,4}/ai/transcription-model 路由使用的轻量归一化（剥离 data URL 前缀 + 合并模型默认参数）。
 */
export function normalizeAiSdkTranscriptionBody(body, modelId = '') {
  return buildAiSdkTranscriptionBody(body, modelId);
}

/**
 * 解析 multipart/form-data 请求体（依赖 express.raw + Node 内置 Web Response.formData）。
 */
async function parseMultipartFields(req) {
  const ct = req.get('content-type') || '';
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
    throw new Error('缺少 multipart/form-data 请求体');
  }
  const form = await new Response(req.body, { headers: { 'content-type': ct } }).formData();
  const fields = {};
  let file = null;
  for (const [key, val] of form.entries()) {
    if (val && typeof val === 'object' && typeof val.arrayBuffer === 'function') {
      if (!file || key === 'file' || key === 'audio') {
        const buffer = Buffer.from(await val.arrayBuffer());
        file = {
          buffer,
          filename: val.name || 'audio',
          mediaType: val.type || '',
        };
      }
      continue;
    }
    if (key in fields) {
      fields[key] = Array.isArray(fields[key]) ? [...fields[key], val] : [fields[key], val];
    } else {
      fields[key] = val;
    }
  }
  return { fields, file };
}

function parseProviderOptionsField(raw) {
  if (!raw) return undefined;
  if (isPlainObject(raw)) return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const parsed = JSON.parse(trimmed);
    if (!isPlainObject(parsed)) throw new Error('providerOptions 必须为 JSON 对象');
    return parsed;
  }
  throw new Error('providerOptions 格式无效');
}

/**
 * 从 multipart/form-data 或 application/json 请求中解析出 { model, audio, mediaType, responseFormat, gatewayBody }。
 */
async function parseTranscriptionRequest(req, { defaultModel = DEFAULT_TRANSCRIPTION_MODEL } = {}) {
  const ct = (req.get('content-type') || '').toLowerCase();
  let source = {};
  let audioBuffer = null;
  let audioBase64 = '';
  let filename = '';
  let declaredMediaType = '';

  if (ct.includes('multipart/form-data')) {
    const { fields, file } = await parseMultipartFields(req);
    source = { ...fields };
    if (fields.providerOptions) {
      source.providerOptions = parseProviderOptionsField(fields.providerOptions);
    }
    if (file) {
      audioBuffer = file.buffer;
      filename = file.filename;
      declaredMediaType = file.mediaType;
    } else if (typeof fields.audio === 'string' && fields.audio.trim()) {
      const stripped = stripAudioBase64(fields.audio);
      audioBase64 = stripped.audio;
      declaredMediaType = fields.mediaType || fields.media_type || stripped.mediaType;
    }
  } else {
    source = isPlainObject(req.body) ? req.body : {};
    filename = String(source.filename || source.fileName || '').trim();
    declaredMediaType = String(source.mediaType || source.media_type || '').trim();
    const rawAudio = source.audio ?? source.file;
    if (typeof rawAudio === 'string' && rawAudio.trim()) {
      const stripped = stripAudioBase64(rawAudio);
      audioBase64 = stripped.audio;
      if (!declaredMediaType && stripped.mediaType) declaredMediaType = stripped.mediaType;
    }
  }

  const model = String(source.model || defaultModel).trim() || defaultModel;
  const responseFormat = String(source.response_format || source.responseFormat || 'json').trim().toLowerCase() || 'json';

  if (audioBuffer) {
    if (audioBuffer.length === 0) throw new Error('上传的音频文件为空');
    if (audioBuffer.length > MAX_AUDIO_BYTES) {
      throw new Error(`音频文件超过限制（最大 ${Math.round(MAX_AUDIO_BYTES / 1024 / 1024)}MB）`);
    }
    audioBase64 = audioBuffer.toString('base64');
  } else if (audioBase64) {
    const approxBytes = Math.floor((audioBase64.length * 3) / 4);
    if (approxBytes > MAX_AUDIO_BYTES) {
      throw new Error(`音频数据超过限制（最大 ${Math.round(MAX_AUDIO_BYTES / 1024 / 1024)}MB）`);
    }
    // 仅取头部少量字节用于魔数嗅探 MIME
    try {
      const headB64 = audioBase64.slice(0, 64);
      audioBuffer = Buffer.from(headB64, 'base64');
    } catch {}
  } else {
    throw new Error('请上传音频文件（file）或提供 Base64 音频数据（audio）');
  }

  const mediaType = inferAudioMediaType(filename, declaredMediaType, audioBuffer);
  const gatewayBody = buildAiSdkTranscriptionBody(
    { ...source, audio: audioBase64, mediaType },
    model
  );

  // 校验 customVocabulary 上限提示（Google Gemini Transcribe 1 最多 1000 个词条）
  const vocab = gatewayBody.providerOptions?.google?.customVocabulary;
  if (Array.isArray(vocab) && vocab.length > 1000) {
    throw new Error(`customVocabulary 最多支持 1000 个词条（当前 ${vocab.length} 个）`);
  }

  return { model, responseFormat, mediaType, filename, gatewayBody };
}

function pad(n, width = 2) {
  return String(Math.floor(Math.max(0, n))).padStart(width, '0');
}

function formatTimestamp(seconds, sep = ',') {
  const safe = Math.max(0, Number(seconds) || 0);
  const totalMs = Math.round(safe * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  return `${pad(h)}:${pad(m)}:${pad(s)}${sep}${pad(ms, 3)}`;
}

function normalizeSegments(rawSegments) {
  if (!Array.isArray(rawSegments)) return [];
  return rawSegments.map((seg, i) => {
    const start = Number(seg?.startSecond ?? seg?.start ?? 0);
    const end = Number(seg?.endSecond ?? seg?.end ?? start);
    const speaker = seg?.speaker ?? seg?.speakerLabel ?? seg?.speaker_id;
    const out = {
      id: i,
      start: Number.isFinite(start) ? start : 0,
      end: Number.isFinite(end) ? end : 0,
      text: String(seg?.text ?? ''),
    };
    if (speaker !== undefined && speaker !== null && speaker !== '') out.speaker = speaker;
    return out;
  });
}

function formatSubtitle(segments, fallbackText, duration, mode = 'srt') {
  const sep = mode === 'vtt' ? '.' : ',';
  const rows = segments.length > 0
    ? segments
    : (fallbackText ? [{ id: 0, start: 0, end: Number(duration) || 0, text: fallbackText }] : []);
  const cues = rows.map((seg, idx) => {
    const hasSpeaker = seg.speaker !== undefined && seg.speaker !== null && seg.speaker !== '';
    const lineText = hasSpeaker ? `[${seg.speaker}] ${seg.text}` : seg.text;
    return `${idx + 1}\n${formatTimestamp(seg.start, sep)} --> ${formatTimestamp(seg.end, sep)}\n${lineText.trim()}`;
  });
  return mode === 'vtt' ? `WEBVTT\n\n${cues.join('\n\n')}\n` : `${cues.join('\n\n')}\n`;
}

function formatOpenAiResponse(payload, responseFormat, usage) {
  const text = String(payload?.text ?? '');
  const language = payload?.language || null;
  const duration = payload?.durationInSeconds ?? payload?.duration ?? null;
  const segments = normalizeSegments(payload?.segments);
  const warnings = Array.isArray(payload?.warnings) ? payload.warnings : [];

  if (responseFormat === 'text') {
    return { contentType: 'text/plain; charset=utf-8', body: text };
  }
  if (responseFormat === 'srt') {
    return { contentType: 'text/plain; charset=utf-8', body: formatSubtitle(segments, text, duration, 'srt') };
  }
  if (responseFormat === 'vtt') {
    return { contentType: 'text/vtt; charset=utf-8', body: formatSubtitle(segments, text, duration, 'vtt') };
  }
  if (responseFormat === 'verbose_json') {
    return {
      contentType: 'application/json; charset=utf-8',
      body: {
        task: 'transcribe',
        language,
        duration,
        text,
        segments,
        ...(warnings.length ? { warnings } : {}),
        ...(usage ? { usage } : {}),
        ...(payload?.providerMetadata ? { providerMetadata: payload.providerMetadata } : {}),
      },
    };
  }
  return {
    contentType: 'application/json; charset=utf-8',
    body: {
      text,
      ...(language ? { language } : {}),
      ...(duration !== null ? { duration } : {}),
      ...(usage ? { usage } : {}),
    },
  };
}

function buildGatewayHeaders(model, extra = {}) {
  return {
    ...extra,
    'ai-gateway-protocol-version': extra['ai-gateway-protocol-version'] || '0.0.1',
    'ai-transcription-model-specification-version': extra['ai-transcription-model-specification-version'] || '4',
    'ai-model-id': model,
  };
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

/**
 * OpenAI 兼容代理：POST /v1/audio/transcriptions
 * 由于 Vercel AI Gateway 不提供 /v1/audio/transcriptions，网关在此转换为 /v4/ai/transcription-model。
 */
export async function handleOpenAiTranscription(req, res) {
  let parsed;
  try {
    parsed = await parseTranscriptionRequest(req);
  } catch (err) {
    return res.status(400).json({ error: { message: String(err.message || err), type: 'invalid_request_error' } });
  }

  const { model, responseFormat, mediaType, gatewayBody } = parsed;
  const baseUrl = `${getGatewayOrigin()}/v4/ai`;
  const extraHeaders = buildGatewayHeaders(model, collectAiHeaders(req));

  log.debug('proxy', `/audio/transcriptions → /v4/ai/transcription-model model=${model} mediaType=${mediaType} format=${responseFormat}`);

  const result = await forwardWithFailover('/transcription-model', gatewayBody, {
    extraHeaders,
    proxyLabel: req.proxyKeyLabel,
    baseUrl,
    modelName: model,
    timeoutMs: 600000,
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
    if (!result.response.ok) {
      if (req.proxyKeyId) proxyKeyStore.recordFailure(req.proxyKeyId);
      const ct = result.response.headers.get('content-type');
      if (ct) res.setHeader('Content-Type', ct);
      return res.status(result.status).send(rawBuffer);
    }
    if (req.proxyKeyId) proxyKeyStore.recordFailure(req.proxyKeyId);
    return res.status(502).json({ error: { message: '上游返回的不是有效 JSON', type: 'gateway_error' } });
  }

  if (!result.response.ok) {
    if (req.proxyKeyId) proxyKeyStore.recordFailure(req.proxyKeyId);
    return res.status(result.status).json(payload);
  }

  const usage = extractUsage(payload);
  if (req.proxyKeyId) proxyKeyStore.recordUsage(req.proxyKeyId, usage);

  const formatted = formatOpenAiResponse(payload, responseFormat, usage);
  res.status(result.status).setHeader('Content-Type', formatted.contentType);
  return typeof formatted.body === 'string'
    ? res.send(formatted.body)
    : res.json(formatted.body);
}

async function fetchUpstreamTranscriptionModels() {
  const map = new Map(BUILTIN_TRANSCRIPTION_MODELS.map((m) => [m.id, m]));
  const k = store.nextKey();
  if (!k) return [...map.values()];
  try {
    const res = await forward(k.key, '/models', null, { method: 'GET', timeoutMs: 15000 });
    const ct = res.headers.get('content-type') || '';
    if (res.ok && ct.includes('application/json')) {
      const data = await res.json();
      for (const m of Array.isArray(data?.data) ? data.data : []) {
        if (m?.id && m?.type === 'transcription') {
          const fallback = map.get(m.id);
          map.set(m.id, fallback ? { ...fallback, ...m } : m);
        }
      }
    }
  } catch (err) {
    log.warn('transcription', `拉取上游 transcription 模型列表失败，使用内置目录：${err.message}`);
  }
  return [...map.values()];
}

export function attachTranscriptionRoutes(router, rawMultipart) {
  router.get('/transcription/models', async (req, res) => {
    const items = await fetchUpstreamTranscriptionModels();
    res.json({ defaultModel: DEFAULT_TRANSCRIPTION_MODEL, items });
  });

  const middlewares = rawMultipart ? [rawMultipart] : [];
  router.post('/transcription/run', ...middlewares, async (req, res) => {
    let parsed;
    try {
      parsed = await parseTranscriptionRequest(req);
    } catch (err) {
      return res.status(400).json({ error: { message: String(err.message || err) } });
    }

    const { model, mediaType, filename, gatewayBody } = parsed;
    const baseUrl = `${getGatewayOrigin()}/v4/ai`;
    const extraHeaders = buildGatewayHeaders(model);

    const t0 = Date.now();
    const result = await forwardWithFailover('/transcription-model', gatewayBody, {
      scope: 'transcription',
      timeoutMs: 600000,
      baseUrl,
      extraHeaders,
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
    const segments = normalizeSegments(payload?.segments);
    const text = String(payload?.text ?? '');
    const durationInSeconds = payload?.durationInSeconds ?? payload?.duration ?? null;
    const language = payload?.language || null;
    const warnings = Array.isArray(payload?.warnings) ? payload.warnings : [];

    log.info(
      'transcription',
      `转写成功 model=${model} mediaType=${mediaType} file=${filename || 'base64'} duration=${durationInSeconds ?? '—'}s segs=${segments.length} chars=${text.length} tokens=${usage?.promptTokens ?? '—'}/${usage?.completionTokens ?? '—'} cost=${usage?.cost ?? '—'}`
    );

    res.json({
      model,
      keyId: result.key.id,
      elapsedMs,
      mediaType,
      filename: filename || null,
      text,
      language,
      durationInSeconds,
      segments,
      warnings,
      usage,
      providerMetadata: payload?.providerMetadata ?? null,
    });
  });
}
