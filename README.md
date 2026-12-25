# Vercel Gateway Manager

统一管理多个 **Vercel AI Gateway** 订阅 Key 的网关，同时是一个 **OpenAI 兼容**的代理服务，对多个 Key 做负载均衡与故障转移。

## 功能

- ✅ **批量添加 Key**：粘贴文本（换行 / 逗号 / 空格分隔），自动去重
- ✅ **删除 Key**：单个删除、勾选批量删除
- ✅ **自定义并发查询额度**：可设置并发数，批量刷新每个 Key 的余额
- ✅ **一键清理额度不足**：先刷新再自动删除「余额不足 / 失效」的 Key
- ✅ **激活选中 Key**：对勾选的 Key 调用 `zai/glm-5.2` 发送极短测试消息，触发上游激活
- ✅ **默认参数自定义**：以 JSON 配置注入 chat/completions 默认参数（可留空）
- ✅ **模型启用开关**：后台「模型参数」页为每个模型单独启用 / 停用，`/v1/models` 仅返回已配置且已启用的模型 id
- ✅ **Vercel 搜索 API**：支持 Perplexity / Exa / Tako / Browserbase / Parallel 五种内置搜索工具。`POST /v1/search` 或直接用 `model: "perplexity/search"` 别名调用 chat 接口；后台「模型参数」页可配默认底层模型、供应商与结果数
- ✅ **优雅前端**：Anthropic 官网风格（暖米色 + 陶土红 + 衬线标题）
- ✅ **负载均衡**：轮询 / 最少使用 / 余额优先 / 低额度优先 / 随机，失败自动切换下一个 Key
- ✅ **Debug 模式 + 实时日志**：前端「运行日志」选项卡通过 SSE 实时查看每次代理的 key 选择、上游状态、重试与异常；Debug 可在页面随时开关
- ✅ **图片生成**：管理后台「图片生成」选项卡，默认 `bytedance/seedream-5.0-pro`；可上传参考图走 `/v1/images/edits`，结果落盘到服务器并可回看历史
- ✅ **向量嵌入（Embeddings）**：支持 `cohere/embed-v5.0-pro` 等 Vercel Embedding 模型；兼容 OpenAI `/v1/embeddings` 与 Vercel AI SDK `@ai-sdk/gateway`（`/v4/ai/embedding-model`）；支持按模型注入默认参数（如 `dimensions`、`encoding_format`、`providerOptions`）、Cohere 参数映射、代理 Key tokens/cost 统计，并在管理后台提供「向量嵌入」调试面板（含余弦相似度对比）
- ✅ **文档重排（Rerank）**：支持 `cohere/rerank-v5-pro`、`cohere/rerank-v5-fast`、`cohere/rerank-v3.5`、`voyage/rerank-3` 等 Vercel Reranking 模型；兼容 Cohere v1（`POST /v1/rerank`，支持对象文档 / `rank_fields` / `return_documents`）、Cohere v2（`POST /v2/rerank`）与 Vercel AI SDK `@ai-sdk/gateway`（`/v4/ai/reranking-model`）；支持按模型注入默认参数（`top_n`、`max_tokens_per_doc`、`providerOptions` 等）、代理 Key 用量统计，并在管理后台提供「文档重排」调试面板
- ✅ **语音转写（Transcription）**：支持 `google/gemini-transcribe-1` 等 Vercel Transcription 模型（最长 8 小时预录音频、词级时间戳、最多 8 人说话人分离、最多 1,000 个自定义词表、93 种语言）；兼容 OpenAI `POST /v1/audio/transcriptions`（`multipart/form-data` 与 JSON，`json` / `verbose_json` / `text` / `srt` / `vtt`）与 Vercel AI SDK `@ai-sdk/gateway`（`/v{3,4}/ai/transcription-model`）；支持按模型注入默认参数与代理 Key 用量统计，并在管理后台提供「语音转写」调试面板
- ✅ **代理 Key 管理**：后台「代理 Key」选项卡在线增删 / 启停客户端调用 `/v1` / `/v2` 用的 Key（支持随机生成、完整 Key 复制）；按 Key 统计聊天、嵌入、重排与语音转写接口的消耗（tokens + 上游返回的美元 cost）与缓存命中率（`cached_tokens / prompt_tokens`），统计持久化到 `data/proxy-keys.json`

## 快速开始

```bash
npm install
cp .env.example .env      # Windows: copy .env.example .env
# 编辑 .env，至少设置 ADMIN_TOKEN 和 PROXY_API_KEYS
npm start
```

打开 http://localhost:8787 进入管理后台。

> 需要 Node.js ≥ 18.17（使用内置 `fetch`）。

## 环境变量（.env）

| 变量 | 说明 |
| --- | --- |
| `PORT` | 服务端口，默认 `8787` |
| `ADMIN_TOKEN` | 管理后台 / `/api` 接口令牌。留空则无鉴权 |
| `MAINTAIN_TOKEN` | 可选：模型目录维护专用令牌，仅允许访问 `GET /api/models/catalog` 与 `POST /api/models/sync`。需同时设置 `ADMIN_TOKEN` 才具备最小权限隔离 |
| `PROXY_API_KEYS` | 客户端调用 `/v1` 所需的 Key，逗号分隔多个。**启动时会自动迁移进 `data/proxy-keys.json`**，之后在后台「代理 Key」页管理即可，改 `.env` 不再需要重启。留空且后台也无 Key 则不校验 |
| `GATEWAY_BASE_URL` | 上游地址，默认 `https://ai-gateway.vercel.sh/v1` |
| `GATEWAY_CREDITS_URL` | 额度查询地址，默认 `https://ai-gateway.vercel.sh/v1/credits` |
| `LOW_BALANCE_THRESHOLD` | 判定额度不足的阈值（美元），默认 `0.01` |
| `DEBUG` | Debug 模式（`1/true/on`）。记录每次代理的详细过程，可在前端随时开关 |

## 作为 OpenAI 代理使用

把任意 OpenAI SDK 的 `base_url` 指向本服务的 `/v1`，`api_key` 用 `PROXY_API_KEYS` 里配置的值：

```python
from openai import OpenAI
client = OpenAI(base_url="http://localhost:8787/v1", api_key="sk-your-proxy-key")
resp = client.chat.completions.create(
    model="openai/gpt-4o-mini",
    messages=[{"role": "user", "content": "你好"}],
)
print(resp.choices[0].message.content)
```

网关会自动从可用的 Vercel Key 池中挑选一个转发；某个 Key 失败（401/402/429/5xx）会自动切换到下一个。支持 `stream: true` 流式透传。

### 支持的端点

- `POST /v1/chat/completions`（负载均衡 + 注入默认参数 + 流式）
- `POST /v1/completions`
- `POST /v1/embeddings`（支持 `cohere/embed-v5.0-pro` 等模型，注入默认参数 + 用量/费用统计）
- `POST /v1/rerank`（Cohere v1 重排协议，支持 `cohere/rerank-v5-pro` 等模型、对象文档、`rank_fields`、`return_documents`）
- `POST /v2/rerank`（Cohere v2 重排协议，适配 Cohere v2 SDK 与 REST 调用）
- `POST /v1/audio/transcriptions`（OpenAI 兼容语音转写接口，内部转为 Vercel AI Gateway `/v4/ai/transcription-model`，支持 `google/gemini-transcribe-1` 等模型）
- `POST /v1/audio/speech`（OpenAI 兼容语音合成 TTS 接口，内部转为 Vercel AI Gateway `/v4/ai/speech-model`，返回音频字节流，支持 `fish-audio/s3-pro-free`、`openai/tts-1`、`inworld/inworld-tts-2`、`elevenlabs/eleven-flash-v2` 等模型）
- `POST /v1/videos` / `POST /v1/videos/generations`、`GET /v1/videos/:id`、`GET /v1/videos/content?token=...`（异步视频生成 REST 封装，底层走 `/v4/ai/video-model/start`、`/status` 与无鉴权流式 `/content`，状态查询自动绑定创建任务时的上游 Key）
- `POST /v{1,2,3,4}/ai/embedding-model`、`/v{1,2,3,4}/ai/reranking-model`、`/v{3,4}/ai/transcription-model`、`/v{1,2,3,4}/ai/speech-model`、`/v{1,2,3,4}/ai/video-model`（含 `/start`、`/status`、`GET /content`）、`/v{1,2,3,4}/ai/language-model`（Vercel AI SDK `@ai-sdk/gateway` 原生协议）
- `POST /v1/images/generations`
- `POST /v1/images/edits`
- `POST /v1/search`（Vercel 内置搜索工具封装，支持 `perplexity` / `exa` / `tako` / `browserbase` / `parallel` / `deepseek`）
- `POST /v1/fetch`（Vercel 内置网页抓取工具封装，支持 `browserbase` / `deepseek`，上游同样经由 Chat Completions server tools 执行，无独立直连上游 REST 端点）
- `GET  /v1/models`（返回后台「模型参数」已配置模型 ∪ `model-catalog.json` 中受支持且启用的模型，再按 `modelEnabled` 过滤；上游不可用时回退内置定义与目录元数据）

### Vercel Embedding 模型（如 `cohere/embed-v5.0-pro`）

1. **OpenAI 兼容接口（`POST /v1/embeddings`）**：

```python
from openai import OpenAI

client = OpenAI(base_url="http://localhost:8787/v1", api_key="sk-your-proxy-key")
resp = client.embeddings.create(
    model="cohere/embed-v5.0-pro",
    input=["Sunny day at the beach", "海边阳光明媚的一天"],
    dimensions=1024,  # Embed 5 Pro 支持 256~2048，未传时默认 2048
)
print(len(resp.data[0].embedding), resp.usage.prompt_tokens)
```

- 传给 `cohere/*` 模型的 `providerOptions.cohere`（如 `{"cohere": {"inputType": "search_document"}}`）会原样透传；若客户端在顶层传 `input_type` / `inputType` / `truncate` / `embedding_type` / `output_dimension` / `texts`，网关也会自动归一化为 Vercel AI Gateway 所需字段。
- 在后台「模型参数」页添加 `cohere/embed-v5.0-pro` 并配置默认 `dimensions`、`encoding_format` 或 `providerOptions` 后，不仅会在 `GET /v1/models` 中返回，还会在调用 `/v1/embeddings` 时自动补全未传字段。

2. **Vercel AI SDK（`@ai-sdk/gateway`）**：

```typescript
import { embed, createGateway } from 'ai';

const gateway = createGateway({
  baseURL: 'http://localhost:8787/v4/ai',
  apiKey: 'sk-your-proxy-key',
});

const result = await embed({
  model: gateway.embeddingModel('cohere/embed-v5.0-pro'),
  value: 'Sunny day at the beach',
});
```

### Vercel Rerank 模型（如 `cohere/rerank-v5-pro`）

1. **Cohere v2 SDK / REST 接口（`POST /v2/rerank`）**：

```python
import cohere

co = cohere.ClientV2(
    api_key="sk-your-proxy-key",
    base_url="http://localhost:8787",
)

resp = co.rerank(
    model="cohere/rerank-v5-pro",
    query="What is the capital of France?",
    documents=[
        "Carson City is the capital of Nevada.",
        "The capital of France is Paris.",
        "Berlin is the capital of Germany.",
    ],
    top_n=2,
)
print(resp.results)
```

2. **Cohere v1 接口（`POST /v1/rerank`，支持对象文档、`rank_fields`、`return_documents`）**：

```bash
curl http://localhost:8787/v1/rerank \
  -H "Authorization: Bearer sk-your-proxy-key" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "cohere/rerank-v5-pro",
    "query": "What is the capital of France?",
    "documents": [
      { "title": "Nevada", "text": "Carson City is the capital of Nevada." },
      { "title": "France", "text": "Paris is the capital of France." }
    ],
    "rank_fields": ["title", "text"],
    "return_documents": true,
    "top_n": 2
  }'
```

- 兼容常见别名参数（`topN` / `top_k` / `topK` → `top_n`、`maxTokensPerDoc` → `max_tokens_per_doc`、`returnDocuments` → `return_documents`、`rankFields` → `rank_fields`）。
- 在后台「模型参数」页添加 `cohere/rerank-v5-pro` 并配置默认 `top_n`、`max_tokens_per_doc` 或 `providerOptions` 后，不仅会在 `GET /v1/models` 中返回（`type: "reranking"`），还会在 `/v1/rerank`、`/v2/rerank` 与 `@ai-sdk/gateway` 请求中自动补全未传字段。

3. **Vercel AI SDK（`@ai-sdk/gateway`）**：

```typescript
import { rerank, createGateway } from 'ai';

const gateway = createGateway({
  baseURL: 'http://localhost:8787/v4/ai',
  apiKey: 'sk-your-proxy-key',
});

const result = await rerank({
  model: gateway.rerankingModel('cohere/rerank-v5-pro'),
  query: 'What is the capital of France?',
  documents: [
    'Carson City is the capital of Nevada.',
    'The capital of France is Paris.',
  ],
  topN: 2,
});
```

### Vercel 语音转写模型（如 `google/gemini-transcribe-1`）

由于 Vercel AI Gateway 上游不提供 OpenAI 风格的 `/v1/audio/transcriptions`，而是使用 `/v4/ai/transcription-model` JSON 协议，本网关同时兼容两种调用方式：

1. **OpenAI 兼容接口（`POST /v1/audio/transcriptions`，支持 `multipart/form-data` 与 JSON）**：

```python
from openai import OpenAI

client = OpenAI(base_url="http://localhost:8787/v1", api_key="sk-your-proxy-key")
with open("meeting.mp3", "rb") as f:
    resp = client.audio.transcriptions.create(
        model="google/gemini-transcribe-1",
        file=f,
        language="zh-CN",
        response_format="verbose_json",
    )
print(resp.text)
```

```bash
curl http://localhost:8787/v1/audio/transcriptions \
  -H "Authorization: Bearer sk-your-proxy-key" \
  -F "model=google/gemini-transcribe-1" \
  -F "file=@meeting.mp3" \
  -F "mode=VERBATIM" \
  -F "diarization=true" \
  -F "word_timestamp=true" \
  -F "language_codes=zh-CN,en-US" \
  -F "custom_vocabulary=Vercel,Gemini" \
  -F "response_format=verbose_json"
```

- `response_format` 支持 `json`（默认）、`verbose_json`、`text`、`srt`、`vtt`。
- JSON 请求可直接传 `{"model": "google/gemini-transcribe-1", "audio": "<base64 或 data URL>", "mediaType": "audio/mpeg", "providerOptions": {"google": {"mode": "SMART"}}}`。
- 在后台「模型参数」页添加 `google/gemini-transcribe-1` 并配置默认 `mode`、`diarization`、`wordTimestamp`、`languageCodes`、`customVocabulary` 或 `providerOptions` 后，不仅会在 `GET /v1/models` 中返回（`type: "transcription"`），还会在调用时自动合并未传字段（客户端传入的字段始终优先）。
- 注意：Gemini 的 `SMART` 模式不支持同时开启 `wordTimestamp` 与 `diarization`；说话人分离支持最多 8 人（≤15 分钟音频）；`customVocabulary` 最多 1,000 个词条。

2. **Vercel AI SDK（`@ai-sdk/gateway`）**：

```typescript
import { experimental_transcribe as transcribe } from 'ai';
import { createGateway } from '@ai-sdk/gateway';
import { readFile } from 'node:fs/promises';

const gateway = createGateway({
  baseURL: 'http://localhost:8787/v4/ai',
  apiKey: 'sk-your-proxy-key',
});

const result = await transcribe({
  model: gateway.transcriptionModel('google/gemini-transcribe-1'),
  audio: await readFile('meeting.mp3'),
  providerOptions: {
    google: {
      mode: 'VERBATIM',
      diarization: true,
      languageCodes: ['zh-CN'],
      customVocabulary: ['Vercel', 'AI Gateway'],
    },
  },
});
console.log(result.text);
```

### Vercel 搜索 API（Perplexity / Exa / Tako / Browserbase / Parallel）

Vercel AI Gateway 的搜索是 Chat Completions 里的 server tool（`vercel:perplexity_search` 等），上游执行搜索后返回基于实时结果的回答。本网关提供两种更简单的用法：

**① 模型别名**：直接把 model 写成 `<供应商>/search`，任何 OpenAI SDK 都能用：

```python
resp = client.chat.completions.create(
    model="perplexity/search",  # 也可 exa/search、tako/search、browserbase/search、parallel/search
    messages=[{"role": "user", "content": "搜一下 Vercel AI Gateway 并用一句话总结"}],
)
print(resp.choices[0].message.content)
```

网关会自动改写为「后台配置的底层对话模型 + 搜索工具」，最后一条用户消息作为搜索 query。

**② 便捷端点 `POST /v1/search`**：

```json
{
  "query": "latest AI news",
  "provider": "perplexity",
  "model": "zai/glm-5.2",
  "instructions": "用中文回答",
  "max_results": 5,
  "recency_filter": "week",
  "domain_filter": ["reuters.com"],
  "stream": false,
  "config": { "max_tokens_per_page": 2048 }
}
```

- `provider` 可选 `perplexity`（默认）/ `exa` / `tako` / `browserbase` / `parallel`；`parallel` 的必填字段是 objective，这里统一用 `query` 传入即可
- `max_results` 按供应商自动映射（exa / browserbase 映射为 `num_results`）；`domain_filter` 映射为 perplexity 的 `search_domain_filter` 或 exa 的 `include_domains`
- `config` 可透传各供应商的原生 config 字段（与便捷字段合并，优先级更高）
- 返回标准 chat completions 响应；`stream: true` 时为 SSE 流式
- 搜索请求计入代理 Key 用量统计；计费按上游搜索工具费率（如 Perplexity $5/千次请求）

客户端也可以完全绕过以上封装，直接在 `/v1/chat/completions` 的 `tools` 里携带 `vercel:*_search` server tool（网关原样透传）：

```json
{
  "model": "anthropic/claude-sonnet-5",
  "messages": [{ "role": "user", "content": "Summarize Vercel AI Gateway in one sentence." }],
  "tools": [{ "type": "vercel:perplexity_search", "config": { "query": "Vercel AI Gateway", "max_results": 1 } }]
}
```

默认底层模型 / 供应商 / 结果数在后台「模型参数」页顶部的「搜索 API」卡片配置，也可通过 `PUT /api/settings` 的 `search` 字段设置。

## 管理 API（需 `x-admin-token` 或 `Authorization: Bearer <ADMIN_TOKEN>`）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/stats` | 概览统计 |
| GET/PUT | `/api/settings` | 负载策略、按模型默认参数（`modelParams`）、模型启用开关（`modelEnabled`）与搜索 API 默认配置（`search`） |
| GET | `/api/models/catalog` | 模型目录对账视图（支持 `ADMIN_TOKEN` 或 `MAINTAIN_TOKEN`） |
| POST | `/api/models/sync` | 模型目录幂等同步（`dryRun` / `apply` / 安全阀 / 审计，支持 `ADMIN_TOKEN` 或 `MAINTAIN_TOKEN`） |
| PATCH | `/api/models/catalog/enabled` | 单个或批量启停目录模型 `{ id \| ids, enabled }`（仅 `ADMIN_TOKEN`） |
| GET | `/api/speech/models` | 获取可用 Speech / TTS 模型列表 |
| POST | `/api/speech/generate` | 后台调试语音合成 `{ model?, text, voice?, outputFormat?, speed?, instructions? }` |
| GET | `/api/keys` | Key 列表（脱敏） |
| POST | `/api/keys` | 批量添加 `{ text, namePrefix? }` |
| POST | `/api/keys/delete` | 批量删除 `{ ids }` |
| DELETE | `/api/keys/:id` | 删除单个 |
| PATCH | `/api/keys/:id` | 启用/停用/改名 |
| POST | `/api/keys/refresh` | 刷新额度 `{ concurrency, ids? }` |
| POST | `/api/keys/activate` | 激活选中 Key：对每个 key 用 `zai/glm-5.2` 发测试消息 `{ ids, concurrency? }` |
| POST | `/api/keys/prune` | 清理额度不足 `{ threshold?, concurrency? }` |
| GET | `/api/proxy-keys` | 代理 Key 列表（脱敏）+ 每个 Key 的用量统计与缓存命中率 |
| POST | `/api/proxy-keys` | 批量添加 `{ text?, namePrefix?, generate? }`，`generate: n` 随机生成 n 个 |
| POST | `/api/proxy-keys/delete` | 批量删除 `{ ids }` |
| DELETE | `/api/proxy-keys/:id` | 删除单个 |
| PATCH | `/api/proxy-keys/:id` | 启用/停用/改名 |
| POST | `/api/proxy-keys/reset-stats` | 用量统计清零 `{ ids? }`（留空清零全部） |
| GET | `/api/proxy-keys/:id/reveal` | 查看完整 Key（用于复制给客户端） |
| GET | `/api/logs` | 拉取最近日志 |
| GET | `/api/logs/stream` | 实时日志（SSE，令牌用 `?token=` 传递） |
| GET/PUT | `/api/debug` | 查询 / 开关 Debug 模式 `{ debug }` |
| POST | `/api/images/generate` | 生成图片并保存 `{ prompt, model?, size?, n?, references? }`；有参考图时走 `/images/edits` |
| GET | `/api/images` | 生成历史列表 |
| GET | `/api/images/:id/file` | 读取已保存图片 `?index=` |
| DELETE | `/api/images/:id` | 删除一条历史及其文件 |
| GET | `/api/embeddings/models` | 获取可用 Embedding 模型列表（优先从上游 `/models` 拉取并合并内置目录） |
| POST | `/api/embeddings/generate` | 调试生成向量 `{ model?, input, dimensions?, encoding_format?, inputType? }` |
| GET | `/api/rerank/models` | 获取可用 Rerank 模型列表（优先从上游 `/models` 拉取并合并内置目录） |
| POST | `/api/rerank/run` | 调试文档重排 `{ model?, query, documents, top_n?, max_tokens_per_doc?, apiVersion?, rank_fields?, return_documents? }` |
| GET | `/api/transcription/models` | 获取可用 Transcription 模型列表（优先从上游 `/models` 拉取并合并内置目录） |
| POST | `/api/transcription/run` | 调试语音转写（`multipart/form-data` 或 JSON `{ model?, audio, mediaType?, mode?, diarization?, wordTimestamp?, languageCodes?, customVocabulary?, providerOptions? }`） |

### 模型目录维护接口（`GET /api/models/catalog` & `POST /api/models/sync`）

供定时任务幂等同步上游模型目录（落盘于 `<DATA_DIR>/model-catalog.json`，持久化审计日志位于 `<DATA_DIR>/model-sync-audit.jsonl`），**不会修改 `settings.json` 中的 `modelParams` 或已有 `modelEnabled` 开关**。

- **鉴权**：支持 `Authorization: Bearer <token>`、`x-maintain-token` 或 `x-admin-token`。配置 `MAINTAIN_TOKEN` 后，持有该令牌仅能访问这两个端点，无法访问 Key 管理、代理 Key 或系统设置接口。
- **合并语义（固定，不接受调用方覆盖）**：
  - 新模型：写入目录，`enabled: true`，记录 `firstSeen` / `lastSeen`；**不往 `modelParams` 写入空对象 `{}`**。
  - 已有模型：仅更新 `type` / `pricing` / `lastSeen` / `freeCredit` / `supported`，保留原 `firstSeen` 与 `enabled`；若曾被标为 `freeCredit: false` 后重新出现，计入 `restored`。
  - 名单中消失的活跃模型：不删除、不动参数，仅将 `freeCredit` 置为 `false` 并在 `removed` 中报告。
  - 网关暂不支持的类型（如 `evaluation` / `realtime` / `extraction` / `unknown`）：照常登记并标 `supported: false`，不进入 `/v1/models`（除非手工配置在 `modelParams` 中）；未来接入端点后动态转正，无需重新同步。
  - 当前已支持类型：`language`、`embedding`、`reranking` / `rerank`、`image`、`transcription`、`speech`、`video`。
  - `search` / `fetch` 类型仅放行 `src/search.js` 已内置的别名（`perplexity/search`、`exa/search`、`tako/search`、`browserbase/search`、`parallel/search`、`deepseek/search`、`browserbase/fetch`、`deepseek/fetch`）。
- **安全阀**：去重后 `models` 为空 / 少于 50 个，或单次 `removed` 占当前 `freeCredit !== false` 活跃模型的比例超过 20% 时，`apply` 返回 HTTP `422` 拒绝落盘；`dryRun: true` 仍返回 HTTP `200` 并附带 `blocked: true` 与 `warnings`。若磁盘上的 `model-catalog.json` 损坏，`apply` 返回 HTTP `500` 拒绝覆盖。
- **价格比较**：忽略键顺序，`"0.0000001"` 与 `"0.00000010"` 或数值 `0.0000001` 视为等价，`null` / `{}` / 缺省视为等价，避免误报 `priceChanged`。
- **示例**：

```bash
# 1. 对账查询当前目录
curl http://localhost:8787/api/models/catalog \
  -H "Authorization: Bearer $MAINTAIN_TOKEN"

# 2. 预演同步（不落盘、不写 apply 审计）
curl -X POST http://localhost:8787/api/models/sync \
  -H "Authorization: Bearer $MAINTAIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "source": "vercel-free-credit",
    "date": "2026-12-25",
    "dryRun": true,
    "models": [
      {
        "id": "tencent/hy4.1-flash",
        "type": "language",
        "pricing": { "input": "0.00000007", "output": "0.000000281" }
      }
    ]
  }'

# 3. 确认 diff 正常后将 dryRun 改为 false 执行 apply
```

## 数据存储

Key、代理 Key（含用量统计）、设置与图片生成历史以 JSON 明文保存在 `data/`（图片文件在 `data/images/`，已在 `.gitignore` 中）。请妥善保管服务器与 `data/` 目录访问权限。

可用 `DATA_DIR` 环境变量把数据目录指到别处。

## 用量统计说明

- 统计范围：聊天接口 `POST /v1/chat/completions`（含搜索/抓取别名改写）、`/v1/completions`、`/v1/messages`、`/v1/responses`、`/v1/search`、`/v1/fetch`，嵌入接口 `/v1/embeddings`、`/v{1,2,3,4}/ai/embedding-model`、`/v{1,2,3,4}/ai/language-model`，重排接口 `/v1/rerank`、`/v2/rerank`、`/v{1,2,3,4}/ai/reranking-model`，语音转写接口 `/v1/audio/transcriptions`、`/v{3,4}/ai/transcription-model`，语音合成接口 `/v1/audio/speech`、`/v{1,2,3,4}/ai/speech-model`，以及视频生成接口 `/v1/videos`、`/v1/videos/generations`、`/v{1,2,3,4}/ai/video-model`（含 `/start`）；图片不计入。
- 数据来源：上游响应的 `usage`、`meta.tokens` / `meta.billed_units`、`providerMetadata.google.usageMetadata` 与 `providerMetadata.gateway.cost` 字段。非流式直接解析 JSON；流式请求会在客户端未指定时注入 `stream_options.include_usage` 并旁路嗅探 SSE 尾块，兼容 OpenAI / Anthropic / Cohere / Google / AI SDK 字段命名。
- 缓存命中率 = `cached_tokens / prompt_tokens`（取 `prompt_tokens_details.cached_tokens` 或 `cache_read_input_tokens`）。
- 消耗 (USD) 取上游返回的 `usage.cost` 等字段，上游未返回时该列显示 `—`，tokens 统计不受影响。

## 说明

上游地址与额度接口做成了可配置项。若 Vercel 调整了路径或额度返回字段，改 `.env` 中的 `GATEWAY_BASE_URL` / `GATEWAY_CREDITS_URL` 即可，无需改代码。额度查询兼容 `balance` / `total_used` 等常见字段命名。
