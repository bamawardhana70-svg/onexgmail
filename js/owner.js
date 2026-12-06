(function () {
  'use strict';
  const { h, rupiah, moneyInput, moneyValue, fmtDate, badge, toast, copy, download, modal, field, tabs, empty, attempt, googleButton, ewallet } = ONEX.ui;
  const S = ONEX.store;
  const root = document.getElementById('app');
  const PAGE = 50;

  const ui = { allDays: false, day: null, range: 30, wk: 0, boardAll: false, poolFilter: 'all', tab: 'storan', status: 'all', userId: 'all', q: '', cq: '', cf: 'all', limit: PAGE, sel: new Set(), wdFilter: 'pending', booting: true, denied: '', dirty: false, botUnsub: null };

  /* ---------- mode data fake (khusus angka ringkasan; hanya di perangkat ini, tidak menyentuh Firestore) ---------- */
  const FAKE_KEY = 'onex.owner.fake';
  const FAKE_FIELDS = [
    ['Ringkasan utama', [['users', 'Penyetor'], ['total', 'Total Gmail'], ['pending', 'Menunggu'], ['review', 'Ditinjau'], ['captcha', 'Captcha'], ['accepted', 'Diterima'], ['rejected', 'Ditolak'], ['saldo', 'Saldo beredar (Rp)', 'money']]],
    ['Stok Gmail', [['stokAvail', 'Tersedia'], ['stokShared', 'Dibagikan'], ['stokLocked', 'Sudah dibuat (dikunci)'], ['stokDone', 'Sudah disetor']]],
    ['Auto Cek', [['acAll', 'Dites otomatis'], ['acLive', 'Terdaftar (Live)'], ['acVerify', 'Verify (Captcha)'], ['acUnreg', 'Belum terdaftar'], ['acUnknown', 'Tidak pasti']]]
  ];
  const FAKE_DEFAULT = { users: 120, total: 1250, pending: 40, review: 15, captcha: 10, accepted: 1100, rejected: 85, saldo: 2500000, stokAvail: 300, stokShared: 25, stokLocked: 12, stokDone: 900, acAll: 800, acLive: 600, acVerify: 80, acUnreg: 90, acUnknown: 30 };
  const fake = (() => {
    const out = { on: false, v: { ...FAKE_DEFAULT } };
    try {
      const o = JSON.parse(localStorage.getItem(FAKE_KEY) || 'null');
      if (o && typeof o === 'object') {
        out.on = o.on === true;
        for (const k of Object.keys(FAKE_DEFAULT)) { const n = Math.trunc(Number(o.v && o.v[k])); if (o.v && o.v[k] != null && n >= 0 && n <= 9e12) out.v[k] = n; }
      }
    } catch (e) { /* abaikan */ }
    return out;
  })();
  const saveFake = () => { try { localStorage.setItem(FAKE_KEY, JSON.stringify({ on: fake.on, v: fake.v })); } catch (e) { /* penyimpanan diblokir */ } };
  /** Angka yang ditampilkan: data fake bila mode fake aktif, selain itu data asli. */
  const fv = (key, real) => (fake.on ? fake.v[key] : real);

  function render() {
    ui.dirty = false;
    if (!S.configured) return mount(setupNotice());
    if (ui.booting) return mount(h('p', { class: 'empty' }, 'Memuat…'));
    const user = S.authUser();
    if (!user || !S.isOwnerUser(user)) return mount(gate());
    mount(dashboard());
  }
  const mount = (node) => root.replaceChildren(node);

  /** Render ulang saat data realtime berubah, tapi jangan ganggu orang yang sedang mengetik. */
  function scheduleRender() {
    const el = document.activeElement;
    if (document.querySelector('dialog[open]') || (el && /INPUT|TEXTAREA|SELECT/.test(el.tagName))) { ui.dirty = true; return; }
    render();
  }
  document.addEventListener('focusout', () => {
    setTimeout(() => { if (ui.dirty && !document.querySelector('dialog[open]') && !/INPUT|TEXTAREA|SELECT/.test((document.activeElement || {}).tagName || '')) render(); }, 150);
  });


  /* ---------- segar otomatis ----------
     Data sudah realtime (Firestore). Ini menambah: (1) sambungan disegarkan saat tab dibuka lagi / internet kembali,
     (2) tampilan digambar ulang tiap 30 detik agar hitung mundur, waktu, dan status berbasis jam tetap akurat.
     Tidak menggambar ulang saat tab di latar belakang, dialog terbuka, atau pengguna sedang mengetik. */
  const SOFT_REFRESH_MS = 30000;
  function freshen() { S.refreshNow(); scheduleRender(); }
  setInterval(() => { if (!document.hidden && S.authUser && S.authUser()) scheduleRender(); }, SOFT_REFRESH_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) freshen(); });
  window.addEventListener('online', freshen);
  window.addEventListener('focus', () => { scheduleRender(); });

  function setupNotice() {
    return h('main', { class: 'auth', style: 'grid-template-columns:minmax(0,520px);justify-content:center' },
      h('div', { class: 'auth-box' },
        h('h2', {}, 'Firebase belum dikonfigurasi'),
        h('p', { class: 'lead', style: 'margin-top:8px' }, 'Buka js/firebase-config.js lalu isi firebaseConfig dari Firebase Console. Langkah lengkap ada di README.md.')));
  }

  /* ---------- gerbang login owner (Google) ---------- */
  function gate() {
    const login = googleButton('Masuk sebagai owner dengan Google', () => attempt(async () => {
      ui.denied = '';
      render();
      login.disabled = true;
      try { await S.signInGoogle(); } finally { login.disabled = false; }
    }));
    return h('main', { class: 'auth', style: 'grid-template-columns:minmax(0,380px);justify-content:center' },
      h('div', {},
        h('div', { class: 'brand', style: 'margin-bottom:18px' }, ONEX.ui.logo('logo-sm'), h('small', {}, 'Owner')),
        h('div', { class: 'auth-box' },
          ui.denied ? h('div', { class: 'notice bad' }, 'Akses ditolak. ' + ui.denied + ' bukan akun owner.') : null,
          h('p', { class: 'lead' }, 'Halaman ini hanya untuk owner. Masuk dengan akun Google yang terdaftar sebagai owner.'),
          login),
        h('p', { class: 'auth-note' }, 'Akun Google lain akan otomatis ditolak dan dikeluarkan.')));
  }

  /* ---------- kerangka ---------- */
  function dashboard() {
    const d = S.load();
    const c = S.countsFor(d.subs);
    const totalSaldo = d.users.reduce((n, u) => n + u.saldo, 0);
    const pendingWd = d.wd.filter((w) => w.status === 'pending').length;
    const autoCount = d.subs.filter((x) => x.check).length;
    const days = buildDays(d);
    const views = { storan: () => tabStoran(d), rekap: () => tabRekap(d, days), autocek: () => tabAutoCek(d), stok: () => tabStok(d), penyetor: () => tabPenyetor(d), penarikan: () => tabPenarikan(d), pesan: () => tabPesan(d), bot: () => tabBot(d), pengaturan: () => tabPengaturan(d) };

    return h('div', {},
      h('header', { class: 'topbar' }, h('div', { class: 'topbar-inner' },
        h('a', { class: 'brand', href: 'owner.html' }, ONEX.ui.logo('logo-sm'), h('small', {}, 'Owner')),
        h('div', { class: 'topbar-end' },
          srvChip(),
          h('a', { class: 'btn btn-sm btn-ghost hide-xs', href: 'index.html' }, 'Halaman penyetor'),
          h('button', { class: 'btn btn-sm', type: 'button', onclick: () => attempt(async () => { await S.signOut(); render(); }) }, 'Keluar')))),
      h('main', { class: 'page owner-page' },
        switches(d),
        overview(d, totalSaldo, days),
        tabs([['storan', 'Storan', fv('pending', c.pending) || null], ['rekap', 'Rekap harian'], ['autocek', 'Auto Cek', fv('acAll', autoCount) || null], ['stok', 'Stok Gmail', fv('stokAvail', d.pool.filter((p) => !p.assignedTo).length)], ['penyetor', 'Penyetor', fv('users', d.users.length)], ['penarikan', 'Penarikan', pendingWd || null], ['pesan', 'Pesan'], ['bot', 'Bot Telegram', ONEX.bot.isUp() ? 'ON' : null], ['pengaturan', 'Pengaturan']],
          ui.tab, (t) => { ui.tab = t; ui.limit = PAGE; ui.sel.clear(); render(); }),
        views[ui.tab]()));
  }
  /* ---------- ringkasan statistik: kartu KPI + grafik distribusi status + grafik 7 hari ---------- */
  const STAT_COLORS = { pending: '#d97706', review: '#2563eb', captcha: '#7c3aed', accepted: '#16a34a', rejected: '#dc2626' };
  const STAT_PARTS = [['pending', 'Menunggu'], ['review', 'Ditinjau'], ['captcha', 'Captcha'], ['accepted', 'Diterima'], ['rejected', 'Ditolak']];
  const num = (n) => Number(n || 0).toLocaleString('id-ID');

  /* ---------- tanggal & rekap harian (memakai zona waktu perangkat owner) ---------- */
  const pad2 = (n) => String(n).padStart(2, '0');
  const keyOf = (t) => t.getFullYear() + '-' + pad2(t.getMonth() + 1) + '-' + pad2(t.getDate());
  const dayKey = (iso) => { const t = new Date(iso); return isNaN(t) ? '' : keyOf(t); };
  const parseKey = (k) => { const [y, m, dd] = k.split('-').map(Number); return new Date(y, m - 1, dd); };
  const todayKey = () => keyOf(new Date());
  const shiftDay = (k, n) => { const t = parseKey(k); t.setDate(t.getDate() + n); return keyOf(t); };
  const dayLong = (k) => parseKey(k).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const dayShort = (k) => parseKey(k).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
  const dayName = (k) => (k === todayKey() ? 'Hari ini' : k === shiftDay(todayKey(), -1) ? 'Kemarin' : dayShort(k));
  const mkDay = (key) => ({ key, stor: 0, st: { pending: 0, review: 0, captcha: 0, accepted: 0, rejected: 0 }, users: new Set(), acc: 0, rej: 0, newUsers: 0, credit: 0, wdReq: 0, wdN: 0, wdAmt: 0 });
  const hasActivity = (x) => !!(x.stor || x.acc || x.rej || x.newUsers || x.credit || x.wdReq || x.wdN);

  /** Kelompokkan semua data per hari (kunci YYYY-MM-DD).
      stor/st/users = setoran yang DIKIRIM hari itu (st = status terkininya); acc/rej = yang DITERIMA/DITOLAK hari itu;
      credit = saldo masuk (mutasi positif); wdN/wdAmt = penarikan yang disetujui hari itu; wdReq = penarikan diajukan. */
  function buildDays(d) {
    const m = new Map();
    const at = (k) => { let x = m.get(k); if (!x) { x = mkDay(k); m.set(k, x); } return x; };
    for (const s of d.subs) {
      if (s.auto) continue; // catatan penolakan otomatis (Gmail bukan milik akun), bukan setoran sungguhan
      const k = dayKey(s.createdAt);
      if (k) { const x = at(k); x.stor++; x.st[s.status] = (x.st[s.status] || 0) + 1; x.users.add(s.userId); }
      const k2 = s.reviewedAt ? dayKey(s.reviewedAt) : '';
      if (k2) { if (s.status === 'accepted') at(k2).acc++; else if (s.status === 'rejected') at(k2).rej++; }
    }
    for (const u of d.users) { const k = dayKey(u.joinedAt); if (k) at(k).newUsers++; }
    for (const t of d.tx) { if (t.amount > 0) { const k = dayKey(t.createdAt); if (k) at(k).credit += t.amount; } }
    for (const w of d.wd) {
      const k = dayKey(w.createdAt); if (k) at(k).wdReq++;
      if (w.status === 'approved' && w.resolvedAt) { const k2 = dayKey(w.resolvedAt); if (k2) { const x = at(k2); x.wdN++; x.wdAmt += w.amount || 0; } }
    }
    return m;
  }

  /** Jumlah storan per hari untuk 7 hari yang berakhir di tanggal terpilih (mode fake: contoh sebaran dari Total Gmail fake). */
  function daySeries(days, sel) {
    const out = [];
    for (let i = 6; i >= 0; i--) {
      const k = shiftDay(sel, -i);
      out.push({ key: k, label: parseKey(k).toLocaleDateString('id-ID', { weekday: 'short' }), date: parseKey(k).getDate(), n: (days.get(k) || mkDay(k)).stor });
    }
    if (fake.on) {
      const W = [0.11, 0.13, 0.15, 0.12, 0.16, 0.19, 0.14], sum = Math.round(fake.v.total * 0.3);
      out.forEach((x, i) => { x.n = Math.round(sum * W[i]); });
    }
    return out;
  }

  /** Ringkasan HARIAN: pilih hari ini, kemarin, atau tanggal lama. Angka KPI, donut, dan grafik mengikuti tanggal itu. */
  function overview(d, totalSaldo, days) {
    const { icon } = ONEX.ui;
    const today = todayKey(), yest = shiftDay(today, -1);
    if (ui.day && ui.day >= today) ui.day = null;
    const sel = ui.day || today;
    const x = days.get(sel) || mkDay(sel);
    const v = {};
    for (const [k] of STAT_PARTS) v[k] = fv(k, x.st[k] || 0);
    const stor = fv('total', x.stor), acc = fv('accepted', x.acc), rej = fv('rejected', x.rej);
    const users = fv('users', x.users.size), credit = fv('saldo', x.credit);
    const series = daySeries(days, sel), seriesSum = series.reduce((n, y) => n + y.n, 0), seriesMax = Math.max(1, ...series.map((y) => y.n));
    const when = sel === today ? 'hari ini' : sel === yest ? 'kemarin' : 'pada ' + dayShort(sel);

    const go = (k) => { ui.day = k >= today ? null : k; render(); };
    const nav = (label, aria, onclick, extra) => h('button', { class: 'btn btn-sm' + (extra && extra.on ? ' btn-primary' : ''), type: 'button', 'aria-label': aria, disabled: extra && extra.off, onclick }, label);
    const dateInput = h('input', { type: 'date', max: today, value: sel, 'aria-label': 'Pilih tanggal', onchange: (e) => { const val = e.target.value; ui.day = !val || val >= today ? null : val; render(); } });
    const bar = h('section', { class: 'daybar' },
      h('div', { class: 'daybar-title' }, icon('calendar', 24), h('div', {}, h('strong', {}, dayName(sel)), h('small', {}, dayLong(sel)))),
      h('div', { class: 'daybar-ctl' },
        nav('‹', 'Hari sebelumnya', () => go(shiftDay(sel, -1))),
        nav('Hari ini', 'Lihat hari ini', () => go(today), { on: sel === today }),
        nav('Kemarin', 'Lihat kemarin', () => go(yest), { on: sel === yest }),
        nav('›', 'Hari berikutnya', () => go(shiftDay(sel, 1)), { off: sel >= today }),
        dateInput,
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => { ui.tab = 'rekap'; ui.limit = PAGE; ui.sel.clear(); render(); } }, 'Rekap harian')));

    const kpi = (ico, label, value, color, soft, sub) => h('div', { class: 'kpi', style: '--k:' + color + ';--ks:' + soft },
      h('span', { class: 'kpi-ico' }, icon(ico, 24)),
      h('div', { class: 'kpi-body' }, h('span', { class: 'kpi-label' }, label), h('strong', { class: 'kpi-val' }, value), sub ? h('small', { class: 'kpi-sub' }, sub) : null));
    const kpis = h('div', { class: 'kpis' },
      kpi('user', 'Penyetor aktif', num(users), '#2563eb', '#e0ecff', '+' + num(x.newUsers) + ' baru · ' + num(d.users.length) + ' total'),
      kpi('layers', 'Gmail disetor', num(stor), '#0891b2', '#dcf4fa', users > 0 ? (Math.round((stor / users) * 10) / 10).toLocaleString('id-ID') + ' per penyetor' : 'Belum ada storan'),
      kpi('check', 'Diterima', num(acc), '#16a34a', '#dcf6e6', num(rej) + ' ditolak'),
      kpi('wallet', 'Saldo masuk', rupiah(credit), '#d97706', '#fdf0d8', 'Ditarik ' + rupiah(x.wdAmt) + ' · beredar ' + rupiah(fv('saldo', totalSaldo))));
    if (ui.tab !== 'storan') return h('div', {}, bar, kpis);

    const sum = STAT_PARTS.reduce((n, [k]) => n + v[k], 0);
    let accum = 0;
    const stops = [];
    if (sum > 0) for (const [k] of STAT_PARTS) { if (!v[k]) continue; const a0 = accum; accum += (v[k] / sum) * 100; stops.push(STAT_COLORS[k] + ' ' + a0.toFixed(2) + '% ' + accum.toFixed(2) + '%'); }
    const donut = h('div', { class: 'donut', style: 'background:' + (stops.length ? 'conic-gradient(' + stops.join(', ') + ')' : '#e5ecf7'), role: 'img', 'aria-label': 'Distribusi status Gmail ' + when },
      h('div', { class: 'donut-mid' }, h('strong', {}, num(sum)), h('span', {}, 'Gmail disetor')));
    const legend = h('ul', { class: 'legend' }, STAT_PARTS.map(([k, label]) => h('li', { style: '--c:' + STAT_COLORS[k] },
      h('i', {}), h('span', {}, label), h('b', {}, num(v[k])), h('small', {}, (sum > 0 ? Math.round((v[k] / sum) * 1000) / 10 : 0) + '%'))));

    const bars = h('div', { class: 'bars' }, series.map((y, i) => h('button', { class: 'bar' + (i === 6 ? ' is-today' : ''), type: 'button', title: dayLong(y.key), 'aria-label': dayLong(y.key) + ': ' + y.n + ' Gmail', onclick: () => go(y.key) },
      h('span', { class: 'bar-n' }, num(y.n)),
      h('div', { class: 'bar-track' }, h('span', { class: 'bar-fill', style: 'height:' + Math.max(3, Math.round((y.n / seriesMax) * 100)) + '%' })),
      h('span', { class: 'bar-d' }, y.label, h('br'), y.date))));

    return h('div', {}, bar, kpis,
      h('div', { class: 'ov-charts' },
        h('section', { class: 'ov-card' }, h('h3', {}, 'Distribusi status'), h('p', {}, 'Status terkini Gmail yang disetor ' + when + '.'), h('div', { class: 'donut-wrap' }, donut, legend)),
        h('section', { class: 'ov-card' }, h('h3', {}, 'Storan 7 hari terakhir'), h('p', {}, num(seriesSum) + ' Gmail disetor dalam 7 hari sampai ' + dayName(sel).toLowerCase() + '. Ketuk batang untuk melihat harinya.'), bars)));
  }

  /* ---------- rekap harian: riwayat per hari (kemarin sampai yang sudah lama) ---------- */
  const RANGES = [[7, '7 hari terakhir'], [30, '30 hari terakhir'], [90, '90 hari terakhir'], [0, 'Semua waktu']];
  function tabRekap(d, days) {
    const today = todayKey();
    const from = ui.range ? shiftDay(today, -(ui.range - 1)) : '';
    const rows = [...days.values()].filter((x) => x.key <= today && (!from || x.key >= from) && hasActivity(x)).sort((a, b) => b.key.localeCompare(a.key));
    const shown = rows.slice(0, ui.limit);
    const tot = rows.reduce((t, x) => ({ stor: t.stor + x.stor, acc: t.acc + x.acc, rej: t.rej + x.rej, credit: t.credit + x.credit, wd: t.wd + x.wdAmt, nu: t.nu + x.newUsers }), { stor: 0, acc: 0, rej: 0, credit: 0, wd: 0, nu: 0 });
    const rangeSel = h('select', { 'aria-label': 'Rentang waktu', onchange: (e) => { ui.range = Number(e.target.value); ui.limit = PAGE; render(); } },
      RANGES.map(([v, l]) => h('option', { value: v, selected: ui.range === v }, l)));
    const open = (k) => { ui.day = k >= today ? null : k; ui.allDays = false; ui.tab = 'storan'; ui.limit = PAGE; ui.sel.clear(); render(); window.scrollTo({ top: 0 }); };
    const exportRekap = () => {
      const esc = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
      const lines = [['tanggal', 'penyetor_aktif', 'penyetor_baru', 'gmail_disetor', 'diterima', 'ditolak', 'saldo_masuk', 'penarikan_diajukan', 'penarikan_disetujui', 'nominal_ditarik']].concat(
        rows.map((x) => [x.key, x.users.size, x.newUsers, x.stor, x.acc, x.rej, x.credit, x.wdReq, x.wdN, x.wdAmt]));
      download('rekap-harian.csv', lines.map((l) => l.map(esc).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
    };
    return h('div', {},
      h('div', { class: 'toolbar' }, rangeSel,
        h('span', { class: 'hint-count' }, rows.length + ' hari ada aktivitas · ' + num(tot.stor) + ' storan · ' + num(tot.acc) + ' diterima · ' + num(tot.rej) + ' ditolak · saldo masuk ' + rupiah(tot.credit)),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn btn-sm', type: 'button', disabled: !rows.length, onclick: exportRekap }, 'Ekspor CSV')),
      rows.length
        ? h('div', { class: 'table-wrap' },
          h('table', { class: 'stack' },
            h('thead', {}, h('tr', {}, h('th', {}, 'Tanggal'), h('th', { class: 'num' }, 'Penyetor'), h('th', { class: 'num' }, 'Storan'), h('th', { class: 'num' }, 'Diterima'), h('th', { class: 'num' }, 'Ditolak'), h('th', { class: 'num' }, 'Saldo masuk'), h('th', { class: 'num' }, 'Ditarik'), h('th', {}, ''))),
            h('tbody', {}, shown.map((x) => h('tr', {},
              h('td', { dataset: { label: 'Tanggal' } }, h('strong', {}, dayName(x.key)), x.key === today || x.key === shiftDay(today, -1) ? h('span', { class: 'sub' }, dayShort(x.key)) : h('span', { class: 'sub' }, parseKey(x.key).toLocaleDateString('id-ID', { weekday: 'long' }))),
              h('td', { class: 'num', dataset: { label: 'Penyetor' } }, x.users.size + (x.newUsers ? ' (+' + x.newUsers + ' baru)' : '')),
              h('td', { class: 'num', dataset: { label: 'Storan' } }, x.stor),
              h('td', { class: 'num', dataset: { label: 'Diterima' } }, x.acc),
              h('td', { class: 'num', dataset: { label: 'Ditolak' } }, x.rej),
              h('td', { class: 'num', dataset: { label: 'Saldo masuk' } }, h('strong', {}, rupiah(x.credit))),
              h('td', { class: 'num', dataset: { label: 'Ditarik' } }, x.wdN ? rupiah(x.wdAmt) + ' (' + x.wdN + ')' : '-'),
              h('td', { class: 'actions', dataset: { label: '' } }, h('button', { class: 'btn btn-sm', type: 'button', onclick: () => open(x.key) }, 'Lihat'))))),
          ),
          rows.length > shown.length ? h('div', { class: 'pager' }, h('button', { class: 'btn btn-sm', type: 'button', onclick: () => { ui.limit += PAGE; render(); } }, 'Muat lebih banyak (' + (rows.length - shown.length) + ' hari)')) : null)
        : h('div', { class: 'table-wrap' }, empty('Belum ada aktivitas pada rentang ini.')),
      h('p', { class: 'field-hint', style: 'margin-top:10px' }, 'Storan = Gmail yang dikirim pada hari itu. Diterima/Ditolak = yang diproses pada hari itu. Saldo masuk = semua mutasi saldo positif. Ditarik = penarikan yang disetujui (jumlah permintaan). Hari mengikuti zona waktu perangkat ini.'));
  }

  /** Saklar cepat: tutup storan & mode maintenance. */
  function switches(d) {
    const sw = (label, on, key, msg, cls) => h('label', { class: 'sw ' + (cls || '') },
      h('input', { type: 'checkbox', checked: on, onchange: async (e) => {
        await attempt(async () => { await S.updateSettings({ [key]: e.target.checked }); toast(msg(e.target.checked), 'ok'); });
        render();
      } }), h('span', { class: 'sw-track' }), h('span', {}, label));
    return h('div', { class: 'switches' },
      sw('Storan dibuka', d.settings.open, 'open', (on) => (on ? 'Storan dibuka.' : 'Storan ditutup. Penyetor tidak bisa menyetor.')),
      sw('Auto ACC', d.settings.autoAcc !== false, 'autoAcc', (on) => (on ? 'Auto ACC aktif. Gmail Ditinjau diterima otomatis setelah ' + S.AUTO_ACC_MIN_H + '-' + S.AUTO_ACC_MAX_H + ' jam.' : 'Auto ACC dimatikan. Gmail Ditinjau tidak diterima otomatis, terima manual.')),
      sw('Mode maintenance', !!d.settings.maintenance, 'maintenance', (on) => (on ? 'Maintenance aktif. Penyetor tidak bisa memakai aplikasi.' : 'Maintenance dimatikan.'), 'danger'));
  }

  async function banDialog(u) {
    if (u.banned) {
      if (!(await ONEX.ui.confirm({ title: 'Buka blokir akun?', message: u.name + ' bisa memakai ONEX lagi setelah dibuka.', icon: 'ban', confirmText: 'Buka blokir' }))) return;
      return attempt(async () => { await S.setBan(u.id, false); toast(u.name + ' dibuka blokirnya.', 'ok'); });
    }
    modal('Blokir ' + u.name, (close) => {
      const r = h('input', { type: 'text', maxLength: 120, placeholder: 'Contoh: akun ganda' });
      return h('form', { onsubmit: (e) => { e.preventDefault(); attempt(async () => { await S.setBan(u.id, true, r.value); toast(u.name + ' diblokir.', 'ok'); close(); }); } },
        field('Alasan (terlihat oleh penyetor)', r, 'Akun yang diblokir tidak bisa stor, minta Gmail, atau tarik saldo. Saldo tidak berubah.'),
        h('div', { class: 'row row-end' },
          h('button', { class: 'btn', type: 'button', onclick: close }, 'Batal'),
          h('button', { class: 'btn btn-danger', type: 'submit' }, 'Blokir')));
    });
  }

  const stat = (label, value, tone) => h('div', { class: 'stat ' + (tone || '') }, h('dt', {}, label), h('dd', {}, value));

  /* ---------- storan ---------- */
  /** Daftar Storan & Auto Cek hanya memuat data tanggal terpilih di bar tanggal (default hari ini). */
  const inDay = (s) => ui.allDays || dayKey(s.createdAt) === (ui.day || todayKey());
  function dayNote(count) {
    const sel = ui.day || todayKey();
    return h('div', { class: 'toolbar day-note' },
      h('span', { class: 'hint-count' }, ui.allDays ? 'Menampilkan semua tanggal' : 'Menampilkan data ' + dayName(sel).toLowerCase() + ' · ' + dayLong(sel)),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn btn-sm' + (ui.allDays ? ' btn-primary' : ''), type: 'button', onclick: () => { ui.allDays = !ui.allDays; ui.limit = PAGE; ui.sel.clear(); render(); } }, ui.allDays ? 'Kembali ke per hari' : 'Tampilkan semua hari'));
  }

  function filteredSubs(d) {
    const q = ui.q.trim().toLowerCase();
    return d.subs
      .filter((s) => !s.ownerHidden && inDay(s) && (ui.status === 'all' || s.status === ui.status) && (ui.userId === 'all' || s.userId === ui.userId) && (!q || s.gmail.includes(q)))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** Aksi status per Gmail: [status, label, kelas tombol]. */
  const ACTS = [['accepted', 'Terima', 'btn-ok'], ['pending', 'Pending', ''], ['review', 'Tinjau', ''], ['captcha', 'Captcha', ''], ['rejected', 'Tolak', 'btn-danger']];
  const DONE = ['accepted', 'rejected'];

  /** Hapus dari daftar owner saja; penyetor tetap melihatnya di riwayat. */
  async function hide(subs) {
    const ids = subs.filter((s) => DONE.includes(s.status)).map((s) => s.id);
    if (!ids.length) return;
    if (!(await ONEX.ui.confirm({ title: 'Hapus dari daftar?', message: 'Riwayat penyetor dan saldo tidak berubah.', details: [['Jumlah storan', String(ids.length)]], danger: true, confirmText: 'Hapus' }))) return;
    attempt(async () => {
      const n = await S.hideSubs(ids);
      ids.forEach((id) => ui.sel.delete(id));
      toast(n + ' storan dihapus dari daftar.', 'ok');
      render();
    });
  }

  const act = (ids, status) => (status === 'rejected' ? rejectDialog(ids) : review(ids, status));

  function pricePanel(d) {
    const price = moneyInput({ 'aria-label': 'Harga per Gmail (Rp)', style: 'max-width:100%;width:170px' }, d.settings.price || 0);
    return h('section', { class: 'panel', style: 'margin-bottom:16px' },
      h('div', { class: 'row' },
        h('div', {}, h('h2', {}, 'Harga per Gmail'), h('p', { class: 'lead', style: 'margin:0' }, 'Tampil di beranda penyetor. Saat ini ' + (d.settings.price ? rupiah(d.settings.price) : 'belum diatur') + '.')),
        h('span', { class: 'spacer' }), price,
        h('button', { class: 'btn btn-primary', type: 'button', onclick: () => attempt(async () => { await S.updateSettings({ price: moneyValue(price) }); toast('Harga per Gmail disimpan.', 'ok'); render(); }) }, 'Simpan harga')));
  }

  function tabStoran(d) {
    const names = new Map(d.users.map((u) => [u.id, u]));
    const rows = filteredSubs(d);
    const shown = rows.slice(0, ui.limit);
    for (const id of [...ui.sel]) if (!rows.some((r) => r.id === id)) ui.sel.delete(id);

    const bulk = h('div', { class: 'row' });
    const refreshBulk = () => {
      const n = ui.sel.size;
      const picked = rows.filter((r) => ui.sel.has(r.id) && DONE.includes(r.status));
      const waiting = d.subs.filter((s) => !s.ownerHidden && inDay(s) && s.status === 'pending' && (ui.userId === 'all' || s.userId === ui.userId));
      bulk.replaceChildren(
        h('span', { class: 'hint-count' }, n ? n + ' dipilih' : rows.length + ' Gmail'),
        h('button', { class: 'btn btn-sm', type: 'button', disabled: !rows.length, onclick: () => {
          const every = rows.every((r) => ui.sel.has(r.id));
          rows.forEach((r) => (every ? ui.sel.delete(r.id) : ui.sel.add(r.id)));
          render();
        } }, rows.length && rows.every((r) => ui.sel.has(r.id)) ? 'Batal pilih semua' : 'Pilih semua (' + rows.length + ')'),
        ...ACTS.map(([st, label, cls]) => h('button', { class: 'btn btn-sm ' + cls, type: 'button', disabled: !n, onclick: () => act([...ui.sel], st) }, label)),
        h('button', { class: 'btn btn-sm btn-danger', type: 'button', disabled: !picked.length, onclick: () => hide(picked) }, 'Hapus'),
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => copy((n ? rows.filter((r) => ui.sel.has(r.id)) : rows).map((r) => r.gmail).join('\n'), 'Daftar Gmail tersalin.'), disabled: !rows.length }, n ? 'Salin pilihan' : 'Salin semua'),
        h('button', { class: 'btn btn-sm', type: 'button', disabled: !waiting.length, onclick: () => copy(waiting.map((s) => s.gmail).join('\n'), waiting.length + ' Gmail menunggu tersalin.') }, 'Salin menunggu (' + waiting.length + ')'),
        h('button', { class: 'btn btn-sm', type: 'button', disabled: !rows.length, onclick: () => exportCsv(rows, names) }, 'Ekspor CSV'));
    };

    const search = h('input', { type: 'search', class: 'grow', placeholder: 'Cari Gmail', value: ui.q, 'aria-label': 'Cari Gmail' });
    search.addEventListener('change', () => { ui.q = search.value; ui.limit = PAGE; render(); });
    search.addEventListener('keydown', (e) => { if (e.key === 'Enter') { ui.q = search.value; ui.limit = PAGE; render(); } });
    const statusSel = h('select', { 'aria-label': 'Status', onchange: (e) => { ui.status = e.target.value; ui.limit = PAGE; render(); } },
      [['all', 'Semua status'], ['pending', 'Menunggu'], ['review', 'Ditinjau'], ['captcha', 'Captcha'], ['accepted', 'Diterima'], ['rejected', 'Ditolak']].map(([v, l]) => h('option', { value: v, selected: ui.status === v }, l)));
    const userSel = h('select', { 'aria-label': 'Penyetor', onchange: (e) => { ui.userId = e.target.value; ui.limit = PAGE; render(); } },
      h('option', { value: 'all' }, 'Semua penyetor'),
      d.users.map((u) => h('option', { value: u.id, selected: ui.userId === u.id }, u.name + ' (' + S.idLabel(u) + ')')));

    const checkAll = h('input', { type: 'checkbox', 'aria-label': 'Pilih semua yang tampil', checked: shown.length > 0 && shown.every((r) => ui.sel.has(r.id)),
      onchange: (e) => { shown.forEach((r) => (e.target.checked ? ui.sel.add(r.id) : ui.sel.delete(r.id))); render(); } });

    refreshBulk();
    return h('div', {},
      pricePanel(d),
      dayNote(),
      h('div', { class: 'toolbar' }, search, statusSel, userSel),
      h('div', { class: 'toolbar' }, bulk),
      rows.length
        ? h('div', { class: 'table-wrap' },
          h('table', { class: 'stack' },
            h('thead', {}, h('tr', {}, h('th', { style: 'width:36px' }, checkAll), h('th', {}, 'Gmail'), h('th', {}, 'Penyetor'), h('th', {}, 'Tanggal'), h('th', {}, 'Status'), h('th', {}, ''))),
            h('tbody', {}, shown.map((s) => {
              const owner = names.get(s.userId);
              return h('tr', {},
                h('td', { dataset: { label: '' } }, h('input', { type: 'checkbox', 'aria-label': 'Pilih ' + s.gmail, checked: ui.sel.has(s.id),
                  onchange: (e) => { e.target.checked ? ui.sel.add(s.id) : ui.sel.delete(s.id); refreshBulk(); checkAll.checked = shown.every((r) => ui.sel.has(r.id)); } })),
                h('td', { class: 'mono', dataset: { label: 'Gmail' } }, h('span', { class: 'mailcell' }, s.gmail,
                  h('button', { class: 'cp', type: 'button', title: 'Salin', 'aria-label': 'Salin ' + s.gmail, onclick: () => copy(s.gmail, 'Gmail tersalin.') }, ONEX.ui.icon('copy', 16)))),
                h('td', { dataset: { label: 'Penyetor' } }, owner ? owner.name : 'Akun dihapus', owner ? h('span', { class: 'sub' }, S.idLabel(owner)) : null),
                h('td', { dataset: { label: 'Tanggal' } }, fmtDate(s.createdAt)),
                h('td', { dataset: { label: 'Status' } }, badge(s.status), (s.check || s.auto) ? h('span', { class: 'badge badge-info', style: 'margin-left:6px', title: s.check ? 'Diverifikasi otomatis lewat auto cek' : 'Ditolak otomatis: bukan Gmail stok akun ini' }, 'Auto') : null, s.check ? h('span', { class: 'sub' }, 'Auto cek: ' + checkLabel(s)) : null, s.reason ? h('span', { class: 'sub' }, s.reason) : null),
                h('td', { class: 'actions', dataset: { label: '' } },
                  ACTS.filter(([st]) => st !== s.status).map(([st, label, cls]) => h('button', { class: 'btn btn-sm ' + cls, type: 'button', onclick: () => act([s.id], st) }, label)),
                  DONE.includes(s.status) ? h('button', { class: 'btn btn-sm', type: 'button', onclick: () => hide([s]) }, 'Hapus') : null));
            }))),
          rows.length > shown.length ? h('div', { class: 'pager' }, h('button', { class: 'btn btn-sm', type: 'button', onclick: () => { ui.limit += PAGE; render(); } }, 'Muat lebih banyak (' + (rows.length - shown.length) + ')')) : null)
        : h('div', { class: 'table-wrap' }, empty(d.subs.some((s) => !s.ownerHidden && inDay(s)) ? 'Tidak ada Gmail yang cocok dengan filter.' : ui.allDays ? 'Belum ada storan masuk.' : 'Belum ada storan pada tanggal ini. Pilih tanggal lain di atas atau tekan Tampilkan semua hari.')));
  }

  /** Hasil auto cek (checker eksternal) yang disimpan di setoran saat penyetor stor. */
  const CHECK_LABEL = { live: 'Terdaftar (Live)', verify: 'Verify (Captcha)', unregistered: 'Belum terdaftar', unknown: 'Tidak pasti' };
  const checkLabel = (s) => (s && s.check ? CHECK_LABEL[s.check] || s.check : '');

  /* ---------- auto cek: Gmail yang dites otomatis oleh checker ---------- */
  const CHECK_TONE = { live: 'ok', verify: 'cap', unregistered: 'bad', unknown: 'warn' };
  const checkBadge = (s) => h('span', { class: 'badge badge-' + (CHECK_TONE[s.check] || 'warn') }, checkLabel(s));

  function tabAutoCek(d) {
    const names = new Map(d.users.map((u) => [u.id, u]));
    const all = d.subs.filter((s) => s.check && inDay(s));
    const q = ui.cq.trim().toLowerCase();
    const rows = all
      .filter((s) => (ui.cf === 'all' || s.check === ui.cf) && (!q || String(s.gmail).includes(q)))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const shown = rows.slice(0, ui.limit);
    const n = (k) => all.filter((s) => s.check === k).length;

    const search = h('input', { type: 'search', class: 'grow', placeholder: 'Cari Gmail', value: ui.cq, 'aria-label': 'Cari Gmail' });
    const apply = () => { ui.cq = search.value; ui.limit = PAGE; render(); };
    search.addEventListener('change', apply);
    search.addEventListener('keydown', (e) => { if (e.key === 'Enter') apply(); });
    const sel = h('select', { 'aria-label': 'Hasil cek', onchange: (e) => { ui.cf = e.target.value; ui.limit = PAGE; render(); } },
      [['all', 'Semua hasil'], ['live', CHECK_LABEL.live], ['verify', CHECK_LABEL.verify], ['unregistered', CHECK_LABEL.unregistered], ['unknown', CHECK_LABEL.unknown]]
        .map(([v, l]) => h('option', { value: v, selected: ui.cf === v }, l)));

    return h('div', {},
      h('dl', { class: 'stats' },
        stat('Dites otomatis', fv('acAll', all.length)),
        stat('Terdaftar (Live)', fv('acLive', n('live')), 'ok'),
        stat('Verify (Captcha)', fv('acVerify', n('verify')), 'warn'),
        stat('Belum terdaftar', fv('acUnreg', n('unregistered'))),
        stat('Tidak pasti', fv('acUnknown', n('unknown')), 'warn')),
      dayNote(),
      h('div', { class: 'toolbar' }, search, sel),
      h('div', { class: 'toolbar' },
        h('span', { class: 'hint-count' }, rows.length + ' Gmail'),
        h('button', { class: 'btn btn-sm', type: 'button', disabled: !rows.length, onclick: () => copy(rows.map((r) => r.gmail).join('\n'), 'Daftar Gmail tersalin.') }, 'Salin semua'),
        h('button', { class: 'btn btn-sm', type: 'button', disabled: !rows.length, onclick: () => exportCsv(rows, names) }, 'Ekspor CSV')),
      rows.length
        ? h('div', { class: 'table-wrap' },
          h('table', { class: 'stack' },
            h('thead', {}, h('tr', {}, h('th', {}, 'Gmail'), h('th', {}, 'Penyetor'), h('th', {}, 'Tanggal'), h('th', {}, 'Hasil cek'), h('th', {}, 'Status'))),
            h('tbody', {}, shown.map((s) => {
              const owner = names.get(s.userId);
              return h('tr', {},
                h('td', { class: 'mono', dataset: { label: 'Gmail' } }, h('span', { class: 'mailcell' }, s.gmail,
                  h('button', { class: 'cp', type: 'button', title: 'Salin', 'aria-label': 'Salin ' + s.gmail, onclick: () => copy(s.gmail, 'Gmail tersalin.') }, ONEX.ui.icon('copy', 16)))),
                h('td', { dataset: { label: 'Penyetor' } }, owner ? owner.name : 'Akun dihapus', owner ? h('span', { class: 'sub' }, S.idLabel(owner)) : null),
                h('td', { dataset: { label: 'Tanggal' } }, fmtDate(s.createdAt)),
                h('td', { dataset: { label: 'Hasil cek' } }, checkBadge(s)),
                h('td', { dataset: { label: 'Status' } }, badge(s.status), s.reason ? h('span', { class: 'sub' }, s.reason) : null));
            }))),
          rows.length > shown.length ? h('div', { class: 'pager' }, h('button', { class: 'btn btn-sm', type: 'button', onclick: () => { ui.limit += PAGE; render(); } }, 'Muat lebih banyak (' + (rows.length - shown.length) + ')')) : null)
        : h('div', { class: 'table-wrap' }, empty(all.length ? 'Tidak ada Gmail yang cocok dengan filter.' : ui.allDays ? 'Belum ada Gmail yang dites otomatis.' : 'Belum ada Gmail yang dites otomatis pada tanggal ini. Pilih tanggal lain di atas atau tekan Tampilkan semua hari.')));
  }

  const d_price = () => (S.load().settings || {}).price;
  function review(ids, status, reason) {
    return attempt(async () => {
      const n = await S.setSubStatus(ids, status, reason);
      ui.sel.clear();
      toast(n + ' Gmail ' + ({ accepted: 'diterima, saldo penyetor bertambah ' + rupiah(n * (Number(d_price()) || 0)), rejected: 'ditolak dan dikembalikan ke stok', review: 'ditandai ditinjau', captcha: 'ditandai captcha', pending: 'dikembalikan ke menunggu' }[status] || 'diperbarui') + '.', 'ok');
      render();
    });
  }

  function rejectDialog(ids) {
    modal('Tolak ' + ids.length + ' Gmail', (close) => {
      const reason = h('input', { type: 'text', name: 'reason', maxLength: 200, placeholder: 'Contoh: password tidak sesuai' });
      return h('form', { onsubmit: (e) => { e.preventDefault(); close(); review(ids, 'rejected', reason.value); } },
        field('Alasan (opsional)', reason, 'Alasan terlihat oleh penyetor di riwayatnya. Gmail yang ditolak kembali ke stok dan bisa diambil penyetor lain.'),
        h('div', { class: 'row row-end' },
          h('button', { class: 'btn', type: 'button', onclick: close }, 'Batal'),
          h('button', { class: 'btn btn-danger', type: 'submit' }, 'Tolak')));
    });
  }

  function exportCsv(rows, names) {
    const esc = (v) => {
      let s = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // cegah formula injection di spreadsheet
      return '"' + s.replace(/"/g, '""') + '"';
    };
    const lines = [['gmail', 'penyetor', 'email_penyetor', 'status', 'tanggal', 'alasan', 'auto_cek']].concat(
      rows.map((r) => { const u = names.get(r.userId) || {}; return [r.gmail, u.name, u.email, r.status, r.createdAt, r.reason, checkLabel(r)]; }));
    download('storan-gmail.csv', lines.map((l) => l.map(esc).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
  }

  /* ---------- stok Gmail ---------- */
  function tabStok(d) {
    const names = new Map(d.users.map((u) => [u.id, u]));
    const submitted = new Set(d.subs.filter((s) => !s.auto && !s.released).map((s) => s.key));
    const stateOf = (p) => (submitted.has(p.key) ? 'disetor' : p.assignedTo ? 'dibagikan' : 'tersedia');
    const total = { tersedia: 0, dibagikan: 0, disetor: 0 };
    d.pool.forEach((p) => total[stateOf(p)]++);
    const locked = d.pool.filter((p) => stateOf(p) === 'dibagikan' && p.created).length; // sudah dibuat, belum disetor: dikunci
    const deletable = total.dibagikan - locked;
    const rows = d.pool.filter((p) => ui.poolFilter === 'all' || stateOf(p) === ui.poolFilter).slice().reverse();
    const shown = rows.slice(0, ui.limit);

    const manual = h('textarea', { placeholder: 'namaakun123@gmail.com\nnamaakun456@gmail.com', spellcheck: false, style: 'min-height:120px' });
    const gen = { prefix: h('input', { type: 'text', placeholder: 'mis. onex', maxLength: 20 }), suffix: h('input', { type: 'text', placeholder: 'opsional', maxLength: 20 }),
      count: h('input', { type: 'number', min: 1, max: 500, value: 50 }), digits: h('input', { type: 'number', min: 2, max: 8, value: 5 }) };

    const statusSel = h('select', { 'aria-label': 'Filter stok', onchange: (e) => { ui.poolFilter = e.target.value; ui.limit = PAGE; render(); } },
      [['all', 'Semua'], ['tersedia', 'Tersedia'], ['dibagikan', 'Dibagikan'], ['disetor', 'Sudah disetor']].map(([v, l]) => h('option', { value: v, selected: ui.poolFilter === v }, l)));

    return h('div', {},
      h('dl', { class: 'stats', style: 'margin-bottom:16px' }, stat('Tersedia', fv('stokAvail', total.tersedia), 'ok'), stat('Dibagikan', fv('stokShared', total.dibagikan), 'warn'), stat('Sudah dibuat (dikunci)', fv('stokLocked', locked), fv('stokLocked', locked) ? 'ok' : undefined), stat('Sudah disetor', fv('stokDone', total.disetor))),
      h('div', { class: 'layout-2', style: 'grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr))' },
        h('section', { class: 'panel' },
          h('h2', {}, 'Tambah manual'),
          h('p', { class: 'lead' }, 'Tempel Gmail yang sudah kamu siapkan. Duplikat dilewati.'),
          manual,
          h('div', { class: 'row row-end', style: 'margin-top:10px' }, h('button', { class: 'btn btn-primary', type: 'button', onclick: () => attempt(async () => {
            const r = await S.addToPool(manual.value);
            toast(r.added + ' ditambah' + (r.duplicate ? ', ' + r.duplicate + ' duplikat' : '') + (r.invalid ? ', ' + r.invalid + ' tidak valid' : '') + '.', r.added ? 'ok' : 'bad');
            render();
          }) }, 'Tambah ke stok'))),
        h('section', { class: 'panel' },
          h('h2', {}, 'Generate nama'),
          h('p', { class: 'lead' }, 'Nama = awalan + kata kedua + angka acak. Angka acak selalu di paling belakang, tepat sebelum @gmail.com (minimal 2 digit).'),
          h('div', { class: 'row' }, h('div', { class: 'grow' }, field('Awalan', gen.prefix)), h('div', { class: 'grow' }, field('Kata kedua', gen.suffix))),
          h('div', { class: 'row' }, h('div', { class: 'grow' }, field('Jumlah', gen.count)), h('div', { class: 'grow' }, field('Digit acak', gen.digits))),
          h('div', { class: 'row row-end' }, h('button', { class: 'btn btn-primary', type: 'button', onclick: () => attempt(async () => {
            const n = await S.generatePool({ prefix: gen.prefix.value, suffix: gen.suffix.value, count: gen.count.value, digits: gen.digits.value });
            toast(n + ' nama dibuat. Daftarkan akunnya di Google sebelum dibagikan.', 'ok');
            render();
          }) }, 'Generate')))),
      h('p', { class: 'field-hint', style: 'margin:10px 0' }, 'Nama hasil generate hanya daftar nama. Akun Gmail-nya harus sudah ada atau didaftarkan penyetor dengan password wajib.'),
      h('div', { class: 'toolbar', style: 'margin-top:16px' }, statusSel, h('span', { class: 'spacer' }),
        h('button', { class: 'btn btn-sm', type: 'button', disabled: !rows.length, onclick: () => copy(rows.map((p) => p.gmail).join('\n'), 'Daftar tersalin.') }, 'Salin yang tampil'),
        h('button', { class: 'btn btn-sm', type: 'button', disabled: !total.dibagikan, onclick: () => attempt(async () => {
          const n = await S.checkAssigned({ force: true });
          toast(n ? n + ' Gmail terdeteksi sudah dibuat penyetor (dikunci).' : 'Auto cek selesai: belum ada Gmail baru yang dibuat.', 'ok');
          render();
        }) }, 'Cek sekarang'),
        h('button', { class: 'btn btn-sm btn-danger', type: 'button', disabled: !deletable, onclick: async () => {
          if (!(await ONEX.ui.confirm({ title: 'Hapus Gmail yang dibagikan?', message: 'Gmail yang dibagikan tapi belum disetor akan dihapus, kecuali yang sudah dibuat penyetor (terdeteksi auto cek): itu dikunci sampai disetor.', details: [['Bisa dihapus', String(deletable)], ['Dikunci (sudah dibuat)', String(locked)]], danger: true, confirmText: 'Hapus' }))) return;
          attempt(async () => { const r = await S.removeAssigned('all'); toast(r.removed + ' Gmail dihapus.' + (r.locked ? ' ' + r.locked + ' sudah dibuat penyetor, tidak dihapus.' : ''), 'ok'); render(); });
        } }, 'Hapus dibagikan (belum dibuat)'),
        h('button', { class: 'btn btn-sm btn-danger', type: 'button', disabled: !total.tersedia, onclick: async () => {
          if (!(await ONEX.ui.confirm({ title: 'Hapus Gmail yang tersedia?', message: 'Gmail yang belum dibagikan akan dihapus dari stok.', details: [['Jumlah Gmail', String(total.tersedia)]], danger: true, confirmText: 'Hapus' }))) return;
          attempt(async () => { toast((await S.removeFromPool(d.pool.filter((p) => !p.assignedTo).map((p) => p.id))) + ' dihapus.', 'ok'); render(); });
        } }, 'Hapus semua yang tersedia')),
      rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'stack' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Gmail'), h('th', {}, 'Status'), h('th', {}, 'Dibagikan ke'), h('th', {}, 'Tanggal'))),
        h('tbody', {}, shown.map((p) => {
          const st = stateOf(p);
          const u = names.get(p.assignedTo);
          return h('tr', {},
            h('td', { class: 'mono', dataset: { label: 'Gmail' } }, p.gmail),
            h('td', { dataset: { label: 'Status' } }, h('span', { class: 'badge badge-' + (st === 'tersedia' ? 'ok' : st === 'dibagikan' ? 'warn' : 'ok') }, st), st === 'dibagikan' && p.created ? h('span', { class: 'sub' }, 'sudah dibuat · dikunci') : null),
            h('td', { dataset: { label: 'Dibagikan ke' } }, u ? u.name : p.assignedTo ? 'Akun dihapus' : '-', u ? h('span', { class: 'sub' }, S.idLabel(u)) : null),
            h('td', { dataset: { label: 'Tanggal' } }, fmtDate(p.assignedAt || p.createdAt)));
        })),
        ), rows.length > shown.length ? h('div', { class: 'pager' }, h('button', { class: 'btn btn-sm', type: 'button', onclick: () => { ui.limit += PAGE; render(); } }, 'Muat lebih banyak (' + (rows.length - shown.length) + ')')) : null)
        : h('div', { class: 'table-wrap' }, empty('Stok kosong.')));
  }

  /* ---------- penyetor ---------- */
  /** Nomor WhatsApp penyetor (tautan wa.me). */
  const waCell = (u) => h('span', { class: 'sub' }, 'WA: ', u.wa ? h('a', { href: 'https://wa.me/' + u.wa, target: '_blank', rel: 'noopener' }, '+' + u.wa) : 'belum diisi');

  /* ---------- leaderboard penyetor mingguan (minggu mulai Senin) ---------- */
  function weekBounds(off) {
    const st = new Date(); st.setHours(0, 0, 0, 0);
    st.setDate(st.getDate() - ((st.getDay() + 6) % 7) + off * 7);
    const en = new Date(st); en.setDate(en.getDate() + 7);
    return { st, en };
  }
  function weekLabel(st, en) {
    const last = new Date(en); last.setDate(last.getDate() - 1);
    const f = (t, y) => t.toLocaleDateString('id-ID', y ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' });
    return f(st) + ' – ' + f(last, true);
  }
  /** Peringkat: Gmail disetor minggu itu (tanpa yang ditolak), lalu jumlah diterima, lalu saldo masuk. */
  function boardRows(d, off) {
    const { st, en } = weekBounds(off), a = st.getTime(), b = en.getTime();
    const m = new Map(d.users.map((u) => [u.id, { u, stor: 0, acc: 0, rej: 0, credit: 0 }]));
    for (const x of d.subs) {
      if (x.auto) continue;
      const t = new Date(x.createdAt).getTime();
      if (!(t >= a && t < b)) continue;
      const r = m.get(x.userId); if (!r) continue;
      if (x.status === 'rejected') r.rej++; else { r.stor++; if (x.status === 'accepted') r.acc++; }
    }
    for (const t of d.tx) {
      if (!(t.amount > 0)) continue;
      const ts = new Date(t.createdAt).getTime();
      if (!(ts >= a && ts < b)) continue;
      const r = m.get(t.userId); if (r) r.credit += t.amount;
    }
    return [...m.values()].filter((r) => r.stor > 0)
      .sort((x, y) => y.stor - x.stor || y.acc - x.acc || y.credit - x.credit || String(x.u.name).localeCompare(String(y.u.name)));
  }
  function leaderboard(d) {
    const { st, en } = weekBounds(ui.wk);
    const rows = boardRows(d, ui.wk);
    const shown = ui.boardAll ? rows : rows.slice(0, 10);
    const title = ui.wk === 0 ? 'Minggu ini' : ui.wk === -1 ? 'Minggu lalu' : Math.abs(ui.wk) + ' minggu lalu';
    const go = (n) => { ui.wk = Math.min(0, n); ui.boardAll = false; render(); };
    return h('div', { class: 'board' },
      h('div', { class: 'board-head' },
        h('div', {}, h('h2', {}, 'Leaderboard penyetor mingguan'), h('p', { class: 'lead', style: 'margin:0' }, title + ' · ' + weekLabel(st, en))),
        h('div', { class: 'daybar-ctl' },
          h('button', { class: 'btn btn-sm', type: 'button', 'aria-label': 'Minggu sebelumnya', onclick: () => go(ui.wk - 1) }, '‹'),
          h('button', { class: 'btn btn-sm' + (ui.wk === 0 ? ' btn-primary' : ''), type: 'button', onclick: () => go(0) }, 'Minggu ini'),
          h('button', { class: 'btn btn-sm' + (ui.wk === -1 ? ' btn-primary' : ''), type: 'button', onclick: () => go(-1) }, 'Minggu lalu'),
          h('button', { class: 'btn btn-sm', type: 'button', 'aria-label': 'Minggu berikutnya', disabled: ui.wk >= 0, onclick: () => go(ui.wk + 1) }, '›'))),
      rows.length
        ? h('div', { class: 'table-wrap' },
          h('table', { class: 'stack' },
            h('thead', {}, h('tr', {}, h('th', { style: 'width:52px' }, '#'), h('th', {}, 'Penyetor'), h('th', { class: 'num' }, 'Disetor'), h('th', { class: 'num' }, 'Diterima'), h('th', { class: 'num' }, 'Saldo masuk'))),
            h('tbody', {}, shown.map((r, i) => h('tr', {},
              h('td', { dataset: { label: 'Peringkat' } }, h('span', { class: 'rank' + (i < 3 ? ' rank-' + (i + 1) : '') }, i + 1)),
              h('td', { dataset: { label: 'Penyetor' } }, r.u.name, h('span', { class: 'sub' }, S.idLabel(r.u))),
              h('td', { class: 'num', dataset: { label: 'Disetor' } }, h('strong', {}, r.stor)),
              h('td', { class: 'num', dataset: { label: 'Diterima' } }, r.acc),
              h('td', { class: 'num', dataset: { label: 'Saldo masuk' } }, rupiah(r.credit)))))),
          rows.length > 10 ? h('div', { class: 'pager' }, h('button', { class: 'btn btn-sm', type: 'button', onclick: () => { ui.boardAll = !ui.boardAll; render(); } }, ui.boardAll ? 'Tampilkan 10 teratas' : 'Tampilkan semua (' + rows.length + ')')) : null)
        : h('div', { class: 'table-wrap' }, empty('Belum ada setoran pada ' + title.toLowerCase() + '.')),
      h('p', { class: 'field-hint', style: 'margin:8px 0 16px' }, 'Peringkat berdasarkan jumlah Gmail disetor minggu itu (yang ditolak tidak dihitung). Minggu dimulai hari Senin.'));
  }

  /* ---------- reset semua data penyetor ---------- */
  function resetDialog() {
    const d = S.load();
    const held = d.pool.filter((p) => p.assignedTo).length;
    modal('Reset semua data penyetor', (close) => {
      const input = h('input', { type: 'text', autocomplete: 'off', spellcheck: false, placeholder: 'Ketik RESET', 'aria-label': 'Ketik RESET untuk konfirmasi' });
      const go = h('button', { class: 'btn btn-danger-solid', type: 'submit', disabled: true }, 'Hapus semua data');
      const sync = () => { go.disabled = input.value.trim() !== 'RESET'; };
      input.addEventListener('input', sync);
      return h('form', { onsubmit: async (e) => {
        e.preventDefault();
        if (input.value.trim() !== 'RESET') return;
        go.disabled = input.disabled = true; go.textContent = 'Menghapus…';
        const r = await attempt(() => S.resetAllUsers());
        if (!r) { input.disabled = false; go.textContent = 'Hapus semua data'; sync(); return; }
        toast('Reset selesai: saldo ' + r.users + ' akun jadi Rp 0; ' + r.subs + ' setoran, ' + r.tx + ' mutasi saldo, ' + r.wd + ' penarikan, ' + r.pool + ' Gmail dihapus.', 'ok');
        ui.userId = 'all'; ui.sel.clear(); ui.wk = 0; lastBoard = '';
        close();
        render();
      } },
        h('div', { class: 'notice bad' }, 'Tindakan ini permanen dan tidak bisa dibatalkan. Ekspor JSON dulu di Pengaturan bila perlu arsip.'),
        h('p', { class: 'lead' }, 'Yang akan dihapus:'),
        h('ul', { class: 'reset-list' },
          h('li', {}, 'Saldo ' + d.users.length + ' akun penyetor (di-nol-kan menjadi Rp 0)'),
          h('li', {}, 'Semua riwayat setoran (' + d.subs.length + '), mutasi saldo (' + d.tx.length + '), dan penarikan (' + d.wd.length + ')'),
          h('li', {}, held + ' Gmail yang sudah dibagikan ke penyetor'),
          h('li', {}, 'Pesan popup dan tanda bacanya')),
        h('p', { class: 'lead' }, 'Tidak dihapus: akun penyetor (nama, email, WhatsApp, status blokir), stok Gmail yang belum dibagikan, dan semua pengaturan (harga, metode tarik, dll).'),
        field('Ketik RESET untuk melanjutkan', input),
        h('div', { class: 'row row-end' }, h('button', { class: 'btn', type: 'button', onclick: close }, 'Batal'), go));
    });
  }

  function tabPenyetor(d) {
    const users = d.users.slice().sort((a, b) => b.joinedAt.localeCompare(a.joinedAt));
    const top = h('div', { class: 'toolbar' },
      h('span', { class: 'hint-count' }, users.length + ' penyetor terdaftar'),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn btn-sm btn-danger', type: 'button', disabled: !users.length && !d.subs.length && !d.tx.length && !d.wd.length, onclick: resetDialog }, 'Reset semua data penyetor'));
    if (!users.length) return h('div', {}, top, leaderboard(d), h('div', { class: 'table-wrap' }, empty('Belum ada penyetor terdaftar.')));
    return h('div', {}, top, leaderboard(d), h('div', { class: 'table-wrap' },
      h('table', { class: 'stack' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Akun'), h('th', { class: 'num' }, 'Gmail'), h('th', { class: 'num' }, 'Diterima'), h('th', { class: 'num' }, 'Menunggu'), h('th', { class: 'num' }, 'Ditolak'), h('th', { class: 'num' }, 'Saldo'), h('th', {}, ''))),
        h('tbody', {}, users.map((u) => {
          const c = S.countsFor(d.subs.filter((s) => s.userId === u.id));
          return h('tr', {},
            h('td', { dataset: { label: 'Akun' } }, u.name, u.banned ? h('span', { class: 'badge badge-bad', style: 'margin-left:6px' }, 'Diblokir') : null, h('span', { class: 'sub' }, S.idLabel(u)), waCell(u)),
            h('td', { class: 'num', dataset: { label: 'Gmail' } }, c.total),
            h('td', { class: 'num', dataset: { label: 'Diterima' } }, c.accepted),
            h('td', { class: 'num', dataset: { label: 'Menunggu' } }, c.pending),
            h('td', { class: 'num', dataset: { label: 'Ditolak' } }, c.rejected),
            h('td', { class: 'num', dataset: { label: 'Saldo' } }, h('strong', {}, rupiah(u.saldo))),
            h('td', { class: 'actions', dataset: { label: '' } },
              h('button', { class: 'btn btn-sm', type: 'button', onclick: () => detailDialog(u.id) }, 'Detail'),
              h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => saldoDialog(u.id) }, 'Saldo'),
              h('button', { class: 'btn btn-sm ' + (u.banned ? 'btn-ok' : 'btn-danger'), type: 'button', onclick: () => banDialog(u) }, u.banned ? 'Buka blokir' : 'Blokir')));
        })))));
  }

  /* Kembalikan Gmail yang terlanjur terhapus ke penyetor yang sama. */
  function restoreDialog(userId) {
    const user = S.load().users.find((u) => u.id === userId);
    if (!user) return;
    modal('Kembalikan Gmail — ' + user.name, (close) => {
      const list = h('textarea', { name: 'list', required: true, spellcheck: false, placeholder: 'namaakun123@gmail.com\nnamaakun456@gmail.com', style: 'min-height:140px' });
      return h('form', { onsubmit: (e) => {
        e.preventDefault();
        attempt(async () => {
          const r = await S.restoreAssigned(userId, list.value);
          toast(r.restored + ' Gmail dikembalikan ke ' + user.name + '.' + (r.other ? ' ' + r.other + ' dilewati (dipegang penyetor lain).' : '') + (r.invalid ? ' ' + r.invalid + ' baris tidak valid.' : ''), 'ok');
          close();
          render();
        });
      } },
        h('p', { class: 'lead' }, 'Tempel Gmail yang terlanjur terhapus. Gmail dibuat ulang di stok, dibagikan lagi ke penyetor ini, dan ditandai sudah dibuat (dikunci dari penghapusan).'),
        field('Daftar Gmail', list),
        h('div', { class: 'row row-end' },
          h('button', { class: 'btn', type: 'button', onclick: close }, 'Batal'),
          h('button', { class: 'btn btn-primary', type: 'submit' }, 'Kembalikan')));
    });
  }

  function saldoDialog(userId) {
    const user = S.load().users.find((u) => u.id === userId);
    if (!user) return;
    modal('Atur saldo — ' + user.name, (close) => {
      const amount = moneyInput({ name: 'amount', required: true, 'aria-label': 'Nominal (Rp)' });
      const note = h('input', { type: 'text', name: 'note', maxLength: 120, placeholder: 'Contoh: bonus setoran, koreksi saldo' });
      const preview = h('p', { class: 'field-hint', style: 'margin:-6px 0 14px' });
      const mode = () => document.querySelector('input[name=mode]:checked').value;
      const sync = () => {
        const n = Math.trunc(Number(moneyValue(amount))) || 0;
        const next = user.saldo + (mode() === 'add' ? n : -n);
        preview.textContent = 'Saldo sekarang ' + rupiah(user.saldo) + ' → ' + rupiah(next);
        preview.style.color = next < 0 ? 'var(--bad)' : '';
      };
      const seg = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Jenis perubahan' },
        h('label', {}, h('input', { type: 'radio', name: 'mode', value: 'add', checked: true, onchange: sync }), h('span', {}, 'Tambah')),
        h('label', {}, h('input', { type: 'radio', name: 'mode', value: 'sub', onchange: sync }), h('span', {}, 'Kurangi')));
      amount.addEventListener('input', sync);
      setTimeout(sync);
      return h('form', { onsubmit: (e) => {
        e.preventDefault();
        attempt(async () => {
          const n = Math.trunc(Number(moneyValue(amount)));
          await S.adjustSaldo(userId, mode() === 'add' ? n : -n, note.value, 'owner');
          toast('Saldo ' + user.name + ' diperbarui.', 'ok');
          close();
          render();
        });
      } },
        h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Jenis'), seg),
        field('Nominal (Rp)', amount), preview, field('Catatan', note),
        h('div', { class: 'row row-end' },
          h('button', { class: 'btn', type: 'button', onclick: close }, 'Batal'),
          h('button', { class: 'btn btn-primary', type: 'submit' }, 'Simpan')));
    });
  }

  function detailDialog(userId) {
    const d = S.load();
    const user = d.users.find((u) => u.id === userId);
    if (!user) return;
    const subs = d.subs.filter((s) => s.userId === userId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const tx = d.tx.filter((t) => t.userId === userId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const c = S.countsFor(subs);
    modal('Akun penyetor', () => h('div', {},
      h('dl', { class: 'kv' },
        h('dt', {}, 'Nama'), h('dd', {}, user.name),
        h('dt', {}, 'Akun'), h('dd', {}, S.idLabel(user)),
        h('dt', {}, 'WhatsApp'), h('dd', {}, user.wa ? h('a', { href: 'https://wa.me/' + user.wa, target: '_blank', rel: 'noopener' }, '+' + user.wa) : 'Belum diisi'),
        h('dt', {}, 'Bergabung'), h('dd', {}, fmtDate(user.joinedAt)),
        h('dt', {}, 'Saldo'), h('dd', {}, h('strong', {}, rupiah(user.saldo))),
        h('dt', {}, 'Dibagikan'), h('dd', {}, S.pendingAssigned(d, userId).length + ' Gmail belum disetor' + (S.lockedAssigned(d, userId).length ? ' (' + S.lockedAssigned(d, userId).length + ' sudah dibuat, dikunci)' : '')),
        h('dt', {}, 'Storan'), h('dd', {}, c.total + ' Gmail · ' + c.accepted + ' diterima · ' + c.pending + ' menunggu · ' + c.rejected + ' ditolak')),
      h('div', { class: 'row' },
        h('button', { class: 'btn btn-sm', type: 'button', disabled: !subs.length, onclick: () => copy(subs.map((s) => s.gmail).join('\n'), 'Gmail tersalin.') }, 'Salin semua Gmail'),
        h('button', { class: 'btn btn-sm btn-danger', type: 'button', disabled: S.pendingAssigned(d, userId).length === S.lockedAssigned(d, userId).length, onclick: async () => {
          const n = S.pendingAssigned(d, userId).length - S.lockedAssigned(d, userId).length;
          if (!(await ONEX.ui.confirm({ title: 'Hapus Gmail belum dibuat?', message: 'Milik ' + user.name + '. Yang sudah disetor atau sudah dibuat (terdeteksi auto cek) tidak dihapus.', details: [['Jumlah Gmail', String(n)]], danger: true, confirmText: 'Hapus' }))) return;
          attempt(async () => { const r = await S.removeAssigned(userId); toast(r.removed + ' Gmail dihapus.' + (r.locked ? ' ' + r.locked + ' sudah dibuat, tidak dihapus.' : ''), 'ok'); document.querySelectorAll('dialog').forEach((x) => x.remove()); render(); });
        } }, 'Hapus Gmail belum dibuat'),
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => restoreDialog(userId) }, 'Kembalikan Gmail'),
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => { ui.tab = 'storan'; ui.userId = userId; ui.status = 'all'; ui.allDays = true; ui.limit = PAGE; document.querySelectorAll('dialog').forEach((x) => x.remove()); render(); } }, 'Buka di tab Storan')),
      h('h3', {}, 'Gmail yang disetor'),
      subs.length ? h('div', { class: 'table-wrap' }, h('table', {}, h('tbody', {}, subs.slice(0, 200).map((s) => h('tr', {},
        h('td', { class: 'mono' }, s.gmail), h('td', {}, badge(s.status)), h('td', {}, fmtDate(s.createdAt)))))))
        : empty('Belum ada setoran.'),
      h('h3', {}, 'Mutasi saldo'),
      tx.length ? h('div', { class: 'table-wrap' }, h('table', {}, h('tbody', {}, tx.slice(0, 100).map((t) => h('tr', {},
        h('td', {}, fmtDate(t.createdAt)), h('td', {}, t.note || (t.amount > 0 ? 'Saldo masuk' : 'Saldo keluar')),
        h('td', { class: 'num ' + (t.amount > 0 ? 'pos' : 'neg') }, (t.amount > 0 ? '+' : '−') + rupiah(Math.abs(t.amount))))))))
        : empty('Belum ada mutasi.')), { wide: true });
  }

  /* ---------- penarikan ---------- */
  function tabPenarikan(d) {
    const names = new Map(d.users.map((u) => [u.id, u]));
    const rows = d.wd.filter((w) => ui.wdFilter === 'all' || w.status === ui.wdFilter).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const sel = h('select', { 'aria-label': 'Filter status', onchange: (e) => { ui.wdFilter = e.target.value; render(); } },
      [['pending', 'Menunggu'], ['approved', 'Disetujui'], ['rejected', 'Ditolak'], ['all', 'Semua']].map(([v, l]) => h('option', { value: v, selected: ui.wdFilter === v }, l)));
    return h('div', {},
      h('div', { class: 'toolbar' }, sel),
      rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'stack' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Penyetor'), h('th', {}, 'Metode'), h('th', {}, 'Tujuan'), h('th', { class: 'num' }, 'Nominal'), h('th', { class: 'num' }, 'Dikirim'), h('th', {}, 'Status'), h('th', {}, ''))),
        h('tbody', {}, rows.map((w) => {
          const u = names.get(w.userId);
          return h('tr', {},
            h('td', { dataset: { label: 'Penyetor' } }, u ? u.name : 'Akun dihapus', h('span', { class: 'sub' }, fmtDate(w.createdAt))),
            h('td', { dataset: { label: 'Metode' } }, ewallet(w.method, S.methodName(w.method))),
            h('td', { class: 'mono', dataset: { label: 'Tujuan' } }, w.number),
            h('td', { class: 'num', dataset: { label: 'Nominal' } }, rupiah(w.amount)),
            h('td', { class: 'num', dataset: { label: 'Dikirim' } }, h('strong', {}, rupiah(Math.max(0, w.amount - w.fee))), w.fee ? h('span', { class: 'sub' }, 'biaya ' + rupiah(w.fee)) : null),
            h('td', { dataset: { label: 'Status' } }, badge(w.status), w.note ? h('span', { class: 'sub' }, w.note) : null),
            h('td', { class: 'actions', dataset: { label: '' } }, w.status === 'pending' ? [
              h('button', { class: 'btn btn-sm btn-ok', type: 'button', onclick: () => attempt(async () => { await S.resolveWithdraw(w.id, 'approved'); toast('Disetujui, saldo dipotong. Transfer dana dilakukan manual oleh owner.', 'ok'); render(); }) }, 'Setujui'),
              h('button', { class: 'btn btn-sm btn-danger', type: 'button', onclick: () => rejectWithdrawDialog(w.id) }, 'Tolak')] : null));
        }))))
        : h('div', { class: 'table-wrap' }, empty('Tidak ada penarikan.')));
  }

  function rejectWithdrawDialog(id) {
    modal('Tolak penarikan', (close) => {
      const note = h('input', { type: 'text', maxLength: 200, placeholder: 'Contoh: nomor tujuan tidak valid' });
      return h('form', { onsubmit: (e) => { e.preventDefault(); attempt(async () => { await S.resolveWithdraw(id, 'rejected', note.value); toast('Penarikan ditolak. Saldo tidak dipotong.', 'ok'); close(); render(); }); } },
        field('Alasan (opsional)', note, 'Saldo penyetor tidak dipotong.'),
        h('div', { class: 'row row-end' },
          h('button', { class: 'btn', type: 'button', onclick: close }, 'Batal'),
          h('button', { class: 'btn btn-danger', type: 'submit' }, 'Tolak')));
    });
  }

  /* ---------- pengaturan ---------- */
  /* ---------- pesan popup ---------- */
  function tabPesan(d) {
    const names = new Map(d.users.map((u) => [u.id, u]));
    const to = h('select', { name: 'to', 'aria-label': 'Penerima' },
      h('option', { value: 'all' }, 'Semua penyetor (' + d.users.length + ')'),
      d.users.slice().sort((a, b) => a.name.localeCompare(b.name)).map((u) => h('option', { value: u.id }, u.name + ' (' + S.idLabel(u) + ')')));
    const title = h('input', { type: 'text', name: 'title', maxLength: S.MSG_TITLE_MAX, placeholder: 'Pesan dari owner', autocomplete: 'off' });
    const body = h('textarea', { name: 'body', maxLength: S.MSG_BODY_MAX, required: true, style: 'min-height:110px', placeholder: 'Tulis pesan singkat untuk penyetor' });
    const count = h('span', { class: 'hint-count' }, '0/' + S.MSG_BODY_MAX);
    body.addEventListener('input', () => { count.textContent = body.value.length + '/' + S.MSG_BODY_MAX; });
    const send = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Kirim popup');

    const list = d.messages.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return h('div', { class: 'layout-2' },
      h('section', { class: 'panel' },
        h('h2', {}, 'Kirim pesan popup'),
        h('p', { class: 'lead' }, 'Pesan muncul sebagai popup saat penyetor membuka ONEX, satu kali per pesan. Hapus pesan dari daftar untuk menariknya sebelum dibaca.'),
        h('form', { onsubmit: (e) => {
          e.preventDefault();
          if (send.disabled) return;
          send.disabled = true;
          attempt(async () => {
            try { await S.sendMessage({ title: title.value, body: body.value, to: to.value }); } finally { send.disabled = false; }
            toast('Pesan terkirim.', 'ok');
            title.value = ''; body.value = ''; count.textContent = '0/' + S.MSG_BODY_MAX;
          });
        } },
          field('Penerima', to), field('Judul (opsional)', title), field('Isi pesan', body),
          h('div', { class: 'row form-actions', style: 'margin-top:10px' }, count, h('span', { class: 'spacer' }), send))),
      h('section', { class: 'panel' },
        h('h2', {}, 'Pesan terkirim'),
        list.length
          ? h('div', {}, list.map((m) => {
            const target = m.to === 'all' ? 'Semua penyetor' : (names.get(m.to) ? names.get(m.to).name : 'Akun dihapus');
            return h('div', { class: 'msg-item' },
              h('div', { class: 'row' }, h('strong', {}, m.title), h('span', { class: 'spacer' }),
                h('button', { class: 'btn btn-sm btn-danger', type: 'button', onclick: async () => {
                  if (!(await ONEX.ui.confirm({ title: 'Hapus pesan?', message: 'Penyetor yang belum membacanya tidak akan melihatnya.', danger: true, confirmText: 'Hapus' }))) return;
                  attempt(async () => { await S.deleteMessage(m.id); toast('Pesan dihapus.', 'ok'); });
                } }, 'Hapus')),
              h('p', { class: 'msg-body' }, m.body),
              h('span', { class: 'field-hint' }, target + ' · ' + fmtDate(m.createdAt)));
          }))
          : empty('Belum ada pesan terkirim.')));
  }

  /* ---------- bot telegram (berjalan di browser, tanpa VPS) ---------- */
  function tabBot() {
    const B = ONEX.bot;
    const c0 = B.load();
    const LABEL = { off: 'Mati', starting: 'Menghubungkan…', running: 'Aktif', retry: 'Mencoba lagi…', conflict: 'Konflik', locked: 'Menunggu tab lain', error: 'Error' };

    const token = h('input', { type: 'password', autocomplete: 'off', spellcheck: false, placeholder: '123456789:AAH…', value: c0.token });
    const dot = h('span', { class: 'bot-dot' });
    const stText = h('strong', {});
    const stDetail = h('p', { class: 'field-hint', style: 'margin:2px 0 0' });
    const chatLine = h('p', { class: 'lead', style: 'margin:0 0 10px' });
    const pairBox = h('div', { class: 'notice', hidden: true });
    const logBox = h('div', { class: 'bot-log' });
    const enable = h('input', { type: 'checkbox', checked: c0.enabled });

    const pairBtn = h('button', { class: 'btn btn-sm', type: 'button', onclick: () => attempt(async () => { B.pair(); paint(); }) }, 'Hubungkan chat');
    const unpairBtn = h('button', { class: 'btn btn-sm btn-danger', type: 'button', onclick: async () => {
      if (!(await ONEX.ui.confirm({ title: 'Putuskan chat?', message: 'Notifikasi berhenti dan menu bot tidak bisa dipakai sampai chat dihubungkan lagi.', danger: true, confirmText: 'Putuskan' }))) return;
      attempt(async () => { B.disconnectChat(); toast('Chat diputus.', 'ok'); });
    } }, 'Putuskan');
    const saveBtn = h('button', { class: 'btn btn-primary', type: 'button', onclick: () => attempt(async () => {
      saveBtn.disabled = true;
      try { const u = await B.saveToken(token.value); toast('Token valid. Bot @' + u + '.', 'ok'); } finally { saveBtn.disabled = false; }
    }) }, 'Simpan & cek token');
    const testBtn = h('button', { class: 'btn btn-sm', type: 'button', onclick: () => attempt(async () => { await B.test(); toast('Pesan tes terkirim.', 'ok'); }) }, 'Kirim tes');
    const recapBtn = h('button', { class: 'btn btn-sm', type: 'button', onclick: () => attempt(async () => { await B.sendRecap(); toast('Rekap terkirim.', 'ok'); }) }, 'Kirim rekap sekarang');
    const forgetBtn = h('button', { class: 'btn btn-sm btn-danger', type: 'button', onclick: async () => {
      if (!(await ONEX.ui.confirm({ title: 'Hapus data bot?', message: 'Token, chat, dan pengaturan bot dihapus dari browser ini. Bot dimatikan.', danger: true, confirmText: 'Hapus' }))) return;
      B.forget(); token.value = ''; enable.checked = false; toast('Data bot dihapus dari browser ini.', 'ok'); render();
    } }, 'Hapus data bot');

    enable.addEventListener('change', async () => {
      const on = enable.checked;
      const done = await attempt(async () => { B.setEnabled(on); return true; });
      if (!done) enable.checked = !on;
    });

    let prevChat = c0.chatId;
    function paint() {
      const st = B.state();
      const c = B.load();
      dot.className = 'bot-dot is-' + st.status;
      stText.textContent = (LABEL[st.status] || st.status) + (c.username ? ' · @' + c.username : '');
      stDetail.textContent = st.detail || (st.status === 'off' ? 'Bot tidak berjalan.' : '');
      chatLine.textContent = c.chatId ? 'Chat terhubung (ID ' + c.chatId + '). Hanya chat ini yang bisa memakai bot.' : 'Belum ada chat yang terhubung.';
      pairBtn.textContent = c.chatId ? 'Hubungkan ulang' : 'Hubungkan chat';
      unpairBtn.hidden = !c.chatId;
      testBtn.disabled = recapBtn.disabled = !c.chatId;
      if (c.chatId && !prevChat) toast('Chat Telegram terhubung.', 'ok');
      prevChat = c.chatId;

      const pr = B.pairing();
      pairBox.hidden = !pr;
      if (pr) {
        const mins = Math.max(1, Math.round((pr.until - Date.now()) / 60000));
        pairBox.replaceChildren(
          h('p', { style: 'margin:0 0 8px' }, 'Buka Telegram dan tekan Start pada bot ini. Kode berlaku ± ' + mins + ' menit.'),
          h('div', { class: 'row' },
            pr.link ? h('a', { class: 'btn btn-sm btn-primary', href: pr.link, target: '_blank', rel: 'noopener' }, 'Buka bot di Telegram') : null,
            h('span', { class: 'field-hint' }, 'atau kirim ke bot:'), h('code', { class: 'pw' }, '/start ' + pr.code)));
      }

      logBox.replaceChildren(...(B.log().length
        ? B.log().slice(0, 30).map((l) => h('div', { class: 'bot-log-item is-' + l.kind }, h('time', {}, new Date(l.t).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' })), h('span', {}, l.text)))
        : [h('p', { class: 'empty', style: 'padding:8px 0' }, 'Belum ada aktivitas.')]));
    }
    paint();
    if (ui.botUnsub) ui.botUnsub();
    ui.botUnsub = B.subscribe(() => {
      if (!root.contains(dot)) { if (ui.botUnsub) { ui.botUnsub(); ui.botUnsub = null; } return; }
      paint();
    });

    const evCheck = (key, label, hint) => h('label', { class: 'check bot-opt' },
      h('input', { type: 'checkbox', checked: c0.ev[key], onchange: (e) => attempt(async () => { B.save({ ev: { [key]: e.target.checked } }); }) }),
      h('span', {}, label, hint ? h('small', { class: 'field-hint' }, hint) : null));

    const stockMin = h('input', { type: 'number', min: 0, max: 500, step: 1, value: c0.stockMin, style: 'width:90px', 'aria-label': 'Batas stok menipis',
      onchange: (e) => attempt(async () => {
        const n = Math.trunc(Number(e.target.value));
        if (!(n >= 0 && n <= 500)) { e.target.value = B.load().stockMin; throw new Error('Batas stok 0–500.'); }
        B.save({ stockMin: n });
      }) });
    const hour = h('select', { 'aria-label': 'Jam rekap harian', style: 'width:auto',
      onchange: (e) => attempt(async () => { B.save({ recapHour: Number(e.target.value), lastRecap: '' }); }) },
      Array.from({ length: 24 }, (_, i) => h('option', { value: i, selected: i === Number(c0.recapHour) }, String(i).padStart(2, '0') + '.00')));
    const awake = h('input', { type: 'checkbox', checked: c0.keepAwake, onchange: (e) => attempt(async () => { B.save({ keepAwake: e.target.checked }); }) });

    const cmds = [['/menu', 'Menu tombol'], ['/rekap', 'Rekap hari ini + total'], ['/storan', 'Ringkasan storan + tombol per status'], ['/ditinjau', 'Gmail Ditinjau (terima / tolak)'],
      ['/menunggu', 'Menunggu cek owner'], ['/captcha', 'Butuh captcha'], ['/jadwal', 'Jadwal auto ACC'], ['/terima_semua', 'Terima semua Gmail Ditinjau'],
      ['/penarikan', 'Penarikan menunggu: terima atau tolak'], ['/terima_penarikan', 'Terima semua penarikan'], ['/saldo', 'Menu saldo'],
      ['/tambah_saldo', 'Tambah saldo penyetor'], ['/kurangi_saldo', 'Kurangi saldo penyetor'], ['/cari nama', 'Cari penyetor (blokir, saldo, pesan)'],
      ['/penyetor', 'Ringkasan penyetor'], ['/stok', 'Stok Gmail'], ['/pesan', 'Kirim pesan popup'], ['/pengaturan', 'Harga, batas ambil, metode tarik, buka/tutup storan'],
      ['/status', 'Status sistem'], ['/batal', 'Batalkan input yang sedang ditunggu']];

    return h('div', { class: 'layout-2' },
      h('div', {},
        h('section', { class: 'panel' },
          h('div', { class: 'bot-head' }, dot, h('div', {}, stText, stDetail)),
          h('div', { class: 'notice warn' }, 'Bot ini berjalan di browser tanpa VPS, jadi hanya hidup selama halaman owner terbuka dan login (tab boleh di latar belakang). Kejadian saat halaman tertutup tidak dikirim ulang. Token tersimpan hanya di browser ini; jangan dipakai di perangkat umum.'),
          field('Token bot', token, 'Buat bot lewat @BotFather di Telegram, lalu tempel token-nya. Tidak dikirim ke Firestore.'),
          h('div', { class: 'row', style: 'margin:-4px 0 14px' }, saveBtn),
          h('label', { class: 'check', style: 'margin-bottom:14px' }, enable, 'Aktifkan bot di browser ini'),
          chatLine, pairBox,
          h('div', { class: 'row', style: 'margin-top:10px' }, pairBtn, unpairBtn, testBtn, recapBtn),
          h('div', { class: 'row row-end', style: 'margin-top:18px' }, forgetBtn)),
        h('section', { class: 'panel' },
          h('h2', {}, 'Aktivitas bot'),
          logBox)),
      h('div', {},
        h('section', { class: 'panel' },
          h('h2', {}, 'Notifikasi'),
          h('p', { class: 'lead' }, 'Dikirim ke chat yang terhubung saat ada kejadian baru.'),
          h('div', { class: 'bot-opts' },
            evCheck('sub', 'Storan baru', 'Digabung per penyetor, lengkap dengan hasil auto cek: Ditinjau, Captcha, Menunggu.'),
            evCheck('wd', 'Permintaan penarikan baru'),
            evCheck('user', 'Penyetor baru mendaftar'),
            h('div', { class: 'bot-opt-row' }, evCheck('stock', 'Stok Gmail menipis'), h('span', { class: 'field-hint' }, 'batas'), stockMin),
            h('div', { class: 'bot-opt-row' }, evCheck('recap', 'Rekap harian'), h('span', { class: 'field-hint' }, 'pukul'), hour),
            h('label', { class: 'check bot-opt' }, awake, h('span', {}, 'Jaga layar tetap menyala', h('small', { class: 'field-hint' }, 'Berguna di HP supaya browser tidak tidur. Hanya saat halaman terlihat.'))))),
        h('section', { class: 'panel' },
          h('h2', {}, 'Menu bot'),
          h('p', { class: 'lead' }, 'Ketik perintah atau tekan tombol di chat Telegram.'),
          h('ul', { class: 'bot-cmds' }, cmds.map(([c, t]) => h('li', {}, h('code', {}, c), ' ', t))))));
  }


  /** Panel Pengaturan: pilih data asli / data fake untuk angka ringkasan (untuk konten), dan isi angka fake sendiri. */
  function fakePanel() {
    const inputs = {};
    const mk = (key, label, kind) => {
      const input = kind === 'money'
        ? moneyInput({ 'aria-label': label, style: 'width:100%' }, fake.v[key])
        : h('input', { type: 'number', min: 0, max: 999999999, step: 1, value: fake.v[key], 'aria-label': label, inputMode: 'numeric' });
      inputs[key] = { input, kind };
      return field(label, input);
    };
    const readAll = () => {
      for (const [key, { input, kind }] of Object.entries(inputs)) {
        const n = Math.trunc(Number(kind === 'money' ? moneyValue(input) : input.value));
        if (!(n >= 0)) throw new Error('Semua angka fake harus 0 atau lebih.');
        fake.v[key] = n;
      }
    };
    const setMode = (on) => { fake.on = on; saveFake(); toast(on ? 'Data fake aktif. Angka ringkasan memakai data fake.' : 'Kembali ke data asli.', 'ok'); render(); };
    const radio = (on, label) => h('label', {}, h('input', { type: 'radio', name: 'fakeMode', checked: fake.on === on, onchange: () => setMode(on) }), h('span', {}, label));
    return h('section', { class: 'panel' },
      h('h2', {}, 'Data tampilan'),
      h('p', { class: 'lead' }, 'Pilih angka ringkasan yang tampil di panel owner. Data fake hanya mengubah tampilan angka di perangkat ini (cocok untuk konten); data asli, daftar penyetor, saldo, dan penyetor tidak berubah.'),
      h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Mode data', style: 'margin-bottom:14px' }, radio(false, 'Data asli'), radio(true, 'Data fake')),
      FAKE_FIELDS.map(([title, fields]) => h('div', {},
        h('h3', { style: 'font-size:15px;margin:14px 0 8px' }, title),
        h('div', { class: 'fake-grid' }, fields.map(([key, label, kind]) => mk(key, label, kind))))),
      h('div', { class: 'row row-end', style: 'margin-top:14px' },
        h('button', { class: 'btn', type: 'button', onclick: () => { fake.v = { ...FAKE_DEFAULT }; saveFake(); toast('Angka fake dikembalikan ke bawaan.', 'ok'); render(); } }, 'Reset ke bawaan'),
        h('button', { class: 'btn btn-primary', type: 'button', onclick: () => attempt(async () => { readAll(); saveFake(); toast('Data fake disimpan.', 'ok'); render(); }) }, 'Simpan data fake')));
  }

  function tabPengaturan(d) {
    const s = d.settings;
    const open = h('input', { type: 'checkbox', checked: s.open });
    const pw = h('input', { type: 'text', value: s.requiredPassword, maxLength: 64, autocomplete: 'off', placeholder: 'Password untuk Gmail yang disetor' });

    const mm = h('input', { type: 'text', value: s.maintenanceMsg || '', maxLength: 200, placeholder: 'Pesan untuk penyetor saat maintenance' });
    const hold = h('input', { type: 'number', min: 1, max: 500, step: 1, value: s.maxHold });
    const refOn = h('input', { type: 'checkbox', checked: s.refEnabled !== false });
    const refInvite = moneyInput({ 'aria-label': 'Bonus per teman daftar' }, s.refInvite);
    const refGmail = moneyInput({ 'aria-label': 'Bonus per Gmail teman diterima' }, s.refGmail);
    const methodInputs = Object.entries(S.METHODS).map(([key, label]) => {
      const m = s.methods[key];
      const num = (v, aria) => moneyInput({ 'aria-label': label + ' ' + aria, style: 'min-width:96px' }, v);
      const row = { enabled: h('input', { type: 'checkbox', checked: m.enabled, 'aria-label': 'Aktifkan ' + label }), min: num(m.min, 'minimum'), max: num(m.max, 'maksimum'), fee: num(m.fee, 'biaya') };
      return { key, label, row };
    });

    const save = () => attempt(async () => {
      const methods = {};
      for (const { key, row } of methodInputs) methods[key] = { enabled: row.enabled.checked, min: moneyValue(row.min), max: moneyValue(row.max), fee: moneyValue(row.fee) };
      await S.updateSettings({ open: open.checked, requiredPassword: pw.value, maintenanceMsg: mm.value, maxHold: hold.value, refEnabled: refOn.checked, refInvite: moneyValue(refInvite), refGmail: moneyValue(refGmail), methods });
      toast('Pengaturan disimpan.', 'ok');
      render();
    });

    return h('div', { class: 'layout-2' },
      h('section', { class: 'panel' },
        h('h2', {}, 'Storan & penarikan'),
        h('p', { class: 'lead' }, 'Berlaku untuk semua penyetor.'),
        h('label', { class: 'check', style: 'margin-bottom:14px' }, open, 'Storan dibuka'),
        field('Password wajib Gmail', pw, 'Ditampilkan di halaman penyetor.'),
        field('Pesan maintenance', mm, 'Tampil di layar penyetor saat mode maintenance aktif (saklar ada di bagian atas).'),
        field('Batas Gmail belum disetor per penyetor', hold, 'Penyetor harus menyetor dulu sebelum bisa minta lagi.'),
        h('h3', { style: 'font-size:15px;margin:18px 0 8px' }, 'Undang teman'),
        h('label', { class: 'check', style: 'margin-bottom:10px' }, refOn, 'Program undang teman aktif'),
        field('Bonus per teman yang daftar (Rp)', refInvite, 'Dibayar sekali per teman, setelah teman mengisi nomor WhatsApp (nomor beda dari pengundang).'),
        field('Bonus per Gmail teman diterima (Rp)', refGmail, 'Dibayar ke pengundang setiap Gmail teman berstatus Diterima, sekali per Gmail.'),
        h('h3', { style: 'font-size:15px;margin:18px 0 8px' }, 'Metode penarikan'),
        h('div', { class: 'table-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, h('th', {}, 'Aktif'), h('th', {}, 'Metode'), h('th', {}, 'Min'), h('th', {}, 'Maks'), h('th', {}, 'Biaya'))),
          h('tbody', {}, methodInputs.map(({ key, label, row }) => h('tr', {}, h('td', {}, row.enabled), h('td', {}, ewallet(key, label)), h('td', {}, row.min), h('td', {}, row.max), h('td', {}, row.fee)))))),
        h('div', { class: 'row row-end', style: 'margin-top:14px' }, h('button', { class: 'btn btn-primary', type: 'button', onclick: save }, 'Simpan pengaturan'))),
      h('div', {},
        fakePanel(),
        h('section', { class: 'panel' },
          h('h2', {}, 'Cadangan data'),
          h('p', { class: 'lead' }, 'Data tersimpan di Cloud Firestore. Ekspor salinan JSON sewaktu-waktu untuk arsip.'),
          h('div', { class: 'row' },
            h('button', { class: 'btn', type: 'button', onclick: () => download('onex-backup-' + new Date().toISOString().slice(0, 10) + '.json', S.exportData(), 'application/json') }, 'Ekspor JSON'))),
        h('section', { class: 'panel' },
          h('h2', {}, 'Akun owner'),
          h('p', { class: 'lead' }, 'Hanya akun Google ini yang bisa membuka halaman owner.'),
          h('code', { class: 'pw' }, S.OWNER_EMAIL))));
  }

  /* ---------- publikasi leaderboard untuk penyetor (top 25 minggu ini & minggu lalu) ---------- */
  function boardPayload(d) {
    const mk = (off) => {
      const { st, en } = weekBounds(off), last = new Date(en);
      last.setDate(last.getDate() - 1);
      return { start: keyOf(st), end: keyOf(last), rows: boardRows(d, off).slice(0, 25).map((r) => ({ id: r.u.id, name: String(r.u.name || 'Penyetor').slice(0, 30), stor: r.stor, acc: r.acc, ph: /^data:image\/jpeg;base64,/.test(r.u.thumb || '') ? r.u.thumb : '' })) };
    };
    return { weeks: { cur: mk(0), prev: mk(-1) } };
  }
  let lastBoard = '';
  async function sweepBoard() {
    try {
      if (!S.isLoaded('users') || !S.isLoaded('subs')) return;
      const payload = boardPayload(S.load());
      const j = JSON.stringify(payload);
      if (j === lastBoard) return;
      await S.publishBoard(payload);
      lastBoard = j;
    } catch (e) { /* coba lagi di putaran berikutnya */ }
  }

  /* ---------- auto ACC Ditinjau (24-30 jam) ---------- */
  let autoAccTimer = null;
  async function sweepAutoAcc() {
    try {
      const n = await S.autoAcceptDue();
      if (n) { toast(n + ' Gmail Ditinjau otomatis diterima (lewat ' + S.AUTO_ACC_MIN_H + '-' + S.AUTO_ACC_MAX_H + ' jam).', 'ok'); try { ONEX.bot.notify('auto ACC', '<b>Auto ACC</b>\n+ ' + n + ' Gmail Ditinjau otomatis diterima (lewat ' + S.AUTO_ACC_MIN_H + '-' + S.AUTO_ACC_MAX_H + ' jam).'); } catch (e) { /* abaikan */ } render(); }
    } catch (e) { /* coba lagi di putaran berikutnya */ }
  }
  // bonus undang teman: teman baru yang sudah mengisi WhatsApp -> saldo pengundang bertambah
  async function sweepInvites() {
    try { const n = await S.payInviteBonuses(); if (n) { toast(n + ' bonus undang teman dibayarkan.', 'ok'); render(); } } catch (e) { /* coba lagi nanti */ }
  }
  // auto cek Gmail yang dibagikan: bila sudah dibuat penyetor tapi belum disetor, dikunci dari penghapusan
  async function sweepCreated() {
    try { const n = await S.checkAssigned(); if (n) { toast(n + ' Gmail yang dibagikan sudah dibuat penyetor (dikunci, belum bisa dihapus).', 'ok'); render(); } } catch (e) { /* coba lagi nanti */ }
  }
  // batas 1 jam setelah generate: belum dibuat -> kembali ke stok; yang sudah dibuat (live) tidak pernah dikembalikan
  async function sweepExpired() {
    try {
      const r = await S.expireAssigned();
      if (r.released) { toast(r.released + ' Gmail lewat 1 jam belum dibuat, dikembalikan ke stok.', 'ok'); render(); }
    } catch (e) { /* coba lagi nanti */ }
  }
  /* Backend otomatis (Cloud Function onexAuto) menjalankan semua penyapu di atas di server. Selama detaknya
     segar, penyapu browser ini dimatikan supaya tidak berjalan ganda; bila server mati, browser mengambil alih. */
  const srv = { active: false, at: 0, last: {}, errors: {}, checked: false };
  const srvChip = () => {
    const bad = Object.keys(srv.errors || {}).length;
    const cls = !srv.checked ? 'is-wait' : srv.active ? (bad ? 'is-warn' : 'is-on') : 'is-off';
    const txt = !srv.checked ? 'Memeriksa server otomatis…' : srv.active
      ? 'Server otomatis aktif' + (bad ? ' (ada galat)' : '')
      : 'Server otomatis belum aktif · berjalan di browser ini saja';
    const tip = srv.active
      ? 'Detak terakhir ' + new Date(srv.at).toLocaleTimeString('id-ID') + '. Auto cek, kembali ke stok, auto ACC, dan peringkat berjalan di server walau halaman ditutup.' + (bad ? ' Galat: ' + Object.entries(srv.errors).map(([k, v]) => k + ': ' + v).join('; ') : '')
      : 'Deploy folder backend/ (lihat README) agar semua proses otomatis tetap jalan saat halaman ini ditutup.';
    return h('div', { class: 'srv-chip ' + cls, title: tip }, h('span', { class: 'srv-dot' }), txt);
  };
  let edge = { active: false };
  async function refreshServer() {
    const was = srv.active;
    edge = await S.edgeStatus();
    Object.assign(srv, await S.serverStatus(), { checked: true });
    if (was !== srv.active) render();
  }
  async function tickAuto() {
    await refreshServer();
    if (srv.active) return;
    // auto ACC + bonus undangan dikerjakan Cloudflare (functions/api/tick.js) selama aktif
    if (!edge.active) { sweepAutoAcc(); setTimeout(sweepInvites, 1500); }
    setTimeout(sweepCreated, 4000); setTimeout(sweepBoard, 2000); setTimeout(sweepExpired, 6000);
  }
  function startAutoAcc() { stopAutoAcc(); setTimeout(tickAuto, 4000); autoAccTimer = setInterval(tickAuto, 60000); }
  function stopAutoAcc() { if (autoAccTimer) { clearInterval(autoAccTimer); autoAccTimer = null; } srv.checked = false; srv.active = false; }

  /* ---------- mulai ---------- */
  render();
  S.onAuth(async (fbUser) => {
    ui.booting = false;
    if (!fbUser) { ONEX.bot.stop(); stopAutoAcc(); S.stopListening(); render(); return; }
    if (!S.isOwnerUser(fbUser)) {
      ONEX.bot.stop();
      stopAutoAcc();
      ui.denied = fbUser.email || 'Akun ini';
      await S.signOut();
      render();
      return;
    }
    ui.denied = '';
    try {
      await S.ensureSettings();
      S.listenOwner(scheduleRender, (e) => toast(e.message, 'bad'));
      if (ONEX.bot.load().enabled) { try { ONEX.bot.start(); } catch (e) { toast(e.message, 'bad'); } }
      startAutoAcc();
      const released = await S.releaseOldRejected();
      if (released) toast(released + ' Gmail dari setoran yang ditolak dikembalikan ke stok.', 'ok');
    } catch (e) {
      toast(e.message, 'bad');
    }
    render();
  });
})();
