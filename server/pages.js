// Paczka wrzucana ręcznie w panelu Cloudflare Pages: baza D1 podpięta jako DB.
import { respond } from './cloudflare.js';
import { d1 } from './db-cloudflare.js';
import { prepare, presetAdmin, presetApprovers } from './session.js';
import { today } from './time.js';

let ready = null;
const start = async raw => {
  await prepare(raw);
  if (PACKAGE_APPROVERS) await presetApprovers(raw, PACKAGE_APPROVERS);
  if (PACKAGE_ADMIN) await presetAdmin(raw, PACKAGE_ADMIN, today());
};

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/api/')) {
      if (!env.DB) return problem('Strona nie ma jeszcze bazy danych. W panelu Cloudflare otwórz projekt, potem Settings, Bindings, Add, D1 database. Wpisz nazwę DB i wybierz bazę, a potem wgraj paczkę jeszcze raz.');
      const raw = d1(env.DB);
      try { await (ready ??= start(raw)); } catch (e) {
        ready = null;
        console.error(e);
        return problem('Baza danych nie odpowiada. Odczekaj chwilę i odśwież stronę.');
      }
      return respond(raw, request, env, env.SETUP_CODE || PACKAGE_CODE);
    }
    const page = await env.ASSETS.fetch(request), headers = new Headers(page.headers);
    for (const [k, v] of SECURITY) headers.set(k, v);
    return new Response(page.body, { status: page.status, headers });
  },
};

const problem = error => Response.json({ error }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
