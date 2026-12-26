import { DurableObject } from 'cloudflare:workers';
import { createApp } from './app.js';
import { openDb } from './db-cloudflare.js';
import { setZone } from './time.js';

const DAY = 86_400_000;

// Jeden obiekt trzyma całą bazę firmy i obsługuje wszystkie żądania /api/.
export class KartaGodzin extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      setZone(env.APP_TZ || undefined);
      this.app = await createApp({ db: openDb(ctx.storage), adminPassword: env.ADMIN_PASSWORD, loginLogDays: Number(env.LOGIN_LOG_DAYS) || 365 });
      if (await ctx.storage.getAlarm() === null) await ctx.storage.setAlarm(Date.now() + DAY);
    });
  }

  async alarm() {
    this.app.cleanup();
    await this.ctx.storage.setAlarm(Date.now() + DAY);
  }

  async fetch(request) {
    const url = new URL(request.url), h = name => request.headers.get(name) || '';
    const r = await this.app.api({
      method: request.method, path: url.pathname, query: url.searchParams, cookie: h('cookie'), site: h('sec-fetch-site'), type: h('content-type'), body: () => request.body,
      ip: h('cf-connecting-ip'), ua: h('user-agent'), secure: url.protocol === 'https:',
    });
    return new Response(r.body, { status: r.status, headers: r.headers });
  }
}

// Pliki strony wysyła Cloudflare; tu trafiają tylko żądania /api/.
export default {
  fetch(request, env) {
    if (!new URL(request.url).pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    // DATA_REGION=eu trzyma dane w Unii Europejskiej. Zmiana regionu po starcie
    // oznacza nową, pustą bazę. Lokalny symulator nie zna regionów.
    const space = env.DATA_REGION === 'none' ? env.KARTA : env.KARTA.jurisdiction(env.DATA_REGION);
    return space.get(space.idFromName('firma')).fetch(request);
  },
};
