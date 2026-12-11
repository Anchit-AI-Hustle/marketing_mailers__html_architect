// Worker entry for marketing-mailers-html-architect.
// Serves the static Mailer Architect app from ASSETS and runs the repo's
// existing Vercel-style handlers (/api/ai/generate, /api/ai/image) on Cloudflare.
// The handlers are unchanged: they keep their own prompts, provider cascade and
// response shapes. Two shims make that possible:
//   1. a Node-style req/res adapter around the Workers Request/Response
//   2. a fetch interceptor that answers api.openai.com calls from Workers AI,
//      so no paid provider key is needed.

import generateHandler from './api/ai/generate.js';
import imageHandler from './api/ai/image.js';

const TEXT_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const IMAGE_MODEL = '@cf/black-forest-labs/flux-1-schnell';

let ENV = null;

// The handlers read process.env at call time, so keep one process object and
// swap its env per request.
globalThis.process = globalThis.process || {};
globalThis.process.env = globalThis.process.env || {};

const realFetch = globalThis.fetch.bind(globalThis);

function jsonResponse(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { 'content-type': 'application/json' }
  });
}

// Workers AI behind an OpenAI-compatible surface
globalThis.fetch = async function patchedFetch(input, init) {
  const url = typeof input === 'string' ? input : (input && input.url) || '';

  if (url.indexOf('https://api.openai.com/v1/chat/completions') === 0) {
    let body = {};
    try { body = JSON.parse((init && init.body) || '{}'); } catch (e) { body = {}; }
    let messages = (body.messages || []).map(function (m) {
      return { role: m.role, content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) };
    });
    if (body.response_format && body.response_format.type === 'json_object') {
      const idx = messages.findIndex(function (m) { return m.role === 'system'; });
      const note = '\n\nIMPORTANT: Reply with a single valid JSON object only. No markdown fences, no commentary before or after it.';
      if (idx >= 0) messages[idx] = { role: 'system', content: messages[idx].content + note };
      else messages.unshift({ role: 'system', content: note.trim() });
    }
    try {
      const out = await ENV.AI.run(TEXT_MODEL, {
        messages: messages,
        max_tokens: Math.min(Number(body.max_tokens) || 2048, 4096),
        temperature: typeof body.temperature === 'number' ? body.temperature : 0.7
      });
      let text = out && (out.response !== undefined ? out.response : out.result);
      if (typeof text !== 'string') text = JSON.stringify(text === undefined ? '' : text);
      return jsonResponse({
        id: 'cf-workers-ai',
        object: 'chat.completion',
        model: TEXT_MODEL,
        choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
        usage: {}
      }, 200);
    } catch (e) {
      return jsonResponse({ error: { message: 'workers_ai_failed: ' + String((e && e.message) || e) } }, 502);
    }
  }

  if (url.indexOf('https://api.openai.com/v1/images/generations') === 0) {
    let body = {};
    try { body = JSON.parse((init && init.body) || '{}'); } catch (e) { body = {}; }
    const prompt = String(body.prompt || '').slice(0, 2000);
    try {
      const out = await ENV.AI.run(IMAGE_MODEL, { prompt: prompt, steps: 4 });
      const b64 = out && (out.image || out.result || out);
      if (typeof b64 !== 'string' || !b64) throw new Error('no_image_returned');
      return jsonResponse({ created: Math.floor(Date.now() / 1000), data: [{ b64_json: b64 }] }, 200);
    } catch (e) {
      return jsonResponse({ error: { message: 'workers_ai_image_failed: ' + String((e && e.message) || e) } }, 502);
    }
  }

  return realFetch(input, init);
};

// Node-style req/res adapter
async function runHandler(handler, request) {
  const url = new URL(request.url);
  const headers = {};
  request.headers.forEach(function (v, k) { headers[k.toLowerCase()] = v; });
  const query = {};
  url.searchParams.forEach(function (v, k) { query[k] = v; });

  let bodyText = '';
  if (request.method !== 'GET' && request.method !== 'HEAD') bodyText = await request.text();
  let parsedBody = bodyText;
  if (bodyText) { try { parsedBody = JSON.parse(bodyText); } catch (e) { /* keep string */ } }

  const req = { method: request.method, headers: headers, query: query, url: request.url, body: parsedBody };

  const out = { status: 200, headers: {}, body: '' };
  const res = {
    setHeader: function (k, v) { out.headers[String(k).toLowerCase()] = v; return res; },
    status: function (code) { out.status = code; return res; },
    json: function (obj) {
      if (!out.headers['content-type']) out.headers['content-type'] = 'application/json';
      out.body = JSON.stringify(obj);
      return res;
    },
    send: function (data) { out.body = typeof data === 'string' ? data : JSON.stringify(data); return res; },
    end: function (data) { if (data !== undefined && data !== null) out.body = String(data); return res; }
  };

  await handler(req, res);
  return new Response(out.body || '', { status: out.status, headers: out.headers });
}

export default {
  async fetch(request, env) {
    ENV = env;
    globalThis.process.env = env;

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (path === '/api/ai/generate') return runHandler(generateHandler, request);
    if (path === '/api/ai/image') return runHandler(imageHandler, request);
    if (path === '/api/health') {
      return jsonResponse({ ok: true, text_model: TEXT_MODEL, image_model: IMAGE_MODEL, provider: 'workers-ai' }, 200);
    }

    return env.ASSETS.fetch(request);
  }
};
