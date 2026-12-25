import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  SUPPORTED_SEARCH_ALIASES,
  SUPPORTED_FETCH_ALIASES,
  isModelSupported,
  normalizePricing,
  pricingEqual,
  validateSyncPayload,
  mergeCatalog,
  evaluateSafetyValve,
} from '../src/model-catalog.js';
import { SEARCH_PROVIDERS, FETCH_PROVIDERS } from '../src/search.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 构造与 2026-12-24 free credit 基线数量分布一致的测试集（210 支持 + 71 不支持 = 281）
function buildBaseline281() {
  const models = [];
  const add = (prefix, count, type, pricing) => {
    for (let i = 1; i <= count; i++) {
      models.push({
        id: `${prefix}/model-${i}`,
        type,
        pricing: pricing ?? { input: '0.0000001', output: '0.0000002' },
      });
    }
  };
  add('lang', 129, 'language');
  add('emb', 22, 'embedding', { input: '0.00000005' });
  add('rerank', 9, 'reranking', { input: '0.00000002' });
  add('img', 27, 'image', { image: '0.02' });
  add('stt', 23, 'transcription', { transcription_duration_cost_per_second: '0.00005' });
  // 不支持类型：71 个
  add('tts', 25, 'speech', { output: '0' });
  add('eval', 22, 'evaluation', { input: '0' });
  add('rt', 12, 'realtime', { input: '0.000001' });
  add('unk', 9, 'unknown', { input: '0' });
  add('vid', 2, 'video', { second: '0.09' });
  add('ext', 1, 'extraction', { input: '0.000001' });
  assert.equal(models.length, 281);
  return models;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(addr.port)));
    });
    srv.on('error', reject);
  });
}

async function waitForServer(url, proc, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`测试服务提前退出，exitCode=${proc.exitCode}`);
    }
    try {
      const res = await fetch(`${url}/healthz`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error('等待测试服务启动超时');
}

async function startServer({ dataDir, env = {} }) {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const stderr = [];
  const proc = spawn(process.execPath, ['src/server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      PROXY_API_KEYS: '',
      UPSTREAM_PROXY_URL: '',
      HTTPS_KEY_FILE: '',
      HTTPS_CERT_FILE: '',
      DEBUG: 'false',
      ...env,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  proc.stderr.on('data', (chunk) => stderr.push(chunk.toString('utf8')));
  try {
    await waitForServer(baseUrl, proc);
  } catch (err) {
    proc.kill();
    throw new Error(`${err.message}\n${stderr.join('')}`);
  }
  return {
    baseUrl,
    stderr,
    async stop() {
      if (proc.exitCode !== null) return;
      proc.kill('SIGTERM');
      await new Promise((resolve) => proc.once('exit', resolve));
    },
  };
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vgw-model-sync-'));
}

// ---------- 纯单元测试 ----------

test('SUPPORTED_SEARCH_ALIASES 与 SUPPORTED_FETCH_ALIASES 和 src/search.js 保持一致', () => {
  const expectedSearch = Object.keys(SEARCH_PROVIDERS).map((p) => `${p}/search`).sort();
  assert.deepEqual([...SUPPORTED_SEARCH_ALIASES].sort(), expectedSearch);
  const expectedFetch = Object.keys(FETCH_PROVIDERS).map((p) => `${p}/fetch`).sort();
  assert.deepEqual([...SUPPORTED_FETCH_ALIASES].sort(), expectedFetch);
});

test('isModelSupported 准确判定支持类型与 search/fetch 别名边界', () => {
  for (const t of ['language', 'embedding', 'reranking', 'rerank', 'image', 'transcription', 'speech', 'video']) {
    assert.equal(isModelSupported('foo/bar', t), true);
  }
  assert.equal(isModelSupported('perplexity/search', 'search'), true);
  assert.equal(isModelSupported('exa/search', 'search'), true);
  assert.equal(isModelSupported('deepseek/search', 'search'), true);
  assert.equal(isModelSupported('unknown/search', 'search'), false);
  assert.equal(isModelSupported('browserbase/fetch', 'fetch'), true);
  assert.equal(isModelSupported('deepseek/fetch', 'fetch'), true);
  assert.equal(isModelSupported('unknown/fetch', 'fetch'), false);
  assert.equal(isModelSupported('perplexity/search', 'unknown'), false);
  for (const t of ['evaluation', 'realtime', 'extraction', 'unknown', '']) {
    assert.equal(isModelSupported('foo/bar', t), false);
  }
});

test('normalizePricing 与 pricingEqual 正确规范化并避免虚假调价', () => {
  const a = normalizePricing({ output: '0.00000020', input: '0.0000001' });
  const b = normalizePricing({ input: 0.0000001, output: '0.0000002' });
  assert.equal(a.error, undefined);
  assert.equal(b.error, undefined);
  assert.equal(pricingEqual(a.value, b.value), true);
  assert.equal(pricingEqual(null, {}), true);
  assert.equal(pricingEqual(undefined, null), true);
  assert.equal(pricingEqual({ input: '0.1' }, { input: '0.2' }), false);
  assert.ok(normalizePricing(JSON.parse('{"__proto__":{"x":1}}')).error);
  assert.ok(normalizePricing('bad').error);
});

test('validateSyncPayload 校验非法结构、日期、dryRun、危险键并去重', () => {
  assert.ok(validateSyncPayload(null).error);
  assert.ok(validateSyncPayload({ models: 'nope' }).error);
  assert.ok(validateSyncPayload({ models: [], date: '2026-02-31' }).error);
  assert.ok(validateSyncPayload({ models: [], date: '2026/12/25' }).error);
  assert.ok(validateSyncPayload({ models: [], dryRun: 'false' }).error);
  assert.ok(validateSyncPayload({ models: [{ id: '__proto__' }] }).error);
  assert.ok(validateSyncPayload({ models: [{ id: 'bad id' }] }).error);

  const dup = validateSyncPayload({
    source: 'test',
    date: '2026-12-25',
    dryRun: true,
    models: [
      { id: 'a/1', type: 'LANGUAGE', pricing: { input: '0.1' } },
      { id: 'a/1', type: 'language', pricing: { input: '0.9' } },
      { id: 'a/2', type: 'speech' },
    ],
  });
  assert.equal(dup.error, undefined);
  assert.equal(dup.value.models.length, 2);
  assert.equal(dup.value.models[0].type, 'language');
  assert.equal(dup.value.models[0].pricing.input, '0.1');
  assert.equal(dup.value.warnings.length, 1);
});

test('mergeCatalog 覆盖新增、幂等、调价、改类型、移除不重复报告、回归保留 firstSeen 与 enabled', () => {
  const initial = { updatedAt: null, source: null, lastSyncDate: null, models: {} };
  const day1 = mergeCatalog(initial, {
    source: 's1',
    date: '2026-12-24',
    models: [
      { id: 'a/keep', type: 'language', pricing: { input: '0.10', output: '0.2' } },
      { id: 'b/price', type: 'language', pricing: { input: '0.1' } },
      { id: 'c/gone', type: 'language', pricing: { input: '0.3' } },
      { id: 'd/type', type: 'unknown', pricing: null },
    ],
  }, { now: '2026-12-24T00:00:00.000Z' });

  assert.deepEqual(day1.diff.added, ['a/keep', 'b/price', 'c/gone', 'd/type']);
  assert.equal(day1.diff.unchanged, 0);
  assert.equal(day1.next.models['d/type'].supported, false);

  // 模拟主人手动禁用 a/keep 和 c/gone
  day1.next.models['a/keep'].enabled = false;
  day1.next.models['c/gone'].enabled = false;

  // Day 2: a/keep 价格格式等价（不变），b/price 真调价，c/gone 消失，d/type 变为 language 转正
  const day2 = mergeCatalog(day1.next, {
    source: 's2',
    date: '2026-12-25',
    models: [
      { id: 'a/keep', type: 'language', pricing: { output: 0.2, input: '0.1' } },
      { id: 'b/price', type: 'language', pricing: { input: '0.25' } },
      { id: 'd/type', type: 'language', pricing: {} },
    ],
  }, { now: '2026-12-25T00:00:00.000Z' });

  assert.deepEqual(day2.diff.added, []);
  assert.deepEqual(day2.diff.restored, []);
  assert.deepEqual(day2.diff.removed, ['c/gone']);
  assert.equal(day2.diff.priceChanged.length, 1);
  assert.equal(day2.diff.priceChanged[0].id, 'b/price');
  assert.equal(day2.diff.typeChanged.length, 1);
  assert.equal(day2.diff.typeChanged[0].id, 'd/type');
  assert.equal(day2.diff.unchanged, 1);
  assert.equal(day2.next.models['a/keep'].enabled, false);
  assert.equal(day2.next.models['a/keep'].firstSeen, '2026-12-24');
  assert.equal(day2.next.models['a/keep'].lastSeen, '2026-12-25');
  assert.equal(day2.next.models['c/gone'].freeCredit, false);
  assert.equal(day2.next.models['c/gone'].enabled, false);
  assert.equal(day2.next.models['d/type'].supported, true);

  // Day 3: 同 Day 2 名单再次同步 → c/gone 不再重复出现在 removed
  const day3 = mergeCatalog(day2.next, {
    source: 's3',
    date: '2026-12-26',
    models: [
      { id: 'a/keep', type: 'language', pricing: { input: '0.1', output: '0.2' } },
      { id: 'b/price', type: 'language', pricing: { input: '0.25' } },
      { id: 'd/type', type: 'language', pricing: null },
    ],
  });
  assert.deepEqual(day3.diff.removed, []);
  assert.equal(day3.diff.unchanged, 3);

  // Day 4: c/gone 回归名单 → 计入 restored，保留原 firstSeen 与 enabled=false
  const day4 = mergeCatalog(day3.next, {
    source: 's4',
    date: '2026-12-27',
    models: [
      { id: 'a/keep', type: 'language', pricing: { input: '0.1', output: '0.2' } },
      { id: 'b/price', type: 'language', pricing: { input: '0.25' } },
      { id: 'c/gone', type: 'language', pricing: { input: '0.3' } },
      { id: 'd/type', type: 'language', pricing: null },
    ],
  });
  assert.deepEqual(day4.diff.restored, ['c/gone']);
  assert.equal(day4.next.models['c/gone'].freeCredit, true);
  assert.equal(day4.next.models['c/gone'].firstSeen, '2026-12-24');
  assert.equal(day4.next.models['c/gone'].enabled, false);
});

test('evaluateSafetyValve 准确判定空名单、低于 50 与 20% 边界', () => {
  const models100 = {};
  for (let i = 1; i <= 100; i++) {
    models100[`m/${i}`] = { type: 'language', freeCredit: true };
  }
  // 已有 50 个已移除历史模型不应稀释分母
  for (let i = 1; i <= 50; i++) {
    models100[`old/${i}`] = { type: 'language', freeCredit: false };
  }
  const current = { models: models100 };

  assert.equal(evaluateSafetyValve(current, 0, { removed: [] }).blocked, true);
  assert.equal(evaluateSafetyValve(current, 49, { removed: [] }).blocked, true);
  assert.equal(evaluateSafetyValve(current, 80, { removed: Array(20).fill('x') }).blocked, false);
  assert.equal(evaluateSafetyValve(current, 79, { removed: Array(21).fill('x') }).blocked, true);
});

// ---------- 端到端 HTTP 集成测试 ----------

test('端到端：鉴权隔离、281 基线 dry-run/apply/幂等、安全阀、保留 modelParams 与目录 modelEnabled', async (t) => {
  const dataDir = makeTempDir();
  const initialSettings = {
    strategy: 'lowest-balance',
    modelParams: {
      'lang/model-1': { temperature: 0.3, max_tokens: 1024 },
      'manual/custom-only': { reasoning: { effort: 'high' } },
      'manual/disabled-one': { temperature: 0.1 },
    },
    modelEnabled: {
      'lang/model-1': true,
      'manual/custom-only': true,
      'manual/disabled-one': false,
    },
  };
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify(initialSettings, null, 2));

  const ADMIN_TOKEN = 'admin-secret-token';
  const MAINTAIN_TOKEN = 'maintain-secret-token';
  const srv = await startServer({
    dataDir,
    env: { ADMIN_TOKEN, MAINTAIN_TOKEN },
  });
  t.after(async () => {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const baseline = buildBaseline281();

  // 1) 无令牌访问均应 401
  assert.equal((await fetch(`${srv.baseUrl}/api/models/catalog`)).status, 401);
  assert.equal((await fetch(`${srv.baseUrl}/api/models/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dryRun: true, models: [] }),
  })).status, 401);

  // 2) MAINTAIN_TOKEN 可访问模型维护端点，不可访问其他管理接口
  assert.equal((await fetch(`${srv.baseUrl}/api/models/catalog`, {
    headers: { Authorization: `Bearer ${MAINTAIN_TOKEN}` },
  })).status, 200);
  for (const forbidden of ['/api/keys', '/api/settings', '/api/proxy-keys']) {
    assert.equal((await fetch(`${srv.baseUrl}${forbidden}`, {
      headers: { Authorization: `Bearer ${MAINTAIN_TOKEN}` },
    })).status, 401, `MAINTAIN_TOKEN 不应访问 ${forbidden}`);
  }

  // 3) dry-run 281 基线：不落盘、不写审计、不改变 /v1/models
  const dryRes = await fetch(`${srv.baseUrl}/api/models/sync`, {
    method: 'POST',
    headers: {
      Authorization: `bearer ${MAINTAIN_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      source: 'vercel-free-credit',
      date: '2026-12-24',
      dryRun: true,
      models: baseline,
    }),
  });
  assert.equal(dryRes.status, 200);
  const dryData = await dryRes.json();
  assert.equal(dryData.applied, false);
  assert.equal(dryData.dryRun, true);
  assert.equal(dryData.blocked, false);
  assert.equal(dryData.added.length, 281);
  // 210 + 25 speech + 2 video = 237 个支持模型 + 1 个启用中的手工独有模型 = 238
  assert.equal(dryData.counts.inModelListAfter, 238);
  assert.equal(fs.existsSync(path.join(dataDir, 'model-catalog.json')), false);
  assert.equal(fs.existsSync(path.join(dataDir, 'model-sync-audit.jsonl')), false);

  const modelsBefore = await (await fetch(`${srv.baseUrl}/v1/models`)).json();
  assert.deepEqual(
    modelsBefore.data.map((m) => m.id).sort(),
    ['lang/model-1', 'manual/custom-only'],
  );

  // 4) apply 281 基线
  const applyRes = await fetch(`${srv.baseUrl}/api/models/sync`, {
    method: 'POST',
    headers: {
      'x-maintain-token': MAINTAIN_TOKEN,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      source: 'vercel-free-credit',
      date: '2026-12-24',
      dryRun: false,
      models: baseline,
    }),
  });
  assert.equal(applyRes.status, 200);
  const applyData = await applyRes.json();
  assert.equal(applyData.applied, true);
  assert.equal(applyData.added.length, 281);
  assert.equal(fs.existsSync(path.join(dataDir, 'model-catalog.json')), true);
  assert.equal(fs.existsSync(path.join(dataDir, 'model-sync-audit.jsonl')), true);

  const auditLines = fs.readFileSync(path.join(dataDir, 'model-sync-audit.jsonl'), 'utf8').trim().split('\n');
  assert.equal(auditLines.length, 1);
  const auditEntry = JSON.parse(auditLines[0]);
  assert.equal(auditEntry.actor, 'maintain');
  assert.equal(auditEntry.source, 'vercel-free-credit');
  assert.equal(auditEntry.addedCount, 281);

  // 5) /v1/models 核对：237 支持（含转正的 speech 25 与 video 2）+ manual/custom-only = 238，不含 44 个不支持模型，回退携带目录 type/pricing
  const modelsAfter = await (await fetch(`${srv.baseUrl}/v1/models`)).json();
  assert.equal(modelsAfter.data.length, 238);
  const sampleLang2 = modelsAfter.data.find((m) => m.id === 'lang/model-2');
  assert.equal(sampleLang2.type, 'language');
  assert.deepEqual(sampleLang2.pricing, { input: '0.0000001', output: '0.0000002' });
  assert.equal(modelsAfter.data.some((m) => m.id === 'tts/model-1'), true);
  assert.equal(modelsAfter.data.some((m) => m.id === 'vid/model-1'), true);
  assert.equal(modelsAfter.data.some((m) => m.id === 'eval/model-1'), false);
  assert.equal(modelsAfter.data.some((m) => m.id === 'rt/model-1'), false);
  assert.equal(modelsAfter.data.some((m) => m.id === 'manual/disabled-one'), false);

  // 6) 原有 modelParams 未被修改，也未写入任何 {} 占位
  const settingsAfterSync = await (await fetch(`${srv.baseUrl}/api/settings`, {
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
  })).json();
  assert.deepEqual(settingsAfterSync.modelParams, initialSettings.modelParams);
  assert.deepEqual(settingsAfterSync.modelEnabled, initialSettings.modelEnabled);

  // 7) 幂等：同样 281 再 apply 一次 → 全 unchanged
  const idemRes = await fetch(`${srv.baseUrl}/api/models/sync`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${ADMIN_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      source: 'vercel-free-credit',
      date: '2026-12-25',
      dryRun: false,
      models: baseline,
    }),
  });
  assert.equal(idemRes.status, 200);
  const idemData = await idemRes.json();
  assert.equal(idemData.unchanged, 281);
  assert.deepEqual(idemData.added, []);
  assert.deepEqual(idemData.removed, []);
  assert.deepEqual(idemData.priceChanged, []);

  // 8) 安全阀：构造缺失 30%（保留 70% = 196 个）→ apply 返回 422，dry-run 返回 200 + blocked=true
  const shrunk = baseline.slice(0, 196);
  const blockedDry = await (await fetch(`${srv.baseUrl}/api/models/sync`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${MAINTAIN_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ source: 'broken', dryRun: true, models: shrunk }),
  })).json();
  assert.equal(blockedDry.blocked, true);
  assert.ok(blockedDry.warnings.length > 0);

  const blockedApply = await fetch(`${srv.baseUrl}/api/models/sync`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${MAINTAIN_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ source: 'broken', dryRun: false, models: shrunk }),
  });
  assert.equal(blockedApply.status, 422);
  assert.equal((await blockedApply.json()).applied, false);

  // 重复 ID 不可绕过最小数量阈值（60 个重复条目，实际仅 10 个唯一 ID）
  const dupPayload = Array.from({ length: 60 }, (_, idx) => ({
    id: `lang/model-${(idx % 10) + 1}`,
    type: 'language',
  }));
  const dupBlocked = await fetch(`${srv.baseUrl}/api/models/sync`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${MAINTAIN_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ source: 'dup', dryRun: false, models: dupPayload }),
  });
  assert.equal(dupBlocked.status, 422);

  // 9) GET /api/models/catalog 对账信息验证
  const catalogRes = await (await fetch(`${srv.baseUrl}/api/models/catalog`, {
    headers: { Authorization: `Bearer ${MAINTAIN_TOKEN}` },
  })).json();
  assert.equal(catalogRes.stats.total, 281);
  assert.equal(catalogRes.stats.activeFreeCredit, 281);
  assert.equal(catalogRes.stats.supported, 237);
  assert.equal(catalogRes.stats.inModelList, 237);
  assert.deepEqual(catalogRes.manualOnlyModels, ['manual/custom-only', 'manual/disabled-one']);
  const lang1 = catalogRes.models.find((m) => m.id === 'lang/model-1');
  assert.equal(lang1.hasParams, true);
  assert.equal(lang1.supported, true);
  assert.equal(lang1.inModelList, true);
  const lang2 = catalogRes.models.find((m) => m.id === 'lang/model-2');
  assert.equal(lang2.hasParams, false);

  // 10) 仅存在于目录的模型被禁用后，后台「模型参数」页整对象 PUT /api/settings 不得冲掉其禁用状态
  await fetch(`${srv.baseUrl}/api/settings`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ modelEnabled: { ...settingsAfterSync.modelEnabled, 'lang/model-2': false } }),
  });
  // 模拟后台 UI 保存：仅回传 modelParams 卡片对应的 modelEnabled（不含 lang/model-2）
  await fetch(`${srv.baseUrl}/api/settings`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      modelParams: {
        'lang/model-1': { temperature: 0.5 },
        'manual/custom-only': { reasoning: { effort: 'high' } },
      },
      modelEnabled: {
        'lang/model-1': true,
        'manual/custom-only': true,
      },
    }),
  });
  const settingsAfterUiSave = await (await fetch(`${srv.baseUrl}/api/settings`, {
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
  })).json();
  assert.equal(settingsAfterUiSave.modelEnabled['lang/model-2'], false);
  assert.equal(Object.hasOwn(settingsAfterUiSave.modelEnabled, 'manual/disabled-one'), false);

  const modelsFinal = await (await fetch(`${srv.baseUrl}/v1/models`)).json();
  assert.equal(modelsFinal.data.some((m) => m.id === 'lang/model-2'), false);
  assert.equal(modelsFinal.data.length, 237);

  // 11) PATCH /api/models/catalog/enabled 仅 ADMIN_TOKEN 可调用；启停目录模型后同步不会被覆盖，且能解除 settings.modelEnabled=false 覆盖
  assert.equal((await fetch(`${srv.baseUrl}/api/models/catalog/enabled`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${MAINTAIN_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'tts/model-1', enabled: false }),
  })).status, 401);

  const disableTts = await fetch(`${srv.baseUrl}/api/models/catalog/enabled`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'tts/model-1', enabled: false }),
  });
  assert.equal(disableTts.status, 200);
  assert.equal((await (await fetch(`${srv.baseUrl}/v1/models`)).json()).data.some((m) => m.id === 'tts/model-1'), false);

  // 再同步一次，tts/model-1 仍保持目录层 enabled=false
  await fetch(`${srv.baseUrl}/api/models/sync`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${MAINTAIN_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ source: 'vercel-free-credit', date: '2026-12-26', dryRun: false, models: baseline }),
  });
  assert.equal((await (await fetch(`${srv.baseUrl}/v1/models`)).json()).data.some((m) => m.id === 'tts/model-1'), false);

  // 从目录视图重新启用 lang/model-2（之前被 settings.modelEnabled 置为 false），应立即解除覆盖并回到 /v1/models
  const reEnableLang2 = await fetch(`${srv.baseUrl}/api/models/catalog/enabled`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids: ['lang/model-2', 'tts/model-1'], enabled: true }),
  });
  assert.equal(reEnableLang2.status, 200);
  const modelsReEnabled = (await (await fetch(`${srv.baseUrl}/v1/models`)).json()).data;
  assert.equal(modelsReEnabled.some((m) => m.id === 'lang/model-2'), true);
  assert.equal(modelsReEnabled.some((m) => m.id === 'tts/model-1'), true);
});

test('端到端：未设置 ADMIN_TOKEN 但设置了 MAINTAIN_TOKEN 时仍强制校验维护令牌', async (t) => {
  const dataDir = makeTempDir();
  const srv = await startServer({
    dataDir,
    env: { ADMIN_TOKEN: '', MAINTAIN_TOKEN: 'only-maintain-token' },
  });
  t.after(async () => {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  assert.equal((await fetch(`${srv.baseUrl}/api/models/catalog`)).status, 401);
  assert.equal((await fetch(`${srv.baseUrl}/api/models/catalog`, {
    headers: { Authorization: 'Bearer only-maintain-token' },
  })).status, 200);
});

test('端到端：model-catalog.json 损坏时拒绝 apply 覆盖', async (t) => {
  const dataDir = makeTempDir();
  fs.writeFileSync(path.join(dataDir, 'model-catalog.json'), '{not-valid-json');
  const srv = await startServer({
    dataDir,
    env: { ADMIN_TOKEN: 'adm', MAINTAIN_TOKEN: 'mnt' },
  });
  t.after(async () => {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const baseline = buildBaseline281();
  const res = await fetch(`${srv.baseUrl}/api/models/sync`, {
    method: 'POST',
    headers: { Authorization: 'Bearer mnt', 'Content-Type': 'application/json' },
    body: JSON.stringify({ source: 's', dryRun: false, models: baseline }),
  });
  assert.equal(res.status, 500);
  assert.equal((await res.json()).error.type, 'catalog_corrupted');
  assert.equal(fs.readFileSync(path.join(dataDir, 'model-catalog.json'), 'utf8'), '{not-valid-json');
});
