/* ONEX — pintu masuk Cloudflare Worker (deploy: `npx wrangler deploy`, lihat wrangler.jsonc).
   Berkas statis disajikan dari aset (binding ASSETS). Worker hanya menangani dua rute:
     POST /api/tick   -> functions/api/tick.js  (auto ACC + bonus undangan, butuh secret FIREBASE_SERVICE_ACCOUNT)
     GET  /           -> functions/index.js     (tag Open Graph: gambar utama / gambar undangan)
   Dua berkas di functions/ ditulis bergaya Pages Functions (onRequest + context.next), jadi dipanggil dengan konteks yang sama. */
import { onRequest as tick } from './functions/api/tick.js';
import { onRequest as home } from './functions/index.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const next = () => env.ASSETS.fetch(request);
    const context = { request, env, next, waitUntil: (p) => ctx.waitUntil(p) };
    if (url.pathname === '/api/tick') return tick(context);
    if (url.pathname === '/' || url.pathname === '/index.html') return home(context);
    return next();
  },
};
