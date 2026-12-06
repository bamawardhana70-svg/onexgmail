/* ONEX — penyimpanan data di Firebase (Auth Google + Cloud Firestore). Tanpa Firebase Storage. */
(function () {
  'use strict';

  const CFG = window.ONEX_CONFIG || {};

  /* ---------- undang teman: simpan kode ?ref=<uid pengundang> dari tautan sampai akun dibuat ---------- */
  const REF_KEY = 'onex.ref';
  (function captureRef() {
    try {
      const code = new URLSearchParams(location.search).get('ref');
      // Kode pendek 6 karakter disimpan huruf besar; tautan lama (UID panjang) tetap diterima apa adanya.
      if (code && /^[A-Za-z0-9_-]{6,128}$/.test(code)) localStorage.setItem(REF_KEY, code.length === 6 ? code.toUpperCase() : code);
    } catch (e) { /* abaikan */ }
  })();
  const pendingRef = () => { try { return localStorage.getItem(REF_KEY) || ''; } catch (e) { return ''; } };
  const clearRef = () => { try { localStorage.removeItem(REF_KEY); } catch (e) { /* abaikan */ } };
  const OWNER_EMAIL = String(CFG.ownerEmail || 'bamawardhana70@gmail.com').trim().toLowerCase();
  /** Batas minimum penarikan untuk semua metode (Rp). Nilai lebih kecil di database otomatis dinaikkan. */
  const MIN_WITHDRAW = 2000;
  /** Minimum bawaan versi lama (Rp 5.000); dokumen pengaturan yang masih memakainya diturunkan otomatis. */
  const LEGACY_MIN_WITHDRAW = 5000;
  /** Batas maksimum penarikan per permintaan untuk semua metode (Rp). Nilai lebih besar di database otomatis diturunkan. */
  const MAX_WITHDRAW = 10000000;
  /** Maksimum bawaan versi lama; dokumen pengaturan yang masih memakainya dinaikkan otomatis. */
  const LEGACY_MAX_WITHDRAW = 200000;
  const METHODS = {
    dana: 'DANA',
    gopay: 'GoPay',
    shopeepay: 'ShopeePay',
    linkaja: 'LinkAja'
  };
  const methodName = (key) => METHODS[key] || String(key || '').toUpperCase();

  /* ---------- SHA-256 (sinkron, tanpa dependensi, jalan di file:// maupun http) ---------- */
  const sha = (function () {
    const primes = [];
    for (let n = 2; primes.length < 64; n++) {
      if (primes.every((p) => n % p)) primes.push(n);
    }
    const frac = (x) => Math.floor((x - Math.floor(x)) * 4294967296);
    const K = primes.map((p) => frac(Math.cbrt(p)));
    const H0 = primes.slice(0, 8).map((p) => frac(Math.sqrt(p)));
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));

    return function sha256(text) {
      const bytes = new TextEncoder().encode(text);
      const len = bytes.length;
      const padded = new Uint8Array(((len + 9 + 63) >> 6) << 6);
      padded.set(bytes);
      padded[len] = 0x80;
      const view = new DataView(padded.buffer);
      view.setUint32(padded.length - 4, (len * 8) >>> 0);
      view.setUint32(padded.length - 8, Math.floor((len * 8) / 4294967296));
      const H = H0.slice();
      const w = new Uint32Array(64);
      for (let off = 0; off < padded.length; off += 64) {
        for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
        for (let i = 16; i < 64; i++) {
          const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
          const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
          w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }
        let [a, b, c, d, e, f, g, h] = H;
        for (let i = 0; i < 64; i++) {
          const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
          const ch = (e & f) ^ (~e & g);
          const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
          const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
          const maj = (a & b) ^ (a & c) ^ (b & c);
          const t2 = (S0 + maj) >>> 0;
          h = g; g = f; f = e; e = (d + t1) >>> 0;
          d = c; c = b; b = a; a = (t1 + t2) >>> 0;
        }
        const add = [a, b, c, d, e, f, g, h];
        for (let i = 0; i < 8; i++) H[i] = (H[i] + add[i]) >>> 0;
      }
      return H.map((x) => x.toString(16).padStart(8, '0')).join('');
    };
  })();

  const now = () => new Date().toISOString();

  /* ---------- inisialisasi Firebase ---------- */
  const fbc = CFG.firebase || {};
  const configured = !!(window.firebase && fbc.apiKey && fbc.projectId && !/^ISI_/i.test(fbc.apiKey));
  let auth = null;
  let db = null;
  if (configured) {
    firebase.initializeApp(fbc);
    auth = firebase.auth();
    db = firebase.firestore();
  }

  const defaultSettings = () => ({
    open: true,
    maintenance: false,
    maintenanceMsg: '',
    refEnabled: true, // undang teman: bonus untuk pengundang
    refInvite: 250, // Rp per teman yang daftar (dan mengisi WhatsApp)
    refGmail: 45, // Rp per Gmail teman yang DITERIMA (sekali per Gmail)
    autoAcc: true, // saklar auto ACC Ditinjau (24-30 jam); false = semua Ditinjau diterima manual oleh owner
    requiredPassword: '',
    maxHold: 20,
    price: 0,
    methods: {
      dana: { enabled: true, min: MIN_WITHDRAW, max: MAX_WITHDRAW, fee: 0 },
      gopay: { enabled: true, min: MIN_WITHDRAW, max: MAX_WITHDRAW, fee: 1000 },
      shopeepay: { enabled: true, min: MIN_WITHDRAW, max: MAX_WITHDRAW, fee: 1000 },
      linkaja: { enabled: true, min: MIN_WITHDRAW, max: MAX_WITHDRAW, fee: 1000 }
    }
  });
  function mergeSettings(raw) {
    const base = defaultSettings();
    raw = raw || {};
    const merged = { ...base, ...raw, methods: {} };
    // Hanya metode yang didukung (mis. OVO lama dibuang); nilai min dinaikkan ke batas minimum.
    for (const key of Object.keys(METHODS)) {
      const m = { ...base.methods[key], ...((raw.methods || {})[key] || {}) };
      m.min = Math.max(Number(m.min) || 0, MIN_WITHDRAW);
      m.max = Math.min(Math.max(Number(m.max) || 0, m.min), MAX_WITHDRAW);
      merged.methods[key] = m;
    }
    return merged;
  }

  /* ---------- cache data (diisi oleh listener realtime) ---------- */
  const blank = () => ({ users: [], subs: [], tx: [], wd: [], pool: [], messages: [], reads: [], readsReady: false, board: null, settings: defaultSettings() });
  let D = blank();
  let me = null;
  let unsubs = [];
  let listenGen = 0;
  let notify = () => {};
  /* Hook perubahan dokumen per koleksi (dipakai bot Telegram). Snapshot pertama tiap koleksi = data awal. */
  let firstSeen = new Set();
  const changeHooks = new Set();
  function onChanges(fn) { changeHooks.add(fn); return () => changeHooks.delete(fn); }
  const isLoaded = (name) => firstSeen.has(name);
  function emitChanges(name, snap) {
    const first = !firstSeen.has(name);
    firstSeen.add(name);
    let changes = [];
    try { changes = snap.docChanges().map((c) => ({ type: c.type, id: c.doc.id, data: c.doc.data(), pending: c.doc.metadata.hasPendingWrites })); } catch (e) { /* abaikan */ }
    changeHooks.forEach((fn) => { try { fn(name, changes, first); } catch (e) { console.error(e); } });
  }

  const rows = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));

  function stopListening() {
    listenGen++;
    unsubs.forEach((f) => { try { f(); } catch (e) { /* abaikan */ } });
    unsubs = [];
    D = blank();
    me = null;
    firstSeen = new Set();
    notify = () => {};
  }

  function listen(onChange, onError, sources) {
    stopListening();
    notify = onChange || (() => {});
    const gen = ++listenGen;
    /* Tiap sumber data berlangganan sendiri. Bila langganan putus karena error (jaringan, aturan keamanan
       baru dipublikasikan, token kedaluwarsa), dipasang ulang otomatis dengan jeda bertahap (3 dtk … 60 dtk).
       Snapshot pertama setelah pasang ulang tidak dikirim ke hook perubahan, supaya bot Telegram tidak
       menganggap semua dokumen sebagai data baru. Pesan error hanya ditampilkan sekali per rangkaian gagal. */
    for (const [query, apply, name] of sources) {
      let attempt = 0, failed = false, resub = false, timer = null, off = null;
      const start = () => {
        let first = true;
        off = query.onSnapshot((snap) => {
          if (gen !== listenGen) return;
          failed = false; attempt = 0;
          apply(snap);
          const skipHooks = resub && first;
          first = false;
          if (name && changeHooks.size && !skipHooks) emitChanges(name, snap);
          notify();
        }, (err) => {
          if (gen !== listenGen) return;
          if (!failed && onError) onError(new Error(friendly(err)));
          failed = true; resub = true;
          const wait = Math.min(60000, 3000 * Math.pow(2, attempt++));
          timer = setTimeout(() => { if (gen === listenGen) start(); }, wait);
        });
      };
      start();
      unsubs.push(() => { if (timer) clearTimeout(timer); if (off) off(); });
    }
  }

  /** Paksa sambungan Firestore disegarkan (dipakai saat tab dibuka lagi / internet kembali). Tidak memasang ulang
      langganan, jadi tidak ada data yang dikirim ulang; hanya perubahan yang terlewat yang menyusul. */
  let refreshing = false;
  async function refreshNow() {
    if (!db || refreshing || !unsubs.length) return;
    refreshing = true;
    try { await db.disableNetwork(); await db.enableNetwork(); } catch (e) { /* abaikan */ } finally { refreshing = false; }
  }

  const settingsSource = () => [db.collection('settings').doc('main'), (s) => { D.settings = mergeSettings(s.exists ? s.data() : {}); }];

  /** Penyetor: hanya data miliknya sendiri. */
  function listenUser(uid, onChange, onError) {
    listen(onChange, onError, [
      [db.collection('users').doc(uid), (s) => { me = s.exists ? { id: s.id, ...s.data() } : null; D.users = me ? [me] : []; }],
      [db.collection('subs').where('userId', '==', uid), (s) => { D.subs = rows(s); }],
      [db.collection('tx').where('userId', '==', uid), (s) => { D.tx = rows(s); }],
      [db.collection('wd').where('userId', '==', uid), (s) => { D.wd = rows(s); }],
      [db.collection('pool').where('assignedTo', '==', uid), (s) => { D.pool = rows(s); }],
      [db.collection('messages').where('to', 'in', ['all', uid]), (s) => { D.messages = rows(s); }],
      [db.collection('msgReads').where('userId', '==', uid), (s) => { D.reads = rows(s); D.readsReady = true; }],
      [db.collection('board').doc('main'), (s) => { D.board = s.exists ? s.data() : null; }],
      settingsSource()
    ]);
  }

  /** Owner: semua data. */
  function listenOwner(onChange, onError) {
    listen(onChange, onError, [
      [db.collection('users'), (s) => { D.users = rows(s); }, 'users'],
      [db.collection('subs'), (s) => { D.subs = rows(s); }, 'subs'],
      [db.collection('tx'), (s) => { D.tx = rows(s); }],
      [db.collection('wd'), (s) => { D.wd = rows(s); }, 'wd'],
      [db.collection('pool'), (s) => { D.pool = rows(s); }, 'pool'],
      [db.collection('messages'), (s) => { D.messages = rows(s); }],
      settingsSource()
    ]);
  }

  /* ---------- pesan error ---------- */
  function friendly(e) {
    const code = (e && e.code) || '';
    if (code === 'permission-denied' || code === 'firestore/permission-denied') {
      return 'Ditolak oleh aturan keamanan database. Pastikan firestore.rules sudah dipublikasikan dan owner sudah membuka halaman owner sekali.';
    }
    if (code === 'unavailable') return 'Tidak bisa terhubung ke server. Periksa koneksi internet.';
    if (code === 'auth/unauthorized-domain') return 'Domain situs ini belum diizinkan. Tambahkan di Firebase Console → Authentication → Settings → Authorized domains.';
    if (code === 'auth/operation-not-allowed') return 'Metode login ini belum diaktifkan di Firebase Console → Authentication → Sign-in method (aktifkan Google dan Email/Password).';
    if (code === 'auth/email-already-in-use') return 'Username sudah dipakai. Coba username lain.';
    if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found' || code === 'auth/invalid-login-credentials' || code === 'auth/invalid-email') return 'Username atau password salah.';
    if (code === 'auth/weak-password') return 'Password terlalu lemah. Pakai minimal 8 karakter.';
    if (code === 'auth/too-many-requests') return 'Terlalu banyak percobaan. Tunggu beberapa menit lalu coba lagi.';
    if (code === 'auth/user-disabled') return 'Akun ini dinonaktifkan.';
    if (code === 'auth/network-request-failed') return 'Koneksi internet bermasalah.';
    if (code === 'auth/account-exists-with-different-credential') return 'Email ini sudah terhubung dengan metode login lain.';
    return (e && e.message) || 'Terjadi kesalahan.';
  }
  async function guard(fn) {
    try { return await fn(); } catch (e) {
      if (e && e.__own) throw e;
      throw new Error(friendly(e));
    }
  }
  const own = (message) => { const e = new Error(message); e.__own = true; return e; };

  /* ---------- login Google ---------- */
  const isOwnerUser = (u) => !!u && !!u.email && u.emailVerified !== false && String(u.email).toLowerCase() === OWNER_EMAIL;

  function onAuth(cb) {
    if (!auth) { setTimeout(() => cb(null), 0); return () => {}; }
    auth.getRedirectResult().catch((e) => { try { window.ONEX.ui.toast(friendly(e), 'bad'); } catch (x) { /* abaikan */ } });
    return auth.onAuthStateChanged(cb);
  }

  async function signInGoogle() {
    if (!auth) throw new Error('Firebase belum dikonfigurasi. Isi js/firebase-config.js.');
    const provider = new firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    try {
      await auth.signInWithPopup(provider);
      return 'ok';
    } catch (e) {
      if (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment') {
        await auth.signInWithRedirect(provider);
        return 'redirect';
      }
      if (e.code === 'auth/popup-closed-by-user' || e.code === 'auth/cancelled-popup-request') return 'cancelled';
      throw new Error(friendly(e));
    }
  }

  /* ---------- login username + password ----------
     Firebase Auth butuh email, jadi username dipetakan ke email internal <username>@onex-user.app.
     Email ini tidak dipakai mengirim apa pun; keunikan username dijaga oleh Firebase (email-already-in-use). */
  const USER_DOMAIN = 'onex-user.app';
  const USERNAME_RE = /^[a-z0-9][a-z0-9_.]{2,19}$/;
  const RESERVED_NAMES = ['admin', 'owner', 'onex', 'support', 'root', 'system', 'moderator', 'staff'];
  const PASSWORD_MIN = 8;
  const normUsername = (raw) => String(raw || '').trim().toLowerCase().replace(/^@/, '');
  const usernameEmail = (u) => u + '@' + USER_DOMAIN;
  /** Teks pengenal akun untuk tampilan: @username untuk akun username, email asli untuk akun Google. */
  const idLabel = (u) => {
    const e = String((u && u.email) || '');
    return e.toLowerCase().endsWith('@' + USER_DOMAIN) ? '@' + e.slice(0, -(USER_DOMAIN.length + 1)) : e;
  };
  function checkUsername(u) {
    if (!USERNAME_RE.test(u)) throw own('Username 3–20 karakter, hanya huruf kecil, angka, titik, atau garis bawah, dan diawali huruf/angka.');
    if (/[._]{2}/.test(u) || /[._]$/.test(u)) throw own('Username tidak boleh berakhir dengan titik/garis bawah atau memuat dua simbol berurutan.');
    if (RESERVED_NAMES.includes(u)) throw own('Username ini dicadangkan. Pilih yang lain.');
  }
  function checkPassword(pw) {
    if (String(pw).length < PASSWORD_MIN) throw own('Password minimal ' + PASSWORD_MIN + ' karakter.');
    if (String(pw).length > 128) throw own('Password terlalu panjang (maksimal 128 karakter).');
    if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) throw own('Password harus memuat huruf dan angka.');
  }
  async function signUpUsername(rawUser, pw, pw2) {
    if (!auth) throw new Error('Firebase belum dikonfigurasi. Isi js/firebase-config.js.');
    const u = normUsername(rawUser);
    checkUsername(u);
    checkPassword(pw);
    if (pw !== pw2) throw own('Ulangi password tidak sama dengan password.');
    try { await auth.createUserWithEmailAndPassword(usernameEmail(u), pw); } catch (e) { throw new Error(friendly(e)); }
  }
  async function signInUsername(rawUser, pw) {
    if (!auth) throw new Error('Firebase belum dikonfigurasi. Isi js/firebase-config.js.');
    const u = normUsername(rawUser);
    if (!u) throw own('Isi username.');
    if (!pw) throw own('Isi password.');
    if (!USERNAME_RE.test(u)) throw own('Username atau password salah.');
    try { await auth.signInWithEmailAndPassword(usernameEmail(u), pw); } catch (e) { throw new Error(friendly(e)); }
  }

  /* ---------- kode undangan: isi manual dari form daftar (tautan ?ref= sudah ditangkap otomatis di atas) ---------- */
  const isRefCode = (c) => REF_CODE_RE.test(String(c || ''));
  const setPendingRef = (code) => { try { localStorage.setItem(REF_KEY, String(code).toUpperCase()); } catch (e) { /* abaikan */ } };
  const clearPendingRef = () => clearRef();

  /* ---------- profil: nama, foto, password ----------
     Foto disimpan sebagai gambar JPEG kecil (data URL, dipangkas persegi 256 px) langsung di dokumen users/{uid}:
     ONEX tidak memakai Firebase Storage. Foto Google (https://...googleusercontent.com) tetap boleh dipakai. */
  const PHOTO_MAX_CHARS = 70000;
  const NAME_MAX = 30;
  const hasPassword = () => !!(auth && auth.currentUser && (auth.currentUser.providerData || []).some((p) => p && p.providerId === 'password'));
  const googlePhoto = () => {
    const u = auth && auth.currentUser;
    const g = u && (u.providerData || []).find((p) => p && p.providerId === 'google.com');
    const url = g && g.photoURL;
    return url && /^https:\/\/[a-z0-9.-]*googleusercontent\.com\//i.test(url) ? url : '';
  };
  /** Foto Google (URL) -> JPEG base64 256 px, supaya tampil untuk semua orang tanpa bergantung pada server Google.
      Gagal (offline / diblokir) -> '' ; pemanggil memutuskan cadangannya. */
  const isGoogleUrl = (u) => /^https:\/\/[a-z0-9.-]*googleusercontent\.com\//i.test(String(u || ''));
  function photoToBase64(url) {
    return new Promise((resolve) => {
      if (!isGoogleUrl(url)) return resolve('');
      const big = String(url).replace(/=s\d+(-c)?$/i, '=s256-c');
      const img = new Image();
      const timer = setTimeout(() => resolve(''), 12000);
      img.crossOrigin = 'anonymous';
      img.referrerPolicy = 'no-referrer';
      img.onload = () => {
        clearTimeout(timer);
        try {
          const c = document.createElement('canvas'); c.width = c.height = 256;
          const x = c.getContext('2d');
          const side = Math.min(img.naturalWidth, img.naturalHeight) || 256;
          x.fillStyle = '#fff'; x.fillRect(0, 0, 256, 256);
          x.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 256, 256);
          let q = 0.86, out = c.toDataURL('image/jpeg', q);
          while (out.length > 60000 && q > 0.4) { q -= 0.1; out = c.toDataURL('image/jpeg', q); }
          resolve(out.length <= PHOTO_MAX_CHARS ? out : '');
        } catch (e) { resolve(''); }
      };
      img.onerror = () => { clearTimeout(timer); resolve(''); };
      img.src = big;
    });
  }
  /** Foto (data URL JPEG) -> thumbnail 64 px (~2-4 KB) untuk Peringkat Mingguan. '' bila gagal. */
  function makeThumb(dataUrl) {
    return new Promise((resolve) => {
      if (!/^data:image\/jpeg;base64,/.test(String(dataUrl || ''))) return resolve('');
      const img = new Image();
      img.onload = () => {
        try {
          const c = document.createElement('canvas'); c.width = c.height = 64;
          const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 64, 64);
          const side = Math.min(img.naturalWidth, img.naturalHeight) || 64;
          x.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 64, 64);
          let q = 0.75, out = c.toDataURL('image/jpeg', q);
          while (out.length > 5500 && q > 0.3) { q -= 0.1; out = c.toDataURL('image/jpeg', q); }
          resolve(out.length <= 6000 ? out : '');
        } catch (e) { resolve(''); }
      };
      img.onerror = () => resolve('');
      img.src = dataUrl;
    });
  }
  async function saveProfile(userId, { name, photo }) {
    if (!me) throw new Error('Akun tidak ditemukan.');
    const n = String(name || '').replace(/\s+/g, ' ').trim();
    if (!n) throw own('Nama tidak boleh kosong.');
    if (n.length > NAME_MAX) throw own('Nama maksimal ' + NAME_MAX + ' karakter.');
    const ph = String(photo || '');
    if (ph && !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(ph) && !/^https:\/\/[a-z0-9.-]*googleusercontent\.com\//i.test(ph)) throw own('Format foto tidak didukung.');
    if (ph.length > PHOTO_MAX_CHARS) throw own('Foto terlalu besar. Pilih foto lain.');
    const thumb = await makeThumb(ph);
    await guard(() => db.collection('users').doc(userId).update({ name: n, photo: ph, thumb }));
  }
  async function changePassword(cur, next, next2) {
    const u = auth && auth.currentUser;
    if (!u || !hasPassword()) throw own('Akun ini masuk lewat Google dan tidak punya password.');
    if (!cur) throw own('Isi password saat ini.');
    checkPassword(next);
    if (next !== next2) throw own('Ulangi password baru tidak sama.');
    if (next === cur) throw own('Password baru harus berbeda dari password lama.');
    try {
      await u.reauthenticateWithCredential(firebase.auth.EmailAuthProvider.credential(u.email, cur));
    } catch (e) {
      if (['auth/invalid-credential', 'auth/wrong-password', 'auth/invalid-login-credentials'].includes(e.code)) throw new Error('Password saat ini salah.');
      throw new Error(friendly(e));
    }
    try { await u.updatePassword(next); } catch (e) { throw new Error(friendly(e)); }
  }

  async function signOut() {
    stopListening();
    if (auth) await auth.signOut();
  }

  /* ---------- sidik IP (anti curang undang teman) ----------
     IP diambil dari /cdn-cgi/trace (Cloudflare, satu domain; cadangan ipify), IPv6 dipotong ke /64,
     lalu di-hash SHA-256 sehingga IP asli tidak disimpan. Hanya dipakai membandingkan akun. */
  async function ipFingerprint() {
    const tries = [
      async () => { const r = await fetch('/cdn-cgi/trace', { cache: 'no-store' }); const m = /^ip=(.+)$/m.exec(await r.text()); return m && m[1].trim(); },
      async () => { const r = await fetch('https://api.ipify.org?format=json', { cache: 'no-store' }); return (await r.json()).ip; }
    ];
    for (const t of tries) {
      try {
        let ip = String((await t()) || '').trim().toLowerCase();
        if (!ip) continue;
        if (ip.includes(':')) ip = ip.split(':').slice(0, 4).join(':'); // IPv6 -> awalan /64
        return sha('onex-ip:' + ip);
      } catch (e) { /* coba cara berikutnya */ }
    }
    return '';
  }

  /* ---------- kode undangan pendek (6 karakter, tanpa I/O/0/1) ---------- */
  const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 huruf/angka: 256 % 32 == 0, jadi acak tanpa bias
  const REF_CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
  function randomRefCode() {
    const a = new Uint8Array(6);
    crypto.getRandomValues(a);
    return Array.from(a, (n) => REF_ALPHABET[n % 32]).join('');
  }
  /** Ambil kode undangan milik penyetor; bila belum ada, buat sekali (refcodes/{kode} -> uid, lalu users/{uid}.refCode). */
  async function ensureRefCode(userId) {
    return guard(async () => {
      const uref = db.collection('users').doc(userId);
      const snap = await uref.get();
      const have = snap.exists ? String(snap.data().refCode || '') : '';
      if (REF_CODE_RE.test(have)) return have;
      for (let i = 0; i < 8; i++) {
        const code = randomRefCode();
        // Aturan: dokumen kode hanya boleh DIBUAT (bukan ditimpa), jadi kode yang sudah dipakai orang lain ditolak dan diulang.
        try { await db.collection('refcodes').doc(code).set({ uid: userId }); } catch (e) { continue; }
        await uref.update({ refCode: code });
        return code;
      }
      throw new Error('Gagal membuat kode undangan. Coba lagi nanti.');
    });
  }

  /** Buat dokumen profil penyetor saat pertama kali masuk. */
  async function ensureUser(u) {
    return guard(async () => {
      const ref = db.collection('users').doc(u.uid);
      const snap = await ref.get();
      const ip = await ipFingerprint();
      if (snap.exists) {
        clearRef();
        // Akun yang belum punya sidik IP (akun lama / gagal sebelumnya): isi sekali.
        if (ip && !snap.data().ip) { try { await ref.update({ ip }); } catch (e) { /* coba lagi saat login berikutnya */ } }
        // Foto masih berupa URL Google -> ubah jadi base64 sekali (dicoba lagi di login berikutnya bila gagal).
        const d0 = snap.data();
        let cur = d0.photo;
        if (isGoogleUrl(cur)) { const b64 = await photoToBase64(cur); if (b64) { try { await ref.update({ photo: b64 }); cur = b64; } catch (e) { /* abaikan */ } } }
        // Thumbnail untuk Peringkat Mingguan: buat sekali bila belum ada.
        if (!d0.thumb && /^data:image\/jpeg;base64,/.test(String(cur || ''))) { const t = await makeThumb(cur); if (t) { try { await ref.update({ thumb: t }); } catch (e) { /* coba lagi nanti */ } } }
        return;
      }
      const email = String(u.email || '').toLowerCase();
      const name = String(u.displayName || email.split('@')[0] || 'Pengguna').trim().slice(0, 30) || 'Pengguna';
      let photo = '';
      if (u.photoURL) { photo = await photoToBase64(u.photoURL); if (!photo && isGoogleUrl(u.photoURL)) photo = u.photoURL; }
      const thumb = await makeThumb(photo);
      const base = { name, email, photo, ...(thumb ? { thumb } : {}), saldo: 0, joinedAt: now(), ...(ip ? { ip } : {}) };
      let inviter = pendingRef();
      // Kode 6 karakter -> UID pengundang lewat koleksi refcodes (tautan lama berisi UID langsung).
      if (REF_CODE_RE.test(inviter)) {
        try { const c = await db.collection('refcodes').doc(inviter).get(); inviter = c.exists ? String(c.data().uid || '') : ''; } catch (e) { inviter = ''; }
      }
      if (inviter && inviter !== u.uid) {
        try { await ref.set({ ...base, referredBy: inviter }); clearRef(); return; } catch (e) { /* kode tidak valid: daftar tanpa pengundang */ }
      }
      await ref.set(base);
      clearRef();
    });
  }

  /** Nomor WhatsApp Indonesia -> format 628xxxxxxxxxx. 08xx, +628xx, 628xx, 8xx semuanya diterima. */
  function normalizeWa(raw) {
    let n = String(raw || '').replace(/[\s().-]/g, '');
    if (n.startsWith('+')) n = n.slice(1);
    if (n.startsWith('0')) n = '62' + n.slice(1);
    else if (n.startsWith('8')) n = '62' + n;
    if (!/^628[0-9]{8,12}$/.test(n)) throw new Error('Nomor WhatsApp tidak valid. Contoh: 081234567890 (nomor Indonesia, 10–14 digit).');
    return n;
  }

  /** Penyetor: simpan / ubah nomor WhatsApp aktif milik sendiri. */
  async function saveWhatsapp(userId, raw) {
    if (!me) throw new Error('Akun tidak ditemukan.');
    const wa = normalizeWa(raw);
    await guard(() => db.collection('users').doc(userId).update({ wa, waAt: now() }));
    return wa;
  }

  /** Owner: pastikan dokumen pengaturan ada (dipakai aturan keamanan). */
  async function ensureSettings() {
    return guard(async () => {
      const ref = db.collection('settings').doc('main');
      const snap = await ref.get();
      if (!snap.exists) { await ref.set(defaultSettings()); return; }
      // Rapikan dokumen lama: tambah metode baru (LinkAja), buang yang tidak didukung (OVO).
      const have = Object.keys((snap.data() || {}).methods || {});
      const wanted = Object.keys(METHODS);
      // Maksimum tarik lama (default 200.000) dinaikkan ke batas baru. Nilai lain yang diatur owner tidak disentuh.
      const methods = (snap.data() || {}).methods || {};
      const oldMax = Object.values(methods).some((m) => m && Number(m.max) === LEGACY_MAX_WITHDRAW);
      // Minimum tarik lama (Rp 5.000) diturunkan ke batas baru. Nilai lain yang diatur owner tidak disentuh.
      const oldMin = Object.values(methods).some((m) => m && Number(m.min) === LEGACY_MIN_WITHDRAW);
      if (wanted.some((k) => !have.includes(k)) || have.some((k) => !wanted.includes(k)) || oldMax || oldMin) {
        const next = mergeSettings(snap.data());
        for (const k of wanted) {
          if (Number((methods[k] || {}).max) === LEGACY_MAX_WITHDRAW) next.methods[k].max = MAX_WITHDRAW;
          if (Number((methods[k] || {}).min) === LEGACY_MIN_WITHDRAW) next.methods[k].min = MIN_WITHDRAW;
        }
        await ref.set(next);
      }
    });
  }

  /** Owner: Gmail dari setoran yang sudah ditolak sebelum fitur "ditolak = kembali ke stok" ikut dikembalikan.
      Aman dijalankan berulang: setoran yang sudah `released` dilewati. Mengembalikan jumlah Gmail yang diproses. */
  async function releaseOldRejected() {
    return guard(async () => {
      const snap = await db.collection('subs').where('status', '==', 'rejected').get();
      const old = snap.docs.filter((d) => { const s = d.data(); return !s.auto && !s.released; });
      let done = 0;
      for (let i = 0; i < old.length; i += 90) {
        const part = old.slice(i, i + 90);
        const pools = await Promise.all(part.map((d) => db.collection('pool').doc(d.data().key).get()));
        const ops = part.map((d, j) => (b) => {
          const s = d.data();
          b.set(db.collection('subs').doc(), { ...s, credited: 0, released: true });
          b.delete(d.ref);
          if (pools[j].exists && pools[j].data().assignedTo === s.userId) b.update(pools[j].ref, { assignedTo: null, assignedAt: null, created: false });
        });
        await commitInChunks(ops, 90);
        done += part.length;
      }
      return done;
    });
  }

  const authUser = () => (auth ? auth.currentUser : null);
  const currentUser = () => me;

  /** Tolak aksi penyetor bila akun diblokir atau sistem sedang maintenance. */
  function access() {
    if (me && me.banned) throw new Error('Akunmu diblokir oleh owner.');
    if (D.settings.maintenance) throw new Error('Sistem sedang maintenance.');
  }

  /** Owner: blokir / buka blokir akun penyetor. */
  async function setBan(userId, banned, reason) {
    await guard(() => db.collection('users').doc(userId).update(banned
      ? { banned: true, bannedReason: String(reason || '').trim().slice(0, 120), bannedAt: now() }
      : { banned: false, bannedReason: '', bannedAt: null }));
  }

  /* ---------- util ---------- */
  const GMAIL_LOCAL_RE = /^[a-z0-9][a-z0-9.]{4,28}[a-z0-9]$/;
  const normKey = (local) => local.replace(/\./g, '');

  async function commitInChunks(ops, size) {
    for (let i = 0; i < ops.length; i += size) {
      const batch = db.batch();
      ops.slice(i, i + size).forEach((op) => op(batch));
      await batch.commit();
    }
  }

  /* ---------- setoran Gmail ---------- */
  function parseGmails(raw) {
    const seen = new Set();
    const valid = [];
    const invalid = [];
    const tokens = String(raw || '').split(/[\s,;]+/).map((t) => t.trim().toLowerCase()).filter(Boolean);
    for (const token of tokens) {
      let local = token;
      if (token.includes('@')) {
        const [l, domain, ...rest] = token.split('@');
        if (domain !== 'gmail.com' || rest.length) { invalid.push(token); continue; }
        local = l;
      }
      if (!GMAIL_LOCAL_RE.test(local) || local.includes('..')) { invalid.push(token); continue; }
      const key = normKey(local);
      if (seen.has(key)) continue;
      seen.add(key);
      valid.push({ gmail: local + '@gmail.com', key });
    }
    return { valid, invalid };
  }

  const AUTO_REASON = 'Bukan Gmail yang dibagikan owner untuk akun ini';
  const UNREG_REASON = 'Akun belum didaftarkan';

  /* ---------- auto cek Gmail (layanan checker eksternal, tanpa API key) ---------- */
  const CHECK_ENDPOINT = 'https://gmail.k1god.com/api/v1/check';
  const CHECK_BATCH = 300;      // batas layanan: maks. 300 email per request
  const CHECK_TIMEOUT = 20000;  // ms

  function normalizeCheck(s) {
    const v = String(s || '').toLowerCase();
    if (v === 'live' || v === 'alive' || v === 'active') return 'live';
    if (v === 'unregistered' || v === 'not_found' || v === 'not registered') return 'unregistered';
    if (v === 'verify' || v === 'ver' || v === 'verification' || v === 'verification_required') return 'verify';
    return 'unknown'; // disabled / error / tidak dikenal: jangan ditolak otomatis
  }

  /** Versi rinci untuk bot: live | verify | unregistered | disabled | other:<status mentah> | unknown. */
  function normalizeCheckDetailed(s) {
    const raw = String(s || '').trim().toLowerCase();
    const base = normalizeCheck(raw);
    if (base !== 'unknown') return base;
    if (raw === 'disabled' || raw === 'suspended' || raw === 'banned') return 'disabled';
    return raw ? 'other:' + raw.slice(0, 24) : 'unknown';
  }

  /* ---------- daftar checker (js/checker-config.js), dicoba berurutan ---------- */
  const emailOf = (x) => String(x || '').trim().toLowerCase();
  async function postJson(url, headers, body, batch) {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), CHECK_TIMEOUT) : null;
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctl ? ctl.signal : undefined });
      if (!res.ok) return null;
      return await res.json();
    } catch (e) { return null; } finally { if (timer) clearTimeout(timer); }
  }
  /** Tiap adapter: (daftar email, norm) -> Map(email -> status) berisi hanya yang berhasil dibaca. */
  const ADAPTERS = {
    async k1god(c, emails, norm) {
      const out = new Map();
      for (let i = 0; i < emails.length; i += CHECK_BATCH) {
        const data = await postJson(c.url, {}, { emails: emails.slice(i, i + CHECK_BATCH), mode: 'precision-detailed' });
        if (!data || data.success === false || !Array.isArray(data.results)) continue;
        for (const it of data.results) out.set(emailOf(it && it.email), norm(it.status));
      }
      return out;
    },
    async mbahbabat(c, emails, norm) {
      const out = new Map();
      if (!c.apiKey) return out;
      const headers = { Authorization: 'Bearer ' + c.apiKey };
      for (let i = 0; i < emails.length; i += 100) {
        const part = emails.slice(i, i + 100);
        let data = await postJson(c.url.replace(/\/$/, '') + '/check1', headers, { mail: part });
        if (!Array.isArray(data)) data = await postJson(c.url.replace(/\/$/, '') + '/check2', headers, { mail: part });
        if (!Array.isArray(data)) continue;
        for (const it of data) out.set(emailOf(it && it.email), norm(it.status === 'bad' ? '' : it.status)); // "bad" = tidak jelas, jangan ditolak
      }
      return out;
    },
    /* NETNIT /deepcheck: POST {mail:[...]}, header Authorization: Bearer KEY, maks. 500 email per request.
       Bentuk respons belum dikonfirmasi, jadi dibaca longgar: array [{email,status}], objek {results:[...]},
       peta {email: status}, atau kelompok {live:[...], ver:[...], ...}. Tidak terbaca = 'unknown' (aman). */
    async netnit(c, emails, norm) {
      const out = new Map();
      if (!c.apiKey) return out;
      const base = c.url.replace(/\/$/, '');
      const toList = (v) => (Array.isArray(v) ? v : String(v || '').split(/\s+/)).map((x) => emailOf(typeof x === 'string' ? x : x && (x.email || x.mail))).filter((x) => x.includes('@'));
      for (let i = 0; i < emails.length; i += 500) {
        const data = await postJson(base + '/deepcheck', { Authorization: 'Bearer ' + c.apiKey }, { mail: emails.slice(i, i + 500) });
        if (!data || typeof data !== 'object') continue;
        const arr = Array.isArray(data) ? data : [data.results, data.data, data.emails, data.result].find(Array.isArray);
        if (arr) {
          for (const it of arr) {
            if (!it || typeof it !== 'object') continue;
            const e = emailOf(it.email || it.mail);
            if (e) out.set(e, norm(it.status || it.state || it.result));
          }
          continue;
        }
        for (const [k, v] of Object.entries(data)) {
          if (k.includes('@')) { out.set(emailOf(k), norm(typeof v === 'string' ? v : v && v.status)); continue; }
          if (/^(live|ver|verify|verified|unregistered|disabled)$/i.test(k)) toList(v).forEach((e) => out.set(e, norm(k)));
        }
      }
      return out;
    },
    async emailscan(c, emails, norm) {
      const out = new Map();
      if (!c.apiKey) return out;
      for (let i = 0; i < emails.length; i += 5000) {
        const data = await postJson(c.url, { 'x-api-key': c.apiKey }, emails.slice(i, i + 5000));
        if (!data || typeof data !== 'object') continue;
        const list = (v) => String(v || '').split(/\s+/).map(emailOf).filter(Boolean);
        list(data.LIVE).forEach((e) => out.set(e, norm('live')));
        list(data.VERIFYED || data.VERIFIED).forEach((e) => out.set(e, norm('verify')));
        list(data.DISABLED).forEach((e) => out.set(e, norm('disabled')));
        list(data.NOTEXISTS).forEach((e) => out.set(e, norm('unregistered')));
      }
      return out;
    }
  };
  const activeCheckers = () => (Array.isArray(window.ONEX_CHECKERS) && window.ONEX_CHECKERS.length ? window.ONEX_CHECKERS : [{ id: 'k1god', type: 'k1god', enabled: true, url: CHECK_ENDPOINT }])
    .filter((c) => c && c.enabled !== false && ADAPTERS[c.type] && c.url);
  const isDefinite = (v) => v !== 'unknown' && !String(v).startsWith('other:');

  /** Cek daftar Gmail lewat beberapa checker. Checker pertama yang memberi hasil pasti menang; yang masih
      'unknown' diteruskan ke checker berikutnya. Mengembalikan Map(email -> 'live' | 'unregistered' | 'verify' | 'unknown').
      Jika semua checker offline / diblokir CORS / respons aneh, semua 'unknown' (tidak ada yang ditolak salah). */
  async function checkGmails(emails, opts) {
    const norm = opts && opts.detailed ? normalizeCheckDetailed : normalizeCheck;
    const out = new Map(emails.map((e) => [e, 'unknown']));
    for (const c of activeCheckers()) {
      const left = emails.filter((e) => !isDefinite(out.get(e)));
      if (!left.length) break;
      let got;
      try { got = await ADAPTERS[c.type](c, left, norm); } catch (e) { continue; }
      for (const [email, v] of got) { if (out.has(email) && isDefinite(v)) out.set(email, v); }
    }
    return out;
  }

  /** Setoran: (1) Gmail bukan dari stok milik akun ini -> langsung ditolak (alasan: bukan Gmail stok).
      (2) Gmail dari stok dicek otomatis lewat checker:
          Live -> status Ditinjau; Unregistered -> langsung ditolak (alasan: akun belum didaftarkan) dan Gmail kembali ke stok;
          Verify -> status Captcha; selain itu (Disabled/tidak diketahui/layanan down) -> tetap Menunggu untuk dicek owner manual. */
  async function submitGmails(userId, raw) {
    const { valid, invalid } = parseGmails(raw);
    if (!valid.length && !invalid.length) throw new Error('Tempel minimal satu Gmail.');
    if (valid.length + invalid.length > 500) throw new Error('Maksimal 500 baris sekali kirim.');
    if (!D.settings.open) throw new Error('Storan sedang ditutup oleh owner.');
    if (!me) throw new Error('Akun tidak ditemukan.');
    access();

    const taken = new Set(D.subs.filter((s) => !s.auto && !s.released).map((s) => s.key));
    const autoSeen = new Set(D.subs.filter((s) => s.auto).map((s) => s.key));
    const mine = new Set(D.pool.filter((p) => p.assignedTo === userId).map((p) => p.key));
    let rejected = 0, duplicate = 0;
    const result = { added: 0, review: 0, captcha: 0, pending: 0, unregistered: 0, rejected: 0, duplicate: 0 };
    const autoOps = [];
    const toCheck = [];

    const makeDoc = (gmail, key, status, auto, extra) => ({
      userId, gmail, key, status, auto: !!auto,
      reason: auto ? AUTO_REASON : '', createdAt: now(), reviewedAt: auto ? now() : null, ...(extra || {})
    });
    const addAuto = (gmail, key) => {
      if (autoSeen.has(key)) { duplicate++; return; }
      autoSeen.add(key);
      const ref = db.collection('subs').doc('a_' + userId + '_' + sha(key).slice(0, 24));
      autoOps.push((b) => b.set(ref, makeDoc(gmail, key, 'rejected', true)));
      rejected++;
    };

    for (const item of valid) {
      if (mine.has(item.key)) {
        if (taken.has(item.key)) { duplicate++; continue; }
        taken.add(item.key);
        toCheck.push(item);
      } else {
        addAuto(item.gmail, item.key); // bukan Gmail stok milik akun ini
      }
    }
    for (const token of invalid) addAuto(token.slice(0, 60), 'x:' + token);

    // Auto cek hanya untuk Gmail stok milik akun ini.
    const verdict = toCheck.length ? await checkGmails(toCheck.map((i) => i.gmail)) : new Map();
    const pendingOps = [];
    const unregOps = [];
    for (const item of toCheck) {
      const v = verdict.get(item.gmail) || 'unknown';
      if (v === 'unregistered') {
        // Ditolak langsung + Gmail dikembalikan ke stok (sama seperti penolakan owner).
        const subRef = db.collection('subs').doc();
        const poolRef = db.collection('pool').doc(item.key);
        const t = now();
        unregOps.push((b) => {
          b.set(subRef, { userId, gmail: item.gmail, key: item.key, status: 'rejected', auto: false, reason: UNREG_REASON, createdAt: t, reviewedAt: t, released: true, check: 'unregistered' });
          b.update(poolRef, { assignedTo: null, assignedAt: null });
        });
        result.unregistered++;
      } else {
        const status = v === 'live' ? 'review' : v === 'verify' ? 'captcha' : 'pending';
        const ref = db.collection('subs').doc(item.key);
        pendingOps.push((b) => b.set(ref, makeDoc(item.gmail, item.key, status, false, status !== 'pending' ? { reviewedAt: now(), check: v } : { check: v })));
        if (status === 'review') result.review++; else if (status === 'captcha') result.captcha++; else result.pending++;
      }
    }

    await guard(async () => {
      // Aturan keamanan memeriksa kepemilikan tiap Gmail (maks. 20 pembacaan per batch).
      await commitInChunks(pendingOps, 8);
      await commitInChunks(unregOps, 8);
      await commitInChunks(autoOps, 400);
    });
    result.added = result.review + result.captcha + result.pending;
    result.rejected = rejected + result.unregistered;
    result.duplicate = duplicate;
    result.autoStock = rejected;
    return result;
  }

  /* ---------- stok Gmail dari owner ---------- */
  const poolDoc = (gmail, key) => ({ gmail, key, assignedTo: null, assignedAt: null, createdAt: now() });

  async function addToPool(raw) {
    const { valid, invalid } = parseGmails(raw);
    const have = new Set(D.pool.map((p) => p.key));
    let added = 0, duplicate = 0;
    const ops = [];
    for (const item of valid) {
      if (have.has(item.key)) { duplicate++; continue; }
      have.add(item.key);
      const ref = db.collection('pool').doc(item.key);
      ops.push((b) => b.set(ref, poolDoc(item.gmail, item.key)));
      added++;
    }
    await guard(() => commitInChunks(ops, 400));
    return { added, duplicate, invalid: invalid.length };
  }

  async function generatePool({ prefix, suffix, count, digits }) {
    prefix = String(prefix || '').trim().toLowerCase();
    suffix = String(suffix || '').trim().toLowerCase();
    count = Math.trunc(Number(count));
    digits = Math.trunc(Number(digits));
    if (!/^[a-z0-9.]*$/.test(prefix + suffix)) throw new Error('Awalan/kata kedua hanya huruf, angka, dan titik.');
    if (!(count >= 1 && count <= 500)) throw new Error('Jumlah 1–500.');
    if (!(digits >= 2 && digits <= 8)) throw new Error('Jumlah digit acak 2–8.');
    if (!GMAIL_LOCAL_RE.test(prefix + suffix + '0'.repeat(digits)) || (prefix + suffix).includes('..')) {
      throw new Error('Hasil nama harus 6–30 karakter dan diawali huruf/angka.');
    }
    const have = new Set(D.pool.map((p) => p.key));
    const rand = (n) => Array.from(crypto.getRandomValues(new Uint32Array(n)), (b) => b % 10).join('');
    const ops = [];
    let added = 0;
    for (let tries = 0; added < count && tries < count * 20; tries++) {
      const local = prefix + suffix + rand(digits); // angka acak selalu di paling belakang, tepat sebelum @gmail.com
      const key = normKey(local);
      if (have.has(key)) continue;
      have.add(key);
      const ref = db.collection('pool').doc(key);
      ops.push((b) => b.set(ref, poolDoc(local + '@gmail.com', key)));
      added++;
    }
    if (added < count) throw new Error('Hanya ' + added + ' nama unik yang bisa dibuat. Tambah digit acak.');
    await guard(() => commitInChunks(ops, 400));
    return added;
  }

  async function removeFromPool(ids) {
    const free = new Set(D.pool.filter((p) => !p.assignedTo).map((p) => p.id));
    const targets = ids.filter((id) => free.has(id));
    await guard(() => commitInChunks(targets.map((id) => (b) => b.delete(db.collection('pool').doc(id))), 400));
    return targets.length;
  }

  /** Owner: kembalikan Gmail yang terlanjur terhapus ke penyetor yang sama (dibuat ulang di stok,
      dibagikan ke userId, dan langsung ditandai sudah dibuat/dikunci). Gmail yang sedang dipegang
      penyetor lain dilewati. Mengembalikan { restored, other, invalid }. */
  async function restoreAssigned(userId, raw) {
    if (!D.users.some((u) => u.id === userId)) throw new Error('Penyetor tidak ditemukan.');
    const { valid, invalid } = parseGmails(raw);
    if (!valid.length) throw new Error('Tempel minimal satu Gmail yang valid.');
    const seen = new Set();
    let restored = 0, other = 0;
    const ops = [];
    for (const item of valid) {
      if (seen.has(item.key)) continue;
      seen.add(item.key);
      const have = D.pool.find((p) => p.key === item.key);
      if (have && have.assignedTo && have.assignedTo !== userId) { other++; continue; }
      const ref = db.collection('pool').doc(item.key);
      const t = now();
      ops.push((b) => (have
        ? b.update(ref, { assignedTo: userId, assignedAt: have.assignedAt || t, created: true, createdSeenAt: t })
        : b.set(ref, { gmail: item.gmail, key: item.key, assignedTo: userId, assignedAt: t, createdAt: t, created: true, createdSeenAt: t })));
      restored++;
    }
    await guard(() => commitInChunks(ops, 400));
    return { restored, other, invalid: invalid.length };
  }

  /** Auto cek Gmail yang DIBAGIKAN tapi belum disetor. Bila checker menyatakan akunnya sudah dibuat
      (Live / Verify), dokumen stok ditandai created:true dan Gmail itu TIDAK bisa dihapus owner
      sampai disetor. Tanda ini permanen selama Gmail masih dipegang penyetor.
      Mengembalikan jumlah Gmail yang baru terdeteksi dibuat. */
  const CHECK_AGAIN_MS = 90 * 1000;
  const lastChecked = new Map(); // key -> waktu cek terakhir (hindari menembak layanan terus-menerus)
  async function checkAssigned(opts) {
    const force = !!(opts && opts.force);
    const submitted = new Set(D.subs.filter((s) => !s.auto && !s.released).map((s) => s.key));
    const t = Date.now();
    const targets = D.pool.filter((p) => p.assignedTo && !p.created && !submitted.has(p.key)
      && (force || t - (lastChecked.get(p.key) || 0) > CHECK_AGAIN_MS));
    if (!targets.length) return 0;
    targets.forEach((p) => lastChecked.set(p.key, t));
    const verdict = await checkGmails(targets.map((p) => p.gmail));
    const made = targets.filter((p) => { const v = verdict.get(p.gmail); return v === 'live' || v === 'verify'; });
    if (!made.length) return 0;
    await guard(() => commitInChunks(made.map((p) => (b) => b.update(db.collection('pool').doc(p.id), { created: true, createdSeenAt: now() })), 400));
    return made.length;
  }

  /* ---------- batas waktu 1 jam setelah generate ----------
     Gmail yang dibagikan (generate) harus dibuat dalam CLAIM_TTL_MS. Lewat batas dan belum dibuat
     -> otomatis kembali ke stok. Gmail yang SUDAH dibuat (Live / Verify / Disabled terdeteksi checker,
     atau sudah ditandai created) TIDAK PERNAH dikembalikan walau belum disetor. Bila checker tidak
     bisa dihubungi / hasilnya tidak pasti, Gmail juga dibiarkan (dicoba lagi di putaran berikutnya). */
  const CLAIM_TTL_MS = 60 * 60 * 1000;
  const EXPIRE_AGAIN_MS = 60 * 1000;
  const lastExpireTry = new Map();
  /** Waktu batas (ms epoch) sebuah Gmail dibagikan; NaN bila tidak ada waktu bagi. */
  function claimDeadline(p) {
    const t = Date.parse((p && p.assignedAt) || '');
    return Number.isFinite(t) ? t + CLAIM_TTL_MS : NaN;
  }
  /** Gmail dibagikan, belum disetor, belum dibuat -> masih berjalan hitung mundur. */
  const isCounting = (p, submitted) => !!(p && p.assignedTo && !p.created && !submitted.has(p.key) && Number.isFinite(claimDeadline(p)));

  async function expireAssigned(opts) {
    const force = !!(opts && opts.force);
    const owner = isOwnerUser(authUser());
    const submitted = new Set(D.subs.filter((s) => !s.auto && !s.released).map((s) => s.key));
    const t = Date.now();
    const due = D.pool.filter((p) => isCounting(p, submitted) && claimDeadline(p) <= t
      && (force || t - (lastExpireTry.get(p.key) || 0) > EXPIRE_AGAIN_MS));
    if (!due.length) return { released: 0, kept: 0 };
    due.forEach((p) => lastExpireTry.set(p.key, t));
    // Cek dulu: yang sudah dibuat jangan dikembalikan.
    const verdict = await checkGmails(due.map((p) => p.gmail), { detailed: true });
    const made = due.filter((p) => { const v = verdict.get(p.gmail); return v === 'live' || v === 'verify' || v === 'disabled'; });
    const free = due.filter((p) => verdict.get(p.gmail) === 'unregistered');
    // Owner boleh menandai created agar terkunci permanen; penyetor tidak punya izin menulisnya.
    if (owner && made.length) {
      try { await guard(() => commitInChunks(made.map((p) => (b) => b.update(db.collection('pool').doc(p.id), { created: true, createdSeenAt: now() })), 400)); } catch (e) { /* abaikan */ }
    }
    let released = 0;
    for (const p of free) {
      try {
        const ref = db.collection('pool').doc(p.id);
        const ok = await db.runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists) return false;
          const d = snap.data();
          // Pastikan masih pemegang yang sama, waktu bagi sama, dan belum ditandai dibuat.
          if (d.assignedTo !== p.assignedTo || d.assignedAt !== p.assignedAt || d.created) return false;
          tx.update(ref, { assignedTo: null, assignedAt: null });
          return true;
        });
        if (ok) released++;
      } catch (e) { /* coba lagi di putaran berikutnya */ }
    }
    return { released, kept: due.length - released };
  }

  /** Gmail dibagikan, belum disetor, dan SUDAH dibuat penyetor (dikunci dari penghapusan). */
  function lockedAssigned(data, userId) {
    return pendingAssigned(data, userId).filter((p) => p.created);
  }

  /** Owner: tarik kembali (hapus dari stok) Gmail yang sudah dibagikan tapi BELUM disetor.
      userId = 'all' untuk semua penyetor. Yang sudah disetor tidak disentuh, dan yang terdeteksi
      SUDAH DIBUAT (auto cek) juga tidak dihapus. Mengembalikan { removed, locked }. */
  async function removeAssigned(userId) {
    try { await checkAssigned({ force: true }); } catch (e) { /* lanjut dengan data yang ada */ }
    const submitted = new Set(D.subs.filter((s) => !s.auto && !s.released).map((s) => s.key));
    const cands = D.pool.filter((p) => p.assignedTo && !submitted.has(p.key) && (userId === 'all' || p.assignedTo === userId));
    const targets = cands.filter((p) => !p.created);
    await guard(() => commitInChunks(targets.map((p) => (b) => b.delete(db.collection('pool').doc(p.id))), 400));
    return { removed: targets.length, locked: cands.length - targets.length };
  }

  /** Penyetor meminta Gmail. Tiap Gmail hanya dibagikan ke satu akun (transaksi atomik). */
  async function claimGmails(userId, count) {
    if (!me) throw new Error('Akun tidak ditemukan.');
    access();
    try { await expireAssigned({ force: true }); } catch (e) { /* lanjut dengan data yang ada */ }
    const held = pendingAssigned(D, userId).length;
    if (held > 0) throw new Error('Setor dulu ' + held + ' Gmail yang belum disetor sebelum generate lagi.');
    const want = 5; // selalu 5 per generate

    return guard(async () => {
      const snap = await db.collection('pool').where('assignedTo', '==', null).limit(want).get();
      if (snap.empty) throw own('Stok Gmail sedang habis. Hubungi owner.');
      let got = [];
      await db.runTransaction(async (tx) => {
        got = [];
        const docs = await Promise.all(snap.docs.map((d) => tx.get(d.ref)));
        for (const d of docs) {
          if (!d.exists || d.data().assignedTo != null) continue;
          tx.update(d.ref, { assignedTo: userId, assignedAt: now() });
          got.push(d.data().gmail);
        }
      });
      if (!got.length) throw own('Stok Gmail baru saja diambil akun lain. Coba lagi.');
      return got;
    });
  }

  /** Gmail yang dibagikan ke akun ini dan belum disetor. */
  function pendingAssigned(data, userId) {
    const submitted = new Set(data.subs.filter((s) => !s.auto && !s.released).map((s) => s.key));
    return data.pool.filter((p) => p.assignedTo === userId && !submitted.has(p.key));
  }

  /** Ubah status setoran. Saat DITERIMA saldo penyetor otomatis bertambah sebesar harga per Gmail;
      bila status diubah lagi dari Diterima, saldo itu ditarik kembali. Jumlah yang dikreditkan disimpan
      di setoran (credited) supaya tidak pernah dihitung dua kali. */
  async function setSubStatus(ids, status, reason, opts) {
    const byAuto = !!(opts && opts.auto);
    if (!['accepted', 'rejected', 'pending', 'review', 'captcha'].includes(status)) throw new Error('Status tidak dikenal.');
    const set = new Set(ids);
    const targets = D.subs.filter((s) => set.has(s.id) && s.status !== status);
    const price = Math.trunc(Number(D.settings.price)) || 0;
    if (status === 'accepted' && targets.length && price <= 0) throw new Error('Atur harga per Gmail dulu di tab Storan sebelum menerima Gmail.');

    // saldo yang akan berubah per penyetor (kredit saat diterima, tarik kembali saat batal diterima)
    const delta = new Map();
    const refOn = D.settings.refEnabled !== false;
    const refGmail = Math.max(0, Math.trunc(Number(D.settings.refGmail)) || 0);
    const plan = targets.map((s) => {
      const had = Number(s.credited) || 0;
      const credit = status === 'accepted' ? price : 0;
      const diff = credit - had;
      if (diff) delta.set(s.userId, (delta.get(s.userId) || 0) + diff);
      // Bonus pengundang: sekali per Gmail, saat pertama kali Diterima; tidak ditarik kembali.
      const owner = D.users.find((u) => u.id === s.userId);
      const inviterId = owner && owner.referredBy;
      const inviterOk = inviterId && inviterId !== s.userId && owner.refPaid !== 'skip' && D.users.some((u) => u.id === inviterId);
      const refPay = (status === 'accepted' && refOn && refGmail > 0 && inviterOk && !(Number(s.refCredited) > 0)) ? refGmail : 0;
      return { s, credit, diff, refPay, inviterId, friend: owner ? owner.name : '' };
    });
    for (const [uid, d] of delta) {
      const user = D.users.find((u) => u.id === uid);
      if (d < 0 && (!user || (user.saldo || 0) + d < 0)) {
        throw own('Saldo ' + (user ? user.name : 'penyetor') + ' tidak cukup untuk membatalkan penerimaan (kemungkinan sudah ditarik).');
      }
    }

    const reviewedAt = status === 'pending' ? null : now();
    const reasonText = status === 'rejected' ? String(reason || '').trim().slice(0, 200) : '';
    const inc = (n) => window.firebase.firestore.FieldValue.increment(n);

    /* Ditolak → Gmail kembali ke stok (bisa dibagikan ke penyetor lain). Id dokumen setoran sama dengan
       kunci Gmail, jadi setoran yang ditolak dipindah ke id baru (riwayat penyetor tetap ada) dan id lama
       dibebaskan. Penanda `released` membuatnya tidak lagi dihitung sebagai "sudah disetor". */
    const ops = [];
    const reverts = [];
    for (const { s, credit, diff, refPay, inviterId, friend } of plan) {
      const subRef = db.collection('subs').doc(s.id);
      const poolRef = db.collection('pool').doc(s.key);
      const pool = D.pool.find((p) => p.key === s.key);
      const fields = { userId: s.userId, gmail: s.gmail, key: s.key, auto: !!s.auto, createdAt: s.createdAt, ...(s.check ? { check: s.check } : {}), ...(Number(s.refCredited) > 0 ? { refCredited: Number(s.refCredited) } : {}) };
      const refFields = refPay ? { refCredited: refPay } : {};
      const refLedger = (b) => {
        if (!refPay) return;
        b.update(db.collection('users').doc(inviterId), { saldo: inc(refPay) });
        b.set(db.collection('tx').doc(), {
          userId: inviterId, type: 'credit', amount: refPay, ref: 'gmail',
          note: 'Bonus undangan: Gmail ' + String(friend || 'teman').slice(0, 30) + ' diterima',
          by: byAuto ? 'auto' : 'owner', createdAt: now()
        });
      };
      const ledger = (b) => {
        refLedger(b);
        if (!diff) return;
        b.update(db.collection('users').doc(s.userId), { saldo: inc(diff) });
        b.set(db.collection('tx').doc(), {
          userId: s.userId, type: diff > 0 ? 'credit' : 'debit', amount: diff,
          note: (diff > 0 ? (byAuto ? 'Gmail diterima otomatis (Ditinjau lewat 24-30 jam): ' : 'Gmail diterima: ') : 'Penerimaan dibatalkan: ') + String(s.gmail || '').slice(0, 80),
          by: byAuto ? 'auto' : 'owner', createdAt: now()
        });
      };

      if (status === 'rejected' && !s.auto && !s.released) {
        ops.push((b) => {
          b.set(db.collection('subs').doc(), { ...fields, status, reason: reasonText, reviewedAt, credited: credit, released: true });
          b.delete(subRef);
          if (pool && pool.assignedTo === s.userId) b.update(poolRef, { assignedTo: null, assignedAt: null, created: false });
          ledger(b);
        });
      } else if (status !== 'rejected' && s.released) {
        // Batal tolak: hanya bila Gmail masih bebas di stok (belum dibagikan ke orang lain).
        if (!pool || (pool.assignedTo && pool.assignedTo !== s.userId)) {
          throw own('Gmail ' + s.gmail + ' sudah dipakai penyetor lain atau dihapus dari stok, status tidak bisa diubah lagi.');
        }
        reverts.push({ poolRef, userId: s.userId, write: (b) => {
          b.set(db.collection('subs').doc(s.key), { ...fields, ...refFields, status, reason: '', reviewedAt, credited: credit });
          b.delete(subRef);
          b.update(poolRef, { assignedTo: s.userId, assignedAt: now() });
          ledger(b);
        } });
      } else {
        ops.push((b) => {
          b.update(subRef, { status, reason: reasonText, reviewedAt, credited: credit, ...refFields });
          ledger(b);
        });
      }
    }

    await guard(async () => {
      await commitInChunks(ops, 90); // maks. 5 penulisan per setoran, di bawah batas 500 per batch
      for (const r of reverts) {
        // Dibaca ulang di dalam transaksi supaya tidak menimpa Gmail yang baru saja diambil penyetor lain.
        await db.runTransaction(async (tx) => {
          const snap = await tx.get(r.poolRef);
          const holder = snap.exists ? snap.data().assignedTo : undefined;
          if (!snap.exists || (holder && holder !== r.userId)) throw own('Gmail baru saja dipakai penyetor lain, status tidak bisa diubah lagi.');
          r.write(tx);
        });
      }
    });
    return targets.length;
  }


  /* ---------- auto ACC: status Ditinjau otomatis Diterima setelah 24-30 jam ----------
     Jeda 24-30 jam (tetap, diturunkan dari kunci Gmail) dihitung sejak reviewedAt (saat berstatus Ditinjau).
     Stor berjarak di bawah 1 jam diterima serentak. Firestore hanya mengizinkan owner mengubah setoran/saldo
     dan proyek ini tanpa server, jadi pemeriksaan berjalan saat dashboard owner terbuka. */
  const AUTO_ACC_MIN_H = 24;
  const AUTO_ACC_MAX_H = 30;
  const AUTO_ACC_BATCH_MS = 3600000; // stor dalam rentang 1 jam dianggap satu kelompok
  function autoAccDelayMs(sub) {
    const hex = sha(String(sub.key || sub.id || '')).slice(0, 8);
    const frac = (parseInt(hex, 16) % 10000) / 10000; // 0 .. <1
    return Math.round((AUTO_ACC_MIN_H + frac * (AUTO_ACC_MAX_H - AUTO_ACC_MIN_H)) * 3600000);
  }
  /* Stor satu penyetor yang berjarak di bawah 1 jam dari stor pertama kelompoknya diterima di waktu yang sama:
     jeda 24-30 jam diambil dari Gmail pertama kelompok, dihitung dari Ditinjau terakhir di kelompok itu. */
  let accCache = { subs: null, map: null };
  function autoAccMap() {
    if (accCache.subs === D.subs && accCache.map) return accCache.map;
    const map = new Map();
    const byUser = new Map();
    for (const x of D.subs) {
      if (x.auto || x.released) continue;
      if (!byUser.has(x.userId)) byUser.set(x.userId, []);
      byUser.get(x.userId).push(x);
    }
    for (const list of byUser.values()) {
      list.sort((p, q) => Date.parse(p.createdAt || '') - Date.parse(q.createdAt || '') || String(p.key).localeCompare(String(q.key)));
      let i = 0;
      while (i < list.length) {
        const t0 = Date.parse(list[i].createdAt || '');
        let j = i;
        while (j + 1 < list.length && Number.isFinite(t0) && Date.parse(list[j + 1].createdAt || '') - t0 < AUTO_ACC_BATCH_MS) j++;
        const group = list.slice(i, j + 1);
        const revs = group.filter((x) => x.status === 'review').map((x) => Date.parse(x.reviewedAt || '')).filter(Number.isFinite);
        if (revs.length) {
          const at = Math.max(...revs) + autoAccDelayMs(group[0]);
          for (const x of group) if (x.status === 'review') map.set(x.id, at);
        }
        i = j + 1;
      }
    }
    accCache = { subs: D.subs, map };
    return map;
  }
  /** Waktu (ms epoch) setoran Ditinjau ini akan otomatis diterima; null bila bukan Ditinjau. */
  const autoAccOn = () => !D || !D.settings || D.settings.autoAcc !== false;
  function autoAccAt(sub) {
    if (!autoAccOn()) return null;
    if (!sub || sub.status !== 'review' || sub.auto || sub.released) return null;
    const v = autoAccMap().get(sub.id);
    return v === undefined ? null : v;
  }
  function autoAccDue(data) {
    const t = Date.now();
    return data.subs.filter((x) => { const at = autoAccAt(x); return at !== null && at <= t; });
  }
  let autoAccBusy = false;
  /** Owner: terima otomatis semua setoran Ditinjau yang sudah lewat 24-30 jam. Mengembalikan jumlah yang diterima. */
  async function autoAcceptDue() {
    if (autoAccBusy || !D || !D.settings) return 0;
    if ((Math.trunc(Number(D.settings.price)) || 0) <= 0) return 0; // harga belum diatur
    const due = autoAccDue(D);
    if (!due.length) return 0;
    autoAccBusy = true;
    try { return await setSubStatus(due.map((x) => x.id), 'accepted', '', { auto: true }); } finally { autoAccBusy = false; }
  }

  /* ---------- undang teman: bonus per teman yang daftar ----------
     Dibayar saat teman sudah mengisi nomor WhatsApp (akun sungguhan) dan nomornya beda dengan nomor pengundang.
     Satu teman hanya dibayar sekali (refPaid). Saldo hanya bisa diubah owner, jadi berjalan di dashboard owner. */
  let inviteBusy = false;
  async function payInviteBonuses() {
    if (inviteBusy || !D || !D.settings || !D.users) return 0;
    if (D.settings.refEnabled === false) return 0;
    const amount = Math.max(0, Math.trunc(Number(D.settings.refInvite)) || 0);
    if (amount <= 0) return 0;
    const byId = new Map(D.users.map((u) => [u.id, u]));
    // Butuh sidik IP teman dan pengundang; bila salah satunya belum ada, ditunda (bukan dibayar) sampai terisi.
    const due = D.users.filter((u) => u.referredBy && u.wa && u.ip && !u.refPaid && byId.has(u.referredBy) && byId.get(u.referredBy).ip && u.referredBy !== u.id);
    if (!due.length) return 0;
    inviteBusy = true;
    let paid = 0;
    try {
      for (const u of due) {
        const inv = byId.get(u.referredBy);
        // IP sama dengan pengundang, atau teman lain dari pengundang yang sama sudah dibayar dengan IP yang sama.
        const sameIpPaid = D.users.some((o) => o.id !== u.id && o.referredBy === u.referredBy && o.refPaid === true && o.ip === u.ip);
        const why = inv.banned ? 'banned' : (inv.wa && inv.wa === u.wa) ? 'wa' : (inv.email && inv.email === u.email) ? 'email' : (inv.ip === u.ip) ? 'ip' : sameIpPaid ? 'ip-dup' : '';
        const fraud = !!why;
        await guard(() => db.runTransaction(async (tx) => {
          const fRef = db.collection('users').doc(u.id);
          const iRef = db.collection('users').doc(u.referredBy);
          const [fs, is] = await Promise.all([tx.get(fRef), tx.get(iRef)]);
          if (!fs.exists || !is.exists || fs.data().refPaid) return;
          if (fraud) { tx.update(fRef, { refPaid: 'skip', refSkip: why }); return; }
          tx.update(fRef, { refPaid: true, refPaidAt: now() });
          tx.update(iRef, { saldo: (is.data().saldo || 0) + amount });
          tx.set(db.collection('tx').doc(), {
            userId: u.referredBy, type: 'credit', amount, ref: 'invite',
            note: 'Bonus undangan: ' + String(u.name || 'teman').slice(0, 30) + ' bergabung',
            by: 'auto', createdAt: now()
          });
          paid++;
        }));
      }
    } finally { inviteBusy = false; }
    return paid;
  }

  /** Sembunyikan setoran selesai (Diterima/Ditolak) dari daftar Storan owner. Dokumen tidak dihapus:
      riwayat penyetor, saldo, dan penanda "sudah disetor" tetap utuh (Gmail tidak bisa disetor ulang). */
  async function hideSubs(ids) {
    const set = new Set(ids);
    const targets = D.subs.filter((s) => set.has(s.id) && !s.ownerHidden && (s.status === 'accepted' || s.status === 'rejected'));
    if (!targets.length) throw new Error('Hanya storan berstatus Diterima atau Ditolak yang bisa dihapus.');
    await guard(() => commitInChunks(targets.map((s) => (b) => b.update(db.collection('subs').doc(s.id), { ownerHidden: true })), 400));
    return targets.length;
  }

  /* ---------- pesan popup dari owner ---------- */
  const MSG_TITLE_MAX = 60;
  const MSG_BODY_MAX = 500;

  /** Owner: kirim pesan popup ke semua penyetor (to = 'all') atau satu penyetor (to = id akun). */
  async function sendMessage({ title, body, to }) {
    title = String(title || '').trim().slice(0, MSG_TITLE_MAX) || 'Pesan dari owner';
    body = String(body || '').trim();
    if (!body) throw new Error('Isi pesan tidak boleh kosong.');
    if (body.length > MSG_BODY_MAX) throw new Error('Isi pesan maksimal ' + MSG_BODY_MAX + ' karakter.');
    if (to !== 'all' && !D.users.some((u) => u.id === to)) throw new Error('Penerima tidak ditemukan.');
    await guard(() => db.collection('messages').add({ title, body, to, createdAt: now() }));
  }

  /** Penyetor: tandai pesan sudah dibaca di server, supaya tidak muncul lagi di perangkat lain. */
  async function markMessageRead(messageId, userId) {
    await guard(() => db.collection('msgReads').doc(messageId + '_' + userId).set({ userId, messageId, readAt: now() }));
  }

  async function deleteMessage(id) {
    await guard(() => db.collection('messages').doc(id).delete());
  }

  /* ---------- saldo ---------- */
  /** Saldo yang bisa ditarik = saldo dikurangi penarikan yang masih menunggu. */
  function available(data, userId) {
    const user = data.users.find((u) => u.id === userId);
    const held = data.wd.filter((w) => w.userId === userId && w.status === 'pending').reduce((n, w) => n + w.amount, 0);
    return Math.max(0, (user ? user.saldo : 0) - held);
  }

  async function adjustSaldo(userId, delta, note, by) {
    delta = Math.trunc(Number(delta));
    if (!Number.isFinite(delta) || delta === 0) throw new Error('Nominal harus angka bulat bukan nol.');
    if (Math.abs(delta) > 1e9) throw new Error('Nominal terlalu besar.');
    return guard(async () => {
      const ref = db.collection('users').doc(userId);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) throw own('Penyetor tidak ditemukan.');
        const saldo = snap.data().saldo || 0;
        if (saldo + delta < 0) throw own('Saldo tidak boleh menjadi negatif.');
        tx.update(ref, { saldo: saldo + delta });
        tx.set(db.collection('tx').doc(), {
          userId, type: delta > 0 ? 'credit' : 'debit', amount: delta,
          note: String(note || '').trim().slice(0, 120), by: by || 'owner', createdAt: now()
        });
        return saldo + delta;
      });
    });
  }

  /** Permintaan penarikan. Saldo baru dipotong saat owner menyetujui. */
  async function requestWithdraw(userId, method, number, amount) {
    amount = Math.trunc(Number(amount));
    number = String(number || '').replace(/[\s-]/g, '');
    const cfg = D.settings.methods[method];
    if (!cfg || !cfg.enabled) throw new Error('Metode penarikan tidak tersedia.');
    if (!/^\d{8,16}$/.test(number)) throw new Error('Nomor tujuan harus 8–16 digit.');
    if (!Number.isFinite(amount) || amount < cfg.min) throw new Error('Minimum penarikan ' + cfg.min.toLocaleString('id-ID') + '.');
    if (amount > cfg.max) throw new Error('Maksimum penarikan ' + cfg.max.toLocaleString('id-ID') + '.');
    if (!me) throw new Error('Akun tidak ditemukan.');
    access();
    if (available(D, userId) < amount) throw new Error('Saldo tidak cukup.');
    return guard(async () => {
      const wd = { userId, method, number, amount, fee: cfg.fee, status: 'pending', note: '', createdAt: now(), resolvedAt: null };
      await db.collection('wd').add(wd);
      return wd;
    });
  }

  /** Rencana "tarik semua": seluruh saldo yang bisa ditarik, dibagi rata bila melebihi batas maksimum per permintaan. */
  const MAX_PARTS = 10;
  function planFullWithdraw(data, userId, method) {
    const cfg = data.settings.methods[method];
    const avail = available(data, userId);
    const plan = { amounts: [], total: 0, fee: 0, avail, leftover: avail, capped: false, cfg };
    if (!cfg || !cfg.enabled || avail < cfg.min) return plan;
    let n = Math.ceil(avail / cfg.max);
    let amounts = [];
    if (n <= MAX_PARTS) {
      const base = Math.floor(avail / n);
      const extra = avail - base * n;
      amounts = Array.from({ length: n }, (_, i) => base + (i < extra ? 1 : 0));
    }
    if (!amounts.length || Math.min(...amounts) < cfg.min) {
      amounts = [];
      let rest = avail;
      while (rest >= cfg.min && amounts.length < MAX_PARTS) {
        const part = Math.min(rest, cfg.max);
        amounts.push(part);
        rest -= part;
      }
    }
    plan.amounts = amounts;
    plan.total = amounts.reduce((a, b) => a + b, 0);
    plan.fee = amounts.length * cfg.fee;
    plan.leftover = avail - plan.total;
    plan.capped = plan.leftover >= cfg.min;
    return plan;
  }

  /** Kirim beberapa permintaan penarikan sekaligus (satu per nominal). Saldo dicek sekali untuk totalnya. */
  async function requestWithdrawMany(userId, method, number, amounts) {
    number = String(number || '').replace(/[\s-]/g, '');
    const cfg = D.settings.methods[method];
    if (!cfg || !cfg.enabled) throw new Error('Metode penarikan tidak tersedia.');
    if (!/^\d{8,16}$/.test(number)) throw new Error('Nomor tujuan harus 8–16 digit.');
    if (!me) throw new Error('Akun tidak ditemukan.');
    access();
    amounts = (amounts || []).map((a) => Math.trunc(Number(a)));
    if (!amounts.length || amounts.length > MAX_PARTS) throw new Error('Jumlah permintaan tidak valid.');
    if (amounts.some((a) => !Number.isFinite(a) || a < cfg.min || a > cfg.max)) throw new Error('Nominal di luar batas min/maks metode ini.');
    if (amounts.reduce((a, b) => a + b, 0) > available(D, userId)) throw new Error('Saldo tidak cukup.');
    let done = 0;
    try {
      for (const amount of amounts) {
        await guard(() => db.collection('wd').add({ userId, method, number, amount, fee: cfg.fee, status: 'pending', note: '', createdAt: now(), resolvedAt: null }));
        done++;
      }
    } catch (e) {
      if (done) throw new Error(done + ' dari ' + amounts.length + ' permintaan terkirim, sisanya gagal: ' + e.message);
      throw e;
    }
    return done;
  }

  async function resolveWithdraw(id, status, note) {
    if (!['approved', 'rejected'].includes(status)) throw new Error('Status tidak dikenal.');
    note = String(note || '').trim().slice(0, 200);
    return guard(async () => {
      const wdRef = db.collection('wd').doc(id);
      return db.runTransaction(async (tx) => {
        const wdSnap = await tx.get(wdRef);
        if (!wdSnap.exists) throw own('Penarikan tidak ditemukan.');
        const wd = wdSnap.data();
        if (wd.status !== 'pending') throw own('Penarikan sudah diproses.');
        if (status === 'approved') {
          const userRef = db.collection('users').doc(wd.userId);
          const userSnap = await tx.get(userRef);
          const saldo = userSnap.exists ? userSnap.data().saldo || 0 : 0;
          if (saldo < wd.amount) throw own('Saldo penyetor tidak cukup untuk penarikan ini.');
          tx.update(userRef, { saldo: saldo - wd.amount });
          tx.set(db.collection('tx').doc(), {
            userId: wd.userId, type: 'debit', amount: -wd.amount,
            note: 'Penarikan ' + methodName(wd.method), by: 'owner', createdAt: now()
          });
        }
        tx.update(wdRef, { status, note, resolvedAt: now() });
        return { ...wd, status, note };
      });
    });
  }

  /* ---------- pengaturan ---------- */
  async function updateSettings(patch) {
    const next = mergeSettings(D.settings);
    if ('open' in patch) next.open = !!patch.open;
    if ('maintenance' in patch) next.maintenance = !!patch.maintenance;
    if ('autoAcc' in patch) next.autoAcc = !!patch.autoAcc;
    if ('refEnabled' in patch) next.refEnabled = !!patch.refEnabled;
    for (const k of ['refInvite', 'refGmail']) {
      if (k in patch) {
        const n = Math.trunc(Number(patch[k]));
        if (!Number.isFinite(n) || n < 0 || n > 1000000) throw new Error('Bonus undang teman harus angka 0–1.000.000.');
        next[k] = n;
      }
    }
    if ('maintenanceMsg' in patch) next.maintenanceMsg = String(patch.maintenanceMsg || '').trim().slice(0, 200);
    if ('maxHold' in patch) {
      const n = Math.trunc(Number(patch.maxHold));
      if (!(n >= 1 && n <= 500)) throw new Error('Batas ambil Gmail 1–500.');
      next.maxHold = n;
    }
    if ('price' in patch) {
      const n = Math.trunc(Number(patch.price));
      if (!Number.isFinite(n) || n < 0 || n > 10000000) throw new Error('Harga per Gmail harus angka 0–10.000.000.');
      next.price = n;
    }
    if ('requiredPassword' in patch) next.requiredPassword = String(patch.requiredPassword || '').trim().slice(0, 64);
    if (patch.methods) {
      for (const key of Object.keys(METHODS)) {
        const m = patch.methods[key];
        if (!m) continue;
        const min = Math.trunc(Number(m.min));
        const max = Math.trunc(Number(m.max));
        const fee = Math.trunc(Number(m.fee));
        if (Number.isFinite(min) && min < MIN_WITHDRAW) throw new Error('Minimum tarik ' + METHODS[key] + ' tidak boleh di bawah ' + MIN_WITHDRAW.toLocaleString('id-ID') + '.');
        if (Number.isFinite(max) && max > MAX_WITHDRAW) throw new Error('Maksimum tarik ' + METHODS[key] + ' tidak boleh di atas ' + MAX_WITHDRAW.toLocaleString('id-ID') + '.');
        if (![min, max, fee].every(Number.isFinite) || min < 0 || fee < 0 || max < min) {
          throw new Error('Nilai ' + METHODS[key] + ' tidak valid (min ≤ max, fee ≥ 0).');
        }
        next.methods[key] = { enabled: !!m.enabled, min, max, fee };
      }
    }
    await guard(() => db.collection('settings').doc('main').set(next));
    return next;
  }

  /** Owner: RESET SEMUA DATA PENYETOR, akun tetap ada. Menghapus permanen:
      - semua riwayat setoran (`subs`), mutasi saldo (`tx`), dan penarikan (`wd`)
      - pesan popup (`messages`) beserta tanda baca (`msgReads`)
      - Gmail yang sudah dibagikan ke penyetor (`pool` dengan assignedTo terisi)
      Saldo semua akun di-nol-kan. Akun (`users`: nama, email, WhatsApp, status blokir) TIDAK dihapus.
      Stok Gmail yang belum dibagikan dan pengaturan (`settings/main`) juga tidak disentuh. */
  async function resetAllUsers() {
    return guard(async () => {
      const ops = [];
      const counts = { users: 0, subs: 0, tx: 0, wd: 0, messages: 0, msgReads: 0, pool: 0 };
      for (const name of ['subs', 'tx', 'wd', 'messages', 'msgReads', 'board']) {
        const snap = await db.collection(name).get();
        counts[name] = snap.size;
        snap.docs.forEach((d) => ops.push((b) => b.delete(d.ref)));
      }
      let poolDocs;
      try { poolDocs = (await db.collection('pool').where('assignedTo', '!=', null).get()).docs; }
      catch (e) { poolDocs = (await db.collection('pool').get()).docs.filter((d) => d.data().assignedTo); }
      counts.pool = poolDocs.length;
      poolDocs.forEach((d) => ops.push((b) => b.delete(d.ref)));
      const users = await db.collection('users').get();
      counts.users = users.size;
      users.docs.forEach((d) => ops.push((b) => b.update(d.ref, { saldo: 0 })));
      await commitInChunks(ops, 400);
      return counts;
    });
  }

  /** Detak jantung backend otomatis (Cloud Function `onexAuto`, ditulis tiap menit ke settings/server).
      Mengembalikan { active, at, last, errors } -- active = detak terakhir < 3 menit lalu. Selama aktif,
      penyapu di browser owner (auto ACC, auto cek, kembali ke stok, peringkat) dimatikan agar tidak ganda. */
  /** Status "backend ringan" Cloudflare (functions/api/tick.js): aktif bila detak jantung < 3 menit. */
  async function edgeStatus() {
    try {
      const s = await db.collection('settings').doc('edge').get();
      if (!s.exists) return { active: false };
      const d = s.data() || {};
      const at = Date.parse(d.at || '');
      return { active: Number.isFinite(at) && Date.now() - at < 180000, at: Number.isFinite(at) ? at : 0, last: d.last || {}, errors: d.errors || {} };
    } catch (e) { return { active: false }; }
  }
  async function serverStatus() {
    try {
      const s = await db.collection('settings').doc('server').get();
      if (!s.exists) return { active: false };
      const d = s.data() || {};
      const at = Date.parse(d.at || '');
      return { active: Number.isFinite(at) && Date.now() - at < 180000, at: Number.isFinite(at) ? at : 0, last: d.last || {}, errors: d.errors || {}, version: d.version || '' };
    } catch (e) { return { active: false }; }
  }

  /** Owner: tulis leaderboard mingguan (dibaca penyetor di menu Peringkat). */
  async function publishBoard(payload) {
    await guard(() => db.collection('board').doc('main').set({ ...payload, updatedAt: now() }));
  }

  /* ---------- cadangan & ringkasan ---------- */
  function exportData() { return JSON.stringify(D, null, 2); }

  function countsFor(subs) {
    const c = { total: subs.length, pending: 0, accepted: 0, rejected: 0, review: 0, captcha: 0 };
    for (const s of subs) c[s.status] = (c[s.status] || 0) + 1;
    return c;
  }

  const Z = (window.ONEX = window.ONEX || {});
  Z.store = {
    METHODS, methodName, MIN_WITHDRAW, MAX_WITHDRAW, OWNER_EMAIL, configured,
    normalizeWa, saveWhatsapp, onAuth, signInGoogle, signUpUsername, signInUsername, idLabel, isRefCode, setPendingRef, clearPendingRef, saveProfile, changePassword, hasPassword, googlePhoto, photoToBase64, NAME_MAX, normUsername, PASSWORD_MIN, signOut, ensureUser, ensureRefCode, ensureSettings, releaseOldRejected, isOwnerUser, authUser, currentUser,
    listenUser, listenOwner, stopListening, refreshNow, edgeStatus, onChanges, isLoaded, load: () => D,
    parseGmails, submitGmails, checkGmails, addToPool, generatePool, removeFromPool, removeAssigned, restoreAssigned, checkAssigned, expireAssigned, claimDeadline, isCounting, CLAIM_TTL_MS, lockedAssigned, claimGmails, pendingAssigned,
    setSubStatus, autoAcceptDue, payInviteBonuses, ipFingerprint, pendingRef, autoAccAt, autoAccOn, AUTO_ACC_MIN_H, AUTO_ACC_MAX_H, hideSubs, sendMessage, deleteMessage, markMessageRead, MSG_TITLE_MAX, MSG_BODY_MAX, adjustSaldo, setBan, requestWithdraw, requestWithdrawMany, planFullWithdraw, resolveWithdraw, updateSettings, available,
    exportData, countsFor, resetAllUsers, publishBoard, serverStatus
  };
})();
