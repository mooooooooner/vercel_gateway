// 模型目录对账与幂等同步接口（最小权限，可单独配置 MAINTAIN_TOKEN）。
// 必须挂载在 createAdminRouter() 之前，且鉴权仅作用于以下两个路由，避免影响其他管理接口。
import express from 'express';
import crypto from 'node:crypto';
import { config } from './config.js';
import { store } from './store.js';
import { log } from './logger.js';
import {
  modelCatalog,
  isModelSupported,
  validateSyncPayload,
  mergeCatalog,
  evaluateSafetyValve,
} from './model-catalog.js';

function tokensEqual(a, b) {
  if (!a || !b) return false;
  const hashA = crypto.createHash('sha256').update(String(a)).digest();
  const hashB = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function extractToken(req) {
  const auth = req.get('authorization') || '';
  const bearer = /^Bearer\s+/i.test(auth) ? auth.replace(/^Bearer\s+/i, '').trim() : '';
  return bearer || (req.get('x-maintain-token') || '').trim() || (req.get('x-admin-token') || '').trim();
}

/**
 * 仅允许 ADMIN_TOKEN 或 MAINTAIN_TOKEN 访问模型维护端点。
 * - 当两者均未配置时保持与 adminAuth 一致的放行行为；
 * - 只要任意一个已配置，就必须提供有效令牌。
 */
export function maintainOrAdminAuth(req, res, next) {
  const { adminToken, maintainToken } = config;
  if (!adminToken && !maintainToken) {
    req.syncActor = 'anonymous';
    return next();
  }
  const token = extractToken(req);
  if (adminToken && tokensEqual(token, adminToken)) {
    req.syncActor = 'admin';
    return next();
  }
  if (maintainToken && tokensEqual(token, maintainToken)) {
    req.syncActor = 'maintain';
    return next();
  }
  return res.status(401).json({
    error: { message: '维护令牌无效或缺失', type: 'unauthorized' },
  });
}

function buildCatalogResponse() {
  const data = modelCatalog.getData();
  const settings = store.getSettings();
  const modelParams = settings.modelParams || {};
  const modelEnabled = settings.modelEnabled || {};
  const catalogIds = Object.keys(data.models).sort();

  let activeFreeCredit = 0;
  let supportedCount = 0;
  let enabledCount = 0;
  let inModelListCount = 0;

  const models = catalogIds.map((id) => {
    const entry = data.models[id];
    const supported = isModelSupported(id, entry.type);
    const hasParams = Object.hasOwn(modelParams, id);
    const settingsEnabled = modelEnabled[id] !== false;
    const catalogEnabled = entry.enabled !== false;
    const enabled = catalogEnabled && settingsEnabled;
    const inModelList = settingsEnabled && (hasParams || (supported && catalogEnabled));

    if (entry.freeCredit !== false) activeFreeCredit++;
    if (supported) supportedCount++;
    if (enabled) enabledCount++;
    if (inModelList) inModelListCount++;

    return {
      id,
      type: entry.type,
      supported,
      enabled,
      inModelList,
      hasParams,
      freeCredit: entry.freeCredit !== false,
      pricing: entry.pricing ?? null,
      firstSeen: entry.firstSeen ?? null,
      lastSeen: entry.lastSeen ?? null,
    };
  });

  const manualOnlyModels = Object.keys(modelParams)
    .filter((id) => !Object.hasOwn(data.models, id))
    .sort();

  return {
    models,
    updatedAt: data.updatedAt,
    source: data.source,
    lastSyncDate: data.lastSyncDate,
    manualOnlyModels,
    stats: {
      total: models.length,
      activeFreeCredit,
      supported: supportedCount,
      enabled: enabledCount,
      inModelList: inModelListCount,
      manualOnly: manualOnlyModels.length,
    },
    ...(modelCatalog.loadError ? { catalogError: modelCatalog.loadError } : {}),
  };
}

function countInModelListAfter(nextModels) {
  const settings = store.getSettings();
  const modelParams = settings.modelParams || {};
  const modelEnabled = settings.modelEnabled || {};
  const ids = new Set(Object.keys(modelParams));
  for (const [id, entry] of Object.entries(nextModels)) {
    if (isModelSupported(id, entry.type) && entry.enabled !== false) ids.add(id);
  }
  return [...ids].filter((id) => modelEnabled[id] !== false).length;
}

export function createModelSyncRouter() {
  const router = express.Router();

  router.get('/models/catalog', maintainOrAdminAuth, (req, res) => {
    res.json(buildCatalogResponse());
  });

  router.post('/models/sync', maintainOrAdminAuth, (req, res) => {
    const parsed = validateSyncPayload(req.body);
    if (parsed.error) {
      return res.status(400).json({
        error: { message: parsed.error, type: 'invalid_request_error' },
      });
    }

    const { source, date, dryRun, models, warnings: payloadWarnings } = parsed.value;
    const current = modelCatalog.getData();
    const { next, diff } = mergeCatalog(current, { source, date, models });
    const safety = evaluateSafetyValve(current, models.length, diff);
    const warnings = [...payloadWarnings, ...safety.warnings];
    if (modelCatalog.loadError) {
      warnings.push(`现有目录文件读取失败（apply 将被拒绝）：${modelCatalog.loadError}`);
    }

    const counts = {
      incoming: models.length,
      activeBefore: safety.activeCount,
      catalogAfter: Object.keys(next.models).length,
      inModelListAfter: countInModelListAfter(next.models),
      removeRatio: safety.removeRatio,
    };

    if (dryRun) {
      log.debug(
        'model-sync',
        `dry-run actor=${req.syncActor} source=${source} date=${date} +${diff.added.length} ↺${diff.restored.length} -${diff.removed.length} $${diff.priceChanged.length} t${diff.typeChanged.length} =${diff.unchanged}${safety.blocked ? ' [BLOCKED]' : ''}`,
      );
      return res.json({
        ...diff,
        applied: false,
        dryRun: true,
        blocked: safety.blocked || Boolean(modelCatalog.loadError),
        warnings,
        source,
        date,
        counts,
      });
    }

    if (modelCatalog.loadError) {
      log.error('model-sync', `拒绝 apply：目录文件损坏（${modelCatalog.loadError}） actor=${req.syncActor} source=${source}`);
      return res.status(500).json({
        ...diff,
        applied: false,
        dryRun: false,
        blocked: true,
        warnings,
        source,
        date,
        counts,
        error: { message: `目录文件损坏，已拒绝 apply 覆盖：${modelCatalog.loadError}`, type: 'catalog_corrupted' },
      });
    }

    if (safety.blocked) {
      log.warn('model-sync', `安全阀拒绝 apply actor=${req.syncActor} source=${source} date=${date}：${safety.warnings.join('；')}`);
      return res.status(422).json({
        ...diff,
        applied: false,
        dryRun: false,
        blocked: true,
        warnings,
        source,
        date,
        counts,
        error: { message: `安全阀拒绝 apply：${safety.warnings.join('；')}`, type: 'safety_valve_blocked' },
      });
    }

    modelCatalog.save(next);

    const audit = {
      ts: next.updatedAt,
      actor: req.syncActor,
      source,
      date,
      addedCount: diff.added.length,
      restoredCount: diff.restored.length,
      removedCount: diff.removed.length,
      priceChangedCount: diff.priceChanged.length,
      typeChangedCount: diff.typeChanged.length,
      unchanged: diff.unchanged,
      added: diff.added,
      restored: diff.restored,
      removed: diff.removed,
      priceChanged: diff.priceChanged.map((p) => p.id),
      typeChanged: diff.typeChanged.map((t) => t.id),
    };
    modelCatalog.appendAudit(audit);
    log.info(
      'model-sync',
      `同步已应用 actor=${req.syncActor} source=${source} date=${date} 新增=${audit.addedCount} 恢复=${audit.restoredCount} 移除=${audit.removedCount} 调价=${audit.priceChangedCount} 改类型=${audit.typeChangedCount} 未变=${audit.unchanged}`,
      {
        added: audit.added,
        restored: audit.restored,
        removed: audit.removed,
        priceChanged: audit.priceChanged,
        typeChanged: audit.typeChanged,
      },
    );

    return res.json({
      ...diff,
      applied: true,
      dryRun: false,
      blocked: false,
      warnings: payloadWarnings,
      source,
      date,
      updatedAt: next.updatedAt,
      counts,
    });
  });

  return router;
}
