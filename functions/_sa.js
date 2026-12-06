/* Kunci akun layanan Firebase TIDAK disimpan di repo (GitHub Push Protection menolak push yang berisi kunci).
   Pasang di Cloudflare Pages > Settings > Variables and Secrets sebagai secret FIREBASE_SERVICE_ACCOUNT
   (isi: seluruh JSON akun layanan). functions/api/tick.js membaca secret itu; berkas ini sengaja kosong. */
export const SA = null;
