/* Daftar API checker Gmail (dicoba berurutan; yang hasilnya belum pasti diteruskan ke checker berikutnya).
   Semua dipanggil langsung dari browser, jadi server checker harus mengizinkan CORS.
   Checker yang gagal / offline / diblokir CORS dilewati otomatis, tidak pernah menyebabkan penolakan salah.

   PENTING: berkas ini ikut terunduh browser penyetor, jadi API key di sini bisa dilihat siapa saja.
   Pakai hanya key gratis yang memang boleh terbuka. Jangan taruh key berbayar di sini. */
window.ONEX_CHECKERS = [
  {
    id: 'k1god',
    name: 'K1GOD',
    enabled: true,            // tanpa API key
    type: 'k1god',
    url: 'https://gmail.k1god.com/api/v1/check'
  },
  {
    id: 'mbahbabat',
    name: 'Bulk Gmail Checker (mbahbabat)',
    enabled: true,            // jalan setelah apiKey diisi
    type: 'mbahbabat',
    url: 'https://gmail-validation.mbahbabat.workers.dev',
    apiKey: ''                // gratis: buka https://mbahbabat.github.io/bulk-gmail-checker/execute/ > MY ACCOUNT > salin API Key
  },
  {
    id: 'emailscan',
    name: 'Email Scan',
    enabled: true,            // jalan setelah apiKey diisi (API ini khusus akun VIP berbayar)
    type: 'emailscan',
    url: 'https://emailscan.in/api/v1/email-check',
    apiKey: ''
  },
  {
    id: 'netnit',
    name: 'NETNIT',
    enabled: true,            // memakai /deepcheck (maks. 500 email per request); berbayar kredit
    type: 'netnit',
    url: 'https://apikey.netnit.net',
    apiKey: 'netnit_H6w69RoY3mJoJ0tUOao3F9b2uMDDjU2x'
  }
];
