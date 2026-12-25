const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);

const VIEWS = {
  keys: {
    title: 'Key 管理',
    subtitle: '统一管理 Vercel AI Gateway Key 池、额度与负载均衡策略',
  },
  pkeys: {
    title: '代理 Key',
    subtitle: '管理客户端调用 /v1 与 /v2 代理端点所需的访问密钥及用量统计',
  },
  params: {
    title: '模型参数',
    subtitle: '配置搜索/抓取 API 默认设置、按模型注入请求体参数及启停开关',
  },
  catalog: {
    title: '模型目录',
    subtitle: '查看同步的模型全貌，按类型、支持状态与 Free Credit 筛选并一键启停',
  },
  images: {
    title: '图片生成',
    subtitle: '通过 Key 池调用上游文生图 / 参考图编辑接口，并持久化管理历史画廊',
  },
  embeddings: {
    title: '向量嵌入',
    subtitle: '调试 /v1/embeddings 向量生成与多文本余弦相似度对比',
  },
  rerank: {
    title: '文档重排',
    subtitle: '调试 Cohere v1 / v2 与 Vercel AI SDK 文档相关性重排接口',
  },
  transcription: {
    title: '语音转写',
    subtitle: '调试 Gemini Transcribe 1 等语音转文字模型（兼容 /v1/audio/transcriptions 与 /v4/ai/transcription-model）',
  },
  speech: {
    title: '语音合成',
    subtitle: '调试 Fish Audio / OpenAI / Inworld / ElevenLabs 等 TTS 模型（兼容 /v1/audio/speech 与 /v4/ai/speech-model）',
  },
  logs: {
    title: '运行日志',
    subtitle: '通过 SSE 实时监控代理 Key 调度、上游状态码、重试与 Debug 诊断信息',
  },
};

const THEMES = [
  { id: 'gateway', label: '暖陶浅色（默认）' },
  { id: 'gateway-dark', label: '炭灰深色' },
  { id: 'light', label: 'Light 经典浅色' },
  { id: 'dark', label: 'Dark 经典深色' },
  { id: 'silk', label: 'Silk 丝绸浅色' },
  { id: 'caramellatte', label: 'Caramel 焦糖拿铁' },
  { id: 'corporate', label: 'Corporate 商务简明' },
  { id: 'nord', label: 'Nord 北欧清冷' },
  { id: 'dim', label: 'Dim 柔和暗色' },
  { id: 'night', label: 'Night 深夜蓝' },
];

const PARAM_PRESETS = [
  { key: 'providerOptions', type: 'json', value: '{\n  "gateway": { "only": ["xai"] }\n}' },
  { key: 'temperature', type: 'number', value: '0.7' },
  { key: 'max_tokens', type: 'number', value: '1024' },
  { key: 'dimensions', type: 'number', value: '1024' },
  { key: 'encoding_format', type: 'string', value: 'float' },
  { key: 'top_n', type: 'number', value: '5' },
  { key: 'max_tokens_per_doc', type: 'number', value: '4096' },
  { key: 'mode', type: 'string', value: 'VERBATIM' },
  { key: 'diarization', type: 'boolean', value: 'true' },
];

const STATUS_META = {
  ok: { label: '正常', badge: 'badge-success', dot: 'status-success', rank: 1 },
  low: { label: '额度不足', badge: 'badge-warning', dot: 'status-warning', rank: 2 },
  invalid: { label: '失效', badge: 'badge-error', dot: 'status-error', rank: 3 },
  error: { label: '异常', badge: 'badge-error', dot: 'status-error', rank: 4 },
  unknown: { label: '未检查', badge: 'badge-ghost', dot: 'status-neutral', rank: 5 },
};

const state = {
  activeView: 'keys',
  token: localStorage.getItem('adminToken') || '',
  keys: [],
  pkeys: [],
  meta: {},
  settings: { strategy: 'round-robin', modelParams: {}, modelEnabled: {} },
  paramCards: [],
  paramsDirty: false,
  paramsSearch: '',
  // 表格筛选 / 排序 / 选择状态
  keysFilterStatus: 'all',
  keysSearch: '',
  keysSort: { key: null, dir: 'desc' },
  selectedKeys: new Set(),
  pkeysFilter: 'all',
  pkeysSearch: '',
  pkeysSort: { key: null, dir: 'desc' },
  selectedPkeys: new Set(),
  pkAddMode: 'generate',
  // 图片生成
  imageHistory: [],
  imageSearch: '',
  latestImage: null,
  previewImageItem: null,
  // 向量嵌入
  embeddingModelsLoaded: false,
  latestEmbedding: null,
  embedSimBaseIdx: 0,
  // 文档重排
  rerankModelsLoaded: false,
  latestRerank: null,
  // 语音转写
  transcriptionModelsLoaded: false,
  transcriptionFile: null,
  transcriptionAudioUrl: '',
  latestTranscription: null,
  // 模型目录
  catalogData: null,
  catalogFilterType: 'all',
  catalogFilterSupported: 'all',
  catalogFilterFree: 'all',
  catalogFilterEnabled: 'all',
  catalogSearch: '',
  // 语音合成
  speechModelsLoaded: false,
  speechAudioUrl: '',
};

// ================= 通用工具 =================
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

function fmtMoney(v) {
  return v === null || v === undefined ? '—' : '$' + Number(v).toFixed(4);
}

function fmtTokens(n) {
  n = Number(n) || 0;
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'k';
  return String(n);
}

function fmtTime(t) {
  if (!t) return '—';
  const d = new Date(t);
  return d.toLocaleString('zh-CN', {
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function parseKeysClient(text) {
  return String(text || '')
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

async function copyText(text, okMsg = '已复制到剪贴板') {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg, 'ok');
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (ok) {
        toast(okMsg, 'ok');
        return true;
      }
    } catch {}
    toast('当前浏览器环境不支持自动复制，请手动复制', 'warn');
    return false;
  }
}

function setBtnLoading(btn, loading, loadingText) {
  if (!btn) return;
  if (loading) {
    if (!btn.dataset.origHtml) btn.dataset.origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="loading loading-spinner loading-xs"></span><span>${escapeHtml(loadingText || '处理中…')}</span>`;
  } else {
    btn.disabled = false;
    if (btn.dataset.origHtml) {
      btn.innerHTML = btn.dataset.origHtml;
      delete btn.dataset.origHtml;
    }
  }
}

// ================= DaisyUI Toast 队列 =================
function toast(msg, type = 'info') {
  const stack = $('#toast-stack');
  if (!stack) return;
  const map = {
    ok: { cls: 'alert-success', icon: '<path d="M20 6 9 17l-5-5" />' },
    err: { cls: 'alert-error', icon: '<circle cx="12" cy="12" r="10" /><path d="m15 9-6 6M9 9l6 6" />' },
    warn: { cls: 'alert-warning', icon: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /><path d="M12 9v4M12 17h.01" />' },
    info: { cls: 'alert-info', icon: '<circle cx="12" cy="12" r="10" /><path d="M12 16v-4M12 8h.01" />' },
  };
  const cfg = map[type] || map.info;
  const item = document.createElement('div');
  item.className = `alert ${cfg.cls} shadow-md py-2.5 px-3.5 text-xs font-medium pointer-events-auto cursor-pointer max-w-sm`;
  item.innerHTML = `<svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${cfg.icon}</svg><span>${escapeHtml(msg)}</span>`;
  const dismiss = () => {
    item.style.opacity = '0';
    item.style.transition = 'opacity .18s ease';
    setTimeout(() => item.remove(), 190);
  };
  item.addEventListener('click', dismiss);
  stack.appendChild(item);
  while (stack.childElementCount > 4) stack.firstElementChild.remove();
  setTimeout(dismiss, 3400);
}

// ================= 原生 <dialog> 弹窗与确认框 =================
function openModal(id) {
  const dlg = $('#' + id);
  if (dlg && typeof dlg.showModal === 'function' && !dlg.open) {
    dlg.showModal();
  }
}

function closeModal(id) {
  const dlg = $('#' + id);
  if (dlg && typeof dlg.close === 'function' && dlg.open) {
    dlg.close();
  }
}

$$('[data-close]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const dlg = btn.closest('dialog');
    if (dlg && dlg.open) dlg.close();
  });
});

let confirmResolve = null;
function confirmDialog({ title = '确认操作', message = '', confirmText = '确认', variant = 'primary' } = {}) {
  return new Promise((resolve) => {
    if (confirmResolve) {
      confirmResolve(false);
      confirmResolve = null;
    }
    confirmResolve = resolve;
    $('#confirm-title').textContent = title;
    $('#confirm-message').textContent = message;
    const okBtn = $('#confirm-ok');
    okBtn.textContent = confirmText;
    const variantMap = {
      error: 'btn-error',
      warning: 'btn-warning',
      primary: 'btn-primary',
      info: 'btn-info',
    };
    okBtn.className = `btn btn-sm ${variantMap[variant] || 'btn-primary'}`;

    const iconWrap = $('#confirm-icon-wrap');
    if (variant === 'error') {
      iconWrap.className = 'w-9 h-9 rounded-xl grid place-items-center shrink-0 bg-error/15 text-error';
    } else if (variant === 'warning') {
      iconWrap.className = 'w-9 h-9 rounded-xl grid place-items-center shrink-0 bg-warning/15 text-warning';
    } else {
      iconWrap.className = 'w-9 h-9 rounded-xl grid place-items-center shrink-0 bg-primary/15 text-primary';
    }
    openModal('modal-confirm');
    okBtn.focus();
  });
}

function finishConfirm(val) {
  const fn = confirmResolve;
  confirmResolve = null;
  closeModal('modal-confirm');
  if (fn) fn(val);
}

$('#confirm-ok').addEventListener('click', () => finishConfirm(true));
$('#confirm-cancel').addEventListener('click', () => finishConfirm(false));
$('#modal-confirm').addEventListener('close', () => {
  if (confirmResolve) {
    const fn = confirmResolve;
    confirmResolve = null;
    fn(false);
  }
});

// ================= 主题切换 =================
function initThemeSwitcher() {
  const list = $('#theme-list');
  const current = document.documentElement.getAttribute('data-theme') || 'gateway';

  function renderList(activeId) {
    const found = THEMES.find((t) => t.id === activeId);
    const lbl = $('#theme-current-label');
    if (lbl && found) lbl.textContent = found.label.split('（')[0].split(' ')[0];

    list.innerHTML = THEMES.map((t) => `
      <li>
        <button type="button" class="flex items-center justify-between w-full ${t.id === activeId ? 'menu-active font-medium' : ''}" data-set-theme="${t.id}">
          <span class="truncate text-xs">${escapeHtml(t.label)}</span>
          <span data-theme="${t.id}" class="inline-flex items-center gap-0.5 bg-base-100 border border-base-300 rounded px-1 py-0.5 shrink-0">
            <span class="w-2 h-2 rounded-full bg-primary"></span>
            <span class="w-2 h-2 rounded-full bg-secondary"></span>
            <span class="w-2 h-2 rounded-full bg-accent"></span>
          </span>
        </button>
      </li>`).join('');

    list.querySelectorAll('[data-set-theme]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.setTheme;
        document.documentElement.setAttribute('data-theme', next);
        try { localStorage.setItem('vgTheme', next); } catch {}
        renderList(next);
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      });
    });
  }

  renderList(current);
}

// ================= HTTP =================
async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (state.token) headers['x-admin-token'] = state.token;
  const res = await fetch(path, { ...opts, headers });
  if (res.status === 401) {
    toast('管理令牌无效或缺失，请点击右上角设置', 'err');
    openModal('modal-token');
    throw new Error('unauthorized');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message || `HTTP ${res.status}`);
  return data;
}

// ================= 接入端点快捷复制 =================
function updateEndpointsUI() {
  const origin = location.origin;
  const map = {
    '#proxy-url': origin + '/v1',
    '#anthropic-url': origin,
    '#rerank-url': origin + '/v2/rerank',
    '#transcribe-url': origin + '/v1/audio/transcriptions',
    '#speech-url': origin + '/v1/audio/speech',
    '#aisdk-url': origin + '/v4/ai',
    '#sidebar-proxy-url': origin + '/v1',
  };
  for (const [sel, val] of Object.entries(map)) {
    const el = $(sel);
    if (el) el.textContent = val;
  }
  $$('[data-ep-display]').forEach((el) => {
    el.textContent = origin + el.dataset.epDisplay;
  });
  const snippet = $('#endpoint-snippet');
  if (snippet) {
    snippet.textContent = [
      'from openai import OpenAI',
      '',
      'client = OpenAI(',
      `    base_url="${origin}/v1",`,
      '    api_key="sk-your-proxy-key",',
      ')',
      'resp = client.chat.completions.create(',
      '    model="openai/gpt-4o-mini",',
      '    messages=[{"role": "user", "content": "你好"}],',
      ')',
      'print(resp.choices[0].message.content)',
    ].join('\n');
  }
}

$$('.copy-endpoint').forEach((btn) => {
  btn.addEventListener('click', () => {
    const url = location.origin + (btn.dataset.endpointPath || '');
    copyText(url, `已复制接入地址：${url}`);
  });
});

$('#btn-endpoints').addEventListener('click', () => {
  updateEndpointsUI();
  openModal('modal-endpoints');
});

$('#btn-copy-snippet').addEventListener('click', () => {
  const text = $('#endpoint-snippet')?.textContent || '';
  if (text) copyText(text, '已复制 Python 示例代码');
});

$('#proxy-hint').addEventListener('click', () => switchView('pkeys'));

// ================= 导航与视图切换 =================
function switchView(view, updateHash = true) {
  if (!VIEWS[view]) view = 'keys';
  state.activeView = view;

  $$('.nav-item').forEach((btn) => {
    btn.classList.toggle('menu-active', btn.dataset.view === view);
  });

  for (const v of Object.keys(VIEWS)) {
    const el = $('#view-' + v);
    if (el) el.hidden = v !== view;
  }

  const info = VIEWS[view];
  $('#page-title').textContent = info.title;
  $('#page-subtitle').textContent = info.subtitle;

  const drawer = $('#app-drawer');
  if (drawer) drawer.checked = false;

  if (updateHash && location.hash !== '#' + view) {
    history.replaceState(null, '', '#' + view);
  }

  if (view === 'logs') startLogStream();
  if (view === 'params') renderParamCards();
  if (view === 'catalog') loadCatalog();
  if (view === 'images') loadImageHistory();
  if (view === 'embeddings') loadEmbeddingModels();
  if (view === 'rerank') loadRerankModels();
  if (view === 'transcription') loadTranscriptionModels();
  if (view === 'speech') loadSpeechModels();
  if (view === 'pkeys') loadProxyKeys();
}

$$('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => switchView(btn.dataset.view));
});

// ================= Meta 与令牌状态 =================
function syncTokenIndicator() {
  const dot = $('#token-status-dot');
  if (!dot) return;
  if (!state.meta.requiresAdminToken) {
    dot.className = 'status status-neutral';
    $('#btn-token').title = '服务端未设置 ADMIN_TOKEN（当前免鉴权）';
  } else if (state.token) {
    dot.className = 'status status-success';
    $('#btn-token').title = '已配置本地管理令牌';
  } else {
    dot.className = 'status status-warning';
    $('#btn-token').title = '服务端已开启鉴权，请点击填写管理令牌';
  }
}

function updateProxyAuthHint(enabled) {
  const dot = $('#proxy-hint-dot');
  const txt = $('#proxy-hint-text');
  if (!dot || !txt) return;
  if (enabled) {
    dot.className = 'status status-success';
    txt.textContent = '代理已启用鉴权';
  } else {
    dot.className = 'status status-warning';
    txt.textContent = '代理无鉴权';
  }
}

async function loadMeta() {
  state.meta = await fetch('/api/meta').then((r) => r.json());
  updateProxyAuthHint(state.meta.proxyAuthEnabled);
  syncTokenIndicator();
  updateEndpointsUI();
}

// 令牌弹窗
$('#btn-token').addEventListener('click', () => {
  const input = $('#token-input');
  input.value = state.token;
  input.type = 'password';
  $('#btn-token-eye').textContent = '显示';
  openModal('modal-token');
  input.focus();
});

$('#btn-token-eye').addEventListener('click', () => {
  const input = $('#token-input');
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  $('#btn-token-eye').textContent = show ? '隐藏' : '显示';
});

function submitAdminToken() {
  state.token = $('#token-input').value.trim();
  localStorage.setItem('adminToken', state.token);
  syncTokenIndicator();
  closeModal('modal-token');
  toast('管理令牌已保存', 'ok');
  loadAll();
  loadDebugState();
  stopLogStream();
  if (state.activeView === 'logs') startLogStream();
  if (state.activeView === 'images') loadImageHistory();
  if (state.activeView === 'pkeys') loadProxyKeys();
}

$('#token-submit').addEventListener('click', submitAdminToken);
$('#token-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitAdminToken(); });

// ================= 1. Key 管理 =================
function renderStats(s) {
  const issueCount = (s.low || 0) + (s.invalid || 0);
  const cards = [
    {
      label: 'Key 总数',
      value: s.total,
      desc: `已启用 ${s.enabled ?? 0} 个`,
      accent: 'text-base-content',
    },
    {
      label: '当前可用',
      value: s.usable,
      desc: s.total > 0 ? `可用率 ${Math.round((s.usable / s.total) * 100)}%` : '暂无 Key',
      accent: 'text-success',
    },
    {
      label: '池总余额',
      value: `<span class="text-base font-normal opacity-60 mr-0.5">$</span>${Number(s.totalBalance || 0).toFixed(2)}`,
      desc: '有效可用额度汇总',
      accent: 'text-primary',
    },
    {
      label: '累计花费',
      value: `<span class="text-base font-normal opacity-60 mr-0.5">$</span>${Number(s.totalUsed || 0).toFixed(2)}`,
      desc: '上游已消耗总额',
      accent: 'text-base-content',
    },
    {
      label: '累计请求',
      value: fmtTokens(s.totalRequests || 0),
      desc: `共 ${(s.totalRequests || 0).toLocaleString()} 次转发`,
      accent: 'text-base-content',
    },
    {
      label: '不足 / 失效',
      value: issueCount,
      desc: `不足 ${s.low || 0} · 失效 ${s.invalid || 0}`,
      accent: issueCount > 0 ? 'text-warning' : 'text-base-content/60',
    },
  ];

  $('#stats').innerHTML = cards.map((c) => `
    <div class="card card-border bg-base-100 shadow-xs">
      <div class="stat px-4 py-3.5">
        <div class="stat-title text-xs">${c.label}</div>
        <div class="stat-value font-display text-2xl font-semibold tabular-nums mt-0.5 ${c.accent}">${c.value}</div>
        <div class="stat-desc text-[11px] mt-1">${c.desc}</div>
      </div>
    </div>`).join('');

  $('#nav-badge-keys').textContent = String(s.total ?? 0);
}

function getFilteredSortedKeys() {
  const q = state.keysSearch.trim().toLowerCase();
  const status = state.keysFilterStatus;
  let items = state.keys.filter((k) => {
    if (status === 'invalid') {
      if (k.status !== 'invalid' && k.status !== 'error') return false;
    } else if (status !== 'all' && k.status !== status) {
      return false;
    }
    if (q) {
      const hay = `${k.name || ''} ${k.keyMasked || ''} ${k.lastError || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const { key, dir } = state.keysSort;
  if (key) {
    const mul = dir === 'asc' ? 1 : -1;
    items = [...items].sort((a, b) => {
      let va, vb;
      if (key === 'name') {
        va = (a.name || a.keyMasked || '').toLowerCase();
        vb = (b.name || b.keyMasked || '').toLowerCase();
        return va.localeCompare(vb) * mul;
      }
      if (key === 'status') {
        va = STATUS_META[a.status]?.rank ?? 99;
        vb = STATUS_META[b.status]?.rank ?? 99;
        return (va - vb) * mul;
      }
      va = Number(a[key] ?? -1);
      vb = Number(b[key] ?? -1);
      return (va - vb) * mul;
    });
  }
  return items;
}

function updateKeyFilterCounts() {
  const counts = { all: state.keys.length, ok: 0, low: 0, invalid: 0, unknown: 0 };
  for (const k of state.keys) {
    if (k.status === 'ok') counts.ok++;
    else if (k.status === 'low') counts.low++;
    else if (k.status === 'invalid' || k.status === 'error') counts.invalid++;
    else counts.unknown++;
  }
  for (const [k, v] of Object.entries(counts)) {
    const el = document.querySelector(`[data-count="${k}"]`);
    if (el) el.textContent = String(v);
  }
  const rechargeBadge = $('#recharge-count-badge');
  if (rechargeBadge) {
    rechargeBadge.textContent = String(counts.low);
    rechargeBadge.classList.toggle('hidden', counts.low === 0);
  }
  $$('#keys-status-filters [data-status]').forEach((btn) => {
    const active = btn.dataset.status === state.keysFilterStatus;
    btn.classList.toggle('btn-neutral', active);
    btn.classList.toggle('btn-ghost', !active);
  });
}

function syncKeySelectionUI() {
  const validIds = new Set(state.keys.map((k) => k.id));
  for (const id of [...state.selectedKeys]) {
    if (!validIds.has(id)) state.selectedKeys.delete(id);
  }

  const visibleIds = [...$$('.row-check')].map((c) => c.value);
  const checkedVisible = visibleIds.filter((id) => state.selectedKeys.has(id)).length;
  const checkAll = $('#check-all');
  if (checkAll) {
    checkAll.checked = visibleIds.length > 0 && checkedVisible === visibleIds.length;
    checkAll.indeterminate = checkedVisible > 0 && checkedVisible < visibleIds.length;
  }

  const totalSel = state.selectedKeys.size;
  $('#keys-selected-count').textContent = String(totalSel);
  $('#keys-bulk-bar').hidden = totalSel === 0;
}

function updateSortIndicators(tableName, sortObj) {
  $$(`[data-sort-table="${tableName}"]`).forEach((th) => {
    const ind = th.querySelector('.sort-ind');
    if (!ind) return;
    if (th.dataset.sortKey === sortObj.key) {
      ind.textContent = sortObj.dir === 'asc' ? ' ↑' : ' ↓';
      ind.classList.remove('opacity-45');
      ind.classList.add('text-primary');
    } else {
      ind.textContent = '';
      ind.classList.add('opacity-45');
      ind.classList.remove('text-primary');
    }
  });
}

function renderKeys() {
  updateKeyFilterCounts();
  updateSortIndicators('keys', state.keysSort);

  const body = $('#keys-body');
  const allCount = state.keys.length;
  const rows = getFilteredSortedKeys();

  $('#empty').hidden = allCount > 0;
  $('#keys-no-match').hidden = allCount === 0 || rows.length > 0;

  const now = Date.now();
  body.innerHTML = rows.map((k) => {
    const meta = STATUS_META[k.status] || { label: k.status, badge: 'badge-ghost', dot: 'status-neutral' };
    const inCooldown = k.cooldownUntil && k.cooldownUntil > now;
    const cooldownSec = inCooldown ? Math.ceil((k.cooldownUntil - now) / 1000) : 0;
    const checked = state.selectedKeys.has(k.id);
    return `
      <tr data-id="${k.id}" class="hover:bg-base-200/55 transition-colors ${checked ? 'bg-primary/6' : ''}">
        <td class="text-center">
          <input type="checkbox" class="checkbox checkbox-xs checkbox-primary row-check" value="${k.id}" ${checked ? 'checked' : ''} aria-label="选择 Key" />
        </td>
        <td>
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="font-medium text-sm leading-snug">${k.name ? escapeHtml(k.name) : '<span class="text-base-content/40 font-normal">（未命名）</span>'}</span>
            ${inCooldown ? `<span class="badge badge-xs badge-soft badge-warning" title="故障冷却中">冷却 ${cooldownSec}s</span>` : ''}
          </div>
          <div class="font-mono text-xs text-base-content/55 mt-0.5">${escapeHtml(k.keyMasked)}</div>
          ${k.lastError ? `<div class="text-[11px] text-error mt-0.5 max-w-xs truncate" title="${escapeHtml(k.lastError)}">${escapeHtml(k.lastError)}</div>` : ''}
        </td>
        <td>
          <span class="badge badge-sm badge-soft ${meta.badge} gap-1.5 whitespace-nowrap">
            <span class="status status-xs ${meta.dot}"></span>
            ${meta.label}
          </span>
        </td>
        <td class="text-right font-mono text-xs tabular-nums ${k.status === 'low' ? 'text-warning font-semibold' : ''}">${fmtMoney(k.balance)}</td>
        <td class="text-right font-mono text-xs tabular-nums text-base-content/75">${fmtMoney(k.totalUsed)}</td>
        <td class="text-right font-mono text-xs tabular-nums">
          <span>${k.requests}</span>
          <span class="opacity-35 mx-0.5">/</span>
          <span class="${k.failures > 0 ? 'text-error font-medium' : 'text-base-content/45'}">${k.failures}</span>
        </td>
        <td class="text-xs text-base-content/65 whitespace-nowrap tabular-nums">${fmtTime(k.lastChecked)}</td>
        <td class="text-center">
          <input type="checkbox" class="toggle toggle-success toggle-sm row-enable" ${k.enabled ? 'checked' : ''} aria-label="启用或停用" />
        </td>
        <td class="text-right whitespace-nowrap">
          <div class="inline-flex items-center gap-0.5">
            <button type="button" class="btn btn-xs btn-ghost row-refresh" title="刷新此 Key 额度">刷新</button>
            <button type="button" class="btn btn-xs btn-ghost row-rename" title="重命名">改名</button>
            <button type="button" class="btn btn-xs btn-ghost text-error row-del" title="删除">删除</button>
          </div>
        </td>
      </tr>`;
  }).join('');

  body.querySelectorAll('.row-check').forEach((chk) => {
    chk.addEventListener('change', () => {
      if (chk.checked) state.selectedKeys.add(chk.value);
      else state.selectedKeys.delete(chk.value);
      chk.closest('tr')?.classList.toggle('bg-primary/6', chk.checked);
      syncKeySelectionUI();
    });
  });
  body.querySelectorAll('.row-refresh').forEach((b) => b.addEventListener('click', onRefreshSingleRow));
  body.querySelectorAll('.row-rename').forEach((b) => b.addEventListener('click', onRenameKeyRow));
  body.querySelectorAll('.row-del').forEach((b) => b.addEventListener('click', onDeleteRow));
  body.querySelectorAll('.row-enable').forEach((b) => b.addEventListener('change', onToggleEnable));

  syncKeySelectionUI();
}

// Key 表头排序
$$('[data-sort-table="keys"]').forEach((th) => {
  th.addEventListener('click', () => {
    const key = th.dataset.sortKey;
    if (state.keysSort.key === key) {
      state.keysSort.dir = state.keysSort.dir === 'desc' ? 'asc' : 'desc';
    } else {
      state.keysSort = { key, dir: key === 'name' || key === 'status' ? 'asc' : 'desc' };
    }
    renderKeys();
  });
});

// Key 状态筛选与搜索
$$('#keys-status-filters [data-status]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.keysFilterStatus = btn.dataset.status;
    renderKeys();
  });
});

$('#keys-search').addEventListener('input', (e) => {
  state.keysSearch = e.target.value;
  $('#keys-search-clear').classList.toggle('hidden', !state.keysSearch);
  renderKeys();
});

$('#keys-search-clear').addEventListener('click', () => {
  state.keysSearch = '';
  $('#keys-search').value = '';
  $('#keys-search-clear').classList.add('hidden');
  renderKeys();
});

$('#btn-keys-reset-filter').addEventListener('click', () => {
  state.keysFilterStatus = 'all';
  state.keysSearch = '';
  $('#keys-search').value = '';
  $('#keys-search-clear').classList.add('hidden');
  renderKeys();
});

$('#check-all').addEventListener('change', (e) => {
  $$('.row-check').forEach((c) => {
    c.checked = e.target.checked;
    if (e.target.checked) state.selectedKeys.add(c.value);
    else state.selectedKeys.delete(c.value);
    c.closest('tr')?.classList.toggle('bg-primary/6', c.checked);
  });
  syncKeySelectionUI();
});

$('#btn-keys-clear-sel').addEventListener('click', () => {
  state.selectedKeys.clear();
  renderKeys();
});

function selectedIds() {
  return [...state.selectedKeys];
}

async function onRefreshSingleRow(e) {
  const btn = e.currentTarget;
  const id = btn.closest('tr').dataset.id;
  setBtnLoading(btn, true, '…');
  try {
    await api('/api/keys/refresh', { method: 'POST', body: JSON.stringify({ concurrency: 1, ids: [id] }) });
    toast('额度已刷新', 'ok');
    loadAll();
  } catch (err) {
    if (err.message !== 'unauthorized') toast(err.message, 'err');
  } finally {
    setBtnLoading(btn, false);
  }
}

let keyRenameTarget = null;
function onRenameKeyRow(e) {
  const id = e.currentTarget.closest('tr').dataset.id;
  const k = state.keys.find((x) => x.id === id);
  if (!k) return;
  keyRenameTarget = k;
  $('#key-rename-masked').textContent = k.keyMasked;
  const input = $('#key-rename-input');
  input.value = k.name || '';
  openModal('modal-key-rename');
  input.focus();
  input.select();
}

async function submitKeyRename() {
  if (!keyRenameTarget) return;
  try {
    await api('/api/keys/' + keyRenameTarget.id, {
      method: 'PATCH',
      body: JSON.stringify({ name: $('#key-rename-input').value.trim() }),
    });
    keyRenameTarget = null;
    closeModal('modal-key-rename');
    toast('已保存 Key 名称', 'ok');
    loadAll();
  } catch (err) {
    if (err.message !== 'unauthorized') toast(err.message, 'err');
  }
}
$('#key-rename-submit').addEventListener('click', submitKeyRename);
$('#key-rename-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitKeyRename(); });

async function onDeleteRow(e) {
  const id = e.currentTarget.closest('tr').dataset.id;
  const k = state.keys.find((x) => x.id === id);
  const ok = await confirmDialog({
    title: '删除 Key',
    message: `确定永久删除「${k?.name || k?.keyMasked || id}」？`,
    confirmText: '确认删除',
    variant: 'error',
  });
  if (!ok) return;
  try {
    await api('/api/keys/' + id, { method: 'DELETE' });
    state.selectedKeys.delete(id);
    toast('已删除 Key', 'ok');
    loadAll();
  } catch (err) {
    if (err.message !== 'unauthorized') toast(err.message, 'err');
  }
}

async function onToggleEnable(e) {
  const id = e.target.closest('tr').dataset.id;
  try {
    await api('/api/keys/' + id, { method: 'PATCH', body: JSON.stringify({ enabled: e.target.checked }) });
    const target = state.keys.find((k) => k.id === id);
    if (target) target.enabled = e.target.checked;
    const stats = await api('/api/stats');
    renderStats(stats);
  } catch (err) {
    toast(err.message, 'err');
    e.target.checked = !e.target.checked;
  }
}

async function batchSetKeyEnabled(enabled) {
  const ids = selectedIds();
  if (!ids.length) return;
  try {
    await Promise.all(ids.map((id) => api('/api/keys/' + id, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    })));
    toast(`已${enabled ? '启用' : '停用'} ${ids.length} 个 Key`, 'ok');
    loadAll();
  } catch (err) {
    if (err.message !== 'unauthorized') toast(err.message, 'err');
  }
}

$('#btn-enable-selected').addEventListener('click', () => batchSetKeyEnabled(true));
$('#btn-disable-selected').addEventListener('click', () => batchSetKeyEnabled(false));

$('#btn-del-selected').addEventListener('click', async () => {
  const ids = selectedIds();
  if (!ids.length) return toast('未选中任何 Key', 'warn');
  const ok = await confirmDialog({
    title: '批量删除 Key',
    message: `确定永久删除选中的 ${ids.length} 个上游 Key？此操作不可恢复。`,
    confirmText: `删除 ${ids.length} 个`,
    variant: 'error',
  });
  if (!ok) return;
  try {
    const r = await api('/api/keys/delete', { method: 'POST', body: JSON.stringify({ ids }) });
    state.selectedKeys.clear();
    toast(`已删除 ${r.removed} 个 Key`, 'ok');
    loadAll();
  } catch (err) {
    if (err.message !== 'unauthorized') toast(err.message, 'err');
  }
});

$('#btn-refresh').addEventListener('click', async () => {
  const concurrency = Number($('#concurrency').value) || 5;
  const btn = $('#btn-refresh');
  setBtnLoading(btn, true, '刷新中…');
  try {
    const r = await api('/api/keys/refresh', { method: 'POST', body: JSON.stringify({ concurrency }) });
    toast(`已刷新 ${r.checked} 个 Key 的额度`, 'ok');
    loadAll();
  } catch (e) {
    if (e.message !== 'unauthorized') toast(e.message, 'err');
  } finally {
    setBtnLoading(btn, false);
  }
});

$('#btn-refresh-selected').addEventListener('click', async () => {
  const ids = selectedIds();
  if (!ids.length) return toast('未选中任何 Key', 'warn');
  const concurrency = Number($('#concurrency').value) || 5;
  const btn = $('#btn-refresh-selected');
  setBtnLoading(btn, true, '刷新中…');
  try {
    const r = await api('/api/keys/refresh', { method: 'POST', body: JSON.stringify({ concurrency, ids }) });
    toast(`已刷新选中的 ${r.checked} 个 Key`, 'ok');
    loadAll();
  } catch (e) {
    if (e.message !== 'unauthorized') toast(e.message, 'err');
  } finally {
    setBtnLoading(btn, false);
  }
});

$('#btn-activate-selected').addEventListener('click', async () => {
  const ids = selectedIds();
  if (!ids.length) return toast('未选中任何 Key', 'warn');
  const ok = await confirmDialog({
    title: '激活选中 Key',
    message: `将对选中的 ${ids.length} 个 Key 调用 zai/glm-5.2 发送极短测试消息以触发上游激活，是否继续？`,
    confirmText: '开始激活',
    variant: 'primary',
  });
  if (!ok) return;
  const concurrency = Math.min(Number($('#concurrency').value) || 3, 8);
  const btn = $('#btn-activate-selected');
  setBtnLoading(btn, true, '激活中…');
  try {
    const r = await api('/api/keys/activate', { method: 'POST', body: JSON.stringify({ ids, concurrency }) });
    const model = r.model || 'zai/glm-5.2';
    if (r.failed === 0) {
      toast(`激活成功 ${r.succeeded} 个（${model}）`, 'ok');
    } else {
      toast(`激活完成：成功 ${r.succeeded}，失败 ${r.failed}（${model}）`, r.succeeded ? 'ok' : 'err');
    }
    loadAll();
  } catch (e) {
    if (e.message !== 'unauthorized') toast(e.message, 'err');
  } finally {
    setBtnLoading(btn, false);
  }
});

$('#btn-recharge').addEventListener('click', async () => {
  const low = state.keys.filter((k) => k.status === 'low').length;
  if (low === 0) return toast('当前没有状态为「额度不足」的 Key', 'info');
  const ok = await confirmDialog({
    title: '批量充值额度',
    message: `将对 ${low} 个额度不足的 Key 调用 zai/glm-5.2 测活：返回 403/200 自动刷新最新额度，402 则保持不变。是否继续？`,
    confirmText: '开始测活',
    variant: 'info',
  });
  if (!ok) return;
  const concurrency = Number($('#concurrency').value) || 5;
  const btn = $('#btn-recharge');
  setBtnLoading(btn, true, '充值中…');
  try {
    const r = await api('/api/keys/recharge', { method: 'POST', body: JSON.stringify({ concurrency }) });
    toast(`刷新 ${r.refreshed} · 未刷新(402) ${r.pending} · 失败 ${r.failed}`, r.failed && !r.refreshed ? 'err' : 'ok');
    loadAll();
  } catch (e) {
    if (e.message !== 'unauthorized') toast(e.message, 'err');
  } finally {
    setBtnLoading(btn, false);
  }
});

$('#strategy').addEventListener('change', async (e) => {
  try {
    await api('/api/settings', { method: 'PUT', body: JSON.stringify({ strategy: e.target.value }) });
    toast('负载策略已更新', 'ok');
  } catch (err) {
    if (err.message !== 'unauthorized') toast(err.message, 'err');
  }
});

function openAddKeyModal() {
  $('#add-text').value = '';
  $('#add-prefix').value = '';
  $('#add-parsed-badge').textContent = '已识别 0 个';
  openModal('modal-add');
  $('#add-text').focus();
}
$('#btn-add').addEventListener('click', openAddKeyModal);
$('#btn-empty-add').addEventListener('click', openAddKeyModal);

$('#add-text').addEventListener('input', (e) => {
  const count = parseKeysClient(e.target.value).length;
  $('#add-parsed-badge').textContent = `已识别 ${count} 个`;
});

$('#add-submit').addEventListener('click', async () => {
  const text = $('#add-text').value;
  if (!text.trim()) return toast('请输入至少一个 Key', 'warn');
  const btn = $('#add-submit');
  setBtnLoading(btn, true, '添加中…');
  try {
    const r = await api('/api/keys', {
      method: 'POST',
      body: JSON.stringify({ text, namePrefix: $('#add-prefix').value.trim() }),
    });
    closeModal('modal-add');
    toast(`新增 ${r.added} 个，跳过 ${r.skipped} 个重复`, 'ok');
    loadAll();
  } catch (e) {
    if (e.message !== 'unauthorized') toast(e.message, 'err');
  } finally {
    setBtnLoading(btn, false);
  }
});

// ================= 2. 代理 Key =================
function hitRateCell(rate) {
  if (rate === null || rate === undefined) {
    return '<span class="text-xs text-base-content/40">—</span>';
  }
  const pct = Math.min(100, rate * 100);
  const color = pct >= 50 ? 'progress-success' : pct >= 20 ? 'progress-primary' : 'progress-warning';
  return `
    <div class="inline-flex items-center gap-2">
      <progress class="progress ${color} w-16 h-1.5" value="${pct.toFixed(1)}" max="100"></progress>
      <span class="font-mono text-xs tabular-nums text-base-content/75">${pct.toFixed(1)}%</span>
    </div>`;
}

function renderPkeyStats(items) {
  const t = items.reduce((acc, k) => {
    acc.enabled += k.enabled ? 1 : 0;
    acc.requests += k.requests || 0;
    acc.promptTokens += k.promptTokens || 0;
    acc.completionTokens += k.completionTokens || 0;
    acc.cachedTokens += k.cachedTokens || 0;
    acc.cost += k.cost || 0;
    return acc;
  }, { enabled: 0, requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 });

  const rate = t.promptTokens > 0 ? t.cachedTokens / t.promptTokens : null;

  const cards = [
    {
      label: '代理 Key 总数',
      value: items.length,
      desc: `已启用 ${t.enabled} · 已停用 ${items.length - t.enabled}`,
      accent: 'text-base-content',
    },
    {
      label: '累计请求',
      value: fmtTokens(t.requests),
      desc: `共 ${t.requests.toLocaleString()} 次调用`,
      accent: 'text-base-content',
    },
    {
      label: 'Tokens（入 / 出）',
      value: `${fmtTokens(t.promptTokens)} <span class="text-sm font-normal opacity-40">/</span> ${fmtTokens(t.completionTokens)}`,
      desc: `缓存命中 ${fmtTokens(t.cachedTokens)}`,
      accent: 'text-base-content',
    },
    {
      label: '累计消耗',
      value: `<span class="text-base font-normal opacity-60 mr-0.5">$</span>${t.cost.toFixed(4)}`,
      desc: '上游返回费用累计',
      accent: 'text-primary',
    },
    {
      label: '总体缓存命中率',
      value: rate === null ? '—' : `${(rate * 100).toFixed(1)}%`,
      desc: 'cached / prompt tokens',
      accent: rate !== null && rate >= 0.4 ? 'text-success' : 'text-base-content',
    },
  ];

  $('#pkey-stats').innerHTML = cards.map((c) => `
    <div class="card card-border bg-base-100 shadow-xs">
      <div class="stat px-4 py-3.5">
        <div class="stat-title text-xs">${c.label}</div>
        <div class="stat-value font-display text-2xl font-semibold tabular-nums mt-0.5 ${c.accent}">${c.value}</div>
        <div class="stat-desc text-[11px] mt-1">${c.desc}</div>
      </div>
    </div>`).join('');

  $('#nav-badge-pkeys').textContent = String(items.length);
  updateProxyAuthHint(items.length > 0);

  const hint = $('#pk-auth-hint');
  if (items.length === 0) {
    hint.className = 'badge badge-sm badge-soft badge-error gap-1.5';
    hint.innerHTML = '<span class="status status-xs status-error"></span>/v1 无鉴权（尚未配置代理 Key）';
  } else if (t.enabled > 0) {
    hint.className = 'badge badge-sm badge-soft badge-success gap-1.5';
    hint.innerHTML = '<span class="status status-xs status-success"></span>鉴权已启用';
  } else {
    hint.className = 'badge badge-sm badge-soft badge-error gap-1.5';
    hint.innerHTML = '<span class="status status-xs status-error"></span>全部已停用，客户端调用将返回 401';
  }
}

function getFilteredSortedPkeys() {
  const q = state.pkeysSearch.trim().toLowerCase();
  let items = state.pkeys.filter((k) => {
    if (state.pkeysFilter === 'enabled' && !k.enabled) return false;
    if (state.pkeysFilter === 'disabled' && k.enabled) return false;
    if (q) {
      const hay = `${k.name || ''} ${k.keyMasked || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const { key, dir } = state.pkeysSort;
  if (key) {
    const mul = dir === 'asc' ? 1 : -1;
    items = [...items].sort((a, b) => {
      if (key === 'name') {
        return (a.name || a.keyMasked || '').localeCompare(b.name || b.keyMasked || '') * mul;
      }
      if (key === 'tokens') {
        return ((a.promptTokens + a.completionTokens) - (b.promptTokens + b.completionTokens)) * mul;
      }
      return (Number(a[key] ?? -1) - Number(b[key] ?? -1)) * mul;
    });
  }
  return items;
}

function syncPkeyFilterAndSelectionUI() {
  const enabledCount = state.pkeys.filter((k) => k.enabled).length;
  const counts = { all: state.pkeys.length, enabled: enabledCount, disabled: state.pkeys.length - enabledCount };
  for (const [k, v] of Object.entries(counts)) {
    const el = document.querySelector(`[data-pk-count="${k}"]`);
    if (el) el.textContent = String(v);
  }
  $$('#pkeys-status-filters [data-pk-filter]').forEach((btn) => {
    const active = btn.dataset.pkFilter === state.pkeysFilter;
    btn.classList.toggle('btn-neutral', active);
    btn.classList.toggle('btn-ghost', !active);
  });

  const validIds = new Set(state.pkeys.map((k) => k.id));
  for (const id of [...state.selectedPkeys]) {
    if (!validIds.has(id)) state.selectedPkeys.delete(id);
  }

  const visibleIds = [...$$('.pk-check')].map((c) => c.value);
  const checkedVisible = visibleIds.filter((id) => state.selectedPkeys.has(id)).length;
  const checkAll = $('#pk-check-all');
  if (checkAll) {
    checkAll.checked = visibleIds.length > 0 && checkedVisible === visibleIds.length;
    checkAll.indeterminate = checkedVisible > 0 && checkedVisible < visibleIds.length;
  }

  const totalSel = state.selectedPkeys.size;
  $('#pkeys-selected-count').textContent = String(totalSel);
  $('#pkeys-bulk-bar').hidden = totalSel === 0;
}

function renderProxyKeys() {
  updateSortIndicators('pkeys', state.pkeysSort);
  const body = $('#pkeys-body');
  const allCount = state.pkeys.length;
  const rows = getFilteredSortedPkeys();

  $('#pkeys-empty').hidden = allCount > 0;
  $('#pkeys-no-match').hidden = allCount === 0 || rows.length > 0;

  body.innerHTML = rows.map((k) => {
    const checked = state.selectedPkeys.has(k.id);
    return `
      <tr data-id="${k.id}" class="hover:bg-base-200/55 transition-colors ${checked ? 'bg-primary/6' : ''}">
        <td class="text-center">
          <input type="checkbox" class="checkbox checkbox-xs checkbox-primary pk-check" value="${k.id}" ${checked ? 'checked' : ''} aria-label="选择代理 Key" />
        </td>
        <td>
          <div class="font-medium text-sm leading-snug">${k.name ? escapeHtml(k.name) : '<span class="text-base-content/40 font-normal">（未命名）</span>'}</div>
          <div class="font-mono text-xs text-base-content/55 mt-0.5">${escapeHtml(k.keyMasked)}</div>
        </td>
        <td class="text-right font-mono text-xs tabular-nums">
          <span>${k.requests}</span>
          <span class="opacity-35 mx-0.5">/</span>
          <span class="${k.failures > 0 ? 'text-error font-medium' : 'text-base-content/45'}">${k.failures}</span>
        </td>
        <td class="text-right font-mono text-xs tabular-nums">${fmtTokens(k.promptTokens)} <span class="opacity-35">/</span> ${fmtTokens(k.completionTokens)}</td>
        <td class="text-right font-mono text-xs tabular-nums">${k.cost ? '$' + Number(k.cost).toFixed(4) : '<span class="opacity-40">—</span>'}</td>
        <td>${hitRateCell(k.hitRate)}</td>
        <td class="text-xs text-base-content/65 whitespace-nowrap tabular-nums">${fmtTime(k.lastUsed)}</td>
        <td class="text-center">
          <input type="checkbox" class="toggle toggle-success toggle-sm pk-enable" ${k.enabled ? 'checked' : ''} aria-label="启用或停用代理 Key" />
        </td>
        <td class="text-right whitespace-nowrap">
          <div class="inline-flex items-center gap-0.5">
            <button type="button" class="btn btn-xs btn-ghost pk-copy">复制</button>
            <button type="button" class="btn btn-xs btn-ghost pk-rename">改名</button>
            <button type="button" class="btn btn-xs btn-ghost text-error pk-del">删除</button>
          </div>
        </td>
      </tr>`;
  }).join('');

  body.querySelectorAll('.pk-check').forEach((chk) => {
    chk.addEventListener('change', () => {
      if (chk.checked) state.selectedPkeys.add(chk.value);
      else state.selectedPkeys.delete(chk.value);
      chk.closest('tr')?.classList.toggle('bg-primary/6', chk.checked);
      syncPkeyFilterAndSelectionUI();
    });
  });
  body.querySelectorAll('.pk-rename').forEach((b) => b.addEventListener('click', onPkRename));
  body.querySelectorAll('.pk-del').forEach((b) => b.addEventListener('click', onPkDelete));
  body.querySelectorAll('.pk-enable').forEach((b) => b.addEventListener('change', onPkToggle));
  body.querySelectorAll('.pk-copy').forEach((b) => b.addEventListener('click', onPkCopy));

  syncPkeyFilterAndSelectionUI();
}

function renderProxyKeysAll() {
  renderPkeyStats(state.pkeys);
  renderProxyKeys();
}

async function loadProxyKeys() {
  try {
    const r = await api('/api/proxy-keys');
    state.pkeys = r.items || [];
    renderProxyKeysAll();
  } catch (e) {
    if (e.message !== 'unauthorized') toast(e.message, 'err');
  }
}

$$('[data-sort-table="pkeys"]').forEach((th) => {
  th.addEventListener('click', () => {
    const key = th.dataset.sortKey;
    if (state.pkeysSort.key === key) {
      state.pkeysSort.dir = state.pkeysSort.dir === 'desc' ? 'asc' : 'desc';
    } else {
      state.pkeysSort = { key, dir: key === 'name' ? 'asc' : 'desc' };
    }
    renderProxyKeys();
  });
});

$$('#pkeys-status-filters [data-pk-filter]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.pkeysFilter = btn.dataset.pkFilter;
    renderProxyKeys();
  });
});

$('#pkeys-search').addEventListener('input', (e) => {
  state.pkeysSearch = e.target.value;
  $('#pkeys-search-clear').classList.toggle('hidden', !state.pkeysSearch);
  renderProxyKeys();
});

$('#pkeys-search-clear').addEventListener('click', () => {
  state.pkeysSearch = '';
  $('#pkeys-search').value = '';
  $('#pkeys-search-clear').classList.add('hidden');
  renderProxyKeys();
});

$('#btn-pkeys-reset-filter').addEventListener('click', () => {
  state.pkeysFilter = 'all';
  state.pkeysSearch = '';
  $('#pkeys-search').value = '';
  $('#pkeys-search-clear').classList.add('hidden');
  renderProxyKeys();
});

$('#pk-check-all').addEventListener('change', (e) => {
  $$('.pk-check').forEach((c) => {
    c.checked = e.target.checked;
    if (e.target.checked) state.selectedPkeys.add(c.value);
    else state.selectedPkeys.delete(c.value);
    c.closest('tr')?.classList.toggle('bg-primary/6', c.checked);
  });
  syncPkeyFilterAndSelectionUI();
});

$('#btn-pkeys-clear-sel').addEventListener('click', () => {
  state.selectedPkeys.clear();
  renderProxyKeys();
});

function setPkAddMode(mode) {
  state.pkAddMode = mode;
  $$('#pk-add-mode-tabs [data-pk-mode]').forEach((tab) => {
    tab.classList.toggle('tab-active', tab.dataset.pkMode === mode);
  });
  $('#pk-mode-generate').hidden = mode !== 'generate';
  $('#pk-mode-paste').hidden = mode !== 'paste';
}

$$('#pk-add-mode-tabs [data-pk-mode]').forEach((tab) => {
  tab.addEventListener('click', () => setPkAddMode(tab.dataset.pkMode));
});

function openPkAddModal() {
  $('#pk-add-text').value = '';
  $('#pk-add-prefix').value = '';
  $('#pk-add-generate').value = 1;
  setPkAddMode('generate');
  openModal('modal-pk-add');
}
$('#btn-pk-add').addEventListener('click', openPkAddModal);
$('#btn-pk-empty-add').addEventListener('click', openPkAddModal);

let revealedKeysList = [];
function openPkRevealModal(title, desc, entries) {
  revealedKeysList = entries;
  $('#pk-reveal-title').textContent = title;
  $('#pk-reveal-desc').textContent = desc;
  const list = $('#pk-reveal-list');
  list.innerHTML = entries.map((item, idx) => `
    <div class="flex items-center justify-between gap-2 p-2.5 rounded-box bg-base-200/70 border border-base-300">
      <div class="min-w-0">
        ${item.name ? `<div class="text-xs font-medium">${escapeHtml(item.name)}</div>` : ''}
        <div class="font-mono text-xs break-all select-all">${escapeHtml(item.key)}</div>
      </div>
      <button type="button" class="btn btn-xs btn-outline shrink-0 pk-reveal-copy-one" data-idx="${idx}">复制</button>
    </div>`).join('');
  list.querySelectorAll('.pk-reveal-copy-one').forEach((btn) => {
    btn.addEventListener('click', () => {
      const entry = revealedKeysList[Number(btn.dataset.idx)];
      if (entry) copyText(entry.key, '已复制完整代理 Key');
    });
  });
  $('#pk-reveal-copy-all').hidden = entries.length <= 1;
  openModal('modal-pk-reveal');
}

$('#pk-reveal-copy-all').addEventListener('click', () => {
  const all = revealedKeysList.map((e) => e.key).join('\n');
  if (all) copyText(all, `已复制全部 ${revealedKeysList.length} 个代理 Key`);
});

$('#pk-add-submit').addEventListener('click', async () => {
  const isGen = state.pkAddMode === 'generate';
  const text = isGen ? '' : $('#pk-add-text').value;
  const gen = isGen ? Math.min(50, Math.max(1, Number($('#pk-add-generate').value) || 0)) : 0;
  if (!isGen && !text.trim()) return toast('请粘贴至少一个代理 Key', 'warn');
  if (isGen && gen <= 0) return toast('请填写有效的生成数量（1–50）', 'warn');

  const btn = $('#pk-add-submit');
  setBtnLoading(btn, true, '创建中…');
  try {
    const r = await api('/api/proxy-keys', {
      method: 'POST',
      body: JSON.stringify({
        text,
        namePrefix: $('#pk-add-prefix').value.trim(),
        generate: gen,
      }),
    });
    closeModal('modal-pk-add');
    toast(`新增 ${r.added} 个代理 Key${r.skipped ? `，跳过 ${r.skipped} 个重复` : ''}`, 'ok');
    await loadProxyKeys();

    // 随机生成模式下，自动展示刚生成的完整 Key 供一键复制
    if (isGen && Array.isArray(r.items) && r.items.length > 0) {
      const revealed = await Promise.all(r.items.map(async (item) => {
        try {
          const rev = await api(`/api/proxy-keys/${item.id}/reveal`);
          return { name: item.name, key: rev.key };
        } catch {
          return null;
        }
      }));
      const valid = revealed.filter(Boolean);
      if (valid.length > 0) {
        openPkRevealModal(
          `已生成 ${valid.length} 个代理 Key`,
          '点击右侧按钮即可复制完整密钥配置给客户端使用。',
          valid
        );
      }
    }
  } catch (e) {
    if (e.message !== 'unauthorized') toast(e.message, 'err');
  } finally {
    setBtnLoading(btn, false);
  }
});

async function batchSetPkeyEnabled(enabled) {
  const ids = [...state.selectedPkeys];
  if (!ids.length) return;
  try {
    await Promise.all(ids.map((id) => api('/api/proxy-keys/' + id, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    })));
    toast(`已${enabled ? '启用' : '停用'} ${ids.length} 个代理 Key`, 'ok');
    loadProxyKeys();
  } catch (err) {
    if (err.message !== 'unauthorized') toast(err.message, 'err');
  }
}

$('#btn-pk-enable-selected').addEventListener('click', () => batchSetPkeyEnabled(true));
$('#btn-pk-disable-selected').addEventListener('click', () => batchSetPkeyEnabled(false));

$('#btn-pk-del-selected').addEventListener('click', async () => {
  const ids = [...state.selectedPkeys];
  if (!ids.length) return toast('未选中任何代理 Key', 'warn');
  const ok = await confirmDialog({
    title: '删除选中代理 Key',
    message: `确定删除选中的 ${ids.length} 个代理 Key？使用这些 Key 的客户端将立刻无法调用。`,
    confirmText: `删除 ${ids.length} 个`,
    variant: 'error',
  });
  if (!ok) return;
  try {
    const r = await api('/api/proxy-keys/delete', { method: 'POST', body: JSON.stringify({ ids }) });
    state.selectedPkeys.clear();
    toast(`已删除 ${r.removed} 个代理 Key`, 'ok');
    loadProxyKeys();
  } catch (e) {
    if (e.message !== 'unauthorized') toast(e.message, 'err');
  }
});

async function resetProxyStats(ids) {
  const scope = ids && ids.length ? `选中的 ${ids.length} 个` : '全部';
  const ok = await confirmDialog({
    title: '用量统计清零',
    message: `确定将${scope}代理 Key 的请求数、Tokens、费用与缓存命中率统计清零？`,
    confirmText: '确认清零',
    variant: 'warning',
  });
  if (!ok) return;
  try {
    const body = ids && ids.length ? { ids } : {};
    const r = await api('/api/proxy-keys/reset-stats', { method: 'POST', body: JSON.stringify(body) });
    toast(`已清零 ${r.reset} 个代理 Key 的统计`, 'ok');
    loadProxyKeys();
  } catch (e) {
    if (e.message !== 'unauthorized') toast(e.message, 'err');
  }
}

$('#btn-pk-reset-stats').addEventListener('click', () => resetProxyStats([]));
$('#btn-pk-reset-selected').addEventListener('click', () => resetProxyStats([...state.selectedPkeys]));

async function onPkDelete(e) {
  const id = e.currentTarget.closest('tr').dataset.id;
  const k = state.pkeys.find((x) => x.id === id);
  const ok = await confirmDialog({
    title: '删除代理 Key',
    message: `确定删除代理 Key「${k?.name || k?.keyMasked || id}」？`,
    confirmText: '确认删除',
    variant: 'error',
  });
  if (!ok) return;
  try {
    await api('/api/proxy-keys/' + id, { method: 'DELETE' });
    state.selectedPkeys.delete(id);
    toast('已删除代理 Key', 'ok');
    loadProxyKeys();
  } catch (err) {
    if (err.message !== 'unauthorized') toast(err.message, 'err');
  }
}

async function onPkToggle(e) {
  const id = e.target.closest('tr').dataset.id;
  try {
    await api('/api/proxy-keys/' + id, { method: 'PATCH', body: JSON.stringify({ enabled: e.target.checked }) });
    loadProxyKeys();
  } catch (err) {
    toast(err.message, 'err');
    e.target.checked = !e.target.checked;
  }
}

async function onPkCopy(e) {
  const id = e.currentTarget.closest('tr').dataset.id;
  const k = state.pkeys.find((x) => x.id === id);
  try {
    const r = await api(`/api/proxy-keys/${id}/reveal`);
    const ok = await copyText(r.key, '完整代理 Key 已复制到剪贴板');
    if (!ok) {
      openPkRevealModal('查看完整代理 Key', '当前环境禁止自动写入剪贴板，请手动复制：', [{ name: k?.name, key: r.key }]);
    }
  } catch (err) {
    if (err.message !== 'unauthorized') toast(err.message, 'err');
  }
}

let pkRenameTarget = null;
function onPkRename(e) {
  const id = e.currentTarget.closest('tr').dataset.id;
  const k = state.pkeys.find((x) => x.id === id);
  if (!k) return;
  pkRenameTarget = k;
  $('#pk-rename-masked').textContent = k.keyMasked;
  const input = $('#pk-rename-input');
  input.value = k.name || '';
  openModal('modal-pk-rename');
  input.focus();
  input.select();
}

async function submitPkRename() {
  if (!pkRenameTarget) return;
  try {
    await api('/api/proxy-keys/' + pkRenameTarget.id, {
      method: 'PATCH',
      body: JSON.stringify({ name: $('#pk-rename-input').value.trim() }),
    });
    pkRenameTarget = null;
    closeModal('modal-pk-rename');
    toast('已保存代理 Key 名称', 'ok');
    loadProxyKeys();
  } catch (err) {
    if (err.message !== 'unauthorized') toast(err.message, 'err');
  }
}
$('#pk-rename-submit').addEventListener('click', submitPkRename);
$('#pk-rename-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitPkRename(); });

// ================= 3. 模型参数与搜索设置 =================
function newField(preset = {}) {
  return {
    id: Math.random().toString(36).slice(2, 8),
    key: preset.key || '',
    type: preset.type || 'string',
    value: preset.value ?? '',
  };
}

function newCard(model = '', params = {}, enabled = true) {
  const fields = Object.entries(params).map(([key, value]) => {
    if (value !== null && typeof value === 'object') {
      return newField({ key, type: 'json', value: JSON.stringify(value, null, 2) });
    }
    if (typeof value === 'number') return newField({ key, type: 'number', value: String(value) });
    if (typeof value === 'boolean') return newField({ key, type: 'boolean', value: String(value) });
    return newField({ key, type: 'string', value: value == null ? '' : String(value) });
  });
  return { id: Math.random().toString(36).slice(2, 8), model, enabled, fields };
}

function setParamsDirty(dirty) {
  state.paramsDirty = dirty;
  $('#params-dirty-badge').hidden = !dirty;
  $('#nav-dirty-params').hidden = !dirty;
  $('#btn-reset-params').hidden = !dirty;
}

function hydrateParamCardsFromSettings(settings) {
  state.paramCards = Object.entries(settings.modelParams || {}).map(([model, params]) =>
    newCard(model, params, settings.modelEnabled?.[model] !== false));
  setParamsDirty(false);
}

function renderSearchSettings(search) {
  const s = search || {};
  $('#search-model').value = s.model || 'zai/glm-5.2';
  $('#search-provider').value = s.provider || 'perplexity';
  $('#search-max-results').value = s.maxResults || 10;
}

$('#btn-save-search').addEventListener('click', async () => {
  const search = {
    model: $('#search-model').value.trim() || 'zai/glm-5.2',
    provider: $('#search-provider').value,
    maxResults: Math.max(1, Math.min(20, Number($('#search-max-results').value) || 10)),
  };
  const btn = $('#btn-save-search');
  setBtnLoading(btn, true, '保存中…');
  try {
    const settings = await api('/api/settings', { method: 'PUT', body: JSON.stringify({ search }) });
    state.settings = settings;
    renderSearchSettings(settings.search);
    toast('搜索 API 设置已保存', 'ok');
  } catch (e) {
    if (e.message !== 'unauthorized') toast(e.message, 'err');
  } finally {
    setBtnLoading(btn, false);
  }
});

function validateJsonString(str) {
  try {
    JSON.parse(str || 'null');
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function renderFieldRow(cardId, field) {
  let valueControl;
  if (field.type === 'boolean') {
    valueControl = `
      <select class="select select-sm w-full param-value">
        <option value="true"${field.value === 'true' ? ' selected' : ''}>true</option>
        <option value="false"${field.value === 'false' ? ' selected' : ''}>false</option>
      </select>`;
  } else if (field.type === 'json') {
    const check = validateJsonString(field.value);
    valueControl = `
      <div class="space-y-1.5">
        <textarea class="textarea textarea-sm w-full font-mono text-xs leading-relaxed param-value ${check.ok ? '' : 'textarea-error'}" rows="4" spellcheck="false" placeholder='{"gateway":{"only":["xai"]}}'>${escapeHtml(field.value)}</textarea>
        <div class="flex items-center justify-between gap-2">
          <span class="json-status text-[11px] ${check.ok ? 'text-success' : 'text-error'}">${check.ok ? '✓ JSON 格式有效' : '✕ ' + escapeHtml(check.error)}</span>
          <button type="button" class="btn btn-xs btn-ghost param-format-json">格式化 JSON</button>
        </div>
      </div>`;
  } else {
    valueControl = `<input class="input input-sm w-full font-mono text-xs param-value" type="${field.type === 'number' ? 'number' : 'text'}" value="${escapeHtml(field.value)}" step="any" placeholder="参数值" />`;
  }

  return `
    <div class="param-field grid grid-cols-1 md:grid-cols-[minmax(140px,1fr)_116px_minmax(200px,2fr)_auto] gap-2 items-start" data-field="${field.id}">
      <input class="input input-sm w-full font-mono text-xs param-key" type="text" value="${escapeHtml(field.key)}" placeholder="字段名（如 temperature）" />
      <select class="select select-sm w-full param-type">
        <option value="string"${field.type === 'string' ? ' selected' : ''}>string</option>
        <option value="number"${field.type === 'number' ? ' selected' : ''}>number</option>
        <option value="boolean"${field.type === 'boolean' ? ' selected' : ''}>boolean</option>
        <option value="json"${field.type === 'json' ? ' selected' : ''}>JSON</option>
      </select>
      ${valueControl}
      <button type="button" class="btn btn-sm btn-square btn-ghost text-error param-del-field" title="移除字段">×</button>
    </div>`;
}

function renderParamCards() {
  const list = $('#params-list');
  const empty = $('#params-empty');
  const total = state.paramCards.length;
  const enabledCount = state.paramCards.filter((c) => c.enabled !== false).length;

  $('#nav-badge-params').textContent = String(total);
  $('#params-count-badge').textContent = `${total} 个模型 · ${enabledCount} 启用`;

  const q = state.paramsSearch.trim().toLowerCase();
  const visible = q
    ? state.paramCards.filter((c) =>
        c.model.toLowerCase().includes(q) ||
        c.fields.some((f) => f.key.toLowerCase().includes(q))
      )
    : state.paramCards;

  empty.hidden = total > 0;

  if (total > 0 && visible.length === 0) {
    list.innerHTML = `<div class="card card-border bg-base-100 py-10 text-center text-sm text-base-content/60">没有匹配「${escapeHtml(q)}」的模型配置</div>`;
    return;
  }

  list.innerHTML = visible.map((card) => {
    const existingKeys = new Set(card.fields.map((f) => f.key.trim()));
    return `
      <section class="card card-border bg-base-100 shadow-xs param-card transition-opacity ${card.enabled ? '' : 'opacity-80 border-dashed'}" data-card="${card.id}">
        <div class="p-4 space-y-3">
          <!-- 卡片顶栏：所有控件严格垂直居中对齐 -->
          <div class="flex flex-wrap items-center gap-3 pb-3 border-b border-base-200">
            <label class="input input-sm flex-1 min-w-[220px] w-full">
              <span class="text-xs text-base-content/50 shrink-0">模型 ID</span>
              <input type="text" class="grow font-mono text-xs param-model" value="${escapeHtml(card.model)}" placeholder="例如 xai/grok-4、cohere/embed-v5.0-pro" />
            </label>

            <label class="inline-flex items-center gap-2 shrink-0 cursor-pointer select-none">
              <span class="badge badge-xs badge-soft ${card.enabled ? 'badge-success' : 'badge-ghost'} param-enable-label">${card.enabled ? '已启用' : '已停用'}</span>
              <input type="checkbox" class="toggle toggle-success toggle-sm param-enable-input" ${card.enabled ? 'checked' : ''} />
            </label>

            <div class="flex items-center gap-1 shrink-0">
              <button type="button" class="btn btn-xs btn-ghost param-dup">复制</button>
              <button type="button" class="btn btn-xs btn-ghost text-error param-del">删除</button>
            </div>
          </div>

          <!-- 字段列表 -->
          <div class="param-fields space-y-2">
            ${card.fields.length > 0
              ? card.fields.map((f) => renderFieldRow(card.id, f)).join('')
              : '<div class="text-xs text-base-content/45 py-1">未配置默认注入参数（仍可用于控制 /v1/models 暴露列表）</div>'}
          </div>

          <!-- 添加字段 / 快捷预设 -->
          <div class="flex flex-wrap items-center gap-1.5 pt-2.5 border-t border-base-200/70">
            <button type="button" class="btn btn-xs btn-outline param-add-field">＋ 自定义字段</button>
            <span class="text-[11px] text-base-content/45 ml-1">预设:</span>
            ${PARAM_PRESETS.map((p) => {
              const has = existingKeys.has(p.key);
              return `<button type="button" class="btn btn-xs btn-ghost bg-base-200/70 font-mono text-[11px] param-preset ${has ? 'opacity-40' : ''}" data-preset="${escapeHtml(p.key)}">${has ? '✓ ' : '+ '}${escapeHtml(p.key)}</button>`;
            }).join('')}
          </div>
        </div>
      </section>`;
  }).join('');

  list.querySelectorAll('.param-card').forEach((el) => {
    const card = state.paramCards.find((c) => c.id === el.dataset.card);
    if (!card) return;
    el.querySelector('.param-model').addEventListener('input', (e) => {
      card.model = e.target.value;
      setParamsDirty(true);
    });
    el.querySelector('.param-enable-input').addEventListener('change', (e) => {
      card.enabled = e.target.checked;
      setParamsDirty(true);
      const label = el.querySelector('.param-enable-label');
      if (label) {
        label.textContent = card.enabled ? '已启用' : '已停用';
        label.className = `badge badge-xs badge-soft ${card.enabled ? 'badge-success' : 'badge-ghost'} param-enable-label`;
      }
      el.classList.toggle('opacity-80', !card.enabled);
      el.classList.toggle('border-dashed', !card.enabled);
      const enabledCountNow = state.paramCards.filter((c) => c.enabled !== false).length;
      $('#params-count-badge').textContent = `${state.paramCards.length} 个模型 · ${enabledCountNow} 启用`;
    });
    el.querySelector('.param-dup').addEventListener('click', () => {
      const collected = collectCardParams(card);
      state.paramCards.push(newCard(card.model ? `${card.model}-copy` : '', collected.params || {}, card.enabled));
      setParamsDirty(true);
      renderParamCards();
    });
    el.querySelector('.param-del').addEventListener('click', () => {
      state.paramCards = state.paramCards.filter((c) => c.id !== card.id);
      setParamsDirty(true);
      renderParamCards();
    });
    el.querySelector('.param-add-field').addEventListener('click', () => {
      card.fields.push(newField());
      setParamsDirty(true);
      renderParamCards();
    });
    el.querySelectorAll('.param-preset').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = PARAM_PRESETS.find((p) => p.key === btn.dataset.preset);
        if (!preset) return;
        if (card.fields.some((f) => f.key.trim() === preset.key)) {
          return toast(`该模型已包含 ${preset.key} 字段`, 'info');
        }
        card.fields.push(newField(preset));
        setParamsDirty(true);
        renderParamCards();
      });
    });
    el.querySelectorAll('.param-field').forEach((row) => bindFieldRow(card, row));
  });
}

function bindFieldRow(card, row) {
  const field = card.fields.find((f) => f.id === row.dataset.field);
  if (!field) return;
  row.querySelector('.param-key').addEventListener('input', (e) => {
    field.key = e.target.value;
    setParamsDirty(true);
  });
  row.querySelector('.param-type').addEventListener('change', (e) => {
    field.type = e.target.value;
    if (field.type === 'boolean' && field.value !== 'true' && field.value !== 'false') field.value = 'true';
    if (field.type === 'json' && !field.value) field.value = '{}';
    setParamsDirty(true);
    renderParamCards();
  });
  const valEl = row.querySelector('.param-value');
  valEl.addEventListener('input', (e) => {
    field.value = e.target.value;
    setParamsDirty(true);
    if (field.type === 'json') {
      const check = validateJsonString(field.value);
      valEl.classList.toggle('textarea-error', !check.ok);
      const st = row.querySelector('.json-status');
      if (st) {
        st.textContent = check.ok ? '✓ JSON 格式有效' : '✕ ' + check.error;
        st.className = `json-status text-[11px] ${check.ok ? 'text-success' : 'text-error'}`;
      }
    }
  });
  const fmtBtn = row.querySelector('.param-format-json');
  if (fmtBtn) {
    fmtBtn.addEventListener('click', () => {
      try {
        field.value = JSON.stringify(JSON.parse(field.value || '{}'), null, 2);
        valEl.value = field.value;
        valEl.classList.remove('textarea-error');
        const st = row.querySelector('.json-status');
        if (st) {
          st.textContent = '✓ JSON 格式有效';
          st.className = 'json-status text-[11px] text-success';
        }
        setParamsDirty(true);
      } catch (e) {
        toast('JSON 语法有误，无法格式化：' + e.message, 'err');
      }
    });
  }
  row.querySelector('.param-del-field').addEventListener('click', () => {
    card.fields = card.fields.filter((f) => f.id !== field.id);
    setParamsDirty(true);
    renderParamCards();
  });
}

function collectCardParams(card) {
  const params = {};
  for (const field of card.fields) {
    const key = field.key.trim();
    if (!key) continue;
    if (field.type === 'number') {
      const n = Number(field.value);
      if (!Number.isFinite(n)) return { error: `「${key}」不是有效数字` };
      params[key] = n;
    } else if (field.type === 'boolean') {
      params[key] = field.value === 'true';
    } else if (field.type === 'json') {
      try {
        params[key] = JSON.parse(field.value || 'null');
      } catch (e) {
        return { error: `「${key}」JSON 无效：${e.message}` };
      }
    } else {
      params[key] = field.value;
    }
  }
  return { params };
}

function addNewParamModel() {
  state.paramCards.unshift(newCard());
  setParamsDirty(true);
  state.paramsSearch = '';
  $('#params-search').value = '';
  $('#params-search-clear').classList.add('hidden');
  renderParamCards();
  const firstInput = $('#params-list .param-model');
  if (firstInput) firstInput.focus();
}
$('#btn-add-model').addEventListener('click', addNewParamModel);
$('#btn-params-empty-add').addEventListener('click', addNewParamModel);

$('#params-search').addEventListener('input', (e) => {
  state.paramsSearch = e.target.value;
  $('#params-search-clear').classList.toggle('hidden', !state.paramsSearch);
  renderParamCards();
});
$('#params-search-clear').addEventListener('click', () => {
  state.paramsSearch = '';
  $('#params-search').value = '';
  $('#params-search-clear').classList.add('hidden');
  renderParamCards();
});

$('#btn-reset-params').addEventListener('click', async () => {
  const ok = await confirmDialog({
    title: '放弃未保存的更改',
    message: '将丢弃当前页面上未保存的模型参数修改，恢复到服务器已保存状态。',
    confirmText: '恢复原状',
    variant: 'warning',
  });
  if (!ok) return;
  hydrateParamCardsFromSettings(state.settings);
  $('#params-error').hidden = true;
  renderParamCards();
  toast('已恢复为已保存配置', 'info');
});

$('#btn-save-params').addEventListener('click', async () => {
  const errEl = $('#params-error');
  const modelParams = {};
  const modelEnabled = {};
  for (const card of state.paramCards) {
    const model = card.model.trim();
    if (!model) {
      errEl.textContent = '存在未填写的模型 ID，请补全或删除该卡片';
      errEl.hidden = false;
      return;
    }
    if (modelParams[model]) {
      errEl.textContent = `模型「${model}」重复配置，请检查`;
      errEl.hidden = false;
      return;
    }
    const collected = collectCardParams(card);
    if (collected.error) {
      errEl.textContent = `模型「${model}」：${collected.error}`;
      errEl.hidden = false;
      return;
    }
    modelParams[model] = collected.params;
    modelEnabled[model] = card.enabled !== false;
  }

  const btn = $('#btn-save-params');
  setBtnLoading(btn, true, '保存中…');
  try {
    const settings = await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ modelParams, modelEnabled }),
    });
    state.settings = settings;
    hydrateParamCardsFromSettings(settings);
    errEl.hidden = true;
    renderParamCards();
    toast('模型参数已保存', 'ok');
  } catch (e) {
    errEl.textContent = e.message;
    errEl.hidden = false;
    if (e.message !== 'unauthorized') toast(e.message, 'err');
  } finally {
    setBtnLoading(btn, false);
  }
});

// ================= 4. 图片生成 =================
const imageBlobCache = new Map();

async function imageBlobUrl(path) {
  if (imageBlobCache.has(path)) return imageBlobCache.get(path);
  const headers = {};
  if (state.token) headers['x-admin-token'] = state.token;
  const res = await fetch(path, { headers });
  if (res.status === 401) {
    toast('管理令牌无效或缺失，请点击右上角设置', 'err');
    openModal('modal-token');
    throw new Error('unauthorized');
  }
  if (!res.ok) throw new Error('图片加载失败');
  const url = URL.createObjectURL(await res.blob());
  imageBlobCache.set(path, url);
  return url;
}

function revokeImageBlobs(item) {
  const files = [...(item.files || []), ...(item.references || [])];
  for (const file of files) {
    const url = imageBlobCache.get(file.url);
    if (url) {
      URL.revokeObjectURL(url);
      imageBlobCache.delete(file.url);
    }
  }
}

function syncImagePromptCounter() {
  const len = ($('#image-prompt')?.value || '').trim().length;
  const el = $('#image-prompt-chars');
  if (el) el.textContent = `${len} 字`;
}

$('#image-prompt').addEventListener('input', syncImagePromptCounter);
$('#image-prompt').addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    $('#btn-image-generate').click();
  }
});

$('#btn-image-sample').addEventListener('click', () => {
  $('#image-prompt').value = '黄昏时分雪山倒映在如镜的湖面上，近景有木质栈桥与微光灯笼，电影级光影与柔和暖色调，高清摄影质感';
  syncImagePromptCounter();
  $('#image-prompt').focus();
});

$('#btn-image-clear').addEventListener('click', () => {
  $('#image-prompt').value = '';
  syncImagePromptCounter();
  $('#image-form-error').hidden = true;
});

function reuseImageParams(item) {
  if (!item) return;
  $('#image-prompt').value = item.prompt || '';
  if (item.model) $('#image-model').value = item.model;
  if (item.size) {
    const sel = $('#image-size');
    if ([...sel.options].some((o) => o.value === item.size)) sel.value = item.size;
  }
  syncImagePromptCounter();
  toast('已复用该图片的提示词与参数', 'ok');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderRefStrip(item) {
  if (!item.references?.length) return '';
  return `<div class="flex items-center gap-1.5">${item.references.map((file) =>
    `<img class="ref-mini w-8 h-8 object-cover rounded-md border border-base-300 bg-base-200" data-src="${escapeHtml(file.url)}" alt="参考图" />`
  ).join('')}</div>`;
}

function renderImageCard(item, file) {
  return `
    <article class="card card-border bg-base-100 shadow-xs overflow-hidden flex flex-col h-full group image-card" data-id="${item.id}" data-index="${file.index}">
      <div class="relative aspect-square bg-base-200 overflow-hidden">
        <div class="image-thumb loading-holder w-full h-full grid place-items-center text-xs text-base-content/50" data-src="${escapeHtml(file.url)}">
          <span class="loading loading-spinner loading-sm"></span>
        </div>
      </div>
      <div class="p-3.5 flex flex-col flex-1 gap-2">
        <p class="text-xs leading-relaxed text-base-content line-clamp-2" title="${escapeHtml(item.prompt)}">${escapeHtml(item.prompt)}</p>
        ${renderRefStrip(item)}
        <div class="text-[11px] text-base-content/55 truncate mt-auto">${escapeHtml(item.model)} · ${escapeHtml(item.size || '—')}${item.references?.length ? ` · 参考 ${item.references.length}` : ''} · ${fmtTime(item.createdAt)}</div>
        <div class="pt-2 border-t border-base-200 flex items-center justify-between gap-1">
          <div class="flex items-center gap-0.5">
            <button type="button" class="btn btn-xs btn-ghost image-open">查看</button>
            <button type="button" class="btn btn-xs btn-ghost image-reuse">复用</button>
            <button type="button" class="btn btn-xs btn-ghost image-dl">下载</button>
          </div>
          <button type="button" class="btn btn-xs btn-ghost text-error image-del">删除</button>
        </div>
      </div>
    </article>`;
}

function bindImageCard(el, item) {
  const file = item.files[Number(el.dataset.index)];
  if (!file) return;
  const thumb = el.querySelector('.image-thumb');
  imageBlobUrl(file.url).then((url) => {
    const img = document.createElement('img');
    img.className = 'w-full h-full object-cover cursor-zoom-in transition-transform duration-300 group-hover:scale-[1.03]';
    img.alt = item.prompt;
    img.src = url;
    thumb.replaceWith(img);
    img.addEventListener('click', () => openImagePreview(item, file, url));
  }).catch(() => {
    thumb.innerHTML = '<span class="text-xs text-error">加载失败</span>';
  });

  el.querySelectorAll('.ref-mini').forEach((mini, i) => {
    const ref = item.references[i];
    if (!ref) return;
    imageBlobUrl(ref.url).then((url) => { mini.src = url; }).catch(() => {});
  });

  el.querySelector('.image-open').addEventListener('click', async () => {
    try {
      const url = await imageBlobUrl(file.url);
      openImagePreview(item, file, url);
    } catch (e) { if (e.message !== 'unauthorized') toast(e.message, 'err'); }
  });

  el.querySelector('.image-reuse').addEventListener('click', () => reuseImageParams(item));

  el.querySelector('.image-dl').addEventListener('click', async () => {
    try {
      const url = await imageBlobUrl(file.url);
      const a = document.createElement('a');
      a.href = url;
      a.download = `image-${item.id}-${file.index}.${(file.mediaType || 'image/png').split('/')[1] || 'png'}`;
      a.click();
    } catch (e) { if (e.message !== 'unauthorized') toast(e.message, 'err'); }
  });

  el.querySelector('.image-del').addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: '删除生成记录',
      message: '确定永久删除这组图片生成记录及其本地文件？',
      confirmText: '确认删除',
      variant: 'error',
    });
    if (!ok) return;
    try {
      await api('/api/images/' + item.id, { method: 'DELETE' });
      revokeImageBlobs(item);
      state.imageHistory = (state.imageHistory || []).filter((x) => x.id !== item.id);
      if (state.latestImage?.id === item.id) {
        state.latestImage = null;
        $('#image-latest').hidden = true;
      }
      renderImageHistory();
      toast('已删除记录', 'ok');
    } catch (e) { if (e.message !== 'unauthorized') toast(e.message, 'err'); }
  });
}

function openImagePreview(item, file, url) {
  state.previewImageItem = item;
  $('#image-preview-img').src = url;
  $('#image-preview-meta').textContent = `${item.model} · ${item.size || '—'} · ${fmtTime(item.createdAt)}`;
  $('#image-preview-prompt').textContent = item.prompt || '';
  const dl = $('#image-preview-download');
  dl.href = url;
  dl.download = `image-${item.id}-${file.index}.${(file.mediaType || 'image/png').split('/')[1] || 'png'}`;
  openModal('modal-image');
}

$('#image-preview-copy-prompt').addEventListener('click', () => {
  const txt = state.previewImageItem?.prompt || '';
  if (txt) copyText(txt, '已复制提示词');
});
$('#image-preview-reuse').addEventListener('click', () => {
  closeModal('modal-image');
  reuseImageParams(state.previewImageItem);
});

function renderLatestImage(item) {
  state.latestImage = item;
  const box = $('#image-latest');
  const grid = $('#image-latest-grid');
  if (!item?.files?.length) { box.hidden = true; return; }
  box.hidden = false;
  grid.innerHTML = item.files.map((file) => renderImageCard(item, file)).join('');
  grid.querySelectorAll('.image-card').forEach((el) => bindImageCard(el, item));
}

function renderImageHistory() {
  const latestId = state.latestImage?.id;
  const q = state.imageSearch.trim().toLowerCase();
  const baseItems = (state.imageHistory || []).filter((x) => x.id !== latestId);
  const items = q
    ? baseItems.filter((x) => `${x.prompt || ''} ${x.model || ''}`.toLowerCase().includes(q))
    : baseItems;

  const totalImages = (state.imageHistory || []).reduce((acc, x) => acc + (x.files?.length || 0), 0);
  $('#image-history-count').textContent = String(totalImages);

  const list = $('#image-history');
  $('#image-empty').hidden = items.length > 0 || (Boolean(latestId) && !q);

  if (items.length === 0 && q) {
    list.innerHTML = `<div class="col-span-full card card-border bg-base-100 py-10 text-center text-sm text-base-content/60">未找到包含「${escapeHtml(q)}」的历史图片</div>`;
    return;
  }

  list.innerHTML = items.flatMap((item) => (item.files || []).map((file) => renderImageCard(item, file))).join('');
  list.querySelectorAll('.image-card').forEach((el) => {
    const item = items.find((x) => x.id === el.dataset.id);
    if (item) bindImageCard(el, item);
  });
}

$('#image-history-search').addEventListener('input', (e) => {
  state.imageSearch = e.target.value;
  renderImageHistory();
});

async function loadImageHistory() {
  try {
    const r = await api('/api/images');
    state.imageHistory = r.items || [];
    renderImageHistory();
  } catch (e) { if (e.message !== 'unauthorized') toast(e.message, 'err'); }
}

// 参考图拖拽、点击、Ctrl+V 粘贴上传
const MAX_IMAGE_REFS = 8;
const MAX_IMAGE_REF_BYTES = 8 * 1024 * 1024;
const imageRefs = [];

function fileToRef(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取参考图失败'));
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const comma = dataUrl.indexOf(',');
      if (comma < 0) return reject(new Error('参考图编码失败'));
      resolve({
        name: file.name || 'clipboard.png',
        mediaType: file.type || 'image/png',
        b64: dataUrl.slice(comma + 1),
        preview: dataUrl,
      });
    };
    reader.readAsDataURL(file);
  });
}

function renderRefPreview() {
  const box = $('#image-refs-preview');
  const clearBtn = $('#btn-image-refs-clear');
  const countBadge = $('#image-refs-count');
  countBadge.textContent = `${imageRefs.length} / ${MAX_IMAGE_REFS}`;
  countBadge.className = `badge badge-xs tabular-nums ${imageRefs.length > 0 ? 'badge-primary badge-soft' : 'badge-ghost'}`;
  clearBtn.hidden = imageRefs.length === 0;
  if (imageRefs.length === 0) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  box.hidden = false;
  box.innerHTML = imageRefs.map((ref, i) => `
    <div class="relative aspect-square rounded-lg overflow-hidden border border-base-300 bg-base-200 group">
      <img src="${ref.preview}" alt="${escapeHtml(ref.name)}" class="w-full h-full object-cover" />
      <button type="button" data-ref="${i}" aria-label="移除参考图" class="btn btn-xs btn-circle btn-neutral opacity-85 hover:btn-error absolute top-1 right-1 w-5 h-5 min-h-0 text-[11px]">×</button>
    </div>`).join('');
  box.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      imageRefs.splice(Number(btn.dataset.ref), 1);
      renderRefPreview();
    });
  });
}

async function ingestRefFiles(fileList) {
  const files = [...(fileList || [])];
  if (!files.length) return;
  const room = MAX_IMAGE_REFS - imageRefs.length;
  if (room <= 0) return toast(`参考图最多 ${MAX_IMAGE_REFS} 张`, 'warn');
  const picked = files.slice(0, room);
  if (files.length > room) toast(`已忽略超出的 ${files.length - room} 张参考图`, 'warn');
  let added = 0;
  for (const file of picked) {
    if (!file.type.startsWith('image/')) {
      toast(`「${file.name}」不是图片文件`, 'err');
      continue;
    }
    if (file.size > MAX_IMAGE_REF_BYTES) {
      toast(`「${file.name}」超过 8MB 限制`, 'err');
      continue;
    }
    try {
      imageRefs.push(await fileToRef(file));
      added++;
    } catch (err) {
      toast(err.message, 'err');
    }
  }
  if (added > 0) renderRefPreview();
}

const dropzone = $('#image-dropzone');
dropzone.addEventListener('click', () => $('#image-refs').click());
dropzone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#image-refs').click(); } });
dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('dropzone-active'); });
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dropzone-active'));
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('dropzone-active');
  ingestRefFiles(e.dataTransfer?.files);
});

$('#btn-image-refs-clear').addEventListener('click', () => {
  imageRefs.splice(0, imageRefs.length);
  $('#image-refs').value = '';
  renderRefPreview();
});

$('#image-refs').addEventListener('change', (e) => {
  ingestRefFiles(e.target.files);
  e.target.value = '';
});

document.addEventListener('paste', (e) => {
  if (state.activeView !== 'images') return;
  const items = [...(e.clipboardData?.items || [])];
  const imgFiles = items.filter((it) => it.type.startsWith('image/')).map((it) => it.getAsFile()).filter(Boolean);
  if (imgFiles.length > 0) {
    ingestRefFiles(imgFiles);
    toast(`已从剪贴板添加 ${imgFiles.length} 张参考图`, 'ok');
  }
});

$('#btn-image-generate').addEventListener('click', async () => {
  const prompt = $('#image-prompt').value.trim();
  const errEl = $('#image-form-error');
  if (!prompt) {
    errEl.textContent = '请输入提示词';
    errEl.hidden = false;
    $('#image-prompt').focus();
    return;
  }
  errEl.hidden = true;
  const btn = $('#btn-image-generate');
  setBtnLoading(btn, true, '生成中…');
  try {
    const item = await api('/api/images/generate', {
      method: 'POST',
      body: JSON.stringify({
        prompt,
        model: $('#image-model').value.trim() || 'bytedance/seedream-5.0-pro',
        size: $('#image-size').value,
        n: Number($('#image-n').value) || 1,
        references: imageRefs.map((ref) => ({ mediaType: ref.mediaType, b64: ref.b64 })),
      }),
    });
    toast(`已生成 ${item.files?.length || 0} 张图片并保存`, 'ok');
    state.imageHistory = [item, ...(state.imageHistory || []).filter((x) => x.id !== item.id)];
    renderLatestImage(item);
    renderImageHistory();
  } catch (e) {
    if (e.message !== 'unauthorized') {
      errEl.textContent = e.message;
      errEl.hidden = false;
      toast(e.message, 'err');
    }
  } finally {
    setBtnLoading(btn, false);
  }
});

// ================= 5. 向量嵌入 =================
function syncEmbedChips() {
  const val = ($('#embed-model')?.value || '').trim();
  $$('#embed-chips .embed-chip').forEach((btn) => {
    const active = btn.dataset.model === val;
    btn.classList.toggle('btn-primary', active);
    btn.classList.toggle('btn-ghost', !active);
    btn.classList.toggle('border-base-300', !active);
  });

  const isCohere = val.toLowerCase().startsWith('cohere/');
  const hint = $('#embed-cohere-hint');
  const sel = $('#embed-input-type');
  if (hint) {
    hint.textContent = isCohere ? 'cohere/* 生效' : '非 Cohere 忽略';
    hint.className = `badge badge-xs ${isCohere ? 'badge-soft badge-primary' : 'badge-ghost opacity-65'}`;
  }
  if (sel) sel.classList.toggle('opacity-60', !isCohere);
}

function syncEmbedLineCount() {
  const raw = $('#embed-input')?.value || '';
  const split = $('#embed-split-lines')?.checked;
  const count = split
    ? raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).length
    : (raw.trim() ? 1 : 0);
  const el = $('#embed-line-count');
  if (el) el.textContent = `${count} 条`;
}

async function loadEmbeddingModels() {
  syncEmbedChips();
  syncEmbedLineCount();
  if (state.embeddingModelsLoaded) return;
  try {
    const r = await api('/api/embeddings/models');
    const dl = $('#embed-model-list');
    if (dl && Array.isArray(r.items)) {
      dl.innerHTML = r.items.map((m) =>
        `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name || m.id)}</option>`
      ).join('');
      state.embeddingModelsLoaded = true;
    }
  } catch {}
}

function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length === 0) return null;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = Number(a[i]);
    const y = Number(b[i]);
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : null;
}

function formatVectorPreview(emb) {
  if (typeof emb === 'string') {
    return emb.length > 140 ? `${emb.slice(0, 140)}…（base64，长度 ${emb.length}）` : emb;
  }
  if (!Array.isArray(emb)) return '—';
  const head = emb.slice(0, 8).map((v) => Number(v).toFixed(5)).join(', ');
  return emb.length > 8 ? `[${head}, …]（共 ${emb.length} 维）` : `[${head}]`;
}

function renderEmbedSimilarityRows() {
  const res = state.latestEmbedding;
  const rows = Array.isArray(res?.data) ? res.data : [];
  const simCard = $('#embed-sim-card');
  const simList = $('#embed-sim-list');
  const baseIdx = Math.min(state.embedSimBaseIdx, Math.max(0, rows.length - 1));
  const baseVec = rows[baseIdx]?.embedding;

  if (rows.length >= 2 && Array.isArray(baseVec)) {
    simCard.hidden = false;
    simList.innerHTML = rows.map((row, idx) => {
      const sim = cosineSimilarity(baseVec, row.embedding);
      const pct = sim === null ? 0 : Math.max(0, Math.min(100, sim * 100));
      const barCls = idx === baseIdx ? 'progress-neutral' : sim >= 0.8 ? 'progress-success' : sim >= 0.5 ? 'progress-primary' : 'progress-warning';
      return `
        <div class="grid grid-cols-1 sm:grid-cols-[minmax(160px,1.6fr)_minmax(120px,1fr)_76px] gap-2 sm:gap-3 items-center py-1 px-2 rounded-lg ${idx === baseIdx ? 'bg-base-200/70' : ''}">
          <div class="text-xs truncate" title="${escapeHtml(row.text || '')}">
            <span class="badge badge-xs ${idx === baseIdx ? 'badge-primary' : 'badge-ghost'} mr-1.5 tabular-nums">#${idx + 1}</span>
            <span>${escapeHtml(row.text || '')}</span>
          </div>
          <progress class="progress ${barCls} w-full h-2" value="${pct.toFixed(1)}" max="100"></progress>
          <div class="text-right font-mono text-xs tabular-nums font-semibold">${sim === null ? '—' : sim.toFixed(4)}</div>
        </div>`;
    }).join('');
  } else {
    simCard.hidden = true;
    simList.innerHTML = '';
  }
}

function renderEmbeddingResult(res) {
  state.latestEmbedding = res;
  state.embedSimBaseIdx = 0;
  $('#embed-result').hidden = false;

  const rows = Array.isArray(res.data) ? res.data : [];
  const firstDim = rows[0]?.dimensions ?? 'base64';
  const tokens = res.usage?.promptTokens;
  const cost = res.usage?.cost;
  const pills = [
    `模型 <strong class="font-mono">${escapeHtml(res.model)}</strong>`,
    `条数 <strong>${rows.length}</strong>`,
    `维度 <strong>${escapeHtml(String(firstDim))}</strong>`,
    tokens !== undefined ? `Tokens <strong>${tokens}</strong>` : null,
    cost ? `费用 <strong>$${Number(cost).toFixed(6)}</strong>` : null,
    res.elapsedMs !== undefined ? `耗时 <strong>${res.elapsedMs} ms</strong>` : null,
  ].filter(Boolean);
  $('#embed-summary-meta').innerHTML = pills.map((p) => `<span class="badge badge-sm badge-soft badge-neutral gap-1 tabular-nums">${p}</span>`).join('');

  const baseSel = $('#embed-sim-base');
  if (baseSel) {
    baseSel.innerHTML = rows.map((r, i) => {
      const label = (r.text || '(空)').slice(0, 22);
      return `<option value="${i}">#${i + 1} ${escapeHtml(label)}</option>`;
    }).join('');
    baseSel.value = '0';
  }
  renderEmbedSimilarityRows();

  const list = $('#embed-vectors');
  list.innerHTML = rows.map((row, idx) => `
    <article class="card card-border bg-base-100 p-4 space-y-2 embed-vec-card" data-idx="${idx}">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="min-w-0 flex items-center gap-2 flex-wrap">
          <span class="badge badge-xs badge-primary badge-soft tabular-nums">#${idx + 1}</span>
          <span class="text-sm font-medium truncate max-w-lg">${escapeHtml(row.text || '(空)')}</span>
          <span class="text-xs text-base-content/50 tabular-nums">${row.dimensions ? `${row.dimensions} 维` : 'base64'}${row.norm != null ? ` · L2=${row.norm.toFixed(4)}` : ''}</span>
        </div>
        <button type="button" class="btn btn-xs btn-ghost border border-base-300 embed-copy-vec">复制向量</button>
      </div>
      <div class="p-2.5 rounded-lg bg-base-200/70 border border-base-300 font-mono text-xs text-base-content/75 break-all">${escapeHtml(formatVectorPreview(row.embedding))}</div>
    </article>`).join('');

  list.querySelectorAll('.embed-copy-vec').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.closest('.embed-vec-card').dataset.idx);
      const vec = rows[idx]?.embedding;
      copyText(JSON.stringify(vec), `已复制第 ${idx + 1} 条向量`);
    });
  });
}

$('#embed-sim-base').addEventListener('change', (e) => {
  state.embedSimBaseIdx = Number(e.target.value) || 0;
  renderEmbedSimilarityRows();
});

$('#embed-model').addEventListener('input', syncEmbedChips);
$('#embed-input').addEventListener('input', syncEmbedLineCount);
$('#embed-split-lines').addEventListener('change', syncEmbedLineCount);
$('#embed-input').addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    $('#btn-embed-run').click();
  }
});

$$('#embed-chips .embed-chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    $('#embed-model').value = btn.dataset.model;
    syncEmbedChips();
  });
});

$('#btn-embed-sample').addEventListener('click', () => {
  $('#embed-input').value = [
    '海边阳光明媚的一天',
    '阳光、金色的沙滩与轻柔的海浪',
    'Sunny day at the beach with ocean waves',
    '量子比特与量子纠缠的基础物理原理',
  ].join('\n');
  $('#embed-split-lines').checked = true;
  syncEmbedLineCount();
});

$('#btn-embed-clear').addEventListener('click', () => {
  $('#embed-input').value = '';
  $('#embed-form-error').hidden = true;
  syncEmbedLineCount();
});

$('#btn-embed-copy-json').addEventListener('click', () => {
  if (state.latestEmbedding) copyText(JSON.stringify(state.latestEmbedding, null, 2), '已复制完整 JSON');
});

$('#btn-embed-run').addEventListener('click', async () => {
  const errEl = $('#embed-form-error');
  const raw = $('#embed-input').value;
  const splitLines = $('#embed-split-lines').checked;
  const inputs = splitLines
    ? raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    : (raw.trim() ? [raw.trim()] : []);
  if (inputs.length === 0) {
    errEl.textContent = '请输入至少一条待嵌入文本';
    errEl.hidden = false;
    return;
  }
  errEl.hidden = true;

  const payload = {
    model: $('#embed-model').value.trim() || 'cohere/embed-v5.0-pro',
    input: inputs.length === 1 ? inputs[0] : inputs,
    encoding_format: $('#embed-encoding').value,
  };
  const dim = $('#embed-dimensions').value;
  if (dim) payload.dimensions = Number(dim);
  const inputType = $('#embed-input-type').value;
  if (inputType) payload.inputType = inputType;

  const btn = $('#btn-embed-run');
  setBtnLoading(btn, true, '生成中…');
  try {
    const res = await api('/api/embeddings/generate', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    renderEmbeddingResult(res);
    toast(`已生成 ${res.data?.length || 0} 条向量`, 'ok');
  } catch (e) {
    if (e.message !== 'unauthorized') {
      errEl.textContent = e.message;
      errEl.hidden = false;
      toast(e.message, 'err');
    }
  } finally {
    setBtnLoading(btn, false);
  }
});

// ================= 6. 文档重排 =================
function syncRerankChips() {
  const val = ($('#rerank-model')?.value || '').trim();
  $$('#rerank-chips .rerank-chip').forEach((btn) => {
    const active = btn.dataset.model === val;
    btn.classList.toggle('btn-primary', active);
    btn.classList.toggle('btn-ghost', !active);
    btn.classList.toggle('border-base-300', !active);
  });
}

function syncRerankVersionUI() {
  const ver = $('#rerank-api-version')?.value || 'v2';
  const opts = $('#rerank-v1-opts');
  if (opts) opts.hidden = ver !== 'v1';
}

function parseRerankDocuments(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return { documents: [], hasObjects: false };
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) return { error: 'JSON 输入必须为数组' };
      const docs = parsed.filter((d) =>
        (typeof d === 'string' && d.trim()) || (d && typeof d === 'object' && !Array.isArray(d))
      );
      return { documents: docs, hasObjects: docs.some((d) => typeof d === 'object') };
    } catch (e) {
      return { error: `JSON 解析失败：${e.message}` };
    }
  }
  const docs = trimmed.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  return { documents: docs, hasObjects: false };
}

function syncRerankDocBadge() {
  const badge = $('#rerank-doc-badge');
  if (!badge) return;
  const parsed = parseRerankDocuments($('#rerank-docs').value);
  if (parsed.error) {
    badge.className = 'badge badge-xs badge-soft badge-error';
    badge.textContent = 'JSON 格式有误';
  } else if (parsed.hasObjects) {
    badge.className = 'badge badge-xs badge-soft badge-info tabular-nums';
    badge.textContent = `${parsed.documents.length} 条对象 · 自动 v1`;
  } else {
    badge.className = 'badge badge-xs badge-ghost tabular-nums';
    badge.textContent = `${parsed.documents.length} 条文档`;
  }
}

async function loadRerankModels() {
  syncRerankChips();
  syncRerankVersionUI();
  syncRerankDocBadge();
  if (state.rerankModelsLoaded) return;
  try {
    const r = await api('/api/rerank/models');
    const dl = $('#rerank-model-list');
    if (dl && Array.isArray(r.items)) {
      dl.innerHTML = r.items.map((m) =>
        `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name || m.id)}</option>`
      ).join('');
      state.rerankModelsLoaded = true;
    }
  } catch {}
}

function renderRerankResult(res) {
  state.latestRerank = res;
  $('#rerank-result').hidden = false;

  const rows = Array.isArray(res.results) ? res.results : [];
  const tokens = res.usage?.promptTokens;
  const cost = res.usage?.cost;
  const pills = [
    `模型 <strong class="font-mono">${escapeHtml(res.model)}</strong>`,
    `协议 <strong>${escapeHtml(res.apiVersion || 'v2')}</strong>`,
    `返回 / 总数 <strong>${rows.length} / ${res.totalDocuments ?? rows.length}</strong>`,
    tokens !== undefined ? `Tokens <strong>${tokens}</strong>` : null,
    res.searchUnits !== null && res.searchUnits !== undefined ? `Search Units <strong>${res.searchUnits}</strong>` : null,
    cost ? `费用 <strong>$${Number(cost).toFixed(6)}</strong>` : null,
    res.elapsedMs !== undefined ? `耗时 <strong>${res.elapsedMs} ms</strong>` : null,
  ].filter(Boolean);
  $('#rerank-summary-meta').innerHTML = pills.map((p) => `<span class="badge badge-sm badge-soft badge-neutral gap-1 tabular-nums">${p}</span>`).join('');

  const list = $('#rerank-list');
  if (rows.length === 0) {
    list.innerHTML = '<div class="card card-border bg-base-100 py-10 text-center text-sm text-base-content/55">上游未返回任何排序结果。</div>';
    return;
  }

  list.innerHTML = rows.map((row, idx) => {
    const score = Number(row.relevance_score ?? 0);
    const pct = Math.max(0, Math.min(100, score * 100));
    const isObj = row.document !== null && typeof row.document === 'object';
    const docText = isObj ? JSON.stringify(row.document, null, 2) : String(row.document ?? '');
    const barCls = score >= 0.7 ? 'progress-success' : score >= 0.4 ? 'progress-warning' : 'progress-neutral';
    const rankCls = row.rank === 1 ? 'badge-primary' : 'badge-soft badge-primary';
    return `
      <article class="card card-border bg-base-100 p-4 space-y-2.5 rerank-item" data-ridx="${idx}">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="badge badge-sm ${rankCls} font-display font-semibold tabular-nums">#${row.rank}</span>
            <span class="badge badge-xs badge-ghost tabular-nums">原文档 #${row.index + 1} (index=${row.index})</span>
          </div>
          <div class="flex items-center gap-2.5 min-w-[200px]">
            <progress class="progress ${barCls} flex-1 h-2 min-w-[100px]" value="${pct.toFixed(1)}" max="100"></progress>
            <span class="font-mono text-xs font-semibold tabular-nums w-14 text-right">${score.toFixed(4)}</span>
            <button type="button" class="btn btn-xs btn-ghost rerank-copy-doc">复制</button>
          </div>
        </div>
        <div class="p-3 rounded-lg bg-base-200/70 border border-base-300 text-xs leading-relaxed whitespace-pre-wrap break-words ${isObj ? 'font-mono text-base-content/80' : ''}">${escapeHtml(docText || '(空)')}</div>
      </article>`;
  }).join('');

  list.querySelectorAll('.rerank-copy-doc').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.closest('.rerank-item').dataset.ridx);
      const doc = rows[idx]?.document;
      const text = doc !== null && typeof doc === 'object' ? JSON.stringify(doc, null, 2) : String(doc ?? '');
      copyText(text, `已复制第 #${rows[idx].rank} 名文档内容`);
    });
  });
}

$('#rerank-model').addEventListener('input', syncRerankChips);
$$('#rerank-chips .rerank-chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    $('#rerank-model').value = btn.dataset.model;
    syncRerankChips();
  });
});
$('#rerank-api-version').addEventListener('change', syncRerankVersionUI);
$('#rerank-docs').addEventListener('input', syncRerankDocBadge);
$('#rerank-docs').addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    $('#btn-rerank-run').click();
  }
});

$('#btn-rerank-sample-text').addEventListener('click', () => {
  $('#rerank-query').value = '法国的首都是哪里？';
  $('#rerank-docs').value = [
    '内华达州的首府是卡森城。',
    '法国的首都是巴黎，以艺术、建筑与美食闻名世界。',
    '德国的首都是柏林，位于欧洲中部。',
    '巴黎圣母院坐落于塞纳河畔的西岱岛上。',
  ].join('\n');
  $('#rerank-api-version').value = 'v2';
  syncRerankVersionUI();
  syncRerankDocBadge();
});

$('#btn-rerank-sample-json').addEventListener('click', () => {
  $('#rerank-query').value = '法国的首都是哪里？';
  $('#rerank-docs').value = JSON.stringify([
    { title: 'Nevada', text: 'Carson City is the capital of Nevada.' },
    { title: 'France', text: 'Paris is the capital of France, renowned for art and cuisine.' },
    { title: 'Germany', text: 'Berlin is the capital of Germany.' },
  ], null, 2);
  $('#rerank-api-version').value = 'v1';
  $('#rerank-rank-fields').value = 'title, text';
  syncRerankVersionUI();
  syncRerankDocBadge();
});

$('#btn-rerank-clear').addEventListener('click', () => {
  $('#rerank-query').value = '';
  $('#rerank-docs').value = '';
  $('#rerank-form-error').hidden = true;
  syncRerankDocBadge();
});

$('#btn-rerank-copy-json').addEventListener('click', () => {
  if (state.latestRerank) copyText(JSON.stringify(state.latestRerank, null, 2), '已复制完整 JSON');
});

$('#btn-rerank-run').addEventListener('click', async () => {
  const errEl = $('#rerank-form-error');
  const query = $('#rerank-query').value.trim();
  if (!query) {
    errEl.textContent = '请输入查询文本（query）';
    errEl.hidden = false;
    $('#rerank-query').focus();
    return;
  }
  const parsed = parseRerankDocuments($('#rerank-docs').value);
  if (parsed.error) {
    errEl.textContent = parsed.error;
    errEl.hidden = false;
    return;
  }
  if (parsed.documents.length === 0) {
    errEl.textContent = '请输入至少一条候选文档';
    errEl.hidden = false;
    return;
  }
  errEl.hidden = true;

  const apiVersion = parsed.hasObjects ? 'v1' : $('#rerank-api-version').value;
  if (parsed.hasObjects && $('#rerank-api-version').value !== 'v1') {
    $('#rerank-api-version').value = 'v1';
    syncRerankVersionUI();
  }

  const payload = {
    model: $('#rerank-model').value.trim() || 'cohere/rerank-v5-pro',
    query,
    documents: parsed.documents,
    apiVersion,
  };
  const topN = $('#rerank-top-n').value;
  if (topN) payload.top_n = Number(topN);
  const maxTokens = $('#rerank-max-tokens').value;
  if (maxTokens) payload.max_tokens_per_doc = Number(maxTokens);
  if (apiVersion === 'v1') {
    const rankFields = $('#rerank-rank-fields').value.trim();
    if (rankFields) payload.rank_fields = rankFields;
    if ($('#rerank-return-docs').checked) payload.return_documents = true;
  }

  const btn = $('#btn-rerank-run');
  setBtnLoading(btn, true, '重排中…');
  try {
    const res = await api('/api/rerank/run', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    renderRerankResult(res);
    toast(`已完成重排，返回 ${res.results?.length || 0} 条结果`, 'ok');
  } catch (e) {
    if (e.message !== 'unauthorized') {
      errEl.textContent = e.message;
      errEl.hidden = false;
      toast(e.message, 'err');
    }
  } finally {
    setBtnLoading(btn, false);
  }
});

// ================= 7. 语音转写 =================
const MAX_TRANSCRIBE_BYTES = 70 * 1024 * 1024;

function fmtBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function fmtDuration(sec) {
  if (sec === null || sec === undefined || !Number.isFinite(Number(sec))) return '—';
  const total = Math.max(0, Number(sec));
  const m = Math.floor(total / 60);
  const s = total - m * 60;
  return m > 0 ? `${m}m ${s.toFixed(1)}s` : `${s.toFixed(2)}s`;
}

function fmtCueTime(seconds, sep = ':') {
  const safe = Math.max(0, Number(seconds) || 0);
  const totalMs = Math.round(safe * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  const pad2 = (x) => String(x).padStart(2, '0');
  const pad3 = (x) => String(x).padStart(3, '0');
  if (sep === ':') return `${h > 0 ? pad2(h) + ':' : ''}${pad2(m)}:${pad2(s)}.${pad3(ms)}`;
  return `${pad2(h)}:${pad2(m)}:${pad2(s)}${sep}${pad3(ms)}`;
}

function buildSubtitleClient(segments, fallbackText, duration, mode = 'srt') {
  const sep = mode === 'vtt' ? '.' : ',';
  const rows = Array.isArray(segments) && segments.length > 0
    ? segments
    : (fallbackText ? [{ start: 0, end: Number(duration) || 0, text: fallbackText }] : []);
  const cues = rows.map((seg, i) => {
    const hasSpk = seg.speaker !== undefined && seg.speaker !== null && seg.speaker !== '';
    const line = hasSpk ? `[${seg.speaker}] ${seg.text}` : seg.text;
    return `${i + 1}\n${fmtCueTime(seg.start, sep)} --> ${fmtCueTime(seg.end, sep)}\n${String(line || '').trim()}`;
  });
  return mode === 'vtt' ? `WEBVTT\n\n${cues.join('\n\n')}\n` : `${cues.join('\n\n')}\n`;
}

function downloadTextFile(filename, content, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function parseTranscribeVocab(raw) {
  return String(raw || '').split(/[\r\n,]+/).map((s) => s.trim()).filter(Boolean);
}

function syncTranscribeChips() {
  const val = ($('#transcribe-model')?.value || '').trim();
  $$('#transcribe-chips .transcribe-chip').forEach((btn) => {
    const active = btn.dataset.model === val;
    btn.classList.toggle('btn-primary', active);
    btn.classList.toggle('btn-ghost', !active);
    btn.classList.toggle('border-base-300', !active);
  });

  const isGoogle = val.toLowerCase().startsWith('google/');
  const hint = $('#transcribe-google-hint');
  if (hint) {
    hint.textContent = isGoogle ? 'google/* 生效' : '非 Google 透传/忽略';
    hint.className = `badge badge-xs ${isGoogle ? 'badge-soft badge-primary' : 'badge-ghost opacity-65'}`;
  }
}

function syncTranscribeModeUI() {
  const isSmart = ($('#transcribe-mode')?.value || '') === 'SMART';
  const wordCb = $('#transcribe-word-ts');
  const diarCb = $('#transcribe-diarization');
  const note = $('#transcribe-mode-note');
  if (wordCb) {
    if (isSmart) wordCb.checked = false;
    wordCb.disabled = isSmart;
  }
  if (diarCb) {
    if (isSmart) diarCb.checked = false;
    diarCb.disabled = isSmart;
  }
  if (note) note.hidden = !isSmart;
}

function syncTranscribeVocabCount() {
  const count = parseTranscribeVocab($('#transcribe-vocab')?.value).length;
  const el = $('#transcribe-vocab-count');
  if (!el) return;
  el.textContent = `${count} / 1000 词`;
  el.className = `badge badge-xs tabular-nums ${count > 1000 ? 'badge-soft badge-error' : count > 0 ? 'badge-soft badge-primary' : 'badge-ghost'}`;
}

async function loadTranscriptionModels() {
  syncTranscribeChips();
  syncTranscribeModeUI();
  syncTranscribeVocabCount();
  if (state.transcriptionModelsLoaded) return;
  try {
    const r = await api('/api/transcription/models');
    const dl = $('#transcribe-model-list');
    if (dl && Array.isArray(r.items)) {
      dl.innerHTML = r.items.map((m) => {
        const isLive = Array.isArray(m.tags) && m.tags.includes('websocket-transcription') && /live|realtime|streaming/i.test(m.id);
        const label = `${m.name || m.id}${isLive ? '（WebSocket 实时）' : ''}`;
        return `<option value="${escapeHtml(m.id)}">${escapeHtml(label)}</option>`;
      }).join('');
      state.transcriptionModelsLoaded = true;
    }
  } catch {}
}

function clearTranscribeFile() {
  if (state.transcriptionAudioUrl) {
    URL.revokeObjectURL(state.transcriptionAudioUrl);
    state.transcriptionAudioUrl = '';
  }
  state.transcriptionFile = null;
  const player = $('#transcribe-audio-player');
  if (player) player.removeAttribute('src');
  $('#transcribe-file').value = '';
  $('#transcribe-file-info').hidden = true;
  $('#btn-transcribe-clear-file').hidden = true;
}

function setTranscribeFile(file) {
  if (!file) return;
  if (file.size === 0) return toast('音频文件为空', 'err');
  if (file.size > MAX_TRANSCRIBE_BYTES) return toast('音频文件超过 70MB 限制', 'err');

  clearTranscribeFile();
  state.transcriptionFile = file;
  state.transcriptionAudioUrl = URL.createObjectURL(file);
  $('#transcribe-file-name').textContent = file.name || 'audio';
  $('#transcribe-file-mime').textContent = file.type || 'audio/auto';
  $('#transcribe-file-size').textContent = fmtBytes(file.size);
  $('#transcribe-audio-player').src = state.transcriptionAudioUrl;
  $('#transcribe-file-info').hidden = false;
  $('#btn-transcribe-clear-file').hidden = false;
  $('#transcribe-form-error').hidden = true;
}

function renderTranscriptionResult(res) {
  state.latestTranscription = res;
  $('#transcribe-result').hidden = false;

  const tokens = res.usage
    ? `${res.usage.promptTokens || 0} / ${res.usage.completionTokens || 0}`
    : null;
  const cost = res.usage?.cost;
  const pills = [
    `模型 <strong class="font-mono">${escapeHtml(res.model)}</strong>`,
    res.language ? `语言 <strong>${escapeHtml(res.language)}</strong>` : null,
    res.durationInSeconds !== null && res.durationInSeconds !== undefined
      ? `时长 <strong>${fmtDuration(res.durationInSeconds)}</strong>`
      : null,
    tokens ? `Tokens <strong>${tokens}</strong>` : null,
    cost ? `费用 <strong>$${Number(cost).toFixed(6)}</strong>` : null,
    res.elapsedMs !== undefined ? `耗时 <strong>${res.elapsedMs} ms</strong>` : null,
  ].filter(Boolean);
  $('#transcribe-summary-meta').innerHTML = pills.map((p) => `<span class="badge badge-sm badge-soft badge-neutral gap-1 tabular-nums">${p}</span>`).join('');

  const warnBox = $('#transcribe-warnings');
  const warnings = Array.isArray(res.warnings) ? res.warnings : [];
  if (warnings.length > 0) {
    warnBox.hidden = false;
    warnBox.textContent = warnings.map((w) => (typeof w === 'string' ? w : (w?.message || JSON.stringify(w)))).join('；');
  } else {
    warnBox.hidden = true;
  }

  const text = String(res.text || '');
  $('#transcribe-text-out').textContent = text || '（无转写文本）';
  $('#transcribe-char-count').textContent = `${text.length} 字符`;

  const segCard = $('#transcribe-segments-card');
  const segList = $('#transcribe-segments-list');
  const segs = Array.isArray(res.segments) ? res.segments : [];
  if (segs.length > 0) {
    segCard.hidden = false;
    $('#transcribe-segments-count').textContent = `${segs.length} 段`;
    segList.innerHTML = segs.map((seg) => {
      const hasSpk = seg.speaker !== undefined && seg.speaker !== null && seg.speaker !== '';
      return `
        <div class="flex items-start gap-2.5 px-3 py-2 rounded-lg bg-base-200/55 border border-base-300/70 text-xs leading-relaxed">
          <span class="font-mono text-[11px] text-base-content/55 shrink-0 tabular-nums pt-0.5">${fmtCueTime(seg.start)} → ${fmtCueTime(seg.end)}</span>
          ${hasSpk ? `<span class="badge badge-xs badge-soft badge-primary shrink-0">${escapeHtml(String(seg.speaker))}</span>` : ''}
          <span class="break-words flex-1">${escapeHtml(seg.text || '')}</span>
        </div>`;
    }).join('');
  } else {
    segCard.hidden = true;
    segList.innerHTML = '';
  }
}

$('#transcribe-model').addEventListener('input', syncTranscribeChips);
$$('#transcribe-chips .transcribe-chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    $('#transcribe-model').value = btn.dataset.model;
    syncTranscribeChips();
  });
});
$('#transcribe-mode').addEventListener('change', syncTranscribeModeUI);
$('#transcribe-vocab').addEventListener('input', syncTranscribeVocabCount);
$('#transcribe-vocab').addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    $('#btn-transcribe-run').click();
  }
});

const transcribeDropzone = $('#transcribe-dropzone');
transcribeDropzone.addEventListener('click', () => $('#transcribe-file').click());
transcribeDropzone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    $('#transcribe-file').click();
  }
});
transcribeDropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  transcribeDropzone.classList.add('dropzone-active');
});
transcribeDropzone.addEventListener('dragleave', () => transcribeDropzone.classList.remove('dropzone-active'));
transcribeDropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  transcribeDropzone.classList.remove('dropzone-active');
  const f = e.dataTransfer?.files?.[0];
  if (f) setTranscribeFile(f);
});
$('#transcribe-file').addEventListener('change', (e) => {
  const f = e.target.files?.[0];
  if (f) setTranscribeFile(f);
  e.target.value = '';
});
$('#btn-transcribe-clear-file').addEventListener('click', clearTranscribeFile);

$('#btn-transcribe-copy-text').addEventListener('click', () => {
  if (state.latestTranscription) copyText(state.latestTranscription.text || '', '已复制转写文本');
});
$('#btn-transcribe-copy-json').addEventListener('click', () => {
  if (state.latestTranscription) copyText(JSON.stringify(state.latestTranscription, null, 2), '已复制完整 JSON');
});
$('#btn-transcribe-dl-txt').addEventListener('click', () => {
  if (!state.latestTranscription) return;
  downloadTextFile('transcript.txt', state.latestTranscription.text || '');
});
$('#btn-transcribe-dl-srt').addEventListener('click', () => {
  const r = state.latestTranscription;
  if (!r) return;
  downloadTextFile('transcript.srt', buildSubtitleClient(r.segments, r.text, r.durationInSeconds, 'srt'));
});
$('#btn-transcribe-dl-vtt').addEventListener('click', () => {
  const r = state.latestTranscription;
  if (!r) return;
  downloadTextFile('transcript.vtt', buildSubtitleClient(r.segments, r.text, r.durationInSeconds, 'vtt'), 'text/vtt;charset=utf-8');
});

$('#btn-transcribe-run').addEventListener('click', async () => {
  const errEl = $('#transcribe-form-error');
  if (!state.transcriptionFile) {
    errEl.textContent = '请先选择或拖入一个音频文件';
    errEl.hidden = false;
    return;
  }
  const vocab = parseTranscribeVocab($('#transcribe-vocab').value);
  if (vocab.length > 1000) {
    errEl.textContent = `自定义词表最多支持 1000 个词条（当前 ${vocab.length} 个）`;
    errEl.hidden = false;
    return;
  }
  errEl.hidden = true;

  const form = new FormData();
  form.append('file', state.transcriptionFile);
  form.append('model', $('#transcribe-model').value.trim() || 'google/gemini-transcribe-1');
  const mode = $('#transcribe-mode').value;
  if (mode) form.append('mode', mode);
  const langs = $('#transcribe-langs').value.trim();
  if (langs) form.append('languageCodes', langs);
  if ($('#transcribe-word-ts').checked) form.append('wordTimestamp', 'true');
  if ($('#transcribe-diarization').checked) form.append('diarization', 'true');
  if (vocab.length > 0) form.append('customVocabulary', JSON.stringify(vocab));

  const btn = $('#btn-transcribe-run');
  setBtnLoading(btn, true, '转写中…');
  try {
    const headers = {};
    if (state.token) headers['x-admin-token'] = state.token;
    const resp = await fetch('/api/transcription/run', { method: 'POST', headers, body: form });
    if (resp.status === 401) {
      toast('管理令牌无效或缺失，请点击右上角设置', 'err');
      openModal('modal-token');
      throw new Error('unauthorized');
    }
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data?.error?.message || `HTTP ${resp.status}`);
    renderTranscriptionResult(data);
    toast(`转写完成（${(data.text || '').length} 字符）`, 'ok');
  } catch (e) {
    if (e.message !== 'unauthorized') {
      errEl.textContent = e.message;
      errEl.hidden = false;
      toast(e.message, 'err');
    }
  } finally {
    setBtnLoading(btn, false);
  }
});

// ================= 8. 运行日志 =================
const LEVEL_RANK = { debug: 0, info: 1, warn: 2, error: 3 };
const LOG_LEVEL_STYLE = {
  debug: 'text-neutral-content/50',
  info: 'text-emerald-400',
  warn: 'text-amber-300',
  error: 'text-rose-400',
};
const logState = {
  es: null,
  level: 'all',
  search: '',
  autoscroll: true,
  paused: false,
  buffer: [],
  entries: [],
  seen: new Set(),
};

function logMatches(entry) {
  if (logState.level !== 'all' && (LEVEL_RANK[entry.level] ?? 0) < LEVEL_RANK[logState.level]) {
    return false;
  }
  if (logState.search) {
    const q = logState.search.toLowerCase();
    const metaStr = entry.meta !== undefined ? JSON.stringify(entry.meta) : '';
    const hay = `${entry.scope || ''} ${entry.msg || ''} ${metaStr}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

function updateLogCounters() {
  const counts = { debug: 0, info: 0, warn: 0, error: 0 };
  let visible = 0;
  for (const e of logState.entries) {
    if (counts[e.level] !== undefined) counts[e.level]++;
    if (logMatches(e)) visible++;
  }
  $('#log-count-total').textContent = String(logState.entries.length);
  $('#log-count-debug').textContent = String(counts.debug);
  $('#log-count-info').textContent = String(counts.info);
  $('#log-count-warn').textContent = String(counts.warn);
  $('#log-count-error').textContent = String(counts.error);
  $('#log-visible-hint').textContent = `显示 ${visible} / ${logState.entries.length} 条${logState.paused ? `（已暂停，缓冲 ${logState.buffer.length} 条）` : ''}`;
}

function buildLogLineElement(entry) {
  const line = document.createElement('div');
  const lvlCls = LOG_LEVEL_STYLE[entry.level] || 'text-neutral-content';
  line.className = `flex items-baseline gap-2.5 py-0.5 px-1.5 rounded hover:bg-white/5 break-words ${entry.level === 'debug' ? 'opacity-75' : ''}`;
  line.dataset.level = entry.level;
  const t = new Date(entry.ts).toLocaleTimeString('zh-CN', { hour12: false });
  const meta = entry.meta !== undefined ? '  ' + JSON.stringify(entry.meta) : '';
  line.innerHTML =
    `<span class="text-neutral-content/45 shrink-0 tabular-nums">${t}</span>` +
    `<span class="w-11 shrink-0 font-semibold ${lvlCls}">${escapeHtml(String(entry.level || '').toUpperCase())}</span>` +
    `<span class="text-sky-300/90 shrink-0">[${escapeHtml(entry.scope || 'app')}]</span>` +
    `<span class="whitespace-pre-wrap flex-1 ${entry.level === 'error' ? 'text-rose-300' : 'text-neutral-content/90'}">${escapeHtml(entry.msg + meta)}</span>`;
  return line;
}

function rerenderLogConsole() {
  const console_ = $('#log-console');
  const visible = logState.entries.filter(logMatches);
  if (visible.length === 0) {
    console_.innerHTML = `<div class="py-12 text-center text-neutral-content/45">${logState.entries.length ? '当前筛选条件下暂无匹配日志' : '等待实时日志流…'}</div>`;
  } else {
    const frag = document.createDocumentFragment();
    for (const entry of visible) frag.appendChild(buildLogLineElement(entry));
    console_.innerHTML = '';
    console_.appendChild(frag);
    if (logState.autoscroll) console_.scrollTop = console_.scrollHeight;
  }
  updateLogCounters();
}

function appendLog(entry) {
  if (logState.seen.has(entry.id)) return;
  logState.seen.add(entry.id);
  if (logState.seen.size > 2000) logState.seen = new Set([...logState.seen].slice(-1500));

  if (logState.paused) {
    logState.buffer.push(entry);
    if (logState.buffer.length > 500) logState.buffer.shift();
    updateLogCounters();
    return;
  }

  logState.entries.push(entry);
  if (logState.entries.length > 1200) logState.entries.shift();

  const console_ = $('#log-console');
  if (logMatches(entry)) {
    const empty = console_.querySelector('.log-empty-placeholder');
    if (empty || console_.firstElementChild?.classList.contains('text-center')) console_.innerHTML = '';
    console_.appendChild(buildLogLineElement(entry));
    while (console_.childElementCount > 1200) console_.removeChild(console_.firstChild);
    if (logState.autoscroll) console_.scrollTop = console_.scrollHeight;
  }
  updateLogCounters();
}

function setLogConnectionBadge(connected) {
  const status = $('#log-status');
  const navDot = $('#nav-log-dot');
  if (connected) {
    status.className = 'badge badge-sm badge-soft badge-success gap-1.5';
    status.innerHTML = '<span class="inline-grid *:[grid-area:1/1]"><span class="status status-xs status-success animate-ping"></span><span class="status status-xs status-success"></span></span>实时连接';
    if (navDot) navDot.className = 'status status-success';
  } else {
    status.className = 'badge badge-sm badge-soft badge-warning gap-1.5';
    status.innerHTML = '<span class="status status-xs status-warning"></span>重连中…';
    if (navDot) navDot.className = 'status status-warning';
  }
}

function startLogStream() {
  if (logState.es) return;
  const console_ = $('#log-console');
  if (!logState.entries.length) {
    console_.innerHTML = '<div class="py-12 text-center text-neutral-content/45 log-empty-placeholder">正在连接 SSE 日志流…</div>';
  }
  const q = state.token ? `?token=${encodeURIComponent(state.token)}` : '';
  const es = new EventSource('/api/logs/stream' + q);
  logState.es = es;
  es.onopen = () => setLogConnectionBadge(true);
  es.onerror = () => setLogConnectionBadge(false);
  es.onmessage = (e) => { try { appendLog(JSON.parse(e.data)); } catch {} };
}

function stopLogStream() {
  if (logState.es) {
    logState.es.close();
    logState.es = null;
  }
}

$('#log-level').addEventListener('change', (e) => {
  logState.level = e.target.value;
  rerenderLogConsole();
});
$('#log-search').addEventListener('input', (e) => {
  logState.search = e.target.value.trim();
  rerenderLogConsole();
});
$('#log-autoscroll').addEventListener('change', (e) => {
  logState.autoscroll = e.target.checked;
});

$('#btn-log-pause').addEventListener('click', () => {
  logState.paused = !logState.paused;
  const btn = $('#btn-log-pause');
  btn.textContent = logState.paused ? '继续' : '暂停';
  btn.classList.toggle('btn-warning', logState.paused);
  btn.classList.toggle('btn-ghost', !logState.paused);
  if (!logState.paused && logState.buffer.length) {
    for (const item of logState.buffer) {
      logState.entries.push(item);
      if (logState.entries.length > 1200) logState.entries.shift();
    }
    logState.buffer = [];
    rerenderLogConsole();
  } else {
    updateLogCounters();
  }
});

$('#btn-log-copy').addEventListener('click', () => {
  const visible = logState.entries.filter(logMatches);
  if (!visible.length) return toast('当前没有可复制的日志', 'info');
  const text = visible.map((e) => {
    const t = new Date(e.ts).toISOString();
    const meta = e.meta !== undefined ? ' ' + JSON.stringify(e.meta) : '';
    return `${t} [${String(e.level).toUpperCase()}] [${e.scope}] ${e.msg}${meta}`;
  }).join('\n');
  copyText(text, `已复制 ${visible.length} 条日志`);
});

$('#btn-log-clear').addEventListener('click', () => {
  logState.entries = [];
  logState.buffer = [];
  logState.seen.clear();
  rerenderLogConsole();
});

// ================= 3.5 模型目录 =================
function fmtPricingBrief(pricing) {
  if (!pricing || typeof pricing !== 'object') return '—';
  const entries = Object.entries(pricing);
  if (entries.length === 0) return '—';
  const parts = entries.slice(0, 3).map(([k, v]) => {
    if (v === '0' || v === 0) return `${k}: $0`;
    return `${k}: ${String(v)}`;
  });
  return parts.join(' · ') + (entries.length > 3 ? ` +${entries.length - 3}` : '');
}

function getFilteredCatalogModels() {
  const models = state.catalogData?.models || [];
  const q = state.catalogSearch.trim().toLowerCase();
  return models.filter((m) => {
    if (state.catalogFilterType !== 'all' && m.type !== state.catalogFilterType) return false;
    if (state.catalogFilterSupported === 'supported' && !m.supported) return false;
    if (state.catalogFilterSupported === 'unsupported' && m.supported) return false;
    if (state.catalogFilterFree === 'active' && !m.freeCredit) return false;
    if (state.catalogFilterFree === 'removed' && m.freeCredit) return false;
    if (state.catalogFilterEnabled === 'enabled' && !m.enabled) return false;
    if (state.catalogFilterEnabled === 'disabled' && m.enabled) return false;
    if (q) {
      const hay = `${m.id} ${m.type}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderCatalogStats(data) {
  const s = data?.stats || { total: 0, activeFreeCredit: 0, supported: 0, enabled: 0, inModelList: 0, manualOnly: 0 };
  const cards = [
    { label: '目录总数', value: s.total, desc: `已启用 ${s.enabled} 个`, accent: 'text-base-content' },
    { label: 'Free 活跃', value: s.activeFreeCredit, desc: `已移出 ${Math.max(0, s.total - s.activeFreeCredit)} 个`, accent: 'text-primary' },
    { label: '网关支持', value: s.supported, desc: `暂不支持 ${Math.max(0, s.total - s.supported)} 个`, accent: 'text-success' },
    { label: '在 /v1/models', value: s.inModelList, desc: '目录下已对外暴露', accent: 'text-info' },
    { label: '手工独有', value: s.manualOnly, desc: '仅在模型参数中配置', accent: 'text-base-content/75' },
  ];
  $('#catalog-stats').innerHTML = cards.map((c) => `
    <div class="card card-border bg-base-100 shadow-xs">
      <div class="stat px-4 py-3.5">
        <div class="stat-title text-xs">${c.label}</div>
        <div class="stat-value font-display text-2xl font-semibold tabular-nums mt-0.5 ${c.accent}">${c.value}</div>
        <div class="stat-desc text-[11px] mt-1">${c.desc}</div>
      </div>
    </div>`).join('');
  $('#nav-badge-catalog').textContent = String(s.total);
}

function syncCatalogTypeOptions(models) {
  const sel = $('#catalog-filter-type');
  const prev = state.catalogFilterType;
  const counts = new Map();
  for (const m of models || []) counts.set(m.type, (counts.get(m.type) || 0) + 1);
  const types = [...counts.keys()].sort();
  sel.innerHTML = `<option value="all">全部类型（${(models || []).length}）</option>`
    + types.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}（${counts.get(t)}）</option>`).join('');
  if (prev !== 'all' && !counts.has(prev)) {
    state.catalogFilterType = 'all';
    sel.value = 'all';
  } else {
    sel.value = prev;
  }
}

function renderCatalog() {
  const data = state.catalogData;
  if (!data) return;
  renderCatalogStats(data);
  syncCatalogTypeOptions(data.models);

  $('#catalog-meta-source').textContent = data.source || '未同步';
  $('#catalog-meta-date').textContent = data.lastSyncDate ? `名单日期 ${data.lastSyncDate}` : '—';
  $('#catalog-meta-updated').textContent = data.updatedAt ? `更新于 ${fmtTime(data.updatedAt)}` : '—';

  const errEl = $('#catalog-error-banner');
  if (data.catalogError) {
    errEl.textContent = `目录文件损坏（apply 与启停写入已锁定）：${data.catalogError}`;
    errEl.hidden = false;
  } else {
    errEl.hidden = true;
  }

  const manualBanner = $('#catalog-manual-banner');
  const manualList = data.manualOnlyModels || [];
  if (manualList.length > 0) {
    $('#catalog-manual-text').textContent = `手工独有模型（仅在「模型参数」页配置，不在同步目录中，共 ${manualList.length} 个）：${manualList.slice(0, 8).join('、')}${manualList.length > 8 ? '…' : ''}`;
    manualBanner.hidden = false;
  } else {
    manualBanner.hidden = true;
  }

  const total = (data.models || []).length;
  const rows = getFilteredCatalogModels();
  $('#catalog-visible-count').textContent = `显示 ${rows.length} / ${total}`;
  $('#catalog-empty').hidden = total > 0;
  $('#catalog-no-match').hidden = total === 0 || rows.length > 0;

  const body = $('#catalog-body');
  body.innerHTML = rows.map((m) => `
    <tr class="hover:bg-base-200/55 transition-colors">
      <td>
        <div class="font-mono text-xs font-medium break-all">${escapeHtml(m.id)}</div>
        <div class="flex flex-wrap gap-1 mt-0.5">
          ${m.inModelList ? '<span class="badge badge-xs badge-soft badge-info">/v1/models</span>' : ''}
          ${m.hasParams ? '<span class="badge badge-xs badge-soft badge-secondary">含默认参数</span>' : ''}
        </div>
      </td>
      <td><span class="badge badge-xs badge-ghost font-mono">${escapeHtml(m.type)}</span></td>
      <td>
        ${m.supported
          ? '<span class="badge badge-xs badge-soft badge-success">支持</span>'
          : '<span class="badge badge-xs badge-ghost text-base-content/55">暂不支持</span>'}
      </td>
      <td>
        ${m.freeCredit
          ? '<span class="badge badge-xs badge-soft badge-primary">活跃</span>'
          : '<span class="badge badge-xs badge-soft badge-warning">已移出</span>'}
      </td>
      <td class="font-mono text-[11px] text-base-content/70 max-w-[260px] truncate" title="${escapeHtml(m.pricing ? JSON.stringify(m.pricing) : '')}">${escapeHtml(fmtPricingBrief(m.pricing))}</td>
      <td class="text-[11px] font-mono text-base-content/65 whitespace-nowrap tabular-nums">
        <div>${escapeHtml(m.firstSeen || '—')}</div>
        <div class="opacity-65">${escapeHtml(m.lastSeen || '—')}</div>
      </td>
      <td class="text-center">
        <input type="checkbox" class="toggle toggle-success toggle-sm catalog-toggle" data-model-id="${escapeHtml(m.id)}" ${m.enabled ? 'checked' : ''} aria-label="启用或停用模型" />
      </td>
    </tr>`).join('');

  body.querySelectorAll('.catalog-toggle').forEach((chk) => {
    chk.addEventListener('change', async () => {
      const id = chk.dataset.modelId;
      const enabled = chk.checked;
      chk.disabled = true;
      try {
        await api('/api/models/catalog/enabled', {
          method: 'PATCH',
          body: JSON.stringify({ id, enabled }),
        });
        toast(`已${enabled ? '启用' : '停用'} ${id}`, 'ok');
        await loadCatalog(true);
      } catch (err) {
        chk.checked = !enabled;
        if (err.message !== 'unauthorized') toast(err.message, 'err');
      } finally {
        chk.disabled = false;
      }
    });
  });
}

async function loadCatalog(silent = false) {
  try {
    const data = await api('/api/models/catalog');
    state.catalogData = data;
    renderCatalog();
  } catch (err) {
    if (!silent && err.message !== 'unauthorized') toast(err.message, 'err');
  }
}

async function bulkToggleFilteredCatalog(enabled) {
  const rows = getFilteredCatalogModels();
  if (rows.length === 0) return toast('当前筛选结果为空', 'warn');
  const ok = await confirmDialog({
    title: enabled ? '批量启用筛选模型' : '批量停用筛选模型',
    message: `确定要将当前筛选出的 ${rows.length} 个模型全部${enabled ? '启用' : '停用'}吗？`,
    confirmText: enabled ? '全部启用' : '全部停用',
    variant: enabled ? 'primary' : 'warning',
  });
  if (!ok) return;
  try {
    const r = await api('/api/models/catalog/enabled', {
      method: 'PATCH',
      body: JSON.stringify({ ids: rows.map((m) => m.id), enabled }),
    });
    toast(`已${enabled ? '启用' : '停用'} ${r.updatedIds?.length || 0} 个模型`, 'ok');
    await loadCatalog(true);
  } catch (err) {
    if (err.message !== 'unauthorized') toast(err.message, 'err');
  }
}

$('#btn-catalog-refresh').addEventListener('click', () => loadCatalog());
$('#btn-catalog-enable-filtered').addEventListener('click', () => bulkToggleFilteredCatalog(true));
$('#btn-catalog-disable-filtered').addEventListener('click', () => bulkToggleFilteredCatalog(false));
$('#catalog-filter-type').addEventListener('change', (e) => { state.catalogFilterType = e.target.value; renderCatalog(); });
$('#catalog-filter-supported').addEventListener('change', (e) => { state.catalogFilterSupported = e.target.value; renderCatalog(); });
$('#catalog-filter-free').addEventListener('change', (e) => { state.catalogFilterFree = e.target.value; renderCatalog(); });
$('#catalog-filter-enabled').addEventListener('change', (e) => { state.catalogFilterEnabled = e.target.value; renderCatalog(); });
$('#catalog-search').addEventListener('input', (e) => {
  state.catalogSearch = e.target.value;
  $('#catalog-search-clear').classList.toggle('hidden', !state.catalogSearch);
  renderCatalog();
});
$('#catalog-search-clear').addEventListener('click', () => {
  state.catalogSearch = '';
  $('#catalog-search').value = '';
  $('#catalog-search-clear').classList.add('hidden');
  renderCatalog();
});
$('#btn-catalog-reset-filter').addEventListener('click', () => {
  state.catalogFilterType = 'all';
  state.catalogFilterSupported = 'all';
  state.catalogFilterFree = 'all';
  state.catalogFilterEnabled = 'all';
  state.catalogSearch = '';
  $('#catalog-filter-supported').value = 'all';
  $('#catalog-filter-free').value = 'all';
  $('#catalog-filter-enabled').value = 'all';
  $('#catalog-search').value = '';
  $('#catalog-search-clear').classList.add('hidden');
  renderCatalog();
});

// ================= 7.5 语音合成 =================
async function loadSpeechModels() {
  if (state.speechModelsLoaded) return;
  try {
    const r = await api('/api/speech/models');
    const items = r.items || [];
    $('#speech-model-list').innerHTML = items.map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name || m.id)}</option>`).join('');
    state.speechModelsLoaded = true;
  } catch {}
}

$$('.speech-chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    $('#speech-model').value = btn.dataset.model;
    $$('.speech-chip').forEach((b) => {
      const active = b === btn;
      b.classList.toggle('btn-primary', active);
      b.classList.toggle('btn-ghost', !active);
      b.classList.toggle('border', !active);
      b.classList.toggle('border-base-300', !active);
    });
  });
});

$('#btn-speech-sample').addEventListener('click', () => {
  $('#speech-text').value = '你好，这是通过 Vercel AI Gateway 语音合成接口生成的测试音频。';
});

$('#btn-speech-run').addEventListener('click', async () => {
  const errEl = $('#speech-form-error');
  const model = $('#speech-model').value.trim();
  const text = $('#speech-text').value.trim();
  const voice = $('#speech-voice').value.trim();
  const outputFormat = $('#speech-format').value;
  const speedRaw = $('#speech-speed').value.trim();
  const instructions = $('#speech-instructions').value.trim();

  if (!text) {
    errEl.textContent = '请输入待合成文本';
    errEl.hidden = false;
    return;
  }
  errEl.hidden = true;

  const payload = { model, text, outputFormat };
  if (voice) payload.voice = voice;
  if (speedRaw) payload.speed = Number(speedRaw);
  if (instructions) payload.instructions = instructions;

  const btn = $('#btn-speech-run');
  setBtnLoading(btn, true, '合成中…');
  try {
    const r = await api('/api/speech/generate', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const binStr = atob(r.audioBase64);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
    const blob = new Blob([bytes], { type: r.mediaType || 'audio/mpeg' });
    if (state.speechAudioUrl) URL.revokeObjectURL(state.speechAudioUrl);
    state.speechAudioUrl = URL.createObjectURL(blob);

    $('#speech-audio-player').src = state.speechAudioUrl;
    const dl = $('#btn-speech-download');
    dl.href = state.speechAudioUrl;
    dl.download = `speech.${r.format || 'mp3'}`;
    const sizeKb = (r.bytes / 1024).toFixed(1);
    const metaBadges = [
      `<span class="badge badge-sm badge-soft badge-primary font-mono">${escapeHtml(r.model)}</span>`,
      `<span class="badge badge-sm badge-ghost">${escapeHtml(r.format || 'mp3')} · ${sizeKb} KB</span>`,
      `<span class="badge badge-sm badge-ghost tabular-nums">${r.elapsedMs} ms</span>`,
    ];
    if (r.usage?.cost != null) metaBadges.push(`<span class="badge badge-sm badge-soft badge-success tabular-nums">${fmtMoney(r.usage.cost)}</span>`);
    $('#speech-summary-meta').innerHTML = metaBadges.join('');
    $('#speech-result').hidden = false;
    toast('语音合成完成', 'ok');
  } catch (err) {
    errEl.textContent = err.message;
    errEl.hidden = false;
    if (err.message !== 'unauthorized') toast(err.message, 'err');
  } finally {
    setBtnLoading(btn, false);
  }
});

$('#debug-toggle').addEventListener('change', async (e) => {
  try {
    const r = await api('/api/debug', { method: 'PUT', body: JSON.stringify({ debug: e.target.checked }) });
    toast('Debug 模式已' + (r.debug ? '开启' : '关闭'), 'ok');
  } catch (err) {
    toast(err.message, 'err');
    e.target.checked = !e.target.checked;
  }
});

async function loadDebugState() {
  try {
    const r = await api('/api/debug');
    $('#debug-toggle').checked = r.debug;
  } catch {}
}

// ================= 全局初始化与数据加载 =================
async function loadAll() {
  try {
    const [stats, keysRes, settings] = await Promise.all([
      api('/api/stats'),
      api('/api/keys'),
      api('/api/settings'),
    ]);
    renderStats(stats);
    state.keys = keysRes.items || [];
    renderKeys();
    $('#strategy').value = settings.strategy;
    state.settings = settings;
    renderSearchSettings(settings.search);
    if (!state.paramsDirty) {
      hydrateParamCardsFromSettings(settings);
    }
    renderParamCards();
  } catch (e) {
    if (e.message !== 'unauthorized') toast(e.message, 'err');
  }
}

(async function init() {
  initThemeSwitcher();
  updateEndpointsUI();
  await loadMeta();
  if (state.meta.requiresAdminToken && !state.token) {
    openModal('modal-token');
  }

  const hashView = location.hash.replace(/^#/, '');
  if (hashView && VIEWS[hashView]) {
    switchView(hashView, false);
  } else {
    switchView('keys', false);
  }

  await loadAll();
  loadDebugState();
  // 静默拉取代理 Key 与模型目录数量用于侧栏角标
  api('/api/proxy-keys').then((r) => {
    state.pkeys = r.items || [];
    $('#nav-badge-pkeys').textContent = String(state.pkeys.length);
    if (state.activeView === 'pkeys') renderProxyKeysAll();
  }).catch(() => {});
  api('/api/models/catalog').then((d) => {
    state.catalogData = d;
    $('#nav-badge-catalog').textContent = String(d?.stats?.total ?? 0);
    if (state.activeView === 'catalog') renderCatalog();
  }).catch(() => {});
})();
