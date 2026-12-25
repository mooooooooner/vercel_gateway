# vercel_gateway 模型维护接口改造计划

2026-12-24 云云核查后拟定；2026-12-25 完成源码审计并落地全部接口与后台视图（见文末「审计修正与落地记录」）。依据：GitHub moooooooon/vercel_gateway @ ed1822f（与服务器 /root/vercel_gateway 同版）源码核查；free credit 基线 281 个模型（2026-12-24 每日检查，workspace/goals/vercel-ai-gateway-free-credit/hidden_files/free-credit-models.md）。

## 一、现状（改造前基线）

已支持的协议端点（src/proxy.js）：
- language（129 个 free 模型）：/v1/chat/completions、/completions、/messages、/messages/count_tokens、/responses、AI SDK /v{1..4}/ai/language-model
- embedding（22）：/v1/embeddings、AI SDK embedding-model
- reranking（9）：/v1/rerank、/v2/rerank、AI SDK reranking-model
- image（27）：/v1/images/generations、/images/edits
- transcription（23）：/v1/audio/transcriptions、AI SDK transcription-model
- search：/v1/search + 5 个别名（perplexity/exa/tako/browserbase/parallel，底层为 Chat Completions + `vercel:*_search` server tool，不透出原始链接列表）
- 其他：GET /v1/models、GET /v{1..4}/ai/config

模型列表机制（关键）：/v1/models 只返回 settings.json 里 modelParams 中已配置且 modelEnabled 未关的模型（store.enabledModelIds）。也就是说「可用模型列表」= 后台手工维护的 modelParams 键集合。现有维护入口只有 PUT /api/settings 整对象替换 modelParams/modelEnabled（src/admin.js:110），风险：调用方必须先 GET 全量再回写，漏字段或并发覆盖会把手工调好的模型参数冲掉；也没有 diff、dry-run、审计。

## 二、free credit 能用但网关不支持的模型（71 个）

| 类型 | 数量 | 例子 | 缺的端点 | 建议优先级 |
|---|---|---|---|---|
| speech（TTS） | 25 | fish-audio/s3-pro-free（$0）、inworld/inworld-tts-2、elevenlabs/eleven-flash-v2、openai/tts-1 | POST /v1/audio/speech（OpenAI 兼容）+ AI SDK speech-model | P1：协议简单（文本进、音频流出），有 $0 模型 |
| evaluation | 22 | langchain/raven-1（$0）、liquid/d1.3-ultra、nace-ai/drex-max-v2 | 无标准协议，各家私有 | P3：先只登记不转发，等有实际用途 |
| realtime | 12 | openai/gpt-live-1.2、google/gemini-3.8-live、spacexai/grok-voice-3.0 | WebSocket 双向流 | P3：改造量最大，暂缓 |
| unknown（search/fetch 工具） | 9 | exa/search、perplexity/search、deepseek/search、browserbase/fetch 等 8 个 + alibaba/qwen3-vl-235b-a22b-instruct | 工具类 API，非模型端点 | P2：/v1/search 可考虑直连 exa/perplexity 工具模型替代现封装 |
| video | 2 | klingai/kling-4.0、kling-4.0-flash | 异步任务型（提交+轮询） | P2：$0.09/秒起，free credit 烧得快，先想清楚再接 |
| extraction | 1 | scaledown/extract-1 | 私有协议 | P3 |

支持类型合计 210 个（129+22+9+27+23），不支持 71 个。

## 三、改造目标

给云云（每日定时任务）一个专用、最小权限、幂等、可审计的模型目录同步接口，替代整对象 PUT /api/settings。每日流程：云云抓 free credit 名单 → 调同步接口 dry-run 看 diff → apply → 把新增/移除/价格变化汇报给主人。主人手工调的 modelParams 永不被同步冲掉。

## 四、接口设计（新增 src/model-sync.js，挂在 /api 下且先于 adminRouter 注册）

鉴权：复用 ADMIN_TOKEN，支持可选环境变量 MAINTAIN_TOKEN（仅允许下面两个端点，泄露了也动不了 key 管理、设置与目录启停；注意需同时设置 ADMIN_TOKEN 才能形成隔离）。

### 1) GET /api/models/catalog
返回当前目录全貌，供同步前对账：
```json
{ "models": [ { "id": "tencent/hy4-flash", "type": "language", "supported": true,
                "enabled": true, "inModelList": true, "hasParams": true,
                "freeCredit": true, "pricing": {...},
                "firstSeen": "2026-12-24", "lastSeen": "2026-12-24" } ],
  "manualOnlyModels": [], "stats": {...},
  "updatedAt": "...", "source": "free-credit-sync", "lastSyncDate": "2026-12-24" }
```

### 2) POST /api/models/sync
请求：
```json
{ "source": "vercel-free-credit", "date": "2026-12-25", "dryRun": true,
  "models": [ { "id": "tencent/hy4.1-flash", "type": "language",
                "pricing": {"input":"0.00000007","output":"0.000000281"} } ] }
```
合并语义（写死，不给调用方选项）：
- 新模型：加入目录，enabled=true，记录 firstSeen/lastSeen；**不往 `modelParams` 写空对象 `{}`**（避免污染手工配置与后台卡片 UI）。
- 已有模型：只更新 type/pricing/lastSeen/freeCredit/supported；modelParams 与目录/设置启停状态一律不动；曾移除后回归的模型计入 `restored` 并保留原 `firstSeen`。
- 名单里消失的活跃模型：不删除、不动参数，只把 freeCredit 置 false 并在 diff 里报 removed；是否禁用由主人决定。
- 类型为网关不支持的（evaluation/realtime/extraction/unknown 等）：照样登记进目录并标 supported=false，但不进 /v1/models，等端点接好动态转正。
- 安全阀：去重后 models 为空/少于 50 个，或单次 removed 超过当前活跃（freeCredit !== false）目录 20% 时拒绝 apply（HTTP 422）；dry-run 不受限但返回 `blocked: true` 与 `warnings`。目录文件损坏时拒绝 apply（HTTP 500）。
响应：`{ added:[], restored:[], removed:[], priceChanged:[{id,from,to}], typeChanged:[{id,from,to}], unchanged:n, applied:bool, dryRun:bool, blocked:bool, warnings:[], counts:{} }`。

### 数据落盘
新增 `<DATA_DIR>/model-catalog.json`（遵循 `config.dataDir`，原子写）：`{ updatedAt, source, lastSyncDate, models: { [id]: {type, pricing, freeCredit, supported, enabled, firstSeen, lastSeen} } }`。
`store.enabledModelIds` 为：`modelParams 键 ∪ 目录中动态判定 supported 且 enabled !== false 的模型`，再按 `settings.modelEnabled` 过滤。`store.setSettings` 在整对象替换 `modelEnabled` 时保留仅存在于目录的开关，避免后台保存参数时误删。

### 审计
每次 apply 同时写入 `logger`（内存环缓冲 + stdout）并追加持久化 JSONL `<DATA_DIR>/model-sync-audit.jsonl`：时间、actor、source、date、added/restored/removed/priceChanged/typeChanged 数量与 id 列表。dry-run 不落盘、不写 apply 审计。

## 五、实施步骤

1. `src/model-catalog.js`：目录读写 + 规范化价格比较 + 合并纯函数 `mergeCatalog` + 安全阀 + JSONL 审计（无 `store.js` 循环依赖）。
2. `src/model-sync.js`：两个端点 + `maintainOrAdminAuth`（时序安全比较，挂载在 `adminRouter` 之前）。
3. `src/store.js`：`enabledModelIds` 纳入目录；`setSettings` 保留目录独有 `modelEnabled`；`setModelEnabledMany` 供后台启停。
4. `src/config.js` / `.env.example`：`MAINTAIN_TOKEN`（可选）。
5. `README.md`：补接口说明与 curl 示例（注：`doc.md` 为 Vercel 官方图片生成文档摘录，不作本项目接口文档改动）。
6. `tests/model-sync.test.js` & `tests/capabilities.test.js`：单测 + 端到端 HTTP 集成测试（`npm test`）。

## 六、云云侧每日流程（接口上线后）

每日 10:20 检查照旧抓 free credit 名单；新增：拼 payload → POST sync dryRun → diff 正常则 apply → 汇报主人（新增/移除/调价 + 是否已同步进网关）。抓取失败或 diff 异常（removed 暴增）时不 apply，只汇报异常。基线文件保留作双保险对账。

## 七、审计修正与落地记录（2026-12-25）

已完成落地（除 git 提交外）：
- **模型目录维护接口**：`src/model-catalog.js`、`src/model-sync.js`、`MAINTAIN_TOKEN`、`data/model-catalog.json`、`data/model-sync-audit.jsonl`（修复了空 `{}` 占位冲突、`PUT /api/settings` 误抹目录 `modelEnabled`、`MAINTAIN_TOKEN` 挂载顺序、去重与活跃分母安全阀、价格规范化比较、损坏文件拒写与持久化审计）。
- **P1 Speech / TTS**：新增 `src/speech.js`，支持 `POST /v1/audio/speech`、`POST /v{1..4}/ai/speech-model`、`GET /api/speech/models`、`POST /api/speech/generate` 及后台「语音合成」调试页；`speech` 已纳入 `SUPPORTED_MODEL_TYPES`（25 个模型自动转正）。
- **P2 Search / Fetch**：核实 Vercel AI Gateway 上游无独立直连 `/v1/search` 或 `/v1/fetch` REST 端点，全部以 Chat Completions server tools（`vercel:*_search` / `vercel:*_fetch`）执行；已补齐 `deepseek/search`、`browserbase/fetch`、`deepseek/fetch` 别名改写及 `POST /v1/fetch`。
- **P2 Video 异步任务**：新增 `src/video.js`，支持 `POST /v1/videos` / `POST /v1/videos/generations`、`GET /v1/videos/:id`、`GET /v1/videos/content?token=...` 与 AI SDK `/v{1..4}/ai/video-model`（含 `/start`、`/status`、`/content`），支持 `idempotency-key` 透传、创建 Key 绑定状态查询及无鉴权防 SSRF 流式下载；`video` 已纳入 `SUPPORTED_MODEL_TYPES`（2 个模型自动转正）。
- **后台「模型目录」视图**：新增 `PATCH /api/models/catalog/enabled`（仅 `ADMIN_TOKEN`）与前端「模型目录」页，支持按类型 / 支持状态 / Free Credit / 启停 / 关键词筛选及单条或批量启停。

仍暂缓（P3）：
- `evaluation`（22）、`realtime`（12，WebSocket 双向流）、`extraction`（1）以及上游归为 `unknown` 的非内置工具/未分类模型（如 `alibaba/qwen3-vl-235b-a22b-instruct` 归类问题）。
