import { createApp } from './app.js';
import { setZone } from './time.js';

// Obsługa żądania /api/, wspólna dla Durable Object i paczki z bazą D1.
export async function respond(raw, request, env, setupCode) {
  setZone(env.APP_TZ || undefined);
  const url = new URL(request.url), h = name => request.headers.get(name) || '';
  const api = createApp({ raw, setupCode, loginLogDays: Number(env.LOGIN_LOG_DAYS) || 365 });
  const r = await api({
    method: request.method, path: url.pathname, query: url.searchParams, cookie: h('cookie'), site: h('sec-fetch-site'), type: h('content-type'), body: () => request.body,
    ip: h('cf-connecting-ip'), ua: h('user-agent'), secure: url.protocol === 'https:',
  });
  return new Response(r.body, { status: r.status, headers: r.headers });
}
