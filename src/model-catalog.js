// 模型目录持久化、规范化、合并与安全阀校验。
// 注意：本模块故意不依赖 src/store.js，避免与 store.js 产生循环依赖。
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { log } from './logger.js';

export const CATALOG_FILE = path.join(config.dataDir, 'model-catalog.json');
export const AUDIT_FILE = path.join(config.dataDir, 'model-sync-audit.jsonl');

// 网关当前实际已接入协议端点的模型类型（与 src/proxy.js 路由对应）。
// rerank 与 src/rerank.js 一致，作为 reranking 的兼容别名。
export const SUPPORTED_MODEL_TYPES = new Set([
  'language',
  'embedding',
  'reranking',
  'rerank',
  'image',
  'transcription',
  'speech',
  'video',
]);

// 与 src/search.js 的 SEARCH_PROVIDERS / FETCH_PROVIDERS 保持一致（由测试校验不漂移）。
export const SUPPORTED_SEARCH_ALIASES = new Set([
  'perplexity/search',
  'exa/search',
  'tako/search',
  'browserbase/search',
  'parallel/search',
  'deepseek/search',
]);

export const SUPPORTED_FETCH_ALIASES = new Set([
  'browserbase/fetch',
  'deepseek/fetch',
]);

export const DEFAULT_MIN_MODELS = 50;
export const DEFAULT_MAX_REMOVE_RATIO = 0.2;
const MAX_INCOMING_MODELS = 5000;
const MAX_ID_LENGTH = 200;
const MAX_SOURCE_LENGTH = 100;
const MAX_TYPE_LENGTH = 64;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const NUMERIC_STRING_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

function isPlainObject(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function emptyCatalog() {
  return {
    updatedAt: null,
    source: null,
    lastSyncDate: null,
    models: {},
  };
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

/**
 * 判定某个模型在当前网关实现下是否受支持。
 * search / fetch 类型仅放行 src/search.js 已接入的内置别名。
 */
export function isModelSupported(id, type) {
  const normalizedType = String(type || '').trim().toLowerCase();
  if (SUPPORTED_MODEL_TYPES.has(normalizedType)) return true;
  const lowerId = String(id || '').trim().toLowerCase();
  if (normalizedType === 'search') return SUPPORTED_SEARCH_ALIASES.has(lowerId);
  if (normalizedType === 'fetch') return SUPPORTED_FETCH_ALIASES.has(lowerId);
  return false;
}

/**
 * 递归规范化 pricing 对象（键排序 + 过滤原型污染键），非法结构返回 { error }。
 */
export function normalizePricing(raw, depth = 0) {
  if (raw === undefined || raw === null) return { value: null };
  if (depth > 4) return { error: 'pricing 嵌套层级过深' };
  if (!isPlainObject(raw)) return { error: 'pricing 必须为对象或 null' };

  const out = {};
  const keys = Object.keys(raw).sort();
  for (const key of keys) {
    if (UNSAFE_KEYS.has(key)) return { error: `pricing 包含非法字段名：${key}` };
    const val = raw[key];
    if (val === undefined) continue;
    if (val === null || typeof val === 'string' || typeof val === 'boolean') {
      out[key] = val;
    } else if (typeof val === 'number') {
      if (!Number.isFinite(val)) return { error: `pricing.${key} 必须为有限数字` };
      out[key] = val;
    } else if (isPlainObject(val)) {
      const nested = normalizePricing(val, depth + 1);
      if (nested.error) return nested;
      out[key] = nested.value;
    } else {
      return { error: `pricing.${key} 值类型不支持` };
    }
  }
  return { value: out };
}

function toNumericIfPossible(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (trimmed && NUMERIC_STRING_RE.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function pricingValuesEqual(a, b) {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) {
    return (a ?? null) === (b ?? null);
  }
  const numA = toNumericIfPossible(a);
  const numB = toNumericIfPossible(b);
  if (numA !== null && numB !== null) return numA === numB;
  if (isPlainObject(a) && isPlainObject(b)) return pricingEqual(a, b);
  return Object.is(a, b);
}

/**
 * 规范化比较两个 pricing 对象是否等价：
 * - null / undefined / {} 视为等价
 * - 忽略键顺序
 * - "0.0000001" 与 "0.00000010" 或 0.0000001 视为等价
 */
export function pricingEqual(a, b) {
  const normA = isPlainObject(a) ? a : {};
  const normB = isPlainObject(b) ? b : {};
  const keysA = Object.keys(normA).filter((k) => normA[k] !== undefined).sort();
  const keysB = Object.keys(normB).filter((k) => normB[k] !== undefined).sort();
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    if (keysA[i] !== keysB[i]) return false;
    const key = keysA[i];
    if (!pricingValuesEqual(normA[key], normB[key])) return false;
  }
  return true;
}

function parseIsoDate(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return { value: new Date().toISOString().slice(0, 10) };
  }
  if (typeof raw !== 'string') return { error: 'date 必须为 YYYY-MM-DD 字符串' };
  const s = raw.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!match) return { error: 'date 格式必须为 YYYY-MM-DD' };
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) {
    return { error: `date 不是有效日期：${s}` };
  }
  return { value: s };
}

/**
 * 校验并规范化 POST /api/models/sync 请求体。
 * 按 id 去重（避免重复条目绕过最小数量安全阀），重复 ID 记录到 warnings。
 */
export function validateSyncPayload(body) {
  if (!isPlainObject(body)) return { error: '请求体必须为 JSON 对象' };

  const sourceRaw = body.source;
  let source = 'manual-sync';
  if (sourceRaw !== undefined && sourceRaw !== null) {
    if (typeof sourceRaw !== 'string') return { error: 'source 必须为字符串' };
    source = sourceRaw.trim() || 'manual-sync';
    if (source.length > MAX_SOURCE_LENGTH) {
      return { error: `source 长度不能超过 ${MAX_SOURCE_LENGTH}` };
    }
  }

  const parsedDate = parseIsoDate(body.date);
  if (parsedDate.error) return { error: parsedDate.error };

  let dryRun = false;
  if (body.dryRun !== undefined) {
    if (typeof body.dryRun !== 'boolean') return { error: 'dryRun 必须为布尔值' };
    dryRun = body.dryRun;
  }

  if (!Array.isArray(body.models)) return { error: 'models 必须为数组' };
  if (body.models.length > MAX_INCOMING_MODELS) {
    return { error: `models 单次最多 ${MAX_INCOMING_MODELS} 条` };
  }

  const seen = new Set();
  const duplicateIds = [];
  const models = [];

  for (let i = 0; i < body.models.length; i++) {
    const item = body.models[i];
    if (!isPlainObject(item)) return { error: `models[${i}] 必须为对象` };
    if (typeof item.id !== 'string') return { error: `models[${i}].id 必须为字符串` };
    const id = item.id.trim();
    if (!id) return { error: `models[${i}].id 不能为空` };
    if (id.length > MAX_ID_LENGTH) return { error: `models[${i}].id 长度超过 ${MAX_ID_LENGTH}` };
    if (UNSAFE_KEYS.has(id) || /\s/.test(id)) {
      return { error: `models[${i}].id 非法：${id}` };
    }

    let type = 'unknown';
    if (item.type !== undefined && item.type !== null && item.type !== '') {
      if (typeof item.type !== 'string') return { error: `models[${i}].type 必须为字符串` };
      type = item.type.trim().toLowerCase() || 'unknown';
      if (type.length > MAX_TYPE_LENGTH) return { error: `models[${i}].type 长度超过 ${MAX_TYPE_LENGTH}` };
    }

    const parsedPricing = normalizePricing(item.pricing);
    if (parsedPricing.error) return { error: `models[${i}].${parsedPricing.error}` };

    if (seen.has(id)) {
      duplicateIds.push(id);
      continue;
    }
    seen.add(id);
    models.push({ id, type, pricing: parsedPricing.value });
  }

  const warnings = [];
  if (duplicateIds.length > 0) {
    const uniqDup = [...new Set(duplicateIds)].sort();
    warnings.push(`请求包含 ${duplicateIds.length} 条重复模型 ID，已按首次出现去重：${uniqDup.slice(0, 10).join(', ')}${uniqDup.length > 10 ? '…' : ''}`);
  }

  return {
    value: {
      source,
      date: parsedDate.value,
      dryRun,
      models,
      warnings,
    },
  };
}

/**
 * 纯函数：合并现有目录与同步名单，返回 { next, diff }。
 * 合并语义固定（不暴露调用方覆盖选项）：
 * - 新模型：写入目录，enabled=true，记录 firstSeen/lastSeen。
 * - 已有模型：仅更新 type/pricing/lastSeen/freeCredit/supported，保留 firstSeen 与 enabled。
 * - 名单中消失的活跃模型：不删除，仅将 freeCredit 置 false 并在 diff.removed 报告。
 * - 曾被移除后重新出现的模型：保留原 firstSeen 与 enabled，恢复 freeCredit=true 并在 diff.restored 报告。
 */
export function mergeCatalog(current, incoming, { now = new Date().toISOString() } = {}) {
  const prevModels = isPlainObject(current?.models) ? current.models : {};
  const source = incoming.source || 'manual-sync';
  const date = incoming.date || now.slice(0, 10);
  const incomingList = Array.isArray(incoming.models) ? incoming.models : [];

  const nextModels = {};
  const incomingIds = new Set();
  const added = [];
  const restored = [];
  const removed = [];
  const priceChanged = [];
  const typeChanged = [];
  let unchanged = 0;

  for (const item of incomingList) {
    if (!item || typeof item.id !== 'string' || UNSAFE_KEYS.has(item.id)) continue;
    const id = item.id;
    incomingIds.add(id);
    const prev = Object.hasOwn(prevModels, id) ? prevModels[id] : null;
    const type = item.type || 'unknown';
    const pricing = item.pricing ?? null;
    const supported = isModelSupported(id, type);

    if (!prev || !isPlainObject(prev)) {
      nextModels[id] = {
        type,
        pricing,
        freeCredit: true,
        supported,
        enabled: true,
        firstSeen: date,
        lastSeen: date,
      };
      added.push(id);
      continue;
    }

    const prevType = String(prev.type || 'unknown').trim().toLowerCase() || 'unknown';
    const prevPricing = prev.pricing ?? null;
    const wasRemoved = prev.freeCredit === false;

    nextModels[id] = {
      type,
      pricing,
      freeCredit: true,
      supported,
      enabled: prev.enabled !== false,
      firstSeen: typeof prev.firstSeen === 'string' && prev.firstSeen ? prev.firstSeen : date,
      lastSeen: date,
    };

    let changed = false;
    if (wasRemoved) {
      restored.push(id);
      changed = true;
    }
    if (!pricingEqual(prevPricing, pricing)) {
      priceChanged.push({ id, from: prevPricing, to: pricing });
      changed = true;
    }
    if (prevType !== type) {
      typeChanged.push({ id, from: prevType, to: type });
      changed = true;
    }
    if (!changed) unchanged++;
  }

  for (const [id, prev] of Object.entries(prevModels)) {
    if (UNSAFE_KEYS.has(id) || incomingIds.has(id)) continue;
    const safePrev = isPlainObject(prev) ? prev : {};
    const prevType = String(safePrev.type || 'unknown').trim().toLowerCase() || 'unknown';
    const wasActive = safePrev.freeCredit !== false;

    nextModels[id] = {
      ...safePrev,
      type: prevType,
      pricing: safePrev.pricing ?? null,
      freeCredit: false,
      supported: isModelSupported(id, prevType),
      enabled: safePrev.enabled !== false,
      firstSeen: typeof safePrev.firstSeen === 'string' && safePrev.firstSeen ? safePrev.firstSeen : date,
      lastSeen: typeof safePrev.lastSeen === 'string' && safePrev.lastSeen ? safePrev.lastSeen : date,
    };
    if (wasActive) removed.push(id);
  }

  // 输出按 id 排序，保证落盘 JSON 与 diff 稳定可读
  const sortedModels = {};
  for (const id of Object.keys(nextModels).sort()) {
    sortedModels[id] = nextModels[id];
  }
  added.sort();
  restored.sort();
  removed.sort();
  priceChanged.sort((a, b) => a.id.localeCompare(b.id));
  typeChanged.sort((a, b) => a.id.localeCompare(b.id));

  return {
    next: {
      updatedAt: now,
      source,
      lastSyncDate: date,
      models: sortedModels,
    },
    diff: {
      added,
      restored,
      removed,
      priceChanged,
      typeChanged,
      unchanged,
    },
  };
}

/**
 * 安全阀评估：
 * - incoming 为空或去重后少于 minModels（默认 50）
 * - 单次 removed 占当前活跃（freeCredit !== false）模型比例严格大于 maxRemoveRatio（默认 20%）
 */
export function evaluateSafetyValve(
  current,
  incomingCount,
  diff,
  { minModels = DEFAULT_MIN_MODELS, maxRemoveRatio = DEFAULT_MAX_REMOVE_RATIO } = {},
) {
  const prevModels = isPlainObject(current?.models) ? current.models : {};
  let activeCount = 0;
  for (const entry of Object.values(prevModels)) {
    if (isPlainObject(entry) && entry.freeCredit !== false) activeCount++;
  }

  const reasons = [];
  if (incomingCount === 0) {
    reasons.push('models 为空，拒绝清空目录');
  } else if (incomingCount < minModels) {
    reasons.push(`去重后模型数（${incomingCount}）少于最小安全阈值（${minModels}）`);
  }

  const removedCount = Array.isArray(diff?.removed) ? diff.removed.length : 0;
  const removeRatio = activeCount > 0 ? removedCount / activeCount : 0;
  if (activeCount > 0 && removeRatio > maxRemoveRatio) {
    reasons.push(
      `单次移除 ${removedCount}/${activeCount}（${(removeRatio * 100).toFixed(1)}%）超过安全阈值 ${(maxRemoveRatio * 100).toFixed(0)}%`,
    );
  }

  return {
    blocked: reasons.length > 0,
    warnings: reasons,
    activeCount,
    incomingCount,
    removeRatio: Number(removeRatio.toFixed(4)),
  };
}

function normalizeLoadedCatalog(raw) {
  if (!isPlainObject(raw) || !isPlainObject(raw.models)) {
    throw new Error('model-catalog.json 顶层结构必须包含 models 对象');
  }
  const models = {};
  for (const [id, entry] of Object.entries(raw.models)) {
    if (UNSAFE_KEYS.has(id) || !isPlainObject(entry)) continue;
    const type = String(entry.type || 'unknown').trim().toLowerCase() || 'unknown';
    models[id] = {
      type,
      pricing: entry.pricing ?? null,
      freeCredit: entry.freeCredit !== false,
      supported: isModelSupported(id, type),
      enabled: entry.enabled !== false,
      firstSeen: typeof entry.firstSeen === 'string' ? entry.firstSeen : null,
      lastSeen: typeof entry.lastSeen === 'string' ? entry.lastSeen : null,
    };
  }
  return {
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    source: typeof raw.source === 'string' ? raw.source : null,
    lastSyncDate: typeof raw.lastSyncDate === 'string' ? raw.lastSyncDate : null,
    models,
  };
}

class ModelCatalogStore {
  constructor() {
    this.loadError = null;
    this.data = this._load();
  }

  _load() {
    if (!fs.existsSync(CATALOG_FILE)) {
      this.loadError = null;
      return emptyCatalog();
    }
    try {
      const raw = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'));
      this.loadError = null;
      return normalizeLoadedCatalog(raw);
    } catch (err) {
      const msg = String(err.message || err);
      this.loadError = msg;
      log.error('model-sync', `读取 ${CATALOG_FILE} 失败，已锁定 apply 写入以防止数据被覆盖：${msg}`);
      return emptyCatalog();
    }
  }

  getData() {
    return this.data;
  }

  getEntry(id) {
    if (!id || typeof id !== 'string' || UNSAFE_KEYS.has(id)) return null;
    return Object.hasOwn(this.data.models, id) ? this.data.models[id] : null;
  }

  /**
   * 动态计算当前网关支持且目录层未禁用的模型 ID 列表。
   * 未来新增协议端点（如 speech）只需更新 SUPPORTED_MODEL_TYPES，无需重新 sync 即可自动转正。
   */
  supportedEnabledIds() {
    const out = [];
    for (const [id, entry] of Object.entries(this.data.models)) {
      if (isModelSupported(id, entry.type) && entry.enabled !== false) {
        out.push(id);
      }
    }
    return out;
  }

  save(nextData) {
    writeJsonAtomic(CATALOG_FILE, nextData);
    this.data = nextData;
    this.loadError = null;
  }

  /**
   * 批量或单个切换目录层启停状态（仅影响目录模型的 enabled 字段，不改动 modelParams）。
   */
  setEnabled(ids, enabled) {
    if (this.loadError) {
      return { error: `目录文件损坏，已拒绝写入：${this.loadError}`, code: 'catalog_corrupted' };
    }
    const list = Array.isArray(ids) ? ids : [ids];
    const flag = Boolean(enabled);
    const updatedIds = [];
    const skippedIds = [];
    const nextModels = { ...this.data.models };
    for (const rawId of list) {
      const id = String(rawId || '').trim();
      if (!id || UNSAFE_KEYS.has(id) || !Object.hasOwn(nextModels, id)) {
        if (id) skippedIds.push(id);
        continue;
      }
      nextModels[id] = { ...nextModels[id], enabled: flag };
      updatedIds.push(id);
    }
    if (updatedIds.length > 0) {
      const nextData = {
        ...this.data,
        updatedAt: new Date().toISOString(),
        models: nextModels,
      };
      writeJsonAtomic(CATALOG_FILE, nextData);
      this.data = nextData;
    }
    return { updatedIds, skippedIds, enabled: flag };
  }

  appendAudit(record) {
    try {
      ensureDir();
      fs.appendFileSync(AUDIT_FILE, `${JSON.stringify(record)}\n`, 'utf8');
    } catch (err) {
      log.warn('model-sync', `写入持久化审计日志失败：${err.message}`);
    }
  }
}

export const modelCatalog = new ModelCatalogStore();
