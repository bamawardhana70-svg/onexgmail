/* ONEX — Open Graph (pratinjau tautan di WhatsApp, Telegram, dll.) untuk halaman utama.
   Crawler tidak menjalankan JavaScript, jadi tag OG harus benar di HTML yang dikirim server.
   - Tautan biasa (/)            -> gambar images/og-main.jpg   ("Stor Gmail Terpercaya")
   - Tautan undangan (/?ref=...) -> gambar images/og-undang.jpg ("Undang Teman")
   Alamat gambar dibuat absolut dari domain yang sedang dipakai (wajib untuk OG).
   Memakai HTMLRewriter bawaan Cloudflare Pages Functions; tidak mengubah isi aplikasi. */

const MAIN = {
  title: 'ONX — Stor Gmail Terpercaya',
  desc: 'Solusi terbaik untuk mendapatkan akun Gmail berkualitas dengan mudah. Aman, cepat, terpercaya.',
  image: '/images/og-main.jpg',
};
const INVITE = {
  title: 'Undang Teman, Dapat Bonus — ONX',
  desc: 'Ajak temanmu bergabung dan nikmati manfaat bersama! Daftar lewat tautan undangan ini dan mulai stor Gmail di ONX.',
  image: '/images/og-undang.jpg',
};

export async function onRequest(context) {
  const res = await context.next();
  const type = res.headers.get('content-type') || '';
  if (context.request.method !== 'GET' || !type.includes('text/html')) return res;

  const url = new URL(context.request.url);
  const invite = url.searchParams.has('ref');
  const m = invite ? INVITE : MAIN;
  const image = url.origin + m.image;
  const pageUrl = url.origin + url.pathname + (invite ? url.search : '');

  const content = (value) => ({ element(el) { el.setAttribute('content', value); } });
  return new HTMLRewriter()
    .on('meta[property="og:title"]', content(m.title))
    .on('meta[name="twitter:title"]', content(m.title))
    .on('meta[property="og:description"]', content(m.desc))
    .on('meta[name="twitter:description"]', content(m.desc))
    .on('meta[property="og:image"]', content(image))
    .on('meta[name="twitter:image"]', content(image))
    .on('head', { element(el) { el.append('<meta property="og:url" content="' + pageUrl.replace(/"/g, '&quot;') + '">', { html: true }); } })
    .transform(res);
}
