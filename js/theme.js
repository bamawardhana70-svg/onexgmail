(function () {
  'use strict';

  /* Tema ONEX dikunci: SELALU terang (<html data-theme="light">) dengan GUI Default.
     Tidak ada pilihan mode/tema untuk penyetor; yang bisa diubah hanya latar ikon aplikasi (js/pwa.js).
     Pilihan lama (gelap, sistem, Pop Kapsul, dll.) yang tersimpan di perangkat otomatis dibuang. */
  const KEY = 'onex.theme';
  const SKIN_KEY = 'onex.skin';
  const listeners = new Set();

  /* ---------- daftar tema GUI ---------- */
  const SKINS = {
    biru: { name: 'Default', base: true, preview: ['#1d4ed8', '#e1eeff'] },
    brutal: { name: 'Pop Kapsul', preview: ['#2563eb', '#e8f1ff'] }
  };
  const ORDER = ['biru', 'brutal'];

  /* ---------- GUI Pop Kapsul (gaya neo brutal biru-putih, bentuk tetap kapsul) ---------- */
  const CARDS = '.panel,.stats,.table-wrap,.auth-box,dialog.modal,.notice,.tabs,.wide-card,.metric,.drawer,.preview,.gm-card,.rw,.acc,.closed-bar,.rules-card,.toast,.pw-alert-box,.wa-row,.seg-wrap';
  const INPUTS = 'input:not([type=checkbox]):not([type=radio]):not([type=color]),textarea,select';
  const sel = (root, list) => list.split(',').map((x) => root + ' ' + x).join(',');

  function brutalCss() {
    const R = 'html[data-skin=brutal]';
    const BW = '2.5px';
    const common = '--rs:.7;--r-pill:999px;--glass:var(--surface);--glass-strong:var(--surface);--glass-blur:none;--shrgb:0 0 0;';
    let c = '';
    // palet biru-putih: terang
    c += R + '[data-theme=light]{' + common + '--bg:#e8f1ff;--surface:#fff;--ink:#0b1b3a;--muted:#51628a;--line:#c3d5f7;--line-strong:#0b2a6b;--primary:#1d4ed8;--primary-hover:#1e40af;--primary-soft:#dbe8ff;--blue:#1d4ed8;--grad:#2563eb;--grad-hover:#1d4ed8;--grad-hero:#2563eb;--prgb:37 99 235;--glass-border:#0b2a6b;--glass-shadow:3px 3px 0 #0b2a6b;--card:#fff;--card-shadow:3px 3px 0 #0b2a6b;--bd:#0b2a6b;--bsh:#0b2a6b;--dots:rgba(37,99,235,.13)}';
    // palet biru-putih: gelap
    c += R + '[data-theme=dark]{' + common + '--bg:#0a0f1e;--surface:#121a30;--ink:#eef3ff;--muted:#98a8c8;--line:#222f4f;--line-strong:#4a6bb3;--primary:#6ea0ff;--primary-hover:#8db3ff;--primary-soft:#17264a;--blue:#8db3ff;--grad:#2f6df0;--grad-hover:#4a83f5;--grad-hero:#1e4fd6;--prgb:110 160 255;--glass-border:#4a6bb3;--glass-shadow:3px 3px 0 #1d3c8f;--card:#121a30;--card-shadow:3px 3px 0 #1d3c8f;--bd:#4a6bb3;--bsh:#1d3c8f;--dots:rgba(110,160,255,.07)}';
    c += R + ' body{background-color:var(--bg);background-image:radial-gradient(var(--dots) 1.3px,transparent 1.6px);background-size:22px 22px;background-attachment:scroll}';
    c += R + ' body::before{display:none}';
    c += R + ' :focus-visible{outline:3px solid var(--primary);outline-offset:2px}';
    c += R + ' h1,' + R + ' h2,' + R + ' h3,' + R + ' .page-title{letter-spacing:.005em;font-weight:800}';
    c += R + ' .page-title{background:none;-webkit-text-fill-color:var(--ink);color:var(--ink)}';
    // kartu: bingkai tegas + bayangan keras
    c += sel(R, CARDS) + '{background:var(--surface);border:' + BW + ' solid var(--bd);border-image:none;box-shadow:3px 3px 0 var(--bsh);-webkit-backdrop-filter:none;backdrop-filter:none}';
    c += R + ' .tabs,' + R + ' .seg-wrap,' + R + ' .toast{box-shadow:2px 2px 0 var(--bsh)}';
    // bar atas & bawah: kapsul melayang
    c += R + ' .topbar{border:' + BW + ' solid var(--bd);box-shadow:3px 3px 0 var(--bsh);background:var(--surface);-webkit-backdrop-filter:none;backdrop-filter:none}';
    c += R + ' .app-header{background:var(--bg)}';
    c += R + ' .bottom-nav{border:' + BW + ' solid var(--bd);box-shadow:3px 3px 0 var(--bsh);background:var(--surface);-webkit-backdrop-filter:none;backdrop-filter:none}';
    // tombol: timbul, menekan saat disentuh
    c += R + ' .btn{background:var(--surface);color:var(--ink);border:' + BW + ' solid var(--bd);box-shadow:2px 2px 0 var(--bsh);font-weight:700;transition:transform .08s,box-shadow .08s,background .12s}';
    c += R + ' .btn:hover:not(:disabled){background:var(--primary-soft);border-color:var(--bd);transform:translate(-1px,-1px);box-shadow:3px 3px 0 var(--bsh)}';
    c += R + ' .btn:active:not(:disabled){transform:translate(2px,2px);box-shadow:0 0 0 var(--bsh)}';
    c += R + ' .btn-primary,' + R + ' .btn-primary:hover:not(:disabled){background:var(--grad);color:#fff;border:' + BW + ' solid var(--bd)}';
    c += R + ' .btn-danger{background:#fecaca;color:#7f1d1d}' + R + ' .btn-ok{background:#bbf7d0;color:#14532d}';
    c += R + ' .btn-ghost{background:transparent;border-color:transparent;box-shadow:none}';
    c += sel(R, INPUTS) + '{background:var(--surface);color:var(--ink);border:' + BW + ' solid var(--bd);box-shadow:none}';
    c += sel(R, INPUTS.split(',').map((x) => x + ':focus').join(',')) + '{border-color:var(--primary);box-shadow:3px 3px 0 var(--bsh);background:var(--surface)}';
    c += R + ' .tab{font-weight:700}' + R + ' .tab[aria-selected=true]{background:var(--grad);color:#fff;border:0;box-shadow:none}' + R + ' .tab[aria-selected=true] .tab-count{background:#fff;color:#0b2a6b;border-color:#fff}';
    c += R + ' .badge,' + R + ' .chip,' + R + ' .gm-badge{border:2px solid var(--bd);font-weight:700}';
    c += R + ' .seg-b[aria-pressed=true]{background:var(--grad);color:#fff}';
    // beranda: kartu saldo biru, menu 4 kolom rapi
    c += R + ' .hero{background:var(--grad-hero);color:#fff;border:' + BW + ' solid var(--bd);box-shadow:4px 4px 0 var(--bsh)}' + R + ' .hero::before,' + R + ' .hero::after{display:none}';
    c += R + ' .hero-pill{background:#fff;color:#0b2a6b;border:' + BW + ' solid #0b2a6b;box-shadow:2px 2px 0 #0b2a6b;-webkit-backdrop-filter:none;backdrop-filter:none;font-weight:700}' + R + ' .hero-pill:hover{background:#dbe8ff}';
    c += R + ' .tiles{background:transparent;border:0;box-shadow:none;padding:0;gap:8px;grid-template-columns:repeat(4,1fr);-webkit-backdrop-filter:none;backdrop-filter:none}';
    c += R + ' .tile{background:var(--surface);border:' + BW + ' solid var(--bd);box-shadow:2px 2px 0 var(--bsh);padding:12px 2px 10px}';
    c += R + ' .tile:hover,' + R + ' .tile.is-hot{background:var(--primary-soft)}' + R + ' .tile:active{transform:translate(2px,2px);box-shadow:0 0 0 var(--bsh)}';
    c += R + ' .tile-ico{border:2px solid var(--bd);box-shadow:none;color:#0b2a6b}' + R + ' .tile-label{font-weight:700}';
    c += R + ' .tone-blue{background:#bfdbfe}' + R + ' .tone-green{background:#a5d8ff}' + R + ' .tone-teal{background:#93c5fd}' + R + ' .tone-sky{background:#c7d2fe}' + R + ' .tone-lime{background:#bae6fd}';
    c += R + ' .wide-ico{border:2px solid var(--bd);box-shadow:none;color:#0b2a6b;background:#bfdbfe}' + R + ' .metric-ico{border:2px solid var(--bd);box-shadow:none}';
    c += R + ' .nav-item[aria-current=page]{color:var(--ink)}' + R + ' .nav-item[aria-current=page] .nav-ico{background:var(--grad);color:#fff;border:2px solid var(--bd)}';
    c += R + ' .fab-ico{border:' + BW + ' solid var(--bd);background:var(--grad);color:#fff;box-shadow:3px 3px 0 var(--bsh)}';
    c += R + ' .profile-avatar{border:' + BW + ' solid var(--bd);box-shadow:3px 3px 0 var(--bsh)}';
    // penyesuaian mode gelap: ikon gelap-biru (bukan pastel), tombol status lebih redup
    const D = R + '[data-theme=dark]';
    c += D + ' .tone-blue{background:#1e3a8a}' + D + ' .tone-green{background:#1d4f91}' + D + ' .tone-teal{background:#234b9e}' + D + ' .tone-sky{background:#2b3f9c}' + D + ' .tone-lime{background:#16548a}';
    c += D + ' .tile-ico,' + D + ' .wide-ico{color:#cfe0ff}' + D + ' .wide-ico{background:#1e3a8a}';
    c += D + ' .btn-danger{background:#4a1d24;color:#fecaca}' + D + ' .btn-ok{background:#14372a;color:#bbf7d0}';
    c += D + ' .hero-pill{background:#eaf1ff;color:#0b2a6b;border-color:#0a0f1e;box-shadow:2px 2px 0 #0a0f1e}';
    return c;
  }

  /* ---------- simpan & baca ---------- */
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { /* abaikan */ } }
  };
  // Tema dikunci: selalu terang + GUI Default. Pilihan lama (gelap/sistem/Pop Kapsul) di perangkat dibuang.
  store.set(KEY, null); store.set(SKIN_KEY, null);
  // Liquid Glass (navigasi kapsul kaca melayang): pilihan penyetor, tersimpan di perangkat; bawaan AKTIF.
  const LIQUID_KEY = 'onex.liquid';
  const liquidOn = () => store.get(LIQUID_KEY) !== '0';
  const applyLiquid = () => { document.documentElement.dataset.liquid = liquidOn() ? '1' : '0'; };
  function setLiquid(on) { store.set(LIQUID_KEY, on ? '1' : '0'); applyLiquid(); }
  const readMode = () => 'light';
  let pref = 'light';
  const readSkin = () => 'biru';
  let skinId = readSkin();
  const getSkin = (id) => Object.assign({ id }, SKINS[id] || SKINS.biru);
  // tidak ada tema yang memaksa mode; dipertahankan agar panel Tampilan tetap kompatibel
  const forced = () => null;
  const effective = () => 'light';

  let styleEl = null;
  const skinStyle = () => brutalCss();
  function metaColor(id, mode) {
    if (id === 'brutal') return mode === 'dark' ? '#0a1226' : '#2563eb';
    return mode === 'dark' ? '#0a1324' : '#2563eb';
  }
  function applySkin(mode) {
    const root = document.documentElement;
    if (SKINS[skinId].base) {
      root.removeAttribute('data-skin');
      if (styleEl) styleEl.textContent = '';
    } else {
      root.dataset.skin = skinId;
      if (!styleEl) { styleEl = document.createElement('style'); styleEl.id = 'onex-skin'; document.head.appendChild(styleEl); }
      styleEl.textContent = skinStyle();
    }
    const meta = document.querySelector('meta[name=theme-color]');
    if (meta) meta.content = metaColor(skinId, mode);
  }

  function apply() {
    const mode = effective();
    document.documentElement.dataset.theme = mode;
    applyLiquid();
    applySkin(mode);
    listeners.forEach((fn) => fn(mode));
  }

  // Tidak ada yang bisa diganti: tema selalu terang. API dipertahankan agar kode lain tetap kompatibel.
  function set() { /* dikunci */ }
  function setSkin() { /* dikunci */ }

  window.ONEX = window.ONEX || {};
  window.ONEX.theme = {
    pref: () => pref, effective, set, refresh: apply, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    forced,
    liquid: { on: liquidOn, set: setLiquid },
    skin: { id: () => skinId, order: ORDER, get: getSkin, set: setSkin }
  };
  apply();
})();
