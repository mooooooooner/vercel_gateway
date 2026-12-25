import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function listen(server) {
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve(addr.port);
    });
    server.on('error', reject);
  });
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

async function waitForServer(url, proc, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error(`网关提前退出 exitCode=${proc.exitCode}`);
    try {
      const res = await fetch(`${url}/healthz`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error('等待网关启动超时');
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

test('Speech/TTS、Search/Fetch 与 Video 异步端到端协议验证（Mock 上游）', async (t) => {
  const calls = [];
  const fakeMp3 = Buffer.from('ID3FAKE_MP3_BYTES_1234');
  const fakeMp4 = Buffer.from('FAKE_MP4_STREAM_PAYLOAD');

  const mockUpstream = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const raw = await readBody(req);
    let json = null;
    try { json = raw ? JSON.parse(raw) : null; } catch {}
    calls.push({ method: req.method, pathname: url.pathname, search: url.search, headers: req.headers, body: json });

    if (url.pathname === '/v4/ai/speech-model' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        audio: fakeMp3.toString('base64'),
        mediaType: 'audio/mpeg',
        warnings: [],
        providerMetadata: { gateway: { cost: '0.001' } },
      }));
    }

    if (url.pathname === '/v1/chat/completions' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        id: 'chatcmpl-mock',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }));
    }

    if (url.pathname === '/v4/ai/video-model/start' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        status: 'pending',
        operation: { id: 'op-123', provider: 'klingai' },
      }));
    }

    if (url.pathname === '/v4/ai/video-model/status' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        status: 'completed',
        videos: [{ url: '/v4/ai/video-model/content?token=secret-tok-1' }],
      }));
    }

    if (url.pathname === '/v4/ai/video-model/content' && req.method === 'GET') {
      if (req.headers.authorization) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'must not send Authorization header' }));
      }
      if (url.searchParams.get('token') !== 'secret-tok-1') {
        res.writeHead(403);
        return res.end('bad token');
      }
      res.writeHead(200, { 'Content-Type': 'video/mp4' });
      return res.end(fakeMp4);
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'mock 404 ' + url.pathname } }));
  });

  const mockPort = await listen(mockUpstream);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vgw-cap-'));
  // 写入两个上游 Key，验证异步视频 status 固定走创建任务时的那一个 Key
  fs.writeFileSync(path.join(dataDir, 'keys.json'), JSON.stringify([
    { id: 'k1', key: 'vck_key_one', name: 'one', enabled: true, status: 'ok', requests: 0, failures: 0, balance: 10 },
    { id: 'k2', key: 'vck_key_two', name: 'two', enabled: true, status: 'ok', requests: 0, failures: 0, balance: 10 },
  ], null, 2));
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({
    strategy: 'round-robin',
    modelParams: {
      'fish-audio/s3-pro-free': { voice: 'default-voice' },
    },
    modelEnabled: {},
    search: { model: 'zai/glm-5.2', provider: 'perplexity', maxResults: 5 },
  }, null, 2));

  const gwPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${gwPort}`;
  const proc = spawn(process.execPath, ['src/server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(gwPort),
      DATA_DIR: dataDir,
      ADMIN_TOKEN: 'adm-tok',
      PROXY_API_KEYS: '',
      UPSTREAM_PROXY_URL: '',
      GATEWAY_BASE_URL: `http://127.0.0.1:${mockPort}/v1`,
      HTTPS_KEY_FILE: '',
      HTTPS_CERT_FILE: '',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  t.after(async () => {
    if (proc.exitCode === null) {
      proc.kill('SIGTERM');
      await new Promise((r) => proc.once('exit', r));
    }
    mockUpstream.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await waitForServer(baseUrl, proc);

  // 1) OpenAI 兼容 POST /v1/audio/speech（合并默认 voice，返回音频字节）
  const speechRes = await fetch(`${baseUrl}/v1/audio/speech`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'fish-audio/s3-pro-free', input: 'hello world', response_format: 'mp3' }),
  });
  assert.equal(speechRes.status, 200);
  assert.equal(speechRes.headers.get('content-type'), 'audio/mpeg');
  assert.deepEqual(Buffer.from(await speechRes.arrayBuffer()), fakeMp3);
  const speechCall = calls.at(-1);
  assert.equal(speechCall.pathname, '/v4/ai/speech-model');
  assert.equal(speechCall.headers['ai-model-id'], 'fish-audio/s3-pro-free');
  assert.equal(speechCall.headers['ai-speech-model-specification-version'], '4');
  assert.equal(speechCall.body.text, 'hello world');
  assert.equal(speechCall.body.voice, 'default-voice');
  assert.equal(speechCall.body.outputFormat, 'mp3');

  // 2) 后台调试 POST /api/speech/generate
  const dbgSpeech = await fetch(`${baseUrl}/api/speech/generate`, {
    method: 'POST',
    headers: { Authorization: 'Bearer adm-tok', 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'fish-audio/s3-pro-free', text: 'debug tts' }),
  });
  assert.equal(dbgSpeech.status, 200);
  const dbgSpeechJson = await dbgSpeech.json();
  assert.deepEqual(Buffer.from(dbgSpeechJson.audioBase64, 'base64'), fakeMp3);
  assert.equal(dbgSpeechJson.usage.cost, 0.001);

  // 3) AI SDK POST /v4/ai/speech-model
  const sdkSpeech = await fetch(`${baseUrl}/v4/ai/speech-model`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'ai-model-id': 'openai/tts-1',
      'ai-speech-model-specification-version': '4',
    },
    body: JSON.stringify({ text: 'sdk speech', voice: 'alloy' }),
  });
  assert.equal(sdkSpeech.status, 200);
  const sdkSpeechCall = calls.at(-1);
  assert.equal(sdkSpeechCall.headers['ai-model-id'], 'openai/tts-1');
  assert.equal(sdkSpeechCall.body.voice, 'alloy');

  // 4) Search: deepseek/search 别名（max_results → count）
  const dsSearch = await fetch(`${baseUrl}/v1/search`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'deepseek', query: 'vercel ai gateway', max_results: 3 }),
  });
  assert.equal(dsSearch.status, 200);
  const dsSearchCall = calls.at(-1);
  assert.equal(dsSearchCall.pathname, '/v1/chat/completions');
  assert.equal(dsSearchCall.body.tools[0].type, 'vercel:deepseek_search');
  assert.equal(dsSearchCall.body.tools[0].config.count, 3);

  // 5) Fetch: POST /v1/fetch 与 browserbase/fetch 别名改写
  const badFetch = await fetch(`${baseUrl}/v1/fetch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'ftp://invalid.example' }),
  });
  assert.equal(badFetch.status, 400);

  const okFetch = await fetch(`${baseUrl}/v1/fetch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://vercel.com/docs', provider: 'browserbase', format: 'markdown', allow_redirects: true }),
  });
  assert.equal(okFetch.status, 200);
  const fetchCall = calls.at(-1);
  assert.equal(fetchCall.body.tools[0].type, 'vercel:browserbase_fetch');
  assert.deepEqual(fetchCall.body.tools[0].config, {
    url: 'https://vercel.com/docs',
    format: 'markdown',
    allowRedirects: true,
  });

  const aliasFetch = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'deepseek/fetch',
      messages: [{ role: 'user', content: '请抓取 https://example.com/article 并总结' }],
    }),
  });
  assert.equal(aliasFetch.status, 200);
  const aliasFetchCall = calls.at(-1);
  assert.equal(aliasFetchCall.body.model, 'zai/glm-5.2');
  assert.equal(aliasFetchCall.body.tools[0].type, 'vercel:deepseek_fetch');
  assert.equal(aliasFetchCall.body.tools[0].config.url, 'https://example.com/article');

  // 6) Video 异步任务：提交 → 绑定原 Key 查询状态 → 无 Authorization 流式下载 content
  const createVid = await fetch(`${baseUrl}/v1/videos/generations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'idempotency-key': 'idem-abc-1' },
    body: JSON.stringify({ model: 'klingai/kling-4.0', prompt: 'sunrise lake', duration: 5 }),
  });
  assert.equal(createVid.status, 202);
  const vidJob = await createVid.json();
  assert.equal(vidJob.status, 'pending');
  const startCall = calls.at(-1);
  assert.equal(startCall.pathname, '/v4/ai/video-model/start');
  assert.equal(startCall.headers['idempotency-key'], 'idem-abc-1');
  assert.equal(startCall.headers['ai-model-id'], 'klingai/kling-4.0');
  const startAuth = startCall.headers.authorization;

  const statusRes = await fetch(`${baseUrl}/v1/videos/${vidJob.id}`);
  assert.equal(statusRes.status, 200);
  const statusJson = await statusRes.json();
  assert.equal(statusJson.status, 'completed');
  const statusCall = calls.at(-1);
  assert.equal(statusCall.pathname, '/v4/ai/video-model/status');
  // 必须使用创建任务时的同一个上游 Key！
  assert.equal(statusCall.headers.authorization, startAuth);

  // 下载内容时不可携带 Authorization 头
  const contentRes = await fetch(`${baseUrl}/v1/videos/content?token=secret-tok-1`);
  assert.equal(contentRes.status, 200);
  assert.equal(contentRes.headers.get('content-type'), 'video/mp4');
  assert.deepEqual(Buffer.from(await contentRes.arrayBuffer()), fakeMp4);
  assert.equal(calls.at(-1).headers.authorization, undefined);

  // 7) AI SDK 透传 /v4/ai/video-model/start → /status（绑定同一 Key）→ GET /content（无 Authorization）
  const sdkStart = await fetch(`${baseUrl}/v4/ai/video-model/start`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'ai-model-id': 'klingai/kling-4.0-flash',
      'ai-video-model-specification-version': '4',
    },
    body: JSON.stringify({ prompt: 'ocean waves' }),
  });
  assert.equal(sdkStart.status, 200);
  const sdkStartAuth = calls.at(-1).headers.authorization;
  const sdkStartJson = await sdkStart.json();

  const sdkStatus = await fetch(`${baseUrl}/v4/ai/video-model/status`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'ai-model-id': 'klingai/kling-4.0-flash',
      'ai-video-model-specification-version': '4',
    },
    body: JSON.stringify({ operation: sdkStartJson.operation }),
  });
  assert.equal(sdkStatus.status, 200);
  assert.equal(calls.at(-1).headers.authorization, sdkStartAuth);

  const sdkContent = await fetch(`${baseUrl}/v4/ai/video-model/content?token=secret-tok-1`);
  assert.equal(sdkContent.status, 200);
  assert.deepEqual(Buffer.from(await sdkContent.arrayBuffer()), fakeMp4);
  assert.equal(calls.at(-1).headers.authorization, undefined);

  // 8) GET /api/speech/models 返回内置免费 TTS 模型；空文本返回 400
  const badDbgSpeech = await fetch(`${baseUrl}/api/speech/generate`, {
    method: 'POST',
    headers: { Authorization: 'Bearer adm-tok', 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'fish-audio/s3-pro-free', text: '   ' }),
  });
  assert.equal(badDbgSpeech.status, 400);

  const speechModels = await (await fetch(`${baseUrl}/api/speech/models`, {
    headers: { Authorization: 'Bearer adm-tok' },
  })).json();
  assert.equal(speechModels.defaultModel, 'fish-audio/s3-pro-free');
  assert.ok(speechModels.items.some((m) => m.id === 'fish-audio/s3-pro-free'));
});
