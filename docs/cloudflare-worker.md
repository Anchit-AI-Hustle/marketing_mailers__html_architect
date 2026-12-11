# Running the API handlers on Cloudflare Workers

The Vercel handlers in `api/ai/` run unchanged on a Cloudflare Worker.

- `worker.js` is the Worker entry. It serves the static app from the ASSETS binding and routes `/api/ai/generate` and `/api/ai/image` into the existing handlers through a small Node-style req/res adapter.
- `wrangler.jsonc` holds the Worker name, the assets binding with `run_worker_first` on `/api/*`, the Workers AI binding, and the variables that point the handlers at the free Workers AI models.
- The handlers still call `https://api.openai.com/v1/chat/completions` and `/v1/images/generations`. `worker.js` intercepts those two URLs and answers them from Workers AI (`llama-3.3-70b-instruct-fp8-fast` for text, `flux-1-schnell` for images), so no paid provider key is needed. The Pollinations fallback in `api/ai/image.js` still applies if Workers AI fails.

Health check: `GET /api/health` returns the active models.
