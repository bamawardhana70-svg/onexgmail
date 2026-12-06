(function () {
  'use strict';

  /* PWA: pasang ke layar utama, cek pembaruan, terapkan pembaruan.
     Versi aplikasi hanya ditulis di sw.js (VERSION); halaman membacanya lewat pesan ke service worker. */
  const AUTO_CHECK_MS = 30 * 60 * 1000;
  const ua = navigator.userAgent;
  const supported = 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost');
  const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

  /* Latar ikon aplikasi: 'white' (default) | 'black'. Tema aplikasi selalu terang, jadi tidak ada mode otomatis.
     Dipilih lewat dua manifest; link harus terpasang di <head> sebelum browser menilai pemasangan. */
  const ICON_REFRESH_MS = 60 * 1000;
  const readIconPref = () => { try { const v = localStorage.getItem('onex.iconbg'); return v === 'black' ? 'black' : 'white'; } catch (e) { return 'white'; } };
  const effectiveBg = (pref) => (pref === 'black' ? 'black' : 'white');
  function applyIconBg(bg) {
    const manifest = document.querySelector('link[rel=manifest]');
    const apple = document.querySelector('link[rel=apple-touch-icon]');
    const favicon = document.querySelector('link[rel=icon]');
    if (manifest) manifest.href = bg === 'black' ? 'manifest-black.webmanifest' : 'manifest.webmanifest';
    if (apple) apple.href = 'images/icons/apple-' + bg + '-180.png';
    if (favicon) favicon.href = 'images/icons/icon-' + bg + '-192.png';
  }
  /** Hitung ulang latar ikon (tema bisa berubah dari luar) dan pasang ke <head>. Dipanggil tiap menit. */
  function refreshIcons() {
    const bg = effectiveBg(state.iconPref);
    const changed = bg !== state.iconBg;
    state.iconBg = bg;
    applyIconBg(bg);
    if (changed) emit();
    return changed;
  }
  function setIconPref(pref) {
    if (pref !== 'white' && pref !== 'black') return;
    try { if (pref === 'white') localStorage.removeItem('onex.iconbg'); else localStorage.setItem('onex.iconbg', pref); } catch (e) { /* abaikan */ }
    state.iconPref = pref;
    const changed = refreshIcons();
    emit();
    // Dialog pasang yang sudah ditangkap memakai manifest lama; muat ulang agar browser membaca yang baru.
    if (changed && !state.installed && state.canPrompt) location.reload();
  }

  const state = {
    supported,
    installed: standalone(),
    canPrompt: false,
    ios: /iphone|ipad|ipod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1),
    checking: false,
    updateReady: false,
    version: '',
    nextVersion: '',
    lastChecked: 0,
    iconPref: readIconPref(),
    iconBg: 'white',
    error: ''
  };
  const listeners = new Set();
  const emit = () => listeners.forEach((fn) => fn({ ...state }));

  let reg = null;
  let installEvent = null;
  let hadController = false;
  let applying = false;
  let notifiedVersion = '';

  function askVersion(worker) {
    return new Promise((resolve) => {
      if (!worker) return resolve('');
      const channel = new MessageChannel();
      const timer = setTimeout(() => resolve(''), 3000);
      channel.port1.onmessage = (e) => { clearTimeout(timer); resolve(String(e.data || '')); };
      worker.postMessage({ type: 'GET_VERSION' }, [channel.port2]);
    });
  }

  async function syncWaiting() {
    const waiting = reg && navigator.serviceWorker.controller ? reg.waiting : null;
    state.updateReady = !!waiting;
    state.nextVersion = waiting ? await askVersion(waiting) : '';
    emit();
    if (waiting && state.nextVersion !== notifiedVersion) {
      notifiedVersion = state.nextVersion;
      if (ONEX.ui) ONEX.ui.toast('Versi baru ONEX tersedia. Buka Profil lalu ketuk Perbarui sekarang.', 'info');
    }
  }

  /** Tunggu service worker yang sedang diunduh sampai selesai. Mengembalikan false bila gagal. */
  function settleInstalling() {
    const worker = reg.installing;
    if (!worker) return Promise.resolve(true);
    return new Promise((resolve) => {
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' || worker.state === 'activated') resolve(true);
        else if (worker.state === 'redundant') resolve(false);
      });
    });
  }

  /** Mengembalikan 'ready' (ada versi baru menunggu) atau 'latest'. Melempar Error berpesan Indonesia bila gagal. */
  async function checkUpdate() {
    if (!supported) throw new Error('Browser ini tidak mendukung pembaruan aplikasi. Buka ONEX lewat HTTPS di Chrome atau Safari.');
    if (!reg) throw new Error('Layanan aplikasi belum siap. Coba lagi sebentar.');
    if (state.checking) return state.updateReady ? 'ready' : 'latest';
    state.checking = true;
    emit();
    try {
      try { await reg.update(); } catch (e) { throw new Error('Tidak bisa memeriksa pembaruan. Periksa koneksi internet lalu coba lagi.'); }
      if (!(await settleInstalling())) throw new Error('Pembaruan gagal diunduh. Coba lagi.');
    } finally {
      state.checking = false;
      state.lastChecked = Date.now();
    }
    await syncWaiting();
    return state.updateReady ? 'ready' : 'latest';
  }

  function applyUpdate() {
    if (!reg || !reg.waiting) return;
    applying = true; // muat ulang hanya bila diminta pengguna, bukan saat tab lain yang memperbarui
    reg.waiting.postMessage({ type: 'SKIP_WAITING' });
  }

  /** Memunculkan dialog pasang bawaan browser. Hasil: 'accepted' | 'dismissed' | 'unavailable'. */
  async function install() {
    if (!installEvent) return 'unavailable';
    const event = installEvent;
    installEvent = null;
    state.canPrompt = false;
    emit();
    event.prompt();
    const choice = await event.userChoice;
    return choice.outcome;
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installEvent = e;
    state.canPrompt = true;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    installEvent = null;
    state.installed = true;
    state.canPrompt = false;
    emit();
  });
  window.matchMedia('(display-mode: standalone)').addEventListener('change', () => { state.installed = standalone(); emit(); });

  async function start() {
    if (!supported) return;
    hadController = !!navigator.serviceWorker.controller;
    state.lastChecked = Date.now();
    try {
      reg = await navigator.serviceWorker.register('sw.js');
    } catch (e) {
      state.error = 'Layanan aplikasi gagal dimulai.';
      emit();
      return;
    }
    reg.addEventListener('updatefound', () => {
      const worker = reg.installing;
      if (worker) worker.addEventListener('statechange', () => { if (worker.state === 'installed') syncWaiting(); });
    });
    navigator.serviceWorker.addEventListener('controllerchange', async () => {
      if (applying) { location.reload(); return; }
      if (!hadController) { hadController = true; state.version = await askVersion(navigator.serviceWorker.controller); emit(); }
    });
    state.version = await askVersion(navigator.serviceWorker.controller || reg.active);
    await syncWaiting();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Date.now() - state.lastChecked > AUTO_CHECK_MS) checkUpdate().catch(() => { /* cek otomatis: diam saat gagal */ });
    });
  }

  window.ONEX = window.ONEX || {};
  window.ONEX.pwa = {
    state: () => ({ ...state }),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    install, checkUpdate, applyUpdate, setIconPref
  };
  refreshIcons();
  if (ONEX.theme) ONEX.theme.subscribe(refreshIcons);
  setInterval(() => { if (document.visibilityState === 'visible') refreshIcons(); }, ICON_REFRESH_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshIcons(); });
  if (document.readyState === 'complete') start(); else window.addEventListener('load', start);
})();
