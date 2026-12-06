/* ONEX — Bot Telegram untuk owner. Berjalan sepenuhnya di browser (tanpa VPS, tanpa server, tanpa Cloud Functions).

   Cara kerja:
   - Menerima perintah lewat long polling `getUpdates` langsung dari browser ke api.telegram.org.
   - Notifikasi dipicu oleh listener realtime Firestore yang sudah dipakai owner.html (store.onChanges).
   - Token dan chat ID disimpan HANYA di localStorage browser ini. Tidak ditulis ke Firestore
     (dokumen settings bisa dibaca semua penyetor yang login, jadi token tidak boleh ada di sana).
   - Hanya SATU pemanggil getUpdates per bot yang boleh aktif. Antar tab di browser yang sama dijaga
     lewat Web Locks API; antar perangkat berbeda Telegram akan menjawab 409 (ditampilkan sebagai Konflik).
   - Bot hanya hidup selama halaman owner terbuka dan login. */
(function () {
  'use strict';

  const S = window.ONEX.store;
  const LS_KEY = 'onex_tg_v1';
  const API = 'https://api.telegram.org/bot';
  const POLL_SECONDS = 25;
  const PAIR_TTL = 10 * 60 * 1000;
  const MAX_AGE_S = 300; // abaikan pesan yang lebih tua dari ini (antrean lama saat bot mati)

  /* ---------- konfigurasi (localStorage) ---------- */
  const DEFAULTS = {
    token: '', username: '', chatId: '', enabled: false, keepAwake: false,
    recapHour: 21, stockMin: 20, lastRecap: '',
    ev: { sub: true, wd: true, user: true, stock: true, recap: true }
  };

  function load() {
    let raw = {};
    try { raw = JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {}; } catch (e) { raw = {}; }
    return { ...DEFAULTS, ...raw, ev: { ...DEFAULTS.ev, ...(raw.ev || {}) } };
  }
  function save(patch) {
    const cur = load();
    const next = { ...cur, ...patch, ev: { ...cur.ev, ...((patch && patch.ev) || {}) } };
    try { localStorage.setItem(LS_KEY, JSON.stringify(next)); } catch (e) { throw new Error('Browser menolak menyimpan data (mode privat / penyimpanan penuh).'); }
    if (patch && 'keepAwake' in patch) applyWake();
    emit();
    return next;
  }

  /* ---------- status, log, langganan UI ---------- */
  let state = { status: 'off', detail: '' };
  const logs = [];
  const subs = new Set();
  const emit = () => subs.forEach((fn) => { try { fn(); } catch (e) { /* abaikan */ } });
  function setState(status, detail) { state = { status, detail: detail || '' }; emit(); }
  function log(kind, text) {
    logs.unshift({ t: Date.now(), kind, text: String(text) });
    if (logs.length > 40) logs.length = 40;
    emit();
  }
  const subscribe = (fn) => { subs.add(fn); return () => subs.delete(fn); };

  /* ---------- util ---------- */
  const esc = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const rp = (n) => 'Rp ' + Number(n || 0).toLocaleString('id-ID');
  const n0 = (n) => Number(n || 0).toLocaleString('id-ID');
  const dayKey = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const isToday = (iso) => { const t = Date.parse(iso); return Number.isFinite(t) && dayKey(new Date(t)) === dayKey(new Date()); };
  function ago(iso) {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return '-';
    const m = Math.max(0, Math.round((Date.now() - t) / 60000));
    if (m < 1) return 'baru saja';
    if (m < 60) return m + ' mnt';
    if (m < 1440) return Math.round(m / 60) + ' jam';
    return Math.round(m / 1440) + ' hari';
  }
  const clock = () => new Date().toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  const sleep = (ms, signal) => new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
  });

  /* ---------- Telegram Bot API ---------- */
  async function api(token, method, body, timeoutMs, signal) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs || 15000);
    if (signal) {
      if (signal.aborted) ctl.abort();
      else signal.addEventListener('abort', () => ctl.abort(), { once: true });
    }
    let res;
    try {
      res = await fetch(API + token + '/' + method, {
        method: 'POST', headers: body instanceof FormData ? {} : { 'Content-Type': 'application/json' }, body: body instanceof FormData ? body : JSON.stringify(body || {}), signal: ctl.signal
      });
    } catch (e) {
      const err = new Error(signal && signal.aborted ? 'Dihentikan.' : 'Tidak bisa menghubungi Telegram (jaringan bermasalah atau waktu habis).');
      err.code = 0;
      err.aborted = !!(signal && signal.aborted);
      throw err;
    } finally { clearTimeout(timer); }
    let data = null;
    try { data = await res.json(); } catch (e) { /* respons bukan JSON */ }
    if (!data || !data.ok) {
      const err = new Error((data && data.description) || ('HTTP ' + res.status));
      err.code = (data && data.error_code) || res.status;
      err.retry = data && data.parameters && data.parameters.retry_after;
      throw err;
    }
    return data.result;
  }

  function explain(e) {
    if (!e) return 'Terjadi kesalahan.';
    if (e.code === 401 || e.code === 404) return 'Token ditolak Telegram (salah atau sudah dicabut di @BotFather).';
    if (e.code === 409) return 'Konflik: bot ini juga sedang dipolling di tempat lain (perangkat lain, VPS, atau webhook). Matikan yang lain.';
    if (e.code === 403) return 'Telegram menolak mengirim: bot diblokir atau chat belum menekan Start.';
    return e.message || 'Terjadi kesalahan.';
  }

  const chunk = (text, max) => {
    if (text.length <= max) return [text];
    const out = [];
    let cur = '';
    for (const line of text.split('\n')) {
      if ((cur + '\n' + line).length > max && cur) { out.push(cur); cur = line; } else cur = cur ? cur + '\n' + line : line;
    }
    if (cur) out.push(cur);
    return out;
  };

  /* ---------- foto banner di tiap menu ---------- */
  const PHOTO_PATH = 'images/onx-bot.jpg';
  const PHOTO_KEY = 'onex_tg_photo_v1';
  const CAP_MAX = 1000; // batas caption Telegram 1024; sisakan ruang aman
  const msgKind = new Map(); // "chat:msgId" -> true bila pesan itu berupa foto
  function rememberKind(chat, id, isPhoto) {
    msgKind.set(String(chat) + ':' + id, !!isPhoto);
    if (msgKind.size > 300) msgKind.delete(msgKind.keys().next().value);
  }
  const botId = (token) => String(token || '').split(':')[0];
  function photoFileId(token) {
    try { const o = JSON.parse(localStorage.getItem(PHOTO_KEY) || '{}'); return o.bot === botId(token) ? o.id || '' : ''; } catch (e) { return ''; }
  }
  function savePhotoId(token, id) { try { localStorage.setItem(PHOTO_KEY, JSON.stringify({ bot: botId(token), id })); } catch (e) { /* abaikan */ } }
  // Untuk pesan panjang (tidak muat sebagai caption): foto ditampilkan lewat pratinjau tautan di atas teks (hanya bila situs publik).
  function publicPhotoUrl() {
    try {
      const u = new URL(PHOTO_PATH, location.href);
      if (u.protocol !== 'https:' || /^(localhost|127\.|10\.|192\.168\.)/.test(u.hostname)) return null;
      return u.href;
    } catch (e) { return null; }
  }
  async function sendPhotoCaption(token, chatId, caption, kb) {
    const base = { chat_id: chatId, caption, parse_mode: 'HTML' };
    if (kb) base.reply_markup = { inline_keyboard: kb };
    const sig = ctl && ctl.signal;
    const id = photoFileId(token);
    if (id) {
      try { return await api(token, 'sendPhoto', { ...base, photo: id }, 20000, sig); } catch (e) { if (e.code !== 400) throw e; }
    }
    const res = await fetch(PHOTO_PATH);
    if (!res.ok) throw new Error('Foto bot tidak ditemukan.');
    const fd = new FormData();
    Object.keys(base).forEach((k) => fd.append(k, typeof base[k] === 'string' || typeof base[k] === 'number' ? String(base[k]) : JSON.stringify(base[k])));
    fd.append('photo', await res.blob(), 'onex.jpg');
    const out = await api(token, 'sendPhoto', fd, 45000, sig);
    const ph = out && out.photo;
    if (ph && ph.length) savePhotoId(token, ph[ph.length - 1].file_id);
    return out;
  }

  /** Kirim pesan ke chat terhubung (atau chat tertentu). Tidak butuh polling aktif.
      photo = true: tampilan menu dikirim dengan foto banner ONEX. */
  async function send(text, kb, chat, photo) {
    const cfg = load();
    const chatId = chat || cfg.chatId;
    if (!cfg.token) throw new Error('Token bot belum diisi.');
    if (!chatId) throw new Error('Chat belum terhubung. Tekan Hubungkan chat.');
    text = String(text);
    if (photo && kb && text.length <= CAP_MAX) {
      try {
        const m = await sendPhotoCaption(cfg.token, chatId, text, kb);
        if (m && m.message_id) rememberKind(chatId, m.message_id, true);
        return;
      } catch (e) {
        if (e.aborted || e.code === 429 || e.code === 401 || e.code === 403) throw e;
        // gagal kirim foto (mis. file tidak ada): lanjut sebagai teks biasa
      }
    }
    const pu = photo ? publicPhotoUrl() : null;
    const parts = chunk(text, 3800);
    for (let i = 0; i < parts.length; i++) {
      const body = { chat_id: chatId, text: parts[i], parse_mode: 'HTML' };
      if (pu && i === 0) body.link_preview_options = { url: pu, show_above_text: true, prefer_large_media: true };
      else body.disable_web_page_preview = true;
      if (kb && i === parts.length - 1) body.reply_markup = { inline_keyboard: kb };
      const m = await api(cfg.token, 'sendMessage', body, 20000, ctl && ctl.signal);
      if (kb && i === parts.length - 1 && m && m.message_id) rememberKind(chatId, m.message_id, false);
    }
  }
  const sendView = (chat, v) => send(v.text, v.kb, chat, true);

  /** Edit pesan menu yang ditekan (caption bila pesan foto); bila jenisnya beda atau gagal, hapus lalu kirim baru. */
  async function show(chat, msgId, view) {
    const cfg = load();
    const sig = ctl && ctl.signal;
    const fits = view.text.length <= CAP_MAX;
    if (msgId) {
      const isPhoto = msgKind.get(String(chat) + ':' + msgId) === true;
      try {
        if (isPhoto && fits) {
          await api(cfg.token, 'editMessageCaption', { chat_id: chat, message_id: msgId, caption: view.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: view.kb } }, 20000, sig);
          return;
        }
        if (!isPhoto && !fits && view.text.length < 4000) {
          const body = { chat_id: chat, message_id: msgId, text: view.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: view.kb } };
          const pu = publicPhotoUrl();
          if (pu) body.link_preview_options = { url: pu, show_above_text: true, prefer_large_media: true };
          else body.disable_web_page_preview = true;
          await api(cfg.token, 'editMessageText', body, 20000, sig);
          return;
        }
      } catch (e) {
        if (/not modified/i.test(e.message || '')) return;
      }
      await api(cfg.token, 'deleteMessage', { chat_id: chat, message_id: msgId }, 10000, sig).catch(() => {});
    }
    await send(view.text, view.kb, chat, true);
  }

  /* ---------- antrean notifikasi (kirim berurutan, ulang bila gagal) ---------- */
  const outbox = [];
  let sending = false;
  function enqueue(label, text, kb) {
    outbox.push({ label, text, kb, tries: 0 });
    pump();
  }
  async function pump() {
    if (sending) return;
    sending = true;
    try {
      while (outbox.length && up) {
        const m = outbox[0];
        try {
          await send(m.text, m.kb);
          outbox.shift();
          log('ok', 'Notifikasi terkirim: ' + m.label);
        } catch (e) {
          if (e.aborted) return;
          if (e.code === 429) { await sleep(((e.retry || 5) + 1) * 1000, ctl && ctl.signal); continue; }
          m.tries++;
          if (m.tries >= 4 || e.code === 400 || e.code === 403 || e.code === 401) {
            outbox.shift();
            log('err', 'Gagal kirim (' + m.label + '): ' + explain(e));
          } else await sleep(4000 * m.tries, ctl && ctl.signal);
        }
      }
    } finally { sending = false; }
  }

  /* ---------- data ---------- */
  const D = () => S.load();
  const ready = () => ['subs', 'wd', 'users', 'pool'].every((n) => S.isLoaded(n));
  const realSubs = () => D().subs.filter((s) => !s.auto);
  const userMap = () => new Map(D().users.map((u) => [u.id, u]));
  const uname = (map, id) => (map.get(id) || {}).name || 'Penyetor';
  const countBy = (arr) => {
    const c = { pending: 0, review: 0, captcha: 0, accepted: 0, rejected: 0 };
    arr.forEach((s) => { if (s.status in c) c[s.status]++; });
    return c;
  };

  /* ---------- tampilan menu ---------- */
  const cb = (text, data) => ({ text, callback_data: data });
  const MENU = [
    [['▤ Rekap', 'rekap'], ['▼ Storan', 'storan']],
    [['▲ Penarikan', 'penarikan'], ['◆ Saldo', 'saldo']],
    [['● Penyetor', 'penyetor'], ['■ Stok Gmail', 'stok']],
    [['☰ Tugas', 'tugas'], ['★ Top Penyetor', 'top']],
    [['◈ Cek Gmail', 'a:ask:cekgmail'], ['✎ Pesan', 'pesan']],
    [['≡ Pengaturan', 'pengaturan'], ['※ Notifikasi', 'notif']],
    [['▭ Screenshot Web', 'a:ask:ss']],
    [['✚ Status', 'status'], ['? Bantuan', 'bantuan']]
  ];
  const menuKb = () => MENU.map((row) => row.map(([text, v]) => cb(text, v.startsWith('a:') ? v : 'v:' + v)));
  const navKb = (v, extra) => (extra || []).concat([[cb('↻ Segarkan', 'v:' + v), cb('⌂ Menu', 'v:menu')]]);
  const backKb = (v) => [[cb('◂ Kembali', 'v:' + v), cb('⌂ Menu', 'v:menu')]];
  const pairs = (btns) => { const out = []; for (let i = 0; i < btns.length; i += 2) out.push(btns.slice(i, i + 2)); return out; };
  const LIMIT = 25;
  const STLABEL = { pending: 'Menunggu', review: 'Ditinjau', captcha: 'Captcha', accepted: 'Diterima', rejected: 'Ditolak' };
  const fmtMs = (ms) => new Date(ms).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  const price = () => Math.trunc(Number(D().settings.price)) || 0;
  const subsOf = (status, uid) => realSubs().filter((s) => s.status === status && (!uid || uid === '*' || s.userId === uid));
  const userById = (id) => D().users.find((u) => u.id === id);
  const signed = (n) => (n > 0 ? '+' : n < 0 ? '-' : '') + rp(Math.abs(n));

  function searchUsers(q) {
    q = String(q || '').trim().toLowerCase();
    if (!q) return [];
    const all = D().users;
    const exact = all.filter((u) => String(u.email || '').toLowerCase() === q || u.id === q);
    if (exact.length) return exact;
    return all.filter((u) => String(u.name || '').toLowerCase().includes(q) || String(u.email || '').toLowerCase().includes(q)).slice(0, 8);
  }

  function summaryLine() {
    const d = D();
    const c = countBy(realSubs());
    const wd = d.wd.filter((w) => w.status === 'pending').length;
    return 'Ditinjau ' + c.review + ' | Menunggu ' + c.pending + ' | Captcha ' + c.captcha + ' | Tarik ' + wd;
  }

  function menuView() {
    return { text: '◈ <b>ONEX Bot</b>\n◷ ' + clock() + '\n' + summaryLine() + '\n\nPilih menu:', kb: menuKb() };
  }

  function recapView() {
    const d = D();
    const all = realSubs();
    const today = all.filter((s) => isToday(s.createdAt));
    const ct = countBy(today);
    const ca = countBy(all);
    const wd = d.wd.filter((w) => w.status === 'pending');
    const wdSum = wd.reduce((n, w) => n + (w.amount || 0), 0);
    const free = d.pool.filter((p) => !p.assignedTo).length;
    const saldo = d.users.reduce((n, u) => n + (u.saldo || 0), 0);
    const newUsers = d.users.filter((u) => isToday(u.joinedAt)).length;
    const s = d.settings;
    const text = [
      '▤ <b>Rekap ONEX</b> — ' + clock(),
      '',
      '▼ <b>Storan hari ini:</b> ' + today.length,
      '◎ Ditinjau ' + ct.review + '  ▦ Captcha ' + ct.captcha + '  ◌ Menunggu ' + ct.pending,
      '✓ Diterima ' + ct.accepted + '  ✗ Ditolak ' + ct.rejected,
      '',
      '∑ <b>Total semua storan:</b> ' + all.length,
      'Ditinjau ' + ca.review + ' | Captcha ' + ca.captcha + ' | Menunggu ' + ca.pending + ' | Diterima ' + ca.accepted + ' | Ditolak ' + ca.rejected,
      '',
      '▲ Penarikan menunggu: ' + wd.length + (wd.length ? ' (' + rp(wdSum) + ')' : ''),
      '■ Stok bebas: ' + n0(free) + ' dari ' + n0(d.pool.length),
      '● Penyetor: ' + n0(d.users.length) + (newUsers ? ' (+' + newUsers + ' hari ini)' : ''),
      '◆ Saldo beredar: ' + rp(saldo),
      '',
      (s.open ? 'Storan dibuka' : 'Storan ditutup') + (s.maintenance ? ' | Maintenance AKTIF' : '')
    ].join('\n');
    return { text, kb: navKb('rekap') };
  }

  /* ---- Storan ---- */
  function storanView() {
    const all = realSubs();
    const c = countBy(all);
    const ct = countBy(all.filter((s) => isToday(s.createdAt)));
    const next = nextAutoAcc();
    const text = ['▼ <b>Storan</b>', '',
      '◧ Hari ini: ' + all.filter((s) => isToday(s.createdAt)).length + ' (✓ ' + ct.accepted + ', ✗ ' + ct.rejected + ')',
      '◎ Ditinjau ' + c.review + '  ◌ Menunggu ' + c.pending + '  ▦ Captcha ' + c.captcha,
      '✓ Diterima ' + c.accepted + '  ✗ Ditolak ' + c.rejected + ' (total)',
      next ? '\nAuto ACC berikutnya: ' + fmtMs(next.at) + ' (' + next.n + ' Gmail)' : ''].join('\n');
    const kb = [
      [cb('Ditinjau (' + c.review + ')', 'v:ditinjau'), cb('Menunggu (' + c.pending + ')', 'v:menunggu')],
      [cb('Captcha (' + c.captcha + ')', 'v:captcha'), cb('Jadwal auto ACC', 'v:jadwal')],
      [cb('Diterima hari ini', 'v:diterima'), cb('Ditolak hari ini', 'v:ditolak')]
    ];
    if (c.review) kb.push([cb('Terima semua Ditinjau (' + c.review + ')', 'v:cf:sbacc:review:*')]);
    return { text, kb: navKb('storan', kb) };
  }

  function nextAutoAcc() {
    const t = Date.now();
    const at = new Map();
    subsOf('review').forEach((s) => { const v = S.autoAccAt(s); if (v) at.set(v, (at.get(v) || 0) + 1); });
    const keys = Array.from(at.keys()).sort((a, b) => a - b);
    const first = keys.find((k) => k >= t) || keys[0];
    return first ? { at: first, n: at.get(first) } : null;
  }

  function jadwalView() {
    const map = userMap();
    const groups = new Map();
    subsOf('review').forEach((s) => {
      const v = S.autoAccAt(s);
      if (!v) return;
      const g = groups.get(v) || { n: 0, names: new Set() };
      g.n++; g.names.add(uname(map, s.userId));
      groups.set(v, g);
    });
    const keys = Array.from(groups.keys()).sort((a, b) => a - b);
    const head = '◷ <b>Jadwal auto ACC</b> (Ditinjau diterima otomatis ' + S.AUTO_ACC_MIN_H + '-' + S.AUTO_ACC_MAX_H + ' jam)';
    if (!keys.length) return { text: head + '\n\nTidak ada Gmail Ditinjau.', kb: navKb('jadwal') };
    const lines = keys.slice(0, 15).map((k) => {
      const g = groups.get(k);
      return fmtMs(k) + (k <= Date.now() ? ' (siap)' : '') + ' | ' + g.n + ' Gmail | ' + esc(Array.from(g.names).slice(0, 3).join(', '));
    });
    if (keys.length > 15) lines.push('... dan ' + (keys.length - 15) + ' jadwal lain.');
    lines.push('', S.autoAccOn() ? 'Auto ACC berjalan saat halaman owner terbuka.' : 'Auto ACC sedang NONAKTIF (saklar di panel owner).');
    return { text: head + '\n\n' + lines.join('\n'), kb: navKb('jadwal', [[cb('✓ Terima semua Ditinjau sekarang', 'v:cf:sbacc:review:*')]]) };
  }

  function listView(key, title, pick, opts) {
    const map = userMap();
    const rows = pick().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const head = '<b>' + title + '</b> — ' + rows.length + ' Gmail' + ((opts && opts.suffix) || '');
    if (!rows.length) return { text: head + '\n\nTidak ada.', kb: navKb(key, [[cb('Storan', 'v:storan')]]) };
    const lines = rows.slice(0, LIMIT).map((s) => '@ <code>' + esc(s.gmail) + '</code> | ' + esc(uname(map, s.userId)) + ' | ' + ago(s.createdAt));
    if (rows.length > LIMIT) lines.push('... dan ' + (rows.length - LIMIT) + ' lainnya. Buka owner.html untuk daftar lengkap.');
    const extra = [];
    const st = opts && opts.status;
    if (st) {
      const byUser = new Map();
      rows.forEach((s) => byUser.set(s.userId, (byUser.get(s.userId) || 0) + 1));
      extra.push([cb('✓ Terima semua (' + rows.length + ')', 'v:cf:sbacc:' + st + ':*'), cb('✗ Tolak semua', 'v:cf:sbrej:' + st + ':*')]);
      pairs(Array.from(byUser.entries()).slice(0, 6).map(([uid, n]) => cb('✓ ' + uname(map, uid).slice(0, 14) + ' (' + n + ')', 'v:cf:sbacc:' + st + ':' + uid))).forEach((r) => extra.push(r));
    }
    return { text: head + '\n\n' + lines.join('\n'), kb: navKb(key, extra) };
  }

  const todayOf = (s) => isToday(s.reviewedAt || s.createdAt);

  /* ---- Penarikan ---- */
  function penarikanView() {
    const d = D();
    const map = userMap();
    const rows = d.wd.filter((w) => w.status === 'pending').sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    const sum = rows.reduce((n, w) => n + (w.amount || 0), 0);
    const head = '▲ <b>Penarikan menunggu</b> — ' + rows.length + (rows.length ? ' | ' + rp(sum) : '');
    const foot = [[cb('≣ Riwayat penarikan', 'v:wdlog')]];
    if (!rows.length) return { text: head + '\n\nTidak ada.', kb: navKb('penarikan', foot) };
    const lines = rows.slice(0, 15).map((w) => '○ ' + esc(uname(map, w.userId)) + ' | ' + esc(S.methodName(w.method)) + ' <code>' + esc(w.number) + '</code>\n  ' + rp(w.amount) + ' (dikirim ' + rp(Math.max(0, w.amount - (w.fee || 0))) + ') | ' + ago(w.createdAt));
    if (rows.length > 15) lines.push('... dan ' + (rows.length - 15) + ' lainnya.');
    lines.push('', 'Tekan nama untuk menerima atau menolak.');
    const btns = rows.slice(0, 10).map((w) => cb(uname(map, w.userId).slice(0, 14) + ' ' + n0(w.amount), 'v:wd:' + w.id));
    const kb = pairs(btns).concat([[cb('✓ Terima semua (' + rows.length + ')', 'v:cf:wdall')]], foot);
    return { text: head + '\n\n' + lines.join('\n'), kb: navKb('penarikan', kb) };
  }

  function wdView(arg) {
    const w = D().wd.find((x) => x.id === arg[0]);
    if (!w) return { text: 'Penarikan tidak ditemukan.', kb: backKb('penarikan') };
    const u = userById(w.userId);
    const lines = ['▲ <b>Penarikan</b> — ' + esc(u ? u.name : 'Akun dihapus'), '',
      'Metode: ' + esc(S.methodName(w.method)),
      'Tujuan: <code>' + esc(w.number) + '</code>',
      'Nominal: ' + rp(w.amount),
      'Biaya: ' + rp(w.fee || 0),
      'Dikirim: <b>' + rp(Math.max(0, w.amount - (w.fee || 0))) + '</b>',
      'Saldo penyetor: ' + rp(u ? u.saldo : 0),
      'Diminta: ' + ago(w.createdAt) + ' lalu',
      'Status: ' + (w.status === 'pending' ? 'Menunggu' : w.status === 'approved' ? 'Disetujui' : 'Ditolak') + (w.note ? ' (' + esc(w.note) + ')' : '')];
    if (w.status !== 'pending') return { text: lines.join('\n'), kb: backKb('penarikan') };
    lines.push('', 'Menerima akan memotong saldo penyetor. Transfer dana tetap dilakukan manual.');
    return { text: lines.join('\n'), kb: [[cb('✓ Terima', 'a:wdok:' + w.id), cb('✗ Tolak', 'a:wdno:' + w.id)], [cb('◂ Kembali', 'v:penarikan'), cb('⌂ Menu', 'v:menu')]] };
  }

  function wdLogView() {
    const map = userMap();
    const rows = D().wd.filter((w) => w.status !== 'pending').sort((a, b) => String(b.resolvedAt || b.createdAt).localeCompare(String(a.resolvedAt || a.createdAt))).slice(0, 12);
    const head = '≣ <b>Riwayat penarikan</b> (12 terakhir)';
    if (!rows.length) return { text: head + '\n\nBelum ada.', kb: backKb('penarikan') };
    const lines = rows.map((w) => (w.status === 'approved' ? '✓ Disetujui' : '✗ Ditolak') + ' | ' + esc(uname(map, w.userId)) + ' | ' + esc(S.methodName(w.method)) + ' ' + rp(w.amount) + ' | ' + ago(w.resolvedAt || w.createdAt));
    return { text: head + '\n\n' + lines.join('\n'), kb: backKb('penarikan') };
  }

  /* ---- Saldo ---- */
  function saldoView() {
    const d = D();
    const top = d.users.slice().sort((a, b) => (b.saldo || 0) - (a.saldo || 0)).slice(0, 5);
    const total = d.users.reduce((n, u) => n + (u.saldo || 0), 0);
    const text = ['◆ <b>Saldo</b>', '', '◆ Saldo beredar: ' + rp(total), '', '★ <b>Terbesar:</b>']
      .concat(top.length ? top.map((u, i) => (i + 1) + '. ' + esc(u.name) + ' | ' + rp(u.saldo)) : ['Belum ada penyetor.']).join('\n');
    return { text, kb: navKb('saldo', [
      [cb('+ Tambah saldo', 'a:ask:add'), cb('− Kurangi saldo', 'a:ask:sub')],
      [cb('◎ Cari penyetor', 'a:ask:view'), cb('≣ Riwayat saldo', 'v:tx:*')],
      [cb('★ Top saldo', 'v:topsaldo')]
    ]) };
  }

  function txView(arg) {
    const uid = arg[0];
    const map = userMap();
    const rows = (D().tx || []).filter((t) => uid === '*' || t.userId === uid).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 12);
    const head = '≣ <b>Riwayat saldo</b>' + (uid === '*' ? '' : ' — ' + esc(uname(map, uid))) + ' (12 terakhir)';
    if (!rows.length) return { text: head + '\n\nBelum ada.', kb: backKb(uid === '*' ? 'saldo' : 'u:' + uid) };
    const lines = rows.map((t) => fmtMs(Date.parse(t.createdAt)) + ' | ' + signed(t.amount) + (uid === '*' ? ' | ' + esc(uname(map, t.userId)) : '') + '\n  ' + esc(String(t.note || '').slice(0, 60)));
    return { text: head + '\n\n' + lines.join('\n'), kb: backKb(uid === '*' ? 'saldo' : 'u:' + uid) };
  }

  /* ---- Penyetor ---- */
  function penyetorView() {
    const d = D();
    const top = d.users.slice().sort((a, b) => (b.saldo || 0) - (a.saldo || 0)).slice(0, 8);
    const banned = d.users.filter((u) => u.banned).length;
    const lines = ['● <b>Penyetor</b> — ' + n0(d.users.length) + (banned ? ' | ' + banned + ' diblokir' : ''), '', '★ <b>Saldo terbesar:</b>']
      .concat(top.length ? top.map((u, i) => (i + 1) + '. ' + esc(u.name) + ' | ' + rp(u.saldo)) : ['Belum ada penyetor.']);
    const kb = pairs(top.slice(0, 6).map((u) => cb(String(u.name || 'Penyetor').slice(0, 16), 'v:u:' + u.id)))
      .concat([[cb('◎ Cari penyetor', 'a:ask:view'), cb('⊘ Diblokir (' + banned + ')', 'v:diblokir')]]);
    return { text: lines.join('\n'), kb: navKb('penyetor', kb) };
  }

  function diblokirView() {
    const rows = D().users.filter((u) => u.banned);
    const head = '⊘ <b>Penyetor diblokir</b> — ' + rows.length;
    if (!rows.length) return { text: head + '\n\nTidak ada.', kb: backKb('penyetor') };
    const lines = rows.slice(0, 20).map((u) => '- ' + esc(u.name) + (u.bannedReason ? ' | ' + esc(u.bannedReason) : ''));
    return { text: head + '\n\n' + lines.join('\n'), kb: pairs(rows.slice(0, 8).map((u) => cb(String(u.name || 'Penyetor').slice(0, 16), 'v:u:' + u.id))).concat(backKb('penyetor')) };
  }

  function userView(arg) {
    const u = userById(arg[0]);
    if (!u) return { text: 'Penyetor tidak ditemukan.', kb: backKb('penyetor') };
    const mine = realSubs().filter((s) => s.userId === u.id);
    const c = countBy(mine);
    const wdp = D().wd.filter((w) => w.userId === u.id && w.status === 'pending');
    const text = ['○ <b>' + esc(u.name) + '</b>' + (u.banned ? ' (diblokir)' : ''), '<code>' + esc(S.idLabel(u)) + '</code>',
      u.wa ? 'WhatsApp: <code>' + esc(u.wa) + '</code>' : 'WhatsApp: belum diisi', '',
      '◆ Saldo: <b>' + rp(u.saldo) + '</b>',
      'Storan: ' + mine.length + ' | Ditinjau ' + c.review + ' | Menunggu ' + c.pending + ' | Captcha ' + c.captcha,
      'Diterima ' + c.accepted + ' | Ditolak ' + c.rejected,
      wdp.length ? 'Penarikan menunggu: ' + wdp.length + ' (' + rp(wdp.reduce((n, w) => n + (w.amount || 0), 0)) + ')' : '',
      u.joinedAt ? 'Bergabung: ' + ago(u.joinedAt) + ' lalu' : ''].filter((x) => x !== '').join('\n');
    const kb = [[cb('+ Tambah saldo', 'a:pick:add:' + u.id), cb('− Kurangi saldo', 'a:pick:sub:' + u.id)]];
    if (c.review) kb.push([cb('✓ Terima Ditinjau (' + c.review + ')', 'v:cf:sbacc:review:' + u.id)]);
    if (wdp.length) kb.push([cb('▲ Penarikan (' + wdp.length + ')', 'v:wd:' + wdp[0].id)]);
    kb.push([cb('≣ Riwayat saldo', 'v:tx:' + u.id), cb('✎ Kirim pesan', 'a:msg:' + u.id)]);
    kb.push([u.banned ? cb('✓ Buka blokir', 'a:unban:' + u.id) : cb('⊘ Blokir', 'v:cf:ban:' + u.id)]);
    return { text, kb: navKb('u:' + u.id, kb) };
  }

  function stokView() {
    const d = D();
    const free = d.pool.filter((p) => !p.assignedTo).length;
    const submitted = new Set(d.subs.filter((x) => !x.auto && !x.released).map((x) => x.key));
    const heldRows = d.pool.filter((p) => p.assignedTo && !submitted.has(p.key));
    const held = heldRows.length;
    const locked = heldRows.filter((p) => p.created).length;
    const used = d.pool.filter((p) => p.assignedTo && submitted.has(p.key)).length;
    const min = load().stockMin;
    const text = ['■ <b>Stok Gmail</b>', '',
      '● Bebas: <b>' + n0(free) + '</b>' + (free <= min ? ' ! di bawah batas ' + min : ''),
      '► Dibagikan, belum disetor: ' + n0(held),
      '▣ Sudah dibuat, belum disetor (dikunci): ' + n0(locked),
      '✓ Sudah disetor: ' + n0(used),
      '∑ Total stok: ' + n0(d.pool.length)].join('\n');
    return { text, kb: navKb('stok', [[cb('▣ Cek dibagikan', 'a:cek'), cb('◎ Posisi Gmail', 'a:ask:gmail')], [cb('◈ Cek banyak Gmail', 'a:ask:cekgmail')]]) };
  }

  /* ---- Tugas: apa yang perlu ditangani sekarang ---- */
  function tugasView() {
    const d = D();
    const c = countBy(realSubs());
    const wd = d.wd.filter((w) => w.status === 'pending');
    const free = d.pool.filter((p) => !p.assignedTo).length;
    const s = d.settings;
    const lines = ['☰ <b>Tugas hari ini</b>', ''];
    const kb = [];
    const row = (icon, n, label, btn, data) => { if (n > 0) { lines.push(icon + ' ' + label + ': <b>' + n + '</b>'); kb.push([cb(btn, data)]); } };
    row('◎', c.review, 'Gmail Ditinjau', '✓ Terima semua Ditinjau', 'v:cf:sbacc:review:*');
    row('◌', c.pending, 'Menunggu cek owner', '◌ Buka daftar Menunggu', 'v:menunggu');
    row('▦', c.captcha, 'Butuh captcha', '▦ Buka daftar Captcha', 'v:captcha');
    row('▲', wd.length, 'Penarikan menunggu (' + rp(wd.reduce((n, w) => n + (w.amount || 0), 0)) + ')', '▲ Proses penarikan', 'v:penarikan');
    if (free <= load().stockMin) { lines.push('■ Stok bebas tinggal <b>' + n0(free) + '</b> (batas ' + load().stockMin + ')'); kb.push([cb('■ Lihat stok', 'v:stok')]); }
    if (!s.open) lines.push('○ Storan sedang <b>ditutup</b>');
    if (s.maintenance) lines.push('⚒ Maintenance sedang <b>aktif</b>');
    if (s.autoAcc === false) lines.push('○ Auto ACC sedang <b>mati</b>: Ditinjau harus diterima manual');
    if (lines.length === 2) lines.push('✓ Semua beres, tidak ada yang perlu ditangani.');
    return { text: lines.join('\n'), kb: navKb('tugas', kb) };
  }

  /* ---- Top penyetor ---- */
  function topView() {
    const map = userMap();
    const acc = realSubs().filter((x) => x.status === 'accepted');
    const total = new Map(), today = new Map();
    acc.forEach((x) => { total.set(x.userId, (total.get(x.userId) || 0) + 1); if (todayOf(x)) today.set(x.userId, (today.get(x.userId) || 0) + 1); });
    const medal = ['1.', '2.', '3.'];
    const rank = (m, n) => Array.from(m.entries()).sort((a, b) => b[1] - a[1]).slice(0, n);
    const topAll = rank(total, 8), topToday = rank(today, 5);
    const fmt = (arr) => arr.map(([uid, n], i) => (medal[i] || (i + 1) + '.') + ' ' + esc(uname(map, uid)) + ' | <b>' + n + '</b> Gmail');
    const lines = ['★ <b>Top penyetor</b>', '', '◧ <b>Hari ini (diterima)</b>']
      .concat(topToday.length ? fmt(topToday) : ['Belum ada.'], ['', '★ <b>Sepanjang waktu (diterima)</b>'], topAll.length ? fmt(topAll) : ['Belum ada.']);
    const kb = pairs(topAll.slice(0, 6).map(([uid]) => cb('○ ' + String(uname(map, uid)).slice(0, 16), 'v:u:' + uid)));
    return { text: lines.join('\n'), kb: navKb('top', [[cb('◆ Top saldo', 'v:topsaldo')]].concat(kb)) };
  }

  /* ---- Top saldo ---- */
  function topSaldoView() {
    const d = D();
    const withSaldo = d.users.filter((u) => (u.saldo || 0) > 0).sort((a, b) => (b.saldo || 0) - (a.saldo || 0));
    const total = d.users.reduce((n, u) => n + (u.saldo || 0), 0);
    const medal = ['1.', '2.', '3.'];
    const lines = ['★ <b>Top saldo</b>', '', '◆ Saldo beredar: <b>' + rp(total) + '</b>', '● Penyetor bersaldo: ' + n0(withSaldo.length) + ' dari ' + n0(d.users.length), '']
      .concat(withSaldo.length ? withSaldo.slice(0, 15).map((u, i) => (medal[i] || (i + 1) + '.') + ' ' + esc(u.name) + (u.banned ? ' (diblokir)' : '') + ' | <b>' + rp(u.saldo) + '</b>') : ['Belum ada penyetor yang punya saldo.']);
    if (withSaldo.length > 15) lines.push('... dan ' + (withSaldo.length - 15) + ' lainnya.');
    const kb = pairs(withSaldo.slice(0, 6).map((u) => cb('○ ' + String(u.name || 'Penyetor').slice(0, 16), 'v:u:' + u.id)))
      .concat([[cb('★ Top Gmail', 'v:top'), cb('◆ Saldo', 'v:saldo')]]);
    return { text: lines.join('\n'), kb: navKb('topsaldo', kb) };
  }

  /* ---- Cari Gmail: posisi satu atau beberapa Gmail ---- */
  function gmailInfo(raw) {
    const { valid } = S.parseGmails(raw);
    if (!valid.length) return { text: '! Tidak ada alamat Gmail yang valid. Contoh: <code>namaakun123@gmail.com</code>', kb: backKb('stok') };
    const d = D();
    const map = userMap();
    const seen = new Set();
    const lines = ['◎ <b>Hasil cari Gmail</b>', ''];
    valid.filter((v) => !seen.has(v.key) && seen.add(v.key)).slice(0, 10).forEach((v) => {
      const p = d.pool.find((x) => x.key === v.key);
      const subs = realSubs().filter((x) => x.key === v.key && !x.released).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      const last = subs[0];
      let pos = '? tidak ada di stok';
      if (p) pos = !p.assignedTo ? '● stok bebas' : '► dibagikan ke ' + esc(uname(map, p.assignedTo)) + (p.created && !last ? ' ▣ sudah dibuat (dikunci)' : '');
      lines.push('@ <code>' + esc(v.gmail) + '</code>', '   ' + pos + (last ? ' | ' + ({ pending: '◌', review: '◎', captcha: '▦', accepted: '✓', rejected: '✗' }[last.status] || '') + ' ' + (STLABEL[last.status] || last.status) + ' oleh ' + esc(uname(map, last.userId)) + ' | ' + ago(last.createdAt) : (p && p.assignedTo ? ' | belum disetor' : '')));
    });
    if (valid.length > 10) lines.push('', '... dan ' + (valid.length - 10) + ' alamat lain tidak ditampilkan.');
    return { text: lines.join('\n'), kb: [[cb('◎ Cari lagi', 'a:ask:gmail')], [cb('■ Stok', 'v:stok'), cb('⌂ Menu', 'v:menu')]] };
  }

  /* ---- Cek banyak Gmail (Live / Verify / dll) ---- */
  const CEK_MAX = 600;
  const CEK_GROUPS = [
    ['live', '✓', 'Live'], ['verify', '▦', 'Verify'], ['unregistered', '✗', 'Belum terdaftar'],
    ['disabled', '⊘', 'Disabled'], ['other', '?', 'Status lain'], ['unknown', '◍', 'Tidak ada respons']
  ];
  async function cekGmailRun(chat, raw) {
    const { valid, invalid } = S.parseGmails(raw);
    if (!valid.length) { await send('! Tidak ada alamat Gmail yang valid. Kirim satu alamat per baris, contoh: <code>namaakun123@gmail.com</code>', [[cb('◈ Coba lagi', 'a:ask:cekgmail'), cb('⌂ Menu', 'v:menu')]], chat); return; }
    const seen = new Set();
    const list = valid.filter((v) => !seen.has(v.key) && seen.add(v.key)).slice(0, CEK_MAX);
    await send('◌ Mengecek <b>' + list.length + '</b> Gmail ke checker...', null, chat);
    const verdict = await S.checkGmails(list.map((v) => v.gmail), { detailed: true });
    const buckets = new Map(CEK_GROUPS.map(([k]) => [k, []]));
    list.forEach((v) => {
      const res = verdict.get(v.gmail) || 'unknown';
      const key = res.startsWith('other:') ? 'other' : res;
      (buckets.get(key) || buckets.get('unknown')).push(res.startsWith('other:') ? v.gmail + ' (' + res.slice(6) + ')' : v.gmail);
    });
    for (const [key, icon, label] of CEK_GROUPS) {
      const items = buckets.get(key);
      if (!items.length) continue;
      await send(icon + ' <b>' + label + '</b> (' + items.length + ')\n' + items.map((g) => '<code>' + esc(g) + '</code>').join('\n'), null, chat);
    }
    const lines = ['◈ <b>Hasil cek Gmail</b>', '', '@ Dicek: <b>' + list.length + '</b>']
      .concat(CEK_GROUPS.filter(([k]) => buckets.get(k).length).map(([k, icon, label]) => icon + ' ' + label + ': <b>' + buckets.get(k).length + '</b>'));
    if (buckets.get('unknown').length === list.length) lines.push('', '! Checker tidak merespons. Coba lagi sebentar lagi.');
    if (invalid.length) lines.push('', '⊘ Baris tidak valid dilewati: ' + invalid.length);
    if (valid.length > CEK_MAX) lines.push('(i) Hanya ' + CEK_MAX + ' Gmail pertama yang dicek.');
    lines.push('◷ ' + clock());
    log('ok', 'Cek Gmail dari Telegram: ' + list.length + ' dicek.');
    await sendView(chat, { text: lines.join('\n'), kb: [[cb('◈ Cek lagi', 'a:ask:cekgmail')], [cb('⌂ Menu', 'v:menu')]] });
  }

  /* ---- Screenshot web (/ss) ----
     Browser tidak bisa menangkap layar situs lain (CORS), jadi memakai layanan screenshot publik:
     Telegram sendiri yang mengambil gambarnya dari URL layanan itu. Urutan: thum.io, lalu WordPress mshots. */
  const SS_SERVICES = [
    (u, full) => 'https://image.thum.io/get/width/1280/' + (full ? 'fullpage/' : 'crop/800/') + 'noanimate/' + u,
    (u) => 'https://s0.wp.com/mshots/v1/' + encodeURIComponent(u) + '?w=1280&h=800'
  ];
  function normalizeUrl(raw) {
    let t = String(raw || '').trim().split(/\s+/)[0] || '';
    if (!t) return { error: 'Alamat web kosong.' };
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) t = 'https://' + t;
    let u;
    try { u = new URL(t); } catch (e) { return { error: 'Alamat web tidak valid.' }; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { error: 'Hanya alamat http atau https yang didukung.' };
    const h = u.hostname.toLowerCase();
    if (!h.includes('.') || /^(localhost|.+\.(local|internal|lan))$/.test(h) || /^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h === '[::1]') return { error: 'Alamat lokal atau jaringan pribadi tidak bisa di-screenshot.' };
    if (u.href.length > 500) return { error: 'Alamat terlalu panjang.' };
    return { url: u.href, host: u.hostname };
  }
  async function screenshotRun(chat, raw) {
    let full = false;
    let arg = String(raw || '').trim();
    const m = arg.match(/^(full|penuh)\s+(.+)$/i);
    if (m) { full = true; arg = m[2]; }
    const n = normalizeUrl(arg);
    if (n.error) { await send('! ' + esc(n.error) + '\nContoh: <code>/ss example.com</code> atau <code>/ss full example.com</code>', [[cb('▭ Coba lagi', 'a:ask:ss'), cb('⌂ Menu', 'v:menu')]], chat); return; }
    await send('◌ Mengambil screenshot <code>' + esc(n.host) + '</code>' + (full ? ' (halaman penuh)' : '') + '... bisa 5-20 detik.', null, chat);
    const cfg = load();
    const caption = '▭ <b>Screenshot</b> ' + (full ? '(halaman penuh)' : '') + '\n<code>' + esc(n.url.length > 120 ? n.url.slice(0, 117) + '...' : n.url) + '</code>\n◷ ' + clock();
    const kb = [[{ text: '↗ Buka web', url: n.url }], [cb('▭ Screenshot lain', 'a:ask:ss'), cb('⌂ Menu', 'v:menu')]];
    let lastErr = null;
    for (const build of SS_SERVICES) {
      try {
        await api(cfg.token, 'sendPhoto', { chat_id: chat, photo: build(n.url, full), caption, parse_mode: 'HTML', reply_markup: { inline_keyboard: kb } }, 70000, ctl && ctl.signal);
        log('ok', 'Screenshot dari Telegram: ' + n.host);
        return;
      } catch (e) {
        if (e.aborted || e.code === 401 || e.code === 403) throw e;
        lastErr = e;
      }
    }
    log('err', 'Screenshot gagal: ' + (lastErr ? explain(lastErr) : '?'));
    await send('! Screenshot gagal. Layanan screenshot tidak bisa mengambil situs ini (diblokir, lambat, atau butuh login).\n' + (lastErr ? esc(explain(lastErr)) : ''), [[{ text: '↗ Buka web', url: n.url }], [cb('▭ Coba lagi', 'a:ask:ss'), cb('⌂ Menu', 'v:menu')]], chat);
  }

  /* ---- Notifikasi Telegram (disimpan di browser ini) ---- */
  const EV_LABEL = { sub: ['▼', 'Storan baru'], wd: ['▲', 'Penarikan baru'], user: ['○', 'Penyetor baru'], stock: ['■', 'Stok menipis'], recap: ['▤', 'Rekap harian'] };
  function notifView() {
    const cfg = load();
    const lines = ['※ <b>Notifikasi</b>', '', 'Ketuk untuk menyalakan atau mematikan tiap jenis notifikasi.', '']
      .concat(Object.keys(EV_LABEL).map((k) => EV_LABEL[k][0] + ' ' + EV_LABEL[k][1] + ': ' + (cfg.ev[k] ? '● nyala' : '○ mati')))
      .concat(['', '■ Batas stok menipis: ' + cfg.stockMin, '◷ Jam rekap harian: ' + String(cfg.recapHour).padStart(2, '0') + ':00']);
    const kb = pairs(Object.keys(EV_LABEL).map((k) => cb((cfg.ev[k] ? '● ' : '○ ') + EV_LABEL[k][1], 'a:ev:' + k)));
    return { text: lines.join('\n'), kb: navKb('notif', kb) };
  }

  /* ---- Pesan ---- */
  function pesanView() {
    const rows = (D().messages || []).slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 5);
    const map = userMap();
    const lines = ['✎ <b>Pesan popup</b>', '', 'Dikirim ke penyetor saat mereka membuka aplikasi.', '']
      .concat(rows.length ? ['<b>Terakhir:</b>'].concat(rows.map((m) => '- ' + (m.to === 'all' ? 'Semua' : esc(uname(map, m.to))) + ' | ' + esc(String(m.body || '').slice(0, 50)) + ' | ' + ago(m.createdAt))) : ['Belum ada pesan.']);
    return { text: lines.join('\n'), kb: navKb('pesan', [[cb('» Kirim ke semua', 'a:msg:all'), cb('✎ Kirim ke satu penyetor', 'a:ask:msg')]]) };
  }

  /* ---- Pengaturan & status ---- */
  function pengaturanView(arg, override) {
    const s = override || D().settings;
    const lines = ['<b>Pengaturan</b>', '',
      '▼ Storan: ' + (s.open ? '● dibuka' : '○ ditutup'),
      '⚒ Maintenance: ' + (s.maintenance ? '● AKTIF' : '○ mati'),
      '↯ Auto ACC: ' + (s.autoAcc !== false ? '● aktif' : '○ mati'),
      '# Harga per Gmail: ' + (s.price ? rp(s.price) : 'belum diatur'),
      '№ Batas ambil Gmail: ' + (s.maxHold || '-'), '', '▭ <b>Metode penarikan:</b>']
      .concat(Object.keys(s.methods || {}).map((k) => { const m = s.methods[k]; return S.methodName(k) + ': ' + (m.enabled ? 'aktif' : 'mati') + ' | min ' + rp(m.min) + ' | maks ' + rp(m.max) + ' | biaya ' + rp(m.fee); }));
    const kb = [
      [cb(s.open ? '▣ Tutup storan' : '▢ Buka storan', 'a:' + (s.open ? 'close' : 'open'))],
      [cb(s.maintenance ? '○ Matikan maintenance' : '● Nyalakan maintenance', 'a:' + (s.maintenance ? 'mtoff' : 'mton'))],
      [cb(s.autoAcc !== false ? '○ Matikan Auto ACC' : '● Nyalakan Auto ACC', 'a:' + (s.autoAcc !== false ? 'autooff' : 'autoon'))],
      [cb('# Ubah harga', 'a:ask:price'), cb('№ Ubah batas ambil', 'a:ask:maxhold')]
    ].concat(pairs(Object.keys(s.methods || {}).map((k) => cb((s.methods[k].enabled ? '○ ' : '● ') + S.methodName(k) + ': ' + (s.methods[k].enabled ? 'matikan' : 'aktifkan'), 'a:mth:' + k))));
    return { text: lines.join('\n'), kb: navKb('pengaturan', kb) };
  }

  function statusView(arg, override) {
    const d = D();
    const s = override || d.settings;
    const free = d.pool.filter((p) => !p.assignedTo).length;
    const next = nextAutoAcc();
    const text = ['✚ <b>Status sistem</b>', '',
      '▼ Storan: ' + (s.open ? '● dibuka' : '○ ditutup'),
      '⚒ Maintenance: ' + (s.maintenance ? '● AKTIF' : '○ mati'),
      '↯ Auto ACC: ' + (s.autoAcc !== false ? '● aktif' : '○ mati'),
      '# Harga per Gmail: ' + (s.price ? rp(s.price) : 'belum diatur'),
      '■ Stok bebas: ' + n0(free),
      'Penarikan menunggu: ' + d.wd.filter((w) => w.status === 'pending').length,
      '◷ Auto ACC berikutnya: ' + (next ? fmtMs(next.at) + ' (' + next.n + ' Gmail)' : 'tidak ada')].join('\n');
    const kb = [
      [cb(s.open ? '▣ Tutup storan' : '▢ Buka storan', 'a:' + (s.open ? 'close' : 'open'))],
      [cb(s.maintenance ? '○ Matikan maintenance' : '● Nyalakan maintenance', 'a:' + (s.maintenance ? 'mtoff' : 'mton'))],
      [cb(s.autoAcc !== false ? '○ Matikan Auto ACC' : '● Nyalakan Auto ACC', 'a:' + (s.autoAcc !== false ? 'autooff' : 'autoon'))]
    ];
    return { text, kb: navKb('status', kb) };
  }

  const VIEWS = {
    menu: menuView,
    rekap: recapView,
    storan: storanView,
    jadwal: jadwalView,
    ditinjau: () => listView('ditinjau', '◎ Ditinjau', () => subsOf('review'), { status: 'review' }),
    menunggu: () => listView('menunggu', '◌ Menunggu cek owner', () => subsOf('pending'), { status: 'pending' }),
    captcha: () => listView('captcha', '▦ Captcha', () => subsOf('captcha'), { status: 'captcha' }),
    diterima: () => {
      const rows = realSubs().filter((s) => s.status === 'accepted' && todayOf(s));
      const sum = rows.reduce((n, s) => n + (Number(s.credited) || 0), 0);
      return listView('diterima', '✓ Diterima hari ini', () => rows, { suffix: sum ? ' | kredit ' + rp(sum) : '' });
    },
    ditolak: () => listView('ditolak', '✗ Ditolak hari ini', () => realSubs().filter((s) => s.status === 'rejected' && todayOf(s))),
    penarikan: penarikanView,
    wd: wdView,
    wdlog: wdLogView,
    saldo: saldoView,
    tx: txView,
    penyetor: penyetorView,
    diblokir: diblokirView,
    u: userView,
    stok: stokView,
    tugas: tugasView,
    top: topView,
    topsaldo: topSaldoView,
    notif: notifView,
    pesan: pesanView,
    pengaturan: pengaturanView,
    status: statusView,
    batal: () => { awaiting = null; return { text: 'Dibatalkan.', kb: menuKb() }; },
    bantuan: () => ({
      text: ['? <b>Perintah</b>', '',
        '⌂ /menu | menu utama', '▤ /rekap | rekap hari ini dan total', '☰ /tugas | yang perlu ditangani sekarang',
        '▼ /storan | ringkasan storan', '◎ /ditinjau  ◌ /menunggu  ▦ /captcha | daftar per status',
        '✓ /diterima  ✗ /ditolak | hari ini', '✓ /terima_semua | terima semua Gmail Ditinjau', '◷ /jadwal | jadwal auto ACC',
        '↯ /autoacc_on  /autoacc_off | nyalakan atau matikan Auto ACC',
        '▲ /penarikan | penarikan menunggu', '✓ /terima_penarikan | terima semua penarikan',
        '◆ /saldo | menu saldo', '+ /tambah_saldo  − /kurangi_saldo', '◎ /cari nama | cari penyetor',
        '★ /top | top penyetor (Gmail diterima)', '◆ /top saldo | top saldo penyetor', '● /penyetor | ringkasan penyetor',
        '■ /stok | stok Gmail', '◈ /cekgmail | cek banyak Gmail (Live, Verify, dll)', '◎ /gmail alamat | posisi sebuah Gmail', '▣ /cek | auto cek Gmail yang dibagikan',
        '✎ /pesan | kirim pesan popup', '※ /notif | atur notifikasi', '≡ /pengaturan | harga, batas, metode tarik',
        '✚ /status | status sistem', '▢ /storan_buka  ▣ /storan_tutup', '⚒ /maintenance_on  /maintenance_off',
        '✕ /batal | batalkan input', '▭ /ss alamat | screenshot web (/ss full alamat untuk halaman penuh)', '◷ /ping | cek bot hidup', 'ID /id | tampilkan chat ID'].join('\n'),
      kb: [[cb('⌂ Menu', 'v:menu')]]
    })
  };

  const COMMANDS = {
    '/start': 'menu', '/menu': 'menu', '/rekap': 'rekap', '/storan': 'storan', '/jadwal': 'jadwal', '/ditinjau': 'ditinjau', '/menunggu': 'menunggu', '/captcha': 'captcha',
    '/diterima': 'diterima', '/ditolak': 'ditolak', '/penarikan': 'penarikan', '/saldo': 'saldo', '/stok': 'stok', '/penyetor': 'penyetor',
    '/pesan': 'pesan', '/tugas': 'tugas', '/top': 'top', '/topsaldo': 'topsaldo', '/top_saldo': 'topsaldo', '/notif': 'notif', '/pengaturan': 'pengaturan', '/status': 'status', '/bantuan': 'bantuan', '/help': 'bantuan'
  };
  const ACTION_CMDS = { '/storan_buka': 'open', '/storan_tutup': 'close', '/maintenance_on': 'mton', '/maintenance_off': 'mtoff', '/autoacc_on': 'autoon', '/autoacc_off': 'autooff', '/cek': 'cek' };
  const ACTION_PATCH = { open: { open: true }, close: { open: false }, mton: { maintenance: true }, mtoff: { maintenance: false }, autoon: { autoAcc: true }, autooff: { autoAcc: false } };
  const BOT_COMMANDS = [
    ['menu', 'Menu utama'], ['rekap', 'Rekap hari ini dan total'], ['storan', 'Ringkasan storan'], ['ditinjau', 'Gmail berstatus Ditinjau'],
    ['menunggu', 'Menunggu cek owner'], ['captcha', 'Butuh captcha'], ['jadwal', 'Jadwal auto ACC'], ['terima_semua', 'Terima semua Ditinjau'],
    ['penarikan', 'Penarikan menunggu'], ['terima_penarikan', 'Terima semua penarikan'], ['saldo', 'Menu saldo'],
    ['tambah_saldo', 'Tambah saldo penyetor'], ['kurangi_saldo', 'Kurangi saldo penyetor'], ['cari', 'Cari penyetor'],
    ['penyetor', 'Ringkasan penyetor'], ['stok', 'Stok Gmail'], ['pesan', 'Kirim pesan popup'], ['pengaturan', 'Harga, batas, metode tarik'],
    ['status', 'Status sistem'], ['storan_buka', 'Buka storan'], ['storan_tutup', 'Tutup storan'],
    ['maintenance_on', 'Nyalakan maintenance'], ['autoacc_on', 'Nyalakan Auto ACC'], ['autoacc_off', 'Matikan Auto ACC'], ['tugas', 'Yang perlu ditangani'], ['top', 'Top penyetor (Gmail diterima)'], ['topsaldo', 'Top saldo penyetor'], ['gmail', 'Cari posisi sebuah Gmail'], ['cekgmail', 'Cek banyak Gmail (Live/Verify)'], ['cek', 'Auto cek Gmail dibagikan'], ['notif', 'Atur notifikasi'], ['maintenance_off', 'Matikan maintenance'], ['ss', 'Screenshot website'], ['ping', 'Cek bot hidup'], ['batal', 'Batalkan input'],
    ['id', 'Tampilkan chat ID'], ['bantuan', 'Daftar perintah']
  ].map(([command, description]) => ({ command, description }));

  const NOT_READY = { text: 'Data ONEX belum selesai dimuat. Coba lagi beberapa detik.', kb: [[cb('Coba lagi', 'v:menu')]] };
  function buildView(name, args, override) {
    const fn = VIEWS[name];
    if (!fn) return null;
    if (name !== 'bantuan' && name !== 'batal' && !ready()) return NOT_READY;
    return fn(args || [], override);
  }

  /* ---- konfirmasi ---- */
  const CONFIRM = {
    sbacc: ([st, uid]) => {
      const rows = subsOf(st, uid);
      const who = uid && uid !== '*' ? ' milik ' + uname(userMap(), uid) : '';
      if (!rows.length) return { text: 'Tidak ada Gmail ' + STLABEL[st] + who + '.', kb: backKb('storan') };
      if (price() <= 0) return { text: 'Harga per Gmail belum diatur. Atur dulu di Pengaturan.', kb: backKb('pengaturan') };
      return { text: 'Terima <b>' + rows.length + '</b> Gmail berstatus ' + STLABEL[st] + who + '?\nSaldo penyetor bertambah total ' + rp(rows.length * price()) + '.', back: 'storan' };
    },
    sbrej: ([st, uid]) => {
      const rows = subsOf(st, uid);
      const who = uid && uid !== '*' ? ' milik ' + uname(userMap(), uid) : '';
      if (!rows.length) return { text: 'Tidak ada Gmail ' + STLABEL[st] + who + '.', kb: backKb('storan') };
      return { text: 'Tolak <b>' + rows.length + '</b> Gmail berstatus ' + STLABEL[st] + who + '?\nGmail dikembalikan ke stok.', back: 'storan' };
    },
    wdall: () => {
      const rows = D().wd.filter((w) => w.status === 'pending');
      if (!rows.length) return { text: 'Tidak ada penarikan menunggu.', kb: backKb('penarikan') };
      return { text: 'Terima <b>' + rows.length + '</b> penarikan senilai ' + rp(rows.reduce((n, w) => n + (w.amount || 0), 0)) + '?\nSaldo tiap penyetor dipotong. Transfer dana dilakukan manual.', back: 'penarikan' };
    },
    ban: ([uid]) => ({ text: 'Blokir <b>' + esc(uname(userMap(), uid)) + '</b>? Penyetor tidak bisa stor, ambil Gmail, atau tarik saldo.', back: 'u:' + uid })
  };
  function confirmView(arg) {
    const [kind, ...args] = arg;
    const fn = CONFIRM[kind];
    if (!fn) return null;
    const v = fn(args);
    if (v.kb) return v;
    return { text: v.text, kb: [[cb('✓ Ya, proses', 'a:' + kind + (args.length ? ':' + args.join(':') : '')), cb('✕ Batal', 'v:' + v.back)]] };
  }
  VIEWS.cf = confirmView;

  /* ---- draft (konfirmasi dengan data bebas) ---- */
  const drafts = new Map();
  function mkDraft(fn) {
    const now = Date.now();
    for (const [k, v] of drafts) if (v.until < now) drafts.delete(k);
    const t = Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');
    drafts.set(t, { fn, until: now + 10 * 60000 });
    return t;
  }
  const confirmDraft = (chat, text, fn) => send(text, [[cb('✓ Ya, proses', 'a:go:' + mkDraft(fn)), cb('✕ Batal', 'v:batal')]], chat);

  /* ---- input teks dari owner ---- */
  let awaiting = null; // { chat, kind, data, until }
  const WAIT_TTL = 5 * 60000;
  function ask(chat, kind, data, prompt) {
    awaiting = { chat: String(chat), kind, data: data || {}, until: Date.now() + WAIT_TTL };
    return send(prompt + '\n\nKirim /batal untuk membatalkan.', [[cb('✕ Batal', 'v:batal')]], chat);
  }
  const parseAmount = (text) => {
    const m = String(text).trim().match(/^([\d.,]+)\s*(.*)$/s);
    if (!m) return null;
    const n = Math.trunc(Number(m[1].replace(/[.,]/g, '')));
    return Number.isFinite(n) && n > 0 ? { n, note: m[2].trim().slice(0, 100) } : null;
  };

  function pickUsersKb(list, mode) { return list.map((u) => [cb(String(u.name || 'Penyetor').slice(0, 20) + ' | ' + String(S.idLabel(u) || '').slice(0, 24), 'a:pick:' + mode + ':' + u.id)]); }

  async function afterPick(chat, mode, uid, msgId) {
    const u = userById(uid);
    if (!u) { await send('Penyetor tidak ditemukan.', backKb('penyetor'), chat); return; }
    if (mode === 'view') { const v = userView([uid]); msgId ? await show(chat, msgId, v) : await sendView(chat, v); return; }
    if (mode === 'msg') { await ask(chat, 'msgbody', { to: uid }, 'Kirim isi pesan untuk <b>' + esc(u.name) + '</b> (maks ' + S.MSG_BODY_MAX + ' karakter).'); return; }
    await ask(chat, 'amount', { mode, uid }, (mode === 'add' ? 'Tambah saldo' : 'Kurangi saldo') + ' <b>' + esc(u.name) + '</b> (saldo ' + rp(u.saldo) + ').\nKirim nominal dan catatan (opsional). Contoh: <code>5000 bonus event</code>');
  }

  async function handleInput(chat, text, skip) {
    const a = awaiting;
    if (!a) return;
    if (!ready()) { await send(NOT_READY.text, NOT_READY.kb, chat); return; }
    try {
      if (a.kind === 'ss') {
        awaiting = null;
        await screenshotRun(chat, text);
        return;
      }
      if (a.kind === 'cekgmail') {
        awaiting = null;
        await cekGmailRun(chat, text);
        return;
      }
      if (a.kind === 'gmail') {
        awaiting = null;
        const v = gmailInfo(text);
        await sendView(chat, v);
        return;
      }
      if (a.kind === 'finduser') {
        const res = searchUsers(text);
        if (!res.length) { await send('Tidak ditemukan. Coba nama atau email lain, atau /batal.', null, chat); return; }
        awaiting = null;
        if (res.length === 1) { await afterPick(chat, a.data.mode, res[0].id); return; }
        await send('Pilih penyetor:', pickUsersKb(res, a.data.mode).concat([[cb('✕ Batal', 'v:batal')]]), chat);
        return;
      }
      if (a.kind === 'amount') {
        const p = parseAmount(text);
        if (!p) { await send('Format salah. Kirim nominal angka, contoh: <code>5000 bonus</code>', null, chat); return; }
        const u = userById(a.data.uid);
        if (!u) { awaiting = null; await send('Penyetor tidak ditemukan.', null, chat); return; }
        const delta = a.data.mode === 'add' ? p.n : -p.n;
        if ((u.saldo || 0) + delta < 0) { await send('Saldo ' + esc(u.name) + ' hanya ' + rp(u.saldo) + ', tidak cukup. Kirim nominal lain atau /batal.', null, chat); return; }
        awaiting = null;
        const note = (p.note || (delta > 0 ? 'Tambah saldo oleh owner' : 'Pengurangan saldo oleh owner')) + ' (Telegram)';
        await confirmDraft(chat, (delta > 0 ? 'Tambah' : 'Kurangi') + ' saldo <b>' + esc(u.name) + '</b>\nNominal: ' + rp(p.n) + '\nSaldo: ' + rp(u.saldo) + ' menjadi <b>' + rp((u.saldo || 0) + delta) + '</b>\nCatatan: ' + esc(note),
          async () => {
            const after = await S.adjustSaldo(u.id, delta, note, 'owner');
            log('ok', 'Saldo ' + u.name + ' ' + signed(delta) + ' dari Telegram.');
            return { text: 'Saldo <b>' + esc(u.name) + '</b> ' + (delta > 0 ? 'ditambah ' : 'dikurangi ') + rp(p.n) + '.\nSaldo sekarang: <b>' + rp(after) + '</b>', kb: [[cb('Penyetor', 'v:u:' + u.id), cb('Menu', 'v:menu')]] };
          });
        return;
      }
      if (a.kind === 'wdreject') {
        awaiting = null;
        await S.resolveWithdraw(a.data.id, 'rejected', skip ? '' : text);
        log('ok', 'Penarikan ditolak dari Telegram.');
        await send('Penarikan ditolak. Saldo tidak dipotong.', backKb('penarikan'), chat);
        return;
      }
      if (a.kind === 'msgbody') {
        const body = String(text).trim();
        if (!body) { await send('Isi pesan kosong.', null, chat); return; }
        if (body.length > S.MSG_BODY_MAX) { await send('Terlalu panjang (' + body.length + '). Maks ' + S.MSG_BODY_MAX + ' karakter.', null, chat); return; }
        awaiting = null;
        const to = a.data.to;
        const who = to === 'all' ? 'semua penyetor' : uname(userMap(), to);
        await confirmDraft(chat, 'Kirim pesan popup ke <b>' + esc(who) + '</b>:\n\n' + esc(body), async () => {
          await S.sendMessage({ title: 'Pesan dari owner', body, to });
          log('ok', 'Pesan popup dikirim dari Telegram.');
          return { text: 'Pesan terkirim ke ' + esc(who) + '.', kb: backKb('pesan') };
        });
        return;
      }
      if (a.kind === 'price') {
        const n = Math.trunc(Number(String(text).replace(/[.,\s]/g, '')));
        if (!Number.isFinite(n) || n < 0 || n > 10000000) { await send('Harga harus angka 0-10.000.000.', null, chat); return; }
        awaiting = null;
        await confirmDraft(chat, 'Ubah harga per Gmail menjadi <b>' + rp(n) + '</b>?', async () => {
          const next = await S.updateSettings({ price: n });
          log('ok', 'Harga diubah dari Telegram: ' + n);
          return pengaturanView([], next);
        });
        return;
      }
      if (a.kind === 'maxhold') {
        const n = Math.trunc(Number(String(text).trim()));
        if (!(n >= 1 && n <= 500)) { await send('Batas ambil harus 1-500.', null, chat); return; }
        awaiting = null;
        await confirmDraft(chat, 'Ubah batas ambil Gmail menjadi <b>' + n + '</b>?', async () => {
          const next = await S.updateSettings({ maxHold: n });
          log('ok', 'Batas ambil diubah dari Telegram: ' + n);
          return pengaturanView([], next);
        });
      }
    } catch (e) {
      awaiting = null;
      await send('Gagal: ' + esc(e.message), [[cb('⌂ Menu', 'v:menu')]], chat);
    }
  }

  /* ---- aksi ---- */
  const RUN = {
    async sbacc([st, uid]) {
      const rows = subsOf(st, uid);
      if (!rows.length) return { text: 'Tidak ada Gmail untuk diterima.', kb: backKb('storan') };
      const n = await S.setSubStatus(rows.map((s) => s.id), 'accepted');
      log('ok', n + ' Gmail diterima dari Telegram.');
      return { text: n + ' Gmail diterima. Saldo penyetor bertambah ' + rp(n * price()) + '.', kb: backKb('storan') };
    },
    async sbrej([st, uid]) {
      const rows = subsOf(st, uid);
      if (!rows.length) return { text: 'Tidak ada Gmail untuk ditolak.', kb: backKb('storan') };
      const n = await S.setSubStatus(rows.map((s) => s.id), 'rejected', 'Ditolak oleh owner');
      log('ok', n + ' Gmail ditolak dari Telegram.');
      return { text: n + ' Gmail ditolak dan dikembalikan ke stok.', kb: backKb('storan') };
    },
    async wdok([id]) {
      const w = D().wd.find((x) => x.id === id);
      if (!w) return { text: 'Penarikan tidak ditemukan.', kb: backKb('penarikan') };
      await S.resolveWithdraw(id, 'approved', '');
      log('ok', 'Penarikan disetujui dari Telegram.');
      return { text: 'Penarikan disetujui. Saldo dipotong ' + rp(w.amount) + '.\nKirim <b>' + rp(Math.max(0, w.amount - (w.fee || 0))) + '</b> ke ' + esc(S.methodName(w.method)) + ' <code>' + esc(w.number) + '</code> secara manual.', kb: [[cb('Penarikan lain', 'v:penarikan'), cb('Menu', 'v:menu')]] };
    },
    async wdno([id], chat) {
      const w = D().wd.find((x) => x.id === id);
      if (!w || w.status !== 'pending') return { text: 'Penarikan sudah diproses.', kb: backKb('penarikan') };
      await ask(chat, 'wdreject', { id }, 'Kirim alasan penolakan untuk ' + esc(uname(userMap(), w.userId)) + ' (' + rp(w.amount) + '), atau /lewati tanpa alasan.');
      return null;
    },
    async wdall() {
      const rows = D().wd.filter((w) => w.status === 'pending').sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
      const map = userMap();
      let ok = 0, sum = 0;
      const fails = [];
      for (const w of rows) {
        try { await S.resolveWithdraw(w.id, 'approved', ''); ok++; sum += w.amount || 0; } catch (e) { fails.push(esc(uname(map, w.userId)) + ': ' + esc(e.message)); }
      }
      log('ok', ok + ' penarikan disetujui dari Telegram.');
      return { text: ok + ' penarikan disetujui (' + rp(sum) + '). Transfer dana dilakukan manual.' + (fails.length ? '\n\nGagal:\n' + fails.slice(0, 8).join('\n') : ''), kb: backKb('penarikan') };
    },
    async cek() {
      const n = await S.checkAssigned({ force: true });
      log('ok', 'Auto cek dari Telegram: ' + n + ' Gmail baru terdeteksi dibuat.');
      const v = stokView();
      v.text = '◎ Auto cek selesai: ' + (n ? '<b>' + n + '</b> Gmail terdeteksi sudah dibuat (dikunci).' : 'belum ada Gmail baru yang dibuat.') + '\n\n' + v.text;
      return v;
    },
    async ev([key]) {
      if (!EV_LABEL[key]) return null;
      save({ ev: { [key]: !load().ev[key] } });
      return notifView();
    },
    async ask([mode], chat) {
      if (mode === 'ss') { await ask(chat, 'ss', {}, '▭ Kirim alamat web yang mau di-screenshot. Contoh: <code>example.com</code>\nTambah <code>full</code> di depan untuk halaman penuh: <code>full example.com</code>'); return null; }
      if (mode === 'cekgmail') { await ask(chat, 'cekgmail', {}, '◈ Kirim daftar Gmail yang mau dicek (satu per baris, maks ' + CEK_MAX + '). Bot cek Live, Verify, dan status lainnya.'); return null; }
      if (mode === 'gmail') { await ask(chat, 'gmail', {}, '◎ Kirim alamat Gmail yang ingin dicek (boleh beberapa, satu per baris).'); return null; }
      if (mode === 'price') { await ask(chat, 'price', {}, 'Harga per Gmail sekarang ' + rp(price()) + '. Kirim harga baru (angka).'); return null; }
      if (mode === 'maxhold') { await ask(chat, 'maxhold', {}, 'Batas ambil Gmail sekarang ' + (D().settings.maxHold || '-') + '. Kirim angka baru (1-500).'); return null; }
      await ask(chat, 'finduser', { mode }, 'Kirim nama atau email penyetor' + (mode === 'add' ? ' yang saldonya ditambah.' : mode === 'sub' ? ' yang saldonya dikurangi.' : mode === 'msg' ? ' penerima pesan.' : '.'));
      return null;
    },
    async pick([mode, uid], chat, msgId) { await afterPick(chat, mode, uid, msgId); return null; },
    async msg([to], chat) {
      await ask(chat, 'msgbody', { to }, to === 'all' ? 'Kirim isi pesan untuk <b>semua penyetor</b> (maks ' + S.MSG_BODY_MAX + ' karakter).' : 'Kirim isi pesan untuk <b>' + esc(uname(userMap(), to)) + '</b> (maks ' + S.MSG_BODY_MAX + ' karakter).');
      return null;
    },
    async ban([uid]) { await S.setBan(uid, true, 'Diblokir oleh owner'); log('ok', 'Penyetor diblokir dari Telegram.'); return userView([uid]); },
    async unban([uid]) { await S.setBan(uid, false); log('ok', 'Blokir dibuka dari Telegram.'); return userView([uid]); },
    async mth([key]) {
      const m = D().settings.methods[key];
      if (!m) return null;
      const next = await S.updateSettings({ methods: { [key]: { enabled: !m.enabled, min: m.min, max: m.max, fee: m.fee } } });
      log('ok', 'Metode ' + key + (m.enabled ? ' dimatikan' : ' diaktifkan') + ' dari Telegram.');
      return pengaturanView([], next);
    },
    async go([token]) {
      const d = drafts.get(token);
      drafts.delete(token);
      if (!d || d.until < Date.now()) return { text: 'Permintaan kedaluwarsa. Ulangi dari menu.', kb: [[cb('⌂ Menu', 'v:menu')]] };
      return d.fn();
    }
  };

  async function runAction(parts, chat, msgId) {
    const [name, ...args] = parts;
    const patch = ACTION_PATCH[name];
    if (!ready()) { await show(chat, msgId, NOT_READY); return; }
    try {
      if (patch) {
        const next = await S.updateSettings(patch);
        log('ok', 'Diubah dari Telegram: ' + Object.entries(patch).map(([k, v]) => k + '=' + v).join(', '));
        await show(chat, msgId, pengaturanView([], next));
        return;
      }
      const fn = RUN[name];
      if (!fn) return;
      const out = await fn(args, chat, msgId);
      if (out) await show(chat, msgId, out);
    } catch (e) {
      await send('Gagal: ' + esc(e.message), [[cb('⌂ Menu', 'v:menu')]], chat);
    }
  }

  /* ---------- pairing chat ---------- */
  let pairing = null;
  const authorized = (chat) => { const c = load().chatId; return !!c && String(c) === String(chat); };
  function pair() {
    const cfg = load();
    if (!up) throw new Error('Aktifkan bot dulu. Status harus Aktif sebelum chat bisa dihubungkan.');
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    const code = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
    pairing = { code, until: Date.now() + PAIR_TTL };
    emit();
    return { code, until: pairing.until, link: cfg.username ? 'https://t.me/' + cfg.username + '?start=' + code : '' };
  }
  const pairingInfo = () => {
    if (!pairing || Date.now() > pairing.until) { if (pairing) { pairing = null; } return null; }
    const cfg = load();
    return { code: pairing.code, until: pairing.until, link: cfg.username ? 'https://t.me/' + cfg.username + '?start=' + pairing.code : '' };
  };
  const deniedAt = new Map();

  /* ---------- penanganan update masuk ---------- */
  async function handle(u) {
    const cfg = load();
    if (u.callback_query) {
      const q = u.callback_query;
      const chat = q.message && q.message.chat && q.message.chat.id;
      if (!chat || !authorized(chat)) {
        await api(cfg.token, 'answerCallbackQuery', { callback_query_id: q.id, text: 'Akses ditolak.' }).catch(() => {});
        return;
      }
      await api(cfg.token, 'answerCallbackQuery', { callback_query_id: q.id }).catch(() => {});
      const cbParts = String(q.data || '').split(':');
      const msgId = q.message.message_id;
      rememberKind(chat, msgId, !!(q.message.photo && q.message.photo.length));
      if (cbParts[0] === 'a') return runAction(cbParts.slice(1), chat, msgId);
      awaiting = null;
      const view = buildView(cbParts[1], cbParts.slice(2));
      if (view) await show(chat, msgId, view);
      return;
    }

    const m = u.message;
    if (!m || typeof m.text !== 'string' || !m.chat || m.chat.type !== 'private') return;
    if (m.date && Date.now() / 1000 - m.date > MAX_AGE_S) return;
    const chat = m.chat.id;
    const parts = m.text.trim().split(/\s+/);
    const cmd = parts[0].split('@')[0].toLowerCase();

    if (cmd === '/ping') {
      await send('<b>Pong.</b> Bot aktif.\n' + clock() + '\nStatus: ' + esc(state.status) + (state.detail ? ' | ' + esc(state.detail) : '') + '\nData: ' + (ready() ? 'siap' : 'belum selesai dimuat'), null, chat);
      return;
    }
    if (cmd === '/id') {
      await send('Chat ID: <code>' + esc(chat) + '</code>', null, chat);
      return;
    }
    if (cmd === '/start' && parts[1] && pairing && Date.now() <= pairing.until && parts[1].toUpperCase() === pairing.code) {
      pairing = null;
      save({ chatId: String(chat) });
      log('ok', 'Chat Telegram terhubung (ID ' + chat + ').');
      await send('● <b>Terhubung.</b> Chat ini sekarang menerima notifikasi ONEX dan bisa memakai menu bot.', null, chat);
      const v = buildView('menu');
      await sendView(chat, v);
      return;
    }
    if (!authorized(chat)) {
      const last = deniedAt.get(chat) || 0;
      if (Date.now() - last > 60000) {
        deniedAt.set(chat, Date.now());
        log('err', 'Akses ditolak untuk chat ' + chat + (m.from && m.from.username ? ' (@' + m.from.username + ')' : '') + '.');
        await send('Bot ini pribadi. Akses ditolak.', null, chat).catch(() => {});
      }
      return;
    }
    if (awaiting && Date.now() > awaiting.until) awaiting = null;
    if (cmd === '/batal') { awaiting = null; await send('Dibatalkan.', menuKb(), chat); return; }
    if (awaiting && awaiting.chat === String(chat)) {
      if (!m.text.startsWith('/') || (cmd === '/lewati' && awaiting.kind === 'wdreject')) return handleInput(chat, m.text, cmd === '/lewati');
      awaiting = null;
    }
    if (ACTION_CMDS[cmd]) return runAction([ACTION_CMDS[cmd]], chat, null);
    if (cmd === '/tambah_saldo') return runAction(['ask', 'add'], chat, null);
    if (cmd === '/kurangi_saldo') return runAction(['ask', 'sub'], chat, null);
    if (cmd === '/terima_semua' || cmd === '/terima_penarikan') {
      if (!ready()) { await send(NOT_READY.text, NOT_READY.kb, chat); return; }
      const v = cmd === '/terima_semua' ? confirmView(['sbacc', 'review', '*']) : confirmView(['wdall']);
      await send(v.text, v.kb, chat);
      return;
    }
    if (cmd === '/ss') {
      const q = m.text.replace(/^\S+\s*/, '');
      if (!q.trim()) return runAction(['ask', 'ss'], chat, null);
      try { await screenshotRun(chat, q); } catch (e) { await send('Gagal: ' + esc(explain(e)), [[cb('⌂ Menu', 'v:menu')]], chat); }
      return;
    }
    if (cmd === '/cekgmail') {
      if (!ready()) { await send(NOT_READY.text, NOT_READY.kb, chat); return; }
      const q = m.text.replace(/^\S+\s*/, '');
      if (!q.trim()) return runAction(['ask', 'cekgmail'], chat, null);
      try { await cekGmailRun(chat, q); } catch (e) { await send('Gagal: ' + esc(e.message), [[cb('⌂ Menu', 'v:menu')]], chat); }
      return;
    }
    if (cmd === '/gmail') {
      if (!ready()) { await send(NOT_READY.text, NOT_READY.kb, chat); return; }
      const q = parts.slice(1).join('\n');
      if (!q) return runAction(['ask', 'gmail'], chat, null);
      const v = gmailInfo(q);
      await sendView(chat, v);
      return;
    }
    if (cmd === '/cari') {
      if (!ready()) { await send(NOT_READY.text, NOT_READY.kb, chat); return; }
      const q = parts.slice(1).join(' ');
      if (!q) return runAction(['ask', 'view'], chat, null);
      const res = searchUsers(q);
      if (!res.length) { await send('Penyetor tidak ditemukan.', backKb('penyetor'), chat); return; }
      if (res.length === 1) return afterPick(chat, 'view', res[0].id);
      await send('Pilih penyetor:', pickUsersKb(res, 'view'), chat);
      return;
    }
    if (cmd === '/top' && /^saldo$/i.test(parts[1] || '')) {
      const view = buildView('topsaldo');
      if (view) await sendView(chat, view);
      return;
    }
    const name = COMMANDS[cmd];
    if (name) {
      const view = buildView(name);
      if (view) await sendView(chat, view);
      return;
    }
    if (cmd.startsWith('/')) await send('Perintah tidak dikenal. Kirim /menu atau /bantuan.', menuKb(), chat);
  }

  /* ---------- notifikasi dari perubahan Firestore ---------- */
  const buf = { subs: [], wd: [], users: [] };
  let flushTimer = null;
  let bufSince = 0;
  function scheduleFlush() {
    if (!bufSince) bufSince = Date.now();
    clearTimeout(flushTimer);
    // Debounce 3 dtk; paling lama 12 dtk sejak item pertama supaya setoran besar tidak menahan notifikasi.
    const wait = Math.min(3000, Math.max(0, 12000 - (Date.now() - bufSince)));
    flushTimer = setTimeout(flush, wait);
  }

  /** Setoran asli dari penyetor: bukan catatan auto-tolak, bukan dokumen buatan owner (punya `credited`),
      dan bukan Gmail yang dikembalikan ke stok oleh owner (released), kecuali tolak otomatis "belum terdaftar". */
  const isUserSub = (d) => !d.auto && d.credited === undefined && (!d.released || d.check === 'unregistered');

  function onChanges(name, changes, first) {
    if (name === 'pool') { if (up && load().ev.stock) checkStock(); return; }
    if (first || !up || !load().chatId) return;
    const ev = load().ev;
    let added = false;
    for (const c of changes) {
      if (c.type !== 'added' || c.pending) continue;
      if (name === 'subs' && ev.sub && isUserSub(c.data)) { buf.subs.push({ id: c.id, ...c.data }); added = true; }
      else if (name === 'wd' && ev.wd && c.data.status === 'pending') { buf.wd.push({ id: c.id, ...c.data }); added = true; }
      else if (name === 'users' && ev.user) { buf.users.push({ id: c.id, ...c.data }); added = true; }
    }
    if (added) scheduleFlush();
  }

  function subsMessage(items) {
    const map = userMap();
    const groups = new Map();
    items.forEach((s) => { if (!groups.has(s.userId)) groups.set(s.userId, []); groups.get(s.userId).push(s); });
    const blocks = [];
    let hidden = 0;
    for (const [uid, list] of groups) {
      if (blocks.length >= 8) { hidden++; continue; }
      const c = { review: 0, captcha: 0, pending: 0, unreg: 0 };
      list.forEach((s) => {
        if (s.status === 'review') c.review++;
        else if (s.status === 'captcha') c.captcha++;
        else if (s.status === 'pending') c.pending++;
        else c.unreg++;
      });
      const p = [];
      if (c.review) p.push('◎ Ditinjau ' + c.review);
      if (c.captcha) p.push('▦ Captcha ' + c.captcha);
      if (c.pending) p.push('◌ Menunggu ' + c.pending);
      if (c.unreg) p.push('✗ Belum terdaftar ' + c.unreg);
      let b = '▼ <b>Storan baru</b> — ○ ' + esc(uname(map, uid)) + '\n' + list.length + ' Gmail' + (p.length ? ': ' + p.join(' · ') : '');
      const rev = list.filter((s) => s.status === 'review');
      if (rev.length) b += '\n' + rev.slice(0, 10).map((s) => '@ <code>' + esc(s.gmail) + '</code>').join('\n') + (rev.length > 10 ? '\n... +' + (rev.length - 10) + ' lagi' : '');
      blocks.push(b);
    }
    if (hidden) blocks.push('... dan ' + hidden + ' penyetor lain.');
    return blocks.join('\n\n') + '\n\n▤ Total sekarang: ' + summaryLine();
  }

  function flush() {
    flushTimer = null;
    bufSince = 0;
    const subsList = buf.subs.splice(0);
    const wdList = buf.wd.splice(0);
    const userList = buf.users.splice(0);
    if (!up) return;
    const map = userMap();
    if (subsList.length) {
      const nRev = subsOf('review').length;
      const kbS = [[cb('◎ Ditinjau', 'v:ditinjau'), cb('▼ Storan', 'v:storan')]];
      if (nRev) kbS.push([cb('✓ Terima semua Ditinjau (' + nRev + ')', 'v:cf:sbacc:review:*')]);
      enqueue('storan baru (' + subsList.length + ')', subsMessage(subsList), kbS);
    }
    if (wdList.length) {
      const pend = D().wd.filter((w) => w.status === 'pending');
      const text = wdList.slice(0, 10).map((w) => '▲ <b>Penarikan baru</b>\n○ ' + esc(uname(map, w.userId)) + ' — ' + esc(S.methodName(w.method)) + ' <code>' + esc(w.number) + '</code>\n' + rp(w.amount) + (w.fee ? ' (biaya ' + rp(w.fee) + ')' : '')).join('\n\n')
        + (wdList.length > 10 ? '\n\n... +' + (wdList.length - 10) + ' lagi' : '')
        + '\n\n◌ Menunggu proses: ' + pend.length + ' (' + rp(pend.reduce((n, w) => n + (w.amount || 0), 0)) + ')';
      enqueue('penarikan baru (' + wdList.length + ')', text, wdList.slice(0, 4).map((w) => [cb('▲ Proses ' + uname(map, w.userId).slice(0, 16) + ' ' + n0(w.amount), 'v:wd:' + w.id)]).concat([[cb('▲ Semua penarikan', 'v:penarikan'), cb('⌂ Menu', 'v:menu')]]));
    }
    if (userList.length) {
      const text = userList.slice(0, 10).map((u) => '○ <b>Penyetor baru</b> — ' + esc(u.name) + '\n<code>' + esc(S.idLabel(u)) + '</code>').join('\n\n')
        + (userList.length > 10 ? '\n\n... +' + (userList.length - 10) + ' lagi' : '');
      enqueue('penyetor baru (' + userList.length + ')', text, [[cb('● Penyetor', 'v:penyetor'), cb('⌂ Menu', 'v:menu')]]);
    }
  }

  let stockLow = null;
  function checkStock() {
    if (!ready()) return;
    const free = D().pool.filter((p) => !p.assignedTo).length;
    const low = free <= load().stockMin;
    if (stockLow === null) { stockLow = low; return; } // data awal: jangan kirim notifikasi
    if (low && !stockLow) {
      enqueue('stok menipis', (free === 0 ? '!! <b>Stok Gmail HABIS</b>' : '! <b>Stok Gmail menipis</b>') + '\nSisa bebas: <b>' + n0(free) + '</b> (batas ' + load().stockMin + ').\nTambah stok di owner.html tab Stok Gmail.',
        [[cb('■ Stok', 'v:stok'), cb('⌂ Menu', 'v:menu')]]);
    }
    stockLow = low;
  }

  /** Rekap harian: dikirim sekali per hari, saat jam yang diatur sudah lewat dan halaman owner terbuka. */
  function tick() {
    const cfg = load();
    if (!up || !cfg.chatId || !cfg.ev.recap || !ready()) return;
    const now = new Date();
    const key = dayKey(now);
    if (cfg.lastRecap === key || now.getHours() < Number(cfg.recapHour)) return;
    save({ lastRecap: key });
    const v = recapView();
    enqueue('rekap harian', '▤ <b>Rekap harian</b>\n\n' + v.text, v.kb);
  }

  /* ---------- jaga layar tetap menyala (opsional, berguna di HP) ---------- */
  let wake = null;
  async function applyWake() {
    try {
      const want = load().keepAwake && up && document.visibilityState === 'visible' && 'wakeLock' in navigator;
      if (want && !wake) {
        wake = await navigator.wakeLock.request('screen');
        wake.addEventListener('release', () => { wake = null; });
      } else if (!want && wake) {
        const w = wake;
        wake = null;
        await w.release();
      }
    } catch (e) { /* tidak didukung atau ditolak browser */ }
  }
  document.addEventListener('visibilitychange', applyWake);

  /* ---------- siklus hidup ---------- */
  let up = false;       // bot siap: token valid dan polling jalan
  let run = 0;          // id sesi; naik setiap start/stop
  let ctl = null;       // AbortController sesi aktif
  let tickTimer = null;

  function halt() {
    run++;
    if (ctl) { try { ctl.abort(); } catch (e) { /* abaikan */ } }
    ctl = null;
    up = false;
    pairing = null;
    stockLow = null;
    clearInterval(tickTimer);
    clearTimeout(flushTimer);
    flushTimer = null;
    bufSince = 0;
    buf.subs.length = buf.wd.length = buf.users.length = 0;
    outbox.length = 0;
    applyWake();
  }

  function stop() {
    halt();
    setState('off', '');
  }

  function start() {
    const cfg = load();
    if (!cfg.token) throw new Error('Isi token bot dulu.');
    halt();
    const id = run;
    ctl = new AbortController();
    const signal = ctl.signal;
    let granted = false;
    setState('starting', 'Menghubungkan ke Telegram…');
    const go = async () => {
      granted = true;
      try { await runBot(id, signal); } catch (e) { if (id === run && !signal.aborted) setState('error', explain(e)); }
    };
    if (navigator.locks && navigator.locks.request) {
      setTimeout(() => { if (!granted && id === run) setState('locked', 'Menunggu giliran: bot sedang aktif di tab lain pada browser ini.'); }, 1500);
      navigator.locks.request('onex-tg-bot', { signal }, go).catch(() => {});
    } else go();
  }

  async function runBot(id, signal) {
    const alive = () => id === run && !signal.aborted;
    let token = load().token;
    let offset = 0;

    // 1) Validasi token + siapkan polling (ulang bila jaringan putus, berhenti bila token salah).
    while (alive()) {
      try {
        setState('starting', 'Menghubungkan ke Telegram…');
        const me = await api(token, 'getMe', {}, 15000, signal);
        if (!alive()) return;
        save({ username: me.username || '' });
        try { await api(token, 'deleteWebhook', { drop_pending_updates: false }, 15000, signal); } catch (e) { if (e.aborted) return; }
        try { await api(token, 'setMyCommands', { commands: BOT_COMMANDS }, 15000, signal); } catch (e) { if (e.aborted) return; }
        // Buang antrean lama supaya perintah yang dikirim saat bot mati tidak dijalankan belakangan.
        const last = await api(token, 'getUpdates', { offset: -1, limit: 1, timeout: 0 }, 15000, signal);
        if (last.length) offset = last[0].update_id + 1;
        break;
      } catch (e) {
        if (!alive() || e.aborted) return;
        if (e.code === 401 || e.code === 404) { setState('error', explain(e)); log('err', explain(e)); return; }
        if (e.code === 409) { setState('conflict', explain(e)); await sleep(10000, signal); continue; }
        setState('retry', explain(e));
        await sleep(6000, signal);
      }
    }
    if (!alive()) return;

    up = true;
    stockLow = null;
    checkStock();
    clearInterval(tickTimer);
    tickTimer = setInterval(tick, 30000);
    setTimeout(tick, 4000);
    applyWake();
    setState('running', 'Mendengarkan perintah Telegram.');
    log('ok', 'Bot aktif sebagai @' + (load().username || '?') + '.');

    // 2) Long polling.
    let backoff = 2000;
    while (alive()) {
      try {
        const updates = await api(token, 'getUpdates', { offset, timeout: POLL_SECONDS, allowed_updates: ['message', 'callback_query'] }, (POLL_SECONDS + 10) * 1000, signal);
        if (!alive()) break;
        if (state.status !== 'running') setState('running', 'Mendengarkan perintah Telegram.');
        backoff = 2000;
        for (const u of updates) {
          offset = u.update_id + 1;
          try { await handle(u); } catch (e) {
            if (e.aborted) continue;
            log('err', 'Gagal memproses perintah: ' + explain(e));
            // jangan diam: beri tahu owner di chat bahwa perintahnya gagal
            const chatId = (u.message && u.message.chat && u.message.chat.id) || (u.callback_query && u.callback_query.message && u.callback_query.message.chat && u.callback_query.message.chat.id);
            if (chatId && authorized(chatId)) await send('Gagal memproses perintah: ' + esc(explain(e)), [[cb('Menu', 'v:menu')]], chatId).catch(() => {});
          }
        }
      } catch (e) {
        if (!alive() || e.aborted) break;
        if (e.code === 401 || e.code === 404) { setState('error', explain(e)); log('err', explain(e)); up = false; break; }
        if (e.code === 409) { setState('conflict', explain(e)); backoff = 15000; }
        else setState('retry', explain(e));
        await sleep(backoff, signal);
        backoff = Math.min(backoff * 2, 30000);
      }
    }
    if (id === run) { up = false; clearInterval(tickTimer); applyWake(); }
  }

  /* ---------- API untuk owner.js ---------- */
  async function saveToken(raw) {
    const token = String(raw || '').trim();
    if (!/^\d{5,}:[A-Za-z0-9_-]{20,}$/.test(token)) throw new Error('Format token tidak valid. Contoh: 123456789:AAH… (dari @BotFather).');
    let me;
    try { me = await api(token, 'getMe', {}, 15000); } catch (e) { throw new Error(explain(e)); }
    const cur = load();
    const changed = cur.token !== token;
    const wasOn = cur.enabled;
    if (changed && up) stop();
    save({ token, username: me.username || '', ...(changed ? { chatId: '' } : {}) });
    if (changed) log('info', 'Token diganti. Hubungkan chat lagi.');
    if (changed && wasOn) start();
    return me.username || '';
  }

  function setEnabled(on) {
    if (on) {
      if (!load().token) throw new Error('Isi dan simpan token bot dulu.');
      save({ enabled: true });
      start();
    } else {
      save({ enabled: false });
      stop();
    }
  }

  async function test() {
    await send('<b>Tes ONEX Bot</b>\nNotifikasi berjalan. ' + clock() + '\n\n' + summaryLine());
  }

  async function sendRecap() {
    if (!ready()) throw new Error('Data ONEX belum selesai dimuat.');
    const v = recapView();
    await send(v.text, v.kb);
  }

  function disconnectChat() {
    pairing = null;
    save({ chatId: '' });
    log('info', 'Chat diputus.');
  }

  function forget() {
    stop();
    try { localStorage.removeItem(LS_KEY); } catch (e) { /* abaikan */ }
    logs.length = 0;
    emit();
  }

  const Z = (window.ONEX = window.ONEX || {});
  Z.bot = {
    load, save, state: () => state, log: () => logs.slice(), subscribe,
    start, stop, setEnabled, saveToken, pair, pairing: pairingInfo, disconnectChat, test, sendRecap, forget,
    isUp: () => up,
    /** Notifikasi bebas dari bagian lain aplikasi (mis. auto ACC). Diabaikan bila bot mati atau chat belum terhubung. */
    notify: (label, text) => { if (up && load().chatId) enqueue(label, text, [[cb('Storan', 'v:storan'), cb('Menu', 'v:menu')]]); }
  };

  S.onChanges(onChanges);
})();
