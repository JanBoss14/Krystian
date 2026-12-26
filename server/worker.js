// Wdrożenie przez wrangler: baza w Durable Object.
import { DurableObject } from 'cloudflare:workers';
import { respond } from './cloudflare.js';
import { durable } from './db-cloudflare.js';
import { prepare } from './session.js';

// Jeden obiekt trzyma całą bazę firmy i obsługuje wszystkie żądania /api/.
export class KartaGodzin extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.raw = durable(ctx.storage);
    ctx.blockConcurrencyWhile(() => prepare(this.raw));
  }
  fetch(request) { return respond(this.raw, request, this.env, this.env.SETUP_CODE); }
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
