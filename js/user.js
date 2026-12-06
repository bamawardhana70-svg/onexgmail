(function () {
  'use strict';
  const { h, rupiah, moneyInput, moneyValue, setMoney, fmtDate, badge, toast, copy, modal, field, tabs, empty, attempt, googleButton, ewallet } = ONEX.ui;
  const S = ONEX.store;
  const root = document.getElementById('app');
  const PAGE = 20;

  /* Satu halaman: semua menu client hidup di index.html, berpindah lewat hash (#setor, #tarik, ...). */
  const TABS = ['home', 'setor', 'checker', 'peringkat', 'tarik', 'riwayat', 'saldo', 'undang', 'profil'];
  const tabFromHash = () => { const t = (location.hash || '').replace('#', ''); return t === 'gmail' ? 'setor' : TABS.includes(t) ? t : 'home'; };
  const store = (k, v) => { try { if (v === undefined) return sessionStorage.getItem(k) || ''; sessionStorage.setItem(k, v); } catch (e) { /* abaikan */ } return ''; };
  const ui = {
    tab: tabFromHash(), filter: 'all', q: '', limit: PAGE, menu: false, booting: true, busy: false, dirty: false,
    wdMethod: '', wdAmount: '',
    chk: { draft: '', res: null, f: 'all', busy: false, at: 0 },
    lbWeek: 'cur',
    get draft() { return store('onex.draft'); },
    set draft(v) { store('onex.draft', v || ''); }
  };
  const flash = (msg, kind) => toast(msg, kind);

  function render() {
    ui.dirty = false;
    if (!S.configured) return root.replaceChildren(setupNotice());
    if (ui.booting) return root.replaceChildren(h('p', { class: 'empty' }, 'Memuat…'));
    const authUser = S.authUser();
    if (!authUser) return root.replaceChildren(auth());
    const user = S.currentUser();
    const cfg = S.load().settings;
    if (user && user.banned) return root.replaceChildren(blocked('ban', user.bannedReason ? 'Alasan: ' + user.bannedReason : 'Akunmu diblokir oleh owner. Hubungi owner bila ini keliru.'));
    if (user && cfg.maintenance) return root.replaceChildren(blocked('wrench', cfg.maintenanceMsg || 'Sistem sedang dalam perbaikan. Silakan kembali lagi nanti.'));
    root.replaceChildren(user ? dashboard(user) : h('p', { class: 'empty' }, 'Menyiapkan akun…'));
    if (user && !user.wa) return showWaGate(user); // nomor WhatsApp wajib: popup tidak bisa dilewati
    if (user) showMessages(user);
  }

  /* ---------- nomor WhatsApp wajib (popup tidak bisa ditutup sampai diisi) ---------- */
  /** 628123456789 -> +62 812-3456-789 (hanya tampilan). */
  const fmtWa = (wa) => { const n = String(wa || ''); return n.length > 5 ? '+' + n.slice(0, 2) + ' ' + n.slice(2, 5) + '-' + n.slice(5, 9) + (n.length > 9 ? '-' + n.slice(9) : '') : '+' + n; };

  function waForm(user, onDone, forced) {
    const input = h('input', { type: 'tel', inputMode: 'tel', autocomplete: 'tel', name: 'wa', required: true, maxLength: 20, placeholder: '081234567890', value: user.wa ? '0' + String(user.wa).slice(2) : '' });
    const sure = h('input', { type: 'checkbox', name: 'sure' });
    const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Simpan nomor');
    const quit = forced ? h('button', { class: 'btn', type: 'button', onclick: () => attempt(leave) }, 'Keluar') : null;
    let busy = false;
    const setBusy = (on) => {
      busy = on;
      input.disabled = sure.disabled = submit.disabled = on;
      if (quit) quit.disabled = on;
      submit.textContent = on ? 'Menyimpan…' : 'Simpan nomor';
    };
    return h('form', { class: 'wa-form', onsubmit: async (e) => {
      e.preventDefault();
      if (busy) return;
      if (!sure.checked) { toast('Centang dulu bahwa nomor ini aktif dan terhubung WhatsApp.', 'bad'); return; }
      setBusy(true);
      const saved = await attempt(async () => { await S.saveWhatsapp(user.id, input.value); return true; });
      if (!saved) { setBusy(false); input.focus(); return; }
      toast('Nomor WhatsApp disimpan.', 'ok');
      onDone();
    } },
      h('p', { class: 'lead' }, forced ? 'Untuk melanjutkan, masukkan nomor WhatsApp aktifmu. Dipakai owner untuk menghubungimu bila ada keperluan setoran atau penarikan.' : 'Ubah nomor WhatsApp aktifmu.'),
      field('Nomor WhatsApp aktif', h('span', { class: 'input-ico' }, ONEX.ui.whatsapp(22), input), 'Nomor Indonesia, contoh 081234567890 atau +6281234567890.'),
      h('label', { class: 'check-row' }, sure, h('span', {}, 'Saya memastikan nomor ini aktif dan terhubung ke WhatsApp.')),
      h('div', { class: 'row row-end' }, quit, submit));
  }

  function showWaGate(user) {
    if (document.getElementById('wa-gate')) return;
    const dialog = h('dialog', { class: 'modal', id: 'wa-gate' });
    const done = () => { dialog.remove(); render(); };
    dialog.addEventListener('cancel', (e) => e.preventDefault()); // Esc tidak menutup
    dialog.addEventListener('close', () => { if (document.body.contains(dialog)) dialog.showModal(); });
    dialog.append(
      h('header', { class: 'modal-head' }, h('h2', { class: 'wa-title' }, ONEX.ui.whatsapp(32, true), 'Nomor WhatsApp wajib')),
      h('div', { class: 'modal-body' }, waForm(user, done, true)));
    document.body.append(dialog);
    dialog.showModal();
  }

  /* ---------- pesan popup dari owner: tampil sekali per pesan, satu per satu ---------- */
  const seenKey = (uid) => 'onex.seen.' + uid;
  const readSeen = (uid) => {
    try { const v = JSON.parse(localStorage.getItem(seenKey(uid)) || '[]'); return new Set(Array.isArray(v) ? v : []); } catch (e) { return new Set(); }
  };
  const writeSeen = (uid, ids) => { try { localStorage.setItem(seenKey(uid), JSON.stringify([...ids])); } catch (e) { /* abaikan */ } };
  let messageOpen = false;

  function showMessages(user) {
    if (messageOpen) return;
    const data = S.load();
    if (!data.readsReady) return; // tunggu daftar "sudah dibaca" dari server, supaya tidak muncul dobel
    const all = data.messages;
    const seen = readSeen(user.id);
    data.reads.forEach((r) => seen.add(r.messageId));
    // Pesan yang sudah dihapus owner dibuang dari daftar "sudah dibaca" supaya tidak menumpuk.
    const alive = new Set(all.map((m) => m.id));
    const kept = new Set([...seen].filter((id) => alive.has(id)));
    if (kept.size !== seen.size) writeSeen(user.id, kept);
    // Akun baru tidak dibanjiri pesan lama yang dikirim sebelum ia bergabung.
    const next = all
      .filter((m) => !kept.has(m.id) && (!user.joinedAt || m.createdAt >= user.joinedAt))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    if (!next) return;
    messageOpen = true;
    modal(next.title, (close) => h('div', {},
      h('div', { class: 'msg-icon', 'aria-hidden': 'true' }, ONEX.ui.icon('alert', 30)),
      h('p', { class: 'msg-body' }, next.body),
      h('p', { class: 'field-hint', style: 'margin-top:10px' }, fmtDate(next.createdAt)),
      h('div', { class: 'row row-end', style: 'margin-top:16px' },
        h('button', { class: 'btn btn-primary', type: 'button', onclick: close }, 'Mengerti'))), {
      onClose: () => {
        kept.add(next.id);
        writeSeen(user.id, kept);
        S.markMessageRead(next.id, user.id).catch(() => { /* cadangan lokal sudah tersimpan */ });
        messageOpen = false;
        setTimeout(() => showMessages(user)); // pesan berikutnya, kalau ada
      }
    });
  }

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
        h('p', { class: 'lead', style: 'margin-top:8px' }, 'Buka js/firebase-config.js lalu isi firebaseConfig dari Firebase Console (Project settings → Your apps → Web app). Langkah lengkap ada di README.md.')));
  }

  /* ---------- masuk & daftar: username + password, atau Google ---------- */
  /* Form disimpan sekali (authEl) supaya isian tidak hilang saat halaman digambar ulang (mis. kembali dari aplikasi lain). */
  let authEl = null;
  function auth() { return authEl || (authEl = buildAuth()); }

  const LOCK_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
  const EYE_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="eye-on" d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle class="eye-on" cx="12" cy="12" r="3"/><path class="eye-off" d="M9.9 4.24A9.1 9.1 0 0 1 12 4c6.4 0 10 8 10 8a13.2 13.2 0 0 1-1.67 2.68"/><path class="eye-off" d="M6.61 6.61A13.5 13.5 0 0 0 2 12s3.6 8 10 8a9.7 9.7 0 0 0 5.39-1.61"/><path class="eye-off" d="m2 2 20 20"/></svg>';

  function passwordInput(attrs) {
    const input = h('input', { type: 'password', maxLength: 128, required: true, autocapitalize: 'none', spellcheck: false, ...attrs });
    const btn = h('button', { type: 'button', class: 'pw-toggle', 'aria-label': 'Tampilkan password', tabIndex: -1 });
    btn.innerHTML = EYE_SVG;
    btn.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.classList.toggle('on', show);
      btn.setAttribute('aria-label', show ? 'Sembunyikan password' : 'Tampilkan password');
    });
    return { input, wrap: h('span', { class: 'pw-wrap' }, input, btn) };
  }

  /** 0–4: panjang, huruf besar+kecil, angka, simbol/panjang. Hanya petunjuk visual; aturan wajib ada di store. */
  function pwScore(p) {
    if (!p) return 0;
    let n = 0;
    if (p.length >= S.PASSWORD_MIN) n++;
    if (/[a-z]/.test(p) && /[A-Z]/.test(p)) n++;
    if (/[0-9]/.test(p) && /[A-Za-z]/.test(p)) n++;
    if (/[^A-Za-z0-9]/.test(p) || p.length >= 12) n++;
    return p.length < S.PASSWORD_MIN ? Math.min(n, 1) : n;
  }
  const PW_LABEL = ['', 'Lemah', 'Cukup', 'Bagus', 'Kuat'];

  /** Isi Syarat & Ketentuan untuk halaman masuk (statis; versi lengkap dengan angka terkini ada di Profil). */
  const TOS_SECTIONS = [
    ['Penggunaan layanan', [
      'Dengan masuk dan memakai ONEX, kamu menyetujui syarat dan ketentuan ini.',
      'Kamu menyatakan berhak atas akun Gmail yang disetor dan tidak melanggar hukum atau ketentuan layanan Google.',
      'Satu orang satu akun. Akun ganda atau data palsu boleh ditutup tanpa pemberitahuan.']],
    ['Setoran & saldo', [
      'Gmail yang disetor harus berasal dari stok yang dibagikan untuk akunmu; selain itu otomatis ditolak.',
      'Saldo bertambah saat owner menerima setoran (atau otomatis setelah masa tinjau), sebesar harga per Gmail yang berlaku.',
      'Setoran yang ditolak tidak menambah saldo. Saldo hasil kecurangan dapat dibatalkan.']],
    ['Penarikan', [
      'Metode: DANA, GoPay, ShopeePay, dan LinkAja. Pastikan nomor tujuan benar; kesalahan nomor menjadi tanggung jawabmu.',
      'Saldo dipotong saat owner menyetujui penarikan. Penarikan yang ditolak tidak memotong saldo.',
      'Owner dapat menunda penarikan untuk pemeriksaan.']],
    ['Data & privasi', [
      'ONEX menyimpan nama, email, foto profil, nomor WhatsApp, setoran, dan riwayat transaksimu untuk menjalankan layanan.',
      'Datamu hanya bisa dibaca olehmu dan owner. Hanya nama dan jumlah setoran mingguanmu yang tampil di Peringkat Mingguan.']],
    ['Perubahan aturan', [
      'Aturan, harga, minimum tarik, dan metode penarikan dapat berubah sewaktu-waktu. Keputusan owner atas status setoran dan penarikan bersifat final.']]
  ];
  function openTerms() {
    ONEX.ui.modal('Syarat & Ketentuan ONEX', (close) => h('div', { class: 'tos-body' },
      TOS_SECTIONS.map(([t, items]) => h('section', {}, h('h3', {}, t), h('ul', {}, items.map((x) => h('li', {}, x))))),
      h('div', { class: 'row row-end' }, h('button', { class: 'btn btn-primary', type: 'button', onclick: close }, 'Mengerti'))), { wide: true });
  }
  const termsLink = (label) => h('button', { type: 'button', class: 'link-btn', onclick: openTerms }, label);

  function buildAuth() {
    const st = { mode: S.pendingRef() ? 'daftar' : 'masuk', busy: false, refInput: null, refLocked: false };
    const box = h('div', { class: 'auth-box' });
    /** Kode undangan yang diketik manual (hanya di tab Daftar dan bila tidak terkunci dari tautan). '' bila kosong. */
    const manualRef = () => {
      if (st.mode !== 'daftar' || st.refLocked || !st.refInput) return '';
      const c = st.refInput.value.trim().toUpperCase();
      if (c && !S.isRefCode(c)) throw new Error('Kode undangan harus 6 karakter huruf/angka (tanpa I, O, 0, 1).');
      return c;
    };
    const google = googleButton('Lanjutkan dengan Google', () => attempt(async () => {
      const manual = manualRef();
      google.disabled = true;
      try {
        if (manual) S.setPendingRef(manual);
        const res = await S.signInGoogle();
        if (manual && res === 'cancelled') S.clearPendingRef();
      } catch (e) { if (manual) S.clearPendingRef(); throw e; } finally { google.disabled = false; }
    }));

    function draw(focus) {
      const reg = st.mode === 'daftar';
      const uname = h('input', { type: 'text', name: 'username', autocomplete: 'username', autocapitalize: 'none', autocorrect: 'off', spellcheck: false, maxLength: 21, required: true, placeholder: 'contoh: budi_01' });
      const pw = passwordInput({ name: 'password', autocomplete: reg ? 'new-password' : 'current-password', placeholder: reg ? 'Minimal ' + S.PASSWORD_MIN + ' karakter, huruf + angka' : 'Password' });
      const pw2 = reg ? passwordInput({ name: 'password2', autocomplete: 'new-password', placeholder: 'Ketik ulang password' }) : null;

      /* Kode undangan: terisi otomatis + terkunci bila datang dari tautan undangan; bila tidak, boleh diisi manual (opsional). */
      const linkRef = reg ? S.pendingRef() : '';
      st.refLocked = !!linkRef;
      const refShown = linkRef.length === 6 ? linkRef : linkRef.slice(0, 4) + '••••';
      st.refInput = reg ? h('input', { type: 'text', name: 'ref', class: 'ref-input' + (linkRef ? ' is-locked' : ''), autocomplete: 'off', autocapitalize: 'characters', autocorrect: 'off', spellcheck: false, maxLength: 6, readOnly: !!linkRef, placeholder: 'Opsional, 6 karakter', inputMode: 'text', value: linkRef ? refShown : '', 'aria-readonly': linkRef ? 'true' : null }) : null;
      const refField = reg ? field('Kode undangan', linkRef
        ? h('span', { class: 'lock-wrap' }, st.refInput, h('span', { class: 'lock-ico', 'aria-hidden': 'true', innerHTML: LOCK_SVG }))
        : st.refInput,
        linkRef ? 'Terisi otomatis dari tautan undangan temanmu dan tidak bisa diubah.' : 'Punya kode dari teman? Isi di sini. Boleh dikosongkan.') : null;

      const meter = reg ? h('span', { class: 'pw-meter', dataset: { level: '0' } }, h('i'), h('i'), h('i'), h('i')) : null;
      const meterTxt = reg ? h('span', { class: 'pw-meter-txt' }, '') : null;
      const matchTxt = reg ? h('span', { class: 'field-hint pw-match' }, '') : null;
      const refresh = () => {
        if (!reg) return;
        const sc = pwScore(pw.input.value);
        meter.dataset.level = String(sc);
        meterTxt.textContent = pw.input.value ? 'Kekuatan: ' + (PW_LABEL[sc] || 'Lemah') : '';
        if (!pw2.input.value) { matchTxt.textContent = ''; matchTxt.className = 'field-hint pw-match'; return; }
        const same = pw2.input.value === pw.input.value;
        matchTxt.textContent = same ? 'Password cocok.' : 'Belum sama dengan password di atas.';
        matchTxt.className = 'field-hint pw-match ' + (same ? 'ok' : 'bad');
      };
      if (reg) { pw.input.addEventListener('input', refresh); pw2.input.addEventListener('input', refresh); }

      const idle = reg ? 'Buat akun' : 'Masuk';
      const submit = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, idle);
      const form = h('form', { class: 'auth-form', noValidate: true, autocomplete: 'on', onsubmit: async (e) => {
        e.preventDefault();
        if (st.busy) return;
        st.busy = true; submit.disabled = true; submit.textContent = reg ? 'Membuat akun…' : 'Memeriksa…';
        let manual = '';
        const ok = await attempt(async () => {
          if (reg) {
            manual = manualRef();
            if (manual) S.setPendingRef(manual);
            await S.signUpUsername(uname.value, pw.input.value, pw2.input.value);
          } else await S.signInUsername(uname.value, pw.input.value);
          return true;
        });
        if (!ok && manual) S.clearPendingRef();
        st.busy = false; submit.disabled = false; submit.textContent = idle;
        if (ok) { pw.input.value = ''; if (pw2) pw2.input.value = ''; return; }
        if (!reg) { pw.input.value = ''; pw.input.focus(); }
      } },
        field('Username', uname, reg ? 'Huruf kecil, angka, titik, atau garis bawah (3–20 karakter).' : null),
        field('Password', pw.wrap, null),
        reg ? h('div', { class: 'pw-meter-row' }, meter, meterTxt) : null,
        reg ? field('Ulangi password', pw2.wrap, null) : null,
        matchTxt,
        refField,
        submit);

      const switchTo = (mode) => { st.mode = mode; draw(true); };
      box.replaceChildren(
        h('h2', { style: 'margin-bottom:6px' }, reg ? 'Buat akun ONEX' : 'Masuk ke ONEX'),
        h('p', { class: 'lead' }, reg ? 'Daftar dengan username dan password, atau lanjutkan dengan Google.' : 'Masuk dengan username dan password, atau pakai akun Google.'),
        ONEX.ui.tabs([['masuk', 'Masuk'], ['daftar', 'Daftar']], st.mode, switchTo),
        form,
        h('div', { class: 'auth-or' }, h('span', {}, 'atau')),
        google,
        h('p', { class: 'auth-note' }, reg
          ? 'Simpan passwordmu baik-baik: akun username tidak bisa dipulihkan lewat email. Kode undangan yang tidak dikenal akan diabaikan.'
          : 'Belum punya akun? Pilih Daftar, atau langsung lanjutkan dengan Google. Akun Google baru dibuat otomatis.'),
        h('p', { class: 'auth-note auth-tos-note' }, 'Dengan melanjutkan, kamu menyetujui ', termsLink('Syarat & Ketentuan'), '.'));
      if (focus) uname.focus();
    }

    draw(false);
    return h('main', { class: 'auth' },
      h('div', { class: 'auth-copy' },
        h('div', { class: 'brand brand-wordmark' }, ONEX.ui.logo('logo-lg')),
        h('h1', {}, 'Setor Gmail, pantau hasilnya.'),
        h('p', { class: 'auth-intro' }, h('span', { class: 'intro-long' }, 'ONEX adalah platform setoran Gmail: kamu mengerjakan Gmail yang dibagikan, menyetornya, lalu saldo masuk setelah disetujui.'), h('span', { class: 'intro-short' }, 'ONEX adalah platform setoran Gmail. Kerjakan Gmail yang dibagikan, setor, lalu saldo masuk setelah disetujui dan bisa ditarik ke DANA, GoPay, ShopeePay, atau LinkAja.')),
        h('ul', { class: 'auth-points' },
          [['1', 'Setor', 'Tempel daftar Gmail, sistem langsung mengecek statusnya.', 'Tempel daftar Gmail'],
           ['2', 'Pantau', 'Lihat status tiap Gmail: Menunggu, Ditinjau, Diterima, atau Ditolak.', 'Lihat status tiap Gmail'],
           ['3', 'Tarik', 'Saldo yang disetujui bisa ditarik ke DANA, GoPay, ShopeePay, atau LinkAja.', 'Cairkan ke e\u2011wallet']]
            .map(([n, t, d, ds]) => h('li', {}, h('span', { class: 'auth-pt-n', 'aria-hidden': 'true' }, n), h('span', { class: 'auth-pt-t' }, h('strong', {}, t), h('span', { class: 'pt-long' }, ' ' + d), h('span', { class: 'pt-short' }, ds))))),
        h('p', { class: 'auth-tos' }, 'Dengan masuk, kamu menyetujui ', termsLink('Syarat & Ketentuan'), ' ONEX.')),
      box);
  }

  /* ---------- dashboard ---------- */
  const TITLES = { setor: 'Stor', checker: 'Checker Gmail', peringkat: 'Peringkat Mingguan', tarik: 'Tarik Saldo', riwayat: 'Riwayat', saldo: 'Saldo', undang: 'Undang Teman', profil: 'Profil' };
  /** Tiap menu punya halaman sendiri (dasboard.html, stor.html, ...). */
  const go = (tab) => {
    tab = TABS.includes(tab) ? tab : 'home';
    ui.menu = false;
    ui.limit = PAGE;
    if (location.hash !== '#' + tab) history.pushState(null, '', '#' + tab);
    ui.tab = tab;
    window.scrollTo(0, 0);
    render();
  };
  const leave = async () => {
    await S.signOut();
    authEl = null; // form masuk bersih setelah keluar
    history.replaceState(null, '', location.pathname);
    ui.tab = 'home'; ui.menu = false;
    render();
  };
  window.addEventListener('hashchange', () => { ui.tab = tabFromHash(); ui.menu = false; window.scrollTo(0, 0); render(); });

  function dashboard(user) {
    const data = S.load();
    const mine = data.subs.filter((s) => s.userId === user.id);
    const c = S.countsFor(mine);
    const fresh = { ...(data.users.find((u) => u.id === user.id) || user) };
    fresh.saldo = S.available(data, user.id);
    if (!TITLES[ui.tab] && ui.tab !== 'home') ui.tab = 'home';

    const bodies = {
      home: () => tabHome(user, fresh, c, data),
      setor: () => tabSetor(user, data),
      checker: () => tabChecker(),
      peringkat: () => tabPeringkat(user, data, mine),
      tarik: () => tabTarik(fresh, data),
      riwayat: () => tabRiwayat(mine, data),
      saldo: () => tabSaldo(fresh, data),
      undang: () => tabUndang(user, data),
      profil: () => tabProfil(user, data)
    };

    const { icon } = ONEX.ui;
    const shell = h('div', { class: 'app-shell' + (ui.menu ? ' menu-open' : '') });
    const setMenu = (open) => { ui.menu = open; shell.classList.toggle('menu-open', open); };
    const link = (id, ico, label) => h('button', { class: 'drawer-item', type: 'button', 'aria-current': ui.tab === id ? 'page' : null, onclick: () => go(id) },
      icon(ico, 22), h('span', {}, label));
    shell.append(
      h('header', { class: 'app-header' },
        h('a', { class: 'app-logo', href: '#home', 'aria-label': 'ONEX', onclick: (e) => { e.preventDefault(); go('home'); } }, ONEX.ui.logo()),
        h('button', { class: 'menu-btn', type: 'button', 'aria-label': 'Buka menu', onclick: () => setMenu(true) }, icon('menu', 24))),
      h('div', { class: 'drawer-scrim', onclick: () => setMenu(false) }),
      h('aside', { class: 'drawer', 'aria-label': 'Menu' },
        h('div', { class: 'drawer-head' },
          avatar(user, 'who-avatar'),
          h('div', { class: 'drawer-who' }, h('strong', {}, user.name), h('span', {}, S.idLabel(user))),
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Tutup menu', onclick: () => setMenu(false) }, icon('close', 22))),
        link('home', 'home', 'Beranda'), link('setor', 'send', 'Stor'), link('checker', 'search', 'Checker Gmail'), link('peringkat', 'trophy', 'Peringkat Mingguan'),
        link('tarik', 'download', 'Tarik Saldo'), link('riwayat', 'history', 'Riwayat'),
        link('saldo', 'wallet', 'Saldo'), link('undang', 'gift', 'Undang Teman'), link('profil', 'user', 'Profil'),
        h('button', { class: 'drawer-item drawer-out', type: 'button', onclick: () => attempt(leave) },
          icon('logout', 22), h('span', {}, 'Keluar'))),
      h('main', { class: 'page app-page' },
        bodies[ui.tab]()),
      bottomNav());
    return shell;
  }

  function minWithdraw(data) {
    const enabled = Object.values(data.settings.methods).filter((m) => m.enabled);
    return enabled.length ? Math.min(...enabled.map((m) => m.min)) : 0;
  }

  /* ---------- beranda ---------- */
  /* ---------- promosi di beranda: carousel, satu langkah perjalanan per slide ---------- */
  /* Perjalanan penyetor: Stor -> Auto cek -> Saldo masuk -> Waktu -> Peringkat -> Tarik.
     Satu slide tampil sekali; geser (swipe), ketuk panah/titik, atau biarkan jalan sendiri tiap 6 detik.
     Posisi slide disimpan di promoState supaya tidak melompat ke awal saat data realtime membuat ulang halaman. */
  const promoState = { i: 0, hold: 0, timer: null };
  const PROMO_EVERY = 6000;

  function promoSlides(data) {
    const st = data.settings;
    const open = st.open;
    const price = st.price ? rupiah(st.price) : null;
    const minimum = minWithdraw(data);
    const methods = Object.keys(st.methods || {}).filter((k) => st.methods[k].enabled).map((k) => S.methodName(k));
    return [
      { tone: 'blue', ico: 'rocket', tag: open ? 'Stor dibuka' : 'Stor ditutup', badge: price ? price + ' / Gmail' : '',
        title: open ? 'Mulai stor, saldo langsung bertambah' : 'Storan ditutup sementara',
        text: open ? 'Generate 5 Gmail, daftarkan dalam 1 jam, lalu stor. Saldo masuk otomatis begitu diterima.' : 'Kamu tetap bisa generate dan menyiapkan Gmail sampai owner membuka storan lagi.',
        cta: ['send', open ? 'Mulai Stor' : 'Buka Halaman Stor', 'setor'] },
      { tone: 'violet', ico: 'shield', tag: 'Auto cek', title: 'Status Gmail dicek otomatis',
        text: 'Begitu distor, sistem langsung memeriksa tiap Gmail. Yang belum terdaftar kembali ke stok, yang lolos masuk antrean tinjau.',
        cta: ['search', 'Coba Checker', 'checker'] },
      { tone: 'green', ico: 'wallet', tag: 'Saldo otomatis', title: 'Diterima, saldo masuk sendiri',
        text: 'Saldo bertambah saat Gmail diterima dan tercatat rapi di riwayat. Tanpa perlu minta ke owner.',
        cta: ['history', 'Lihat Riwayat', 'saldo'] },
      { tone: 'amber', ico: 'timer', tag: 'Waktu jelas', title: 'Hitung mundur 1 jam per generate',
        text: 'Tiap generate punya batas waktu yang terlihat. Gmail yang belum dibuat dikembalikan ke stok otomatis, tanpa denda.',
        cta: ['send', 'Generate Gmail', 'setor'] },
      { tone: 'rose', ico: 'trophy', tag: 'Peringkat', title: 'Naik peringkat mingguan',
        text: 'Pantau posisimu di antara penyetor teraktif. Peringkat diperbarui otomatis dan direset tiap Senin.',
        cta: ['trophy', 'Lihat Peringkat', 'peringkat'] },
      { tone: 'sky', ico: 'banknote', tag: 'Tarik saldo', title: 'Cairkan ke e-wallet',
        text: (minimum ? 'Mulai ' + rupiah(minimum) : 'Penarikan sedang ditutup') + (methods.length ? ' lewat ' + methods.join(', ') + '.' : '.'),
        cta: ['download', 'Tarik Saldo', 'tarik'] }
    ];
  }

  function promoCard(data) {
    const { icon } = ONEX.ui;
    const slides = promoSlides(data);
    const n = slides.length;
    promoState.i = Math.min(Math.max(promoState.i, 0), n - 1);
    const track = h('div', { class: 'promo-track', role: 'group', 'aria-roledescription': 'carousel', 'aria-label': 'Promosi ONEX', tabindex: '0' });
    const dots = h('div', { class: 'promo-dots', role: 'tablist' });
    const count = h('span', { class: 'promo-count' });

    slides.forEach((sl, k) => {
      track.append(h('article', { class: 'promo-slide pt-' + sl.tone, 'aria-roledescription': 'slide', 'aria-label': (k + 1) + ' dari ' + n },
        h('div', { class: 'ps-top' },
          h('span', { class: 'ps-step' }, 'Langkah ' + (k + 1)),
          sl.badge ? h('span', { class: 'ps-badge' }, sl.badge) : null),
        h('div', { class: 'ps-body' },
          h('span', { class: 'ps-ico' }, icon(sl.ico, 34)),
          h('div', { class: 'ps-copy' },
            h('span', { class: 'ps-tag' }, sl.tag),
            h('h2', { class: 'ps-title' }, sl.title),
            h('p', { class: 'ps-text' }, sl.text))),
        h('button', { class: 'ps-cta', type: 'button', onclick: () => go(sl.cta[2]) }, icon(sl.cta[0], 18), h('span', {}, sl.cta[1]), icon('chevron', 18))));
      dots.append(h('button', { class: 'promo-dot', type: 'button', role: 'tab', 'aria-label': 'Slide ' + (k + 1), onclick: () => show(k, true) }));
    });

    const current = () => Math.round(track.scrollLeft / Math.max(1, track.clientWidth));
    function mark(i) {
      [...dots.children].forEach((d, k) => { d.classList.toggle('is-on', k === i); d.setAttribute('aria-selected', k === i ? 'true' : 'false'); });
      count.textContent = (i + 1) + ' / ' + n;
    }
    function show(i, byUser, instant) {
      i = ((i % n) + n) % n;
      promoState.i = i;
      if (byUser) promoState.hold = Date.now() + 12000; // jeda auto-geser setelah disentuh
      track.scrollTo({ left: i * track.clientWidth, behavior: instant ? 'auto' : 'smooth' });
      mark(i);
    }
    let settle = 0;
    track.addEventListener('scroll', () => {
      clearTimeout(settle);
      settle = setTimeout(() => { const i = current(); if (i !== promoState.i) { promoState.i = i; mark(i); } }, 60);
    }, { passive: true });
    ['pointerdown', 'touchstart', 'wheel', 'focusin'].forEach((ev) => track.addEventListener(ev, () => { promoState.hold = Date.now() + 12000; }, { passive: true }));
    track.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') { e.preventDefault(); show(promoState.i + 1, true); }
      if (e.key === 'ArrowLeft') { e.preventDefault(); show(promoState.i - 1, true); }
    });

    const card = h('section', { class: 'promo-carousel' + (data.settings.open ? '' : ' is-closed'), 'aria-label': 'Promosi' },
      track,
      h('div', { class: 'promo-bar' },
        h('button', { class: 'promo-nav', type: 'button', 'aria-label': 'Sebelumnya', onclick: () => show(promoState.i - 1, true) }, icon('chevronLeft', 18)),
        dots, count,
        h('button', { class: 'promo-nav', type: 'button', 'aria-label': 'Berikutnya', onclick: () => show(promoState.i + 1, true) }, icon('chevron', 18))));
    mark(promoState.i);
    // Pulihkan posisi setelah elemen masuk ke halaman (tanpa animasi).
    requestAnimationFrame(() => requestAnimationFrame(() => { if (track.isConnected) track.scrollTo({ left: promoState.i * track.clientWidth, behavior: 'auto' }); }));
    return card;
  }
  /* Auto-geser: hanya bila carousel terlihat, tab terbuka, dan pengguna tidak sedang menyentuhnya. */
  if (!promoState.timer) {
    promoState.timer = setInterval(() => {
      const track = document.querySelector('.promo-track');
      if (!track || document.hidden || Date.now() < promoState.hold) return;
      if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const r = track.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight) return;
      const n = track.children.length;
      promoState.i = (promoState.i + 1) % n;
      track.scrollTo({ left: promoState.i * track.clientWidth, behavior: 'smooth' });
      const dots = track.parentElement.querySelectorAll('.promo-dot');
      dots.forEach((d, k) => { d.classList.toggle('is-on', k === promoState.i); d.setAttribute('aria-selected', k === promoState.i ? 'true' : 'false'); });
      const c = track.parentElement.querySelector('.promo-count');
      if (c) c.textContent = (promoState.i + 1) + ' / ' + n;
    }, PROMO_EVERY);
  }

  /* ---------- hitung mundur 1 jam per Gmail ---------- */
  const fmtLeft = (ms) => { const sec = Math.max(0, Math.ceil(ms / 1000)); return String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0'); };
  function tickCountdowns() {
    const now = Date.now();
    let over = false;
    document.querySelectorAll('[data-deadline]').forEach((el) => {
      const left = Number(el.dataset.deadline) - now;
      if (left <= 0) over = true;
      el.textContent = left > 0 ? fmtLeft(left) : 'Mengecek…';
      el.classList.toggle('is-low', left > 0 && left < 10 * 60 * 1000);
      el.classList.toggle('is-over', left <= 0);
    });
    if (over) sweepMine(); // waktu habis: cek lalu kembalikan ke stok bila belum dibuat
  }
  let sweepBusy = false;
  async function sweepMine() {
    if (sweepBusy || !S.authUser() || !S.currentUser()) return;
    sweepBusy = true;
    try {
      const r = await S.expireAssigned();
      if (r.released) { toast(r.released + ' Gmail lewat 1 jam belum dibuat, dikembalikan ke stok.', 'bad'); render(); }
    } catch (e) { /* coba lagi nanti */ } finally { sweepBusy = false; }
  }
  setInterval(() => { tickCountdowns(); }, 1000);
  setInterval(sweepMine, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { tickCountdowns(); sweepMine(); } });

  const WA_CHANNEL = 'https://whatsapp.com/channel/0029VbBor9sElagkpGSqdF2v';
  function tabHome(user, fresh, c, data) {
    const { icon } = ONEX.ui;
    const enabled = Object.entries(data.settings.methods).filter(([, m]) => m.enabled);
    const minimum = minWithdraw(data);
    const withdraw = () => go('tarik');
    const pw = data.settings.requiredPassword;

    const pill = (ico, label, onclick) => h('button', { class: 'hero-pill', type: 'button', onclick }, icon(ico, 20), label);
    const tile = (ico, label, tone, onclick, hot) => h('button', { class: 'tile' + (hot ? ' is-hot' : ''), type: 'button', onclick },
      h('span', { class: 'tile-ico tone-' + tone }, icon(ico, 28)), h('span', { class: 'tile-label' }, label));
    const metric = (ico, label, value, tone) => h('div', { class: 'metric' },
      h('span', { class: 'metric-ico m-' + tone }, icon(ico, 24)),
      h('div', {}, h('span', { class: 'metric-label' }, label), h('strong', {}, value)));

    return h('div', { class: 'home' },
      h('section', { class: 'hero' },
        h('p', { class: 'hero-label' }, icon('wallet', 20), 'SALDO ANDA'),
        h('strong', { class: 'hero-amount' }, rupiah(fresh.saldo)),
        h('p', { class: 'hero-sub' }, minimum ? ['Minimum tarik: ', h('b', {}, rupiah(minimum))] : 'Penarikan sedang ditutup'),
        h('div', { class: 'hero-actions' },
          pill('download', 'Tarik Saldo', withdraw),
          pill('history', 'Riwayat', () => go('saldo')))),

      promoCard(data),

      h('button', { class: 'wide-card', type: 'button', onclick: () => go('peringkat') },
        h('span', { class: 'wide-ico' }, icon('trophy', 28)),
        h('span', { class: 'wide-text' }, h('strong', {}, 'Peringkat Mingguan'), h('span', {}, 'Lihat siapa penyetor teraktif minggu ini')),
        h('span', { class: 'wide-go' }, icon('chevron', 22))),

      data.settings.refEnabled !== false ? h('button', { class: 'wide-card', type: 'button', onclick: () => go('undang') },
        h('span', { class: 'wide-ico' }, icon('gift', 28)),
        h('span', { class: 'wide-text' }, h('strong', {}, 'Undang Teman'),
          h('span', {}, 'Dapat ' + rupiah(data.settings.refInvite) + ' per teman + ' + rupiah(data.settings.refGmail) + ' per Gmail teman')),
        h('span', { class: 'wide-go' }, icon('chevron', 22))) : null,

      h('section', { class: 'tiles' },
        tile('send', 'Stor', 'blue', () => go('setor'), true),
        tile('history', 'Riwayat', 'green', () => go('riwayat')),
        tile('download', 'Tarik', 'sky', () => go('tarik')),
        tile('wallet', 'Saldo', 'lime', () => go('saldo')),
        tile('search', 'Checker', 'teal', () => go('checker'))),

      h('button', { class: 'wide-card', type: 'button', onclick: () => (pw ? copy(pw, 'Password tersalin.') : go('setor')) },
        h('span', { class: 'wide-ico' }, icon('key', 28)),
        h('span', { class: 'wide-text' },
          h('strong', {}, 'Password wajib'),
          h('span', {}, pw ? pw + ' · ketuk salin' : 'Owner belum mengatur password wajib')),
        h('span', { class: 'wide-go' }, icon('chevron', 22))),

      h('a', { class: 'wide-card channel-card', href: WA_CHANNEL, target: '_blank', rel: 'noopener noreferrer' },
        ONEX.ui.whatsapp(58, true),
        h('span', { class: 'wide-text' },
          h('span', {}, 'Saluran Informasi'),
          h('strong', {}, 'Ikuti saluran ONEX BAMZXDAA di WhatsApp')),
        h('span', { class: 'wide-go' }, icon('chevron', 22))),

      h('section', { class: 'metrics' },
        metric('check', 'DITERIMA', c.accepted, 'ok'),
        metric('clock', 'PENDING', c.pending, 'warn'),
        metric('search', 'DITINJAU', c.review, 'info'),
        metric('shield', 'CAPTCHA', c.captcha, 'cap'),
        metric('x', 'DITOLAK', c.rejected, 'bad'),
        metric('layers', 'TOTAL', c.total, 'info')));
  }

  /* ---------- undang teman ---------- */
  function tabUndang(user, data) {
    const { icon, whatsapp } = ONEX.ui;
    const st = data.settings;
    if (st.refEnabled === false) return h('section', { class: 'panel' }, h('h2', {}, 'Undang Teman'), empty('Program undang teman sedang ditutup.'));
    const base = location.origin + location.pathname.replace(/[^/]*$/, '');
    const me = data.users.find((x) => x.id === user.id) || user;
    /* Kode undangan 6 karakter (dibuat sekali). Bila gagal dibuat (mis. aturan baru belum dipublikasikan), pakai tautan lama berisi UID. */
    let code = me.refCode || '';
    let link = code ? base + '?ref=' + encodeURIComponent(code) : '';
    const mine = data.tx.filter((t) => t.userId === user.id && t.ref);
    const invites = mine.filter((t) => t.ref === 'invite');
    const gmails = mine.filter((t) => t.ref === 'gmail');
    const total = mine.reduce((n, t) => n + (t.amount || 0), 0);
    const shareText = () => 'Gabung ONX, setor Gmail dan dapat saldo! Daftar lewat tautanku: ' + link;
    const needLink = () => { if (!link) { toast('Kode undangan sedang disiapkan, coba lagi sebentar.'); return true; } return false; };
    const share = () => {
      if (needLink()) return;
      if (navigator.share) navigator.share({ title: 'ONX', text: shareText(), url: link }).catch(() => {});
      else copy(shareText(), 'Pesan undangan tersalin.');
    };
    const linkEl = h('code', { title: '' }, link || 'Menyiapkan kode…');
    const codeEl = h('span', { class: 'ref-code' }, code || '······');
    const waEl = h('a', { class: 'ref-wa', href: '#', target: '_blank', rel: 'noopener noreferrer', onclick: (e) => { if (needLink()) { e.preventDefault(); return; } waEl.href = 'https://wa.me/?text=' + encodeURIComponent(shareText()); } },
      h('span', { class: 'ref-wa-ico' }, whatsapp(20)),
      h('span', { class: 'ref-wa-text' }, 'Kirim lewat WhatsApp'),
      h('span', { class: 'ref-wa-go' }, icon('chevron', 20)));
    const apply = (c, legacy) => {
      code = legacy ? '' : c;
      link = base + '?ref=' + encodeURIComponent(c);
      linkEl.textContent = link; linkEl.title = link;
      codeEl.textContent = legacy ? 'LAMA' : c;
    };
    if (link) apply(code);
    else if (!tabUndang.pending) {
      tabUndang.pending = S.ensureRefCode(user.id).then((c) => { apply(c); }, () => { tabUndang.pending = null; apply(user.id, true); });
    } else tabUndang.pending.then((c) => { apply(c); }, () => { apply(user.id, true); });

    /* Catatan transaksi -> judul + keterangan ("Rina bergabung" / "Rina menyetor Gmail"). */
    const describe = (t) => {
      const note = String(t.note || '');
      if (t.ref === 'gmail') {
        const m = note.match(/^Bonus undangan:\s*Gmail\s+(.+?)\s+diterima$/i);
        return { title: (m ? m[1] : 'Temanmu') + ' menyetor Gmail', sub: 'Gmail diterima' };
      }
      const m = note.match(/^Bonus undangan:\s*(.+?)\s+bergabung$/i);
      return { title: (m ? m[1] : 'Temanmu') + ' bergabung', sub: 'Bonus teman baru' };
    };

    const stat = (kind, ico, label, value) => h('div', { class: 'ref-stat' },
      h('span', { class: 'ref-ico ref-ico-' + kind }, icon(ico, 22)),
      h('strong', {}, value),
      h('small', {}, label));
    const step = (title, text, chip) => h('li', { class: 'ref-step' },
      h('span', { class: 'ref-dot' }),
      h('div', {},
        h('strong', {}, title),
        h('p', {}, text),
        chip ? h('span', { class: 'ref-chip' }, chip) : null));
    const reward = (ico, value, label) => h('div', { class: 'ref-reward' }, h('span', { class: 'ref-reward-ico' }, icon(ico, 18)), h('strong', {}, value), h('span', {}, label));

    const hero = h('div', { class: 'ref-hero' },
      h('div', { class: 'ref-brand' },
        h('span', { class: 'ref-badge' }, h('img', { class: 'ref-logo', src: 'images/onex-wordmark.png', alt: 'ONX' })),
        h('span', { class: 'ref-tag' }, icon('gift', 16), 'Program Undangan')),
      h('h2', {}, 'Ajak teman, ', h('em', {}, 'saldomu ikut bertambah')),
      h('p', { class: 'ref-sub' }, 'Bagikan tautanmu, bonus masuk otomatis ke saldo.'),
      h('div', { class: 'ref-rewards' },
        reward('userPlus', rupiah(st.refInvite), 'tiap teman yang daftar'),
        reward('mail', rupiah(st.refGmail), 'tiap Gmail teman diterima')),
      h('div', { class: 'ref-tear', 'aria-hidden': 'true' }),
      h('div', { class: 'ref-label-row' },
        h('p', { class: 'ref-label' }, 'Tautan undanganmu'),
        h('button', { class: 'ref-codechip', type: 'button', title: 'Salin kode', onclick: () => { if (code) copy(code, 'Kode undangan tersalin.'); else needLink(); } }, 'Kode ', codeEl)),
      h('div', { class: 'ref-link' },
        linkEl,
        h('button', { class: 'ref-copy', type: 'button', onclick: () => { if (!needLink()) copy(link, 'Tautan undangan tersalin.'); } }, icon('copy', 18), 'Salin')),
      h('div', { class: 'ref-actions' },
        waEl,
        h('button', { class: 'ref-share', type: 'button', onclick: share }, icon('send', 18), 'Bagikan')));

    /* Takik tiket di kiri-kanan garis putus-putus: posisinya diukur supaya tetap pas berapa pun tinggi kartu. */
    const placeTear = () => {
      const tear = hero.querySelector('.ref-tear');
      if (tear && hero.offsetHeight) hero.style.setProperty('--tear-y', (tear.offsetTop + tear.offsetHeight / 2) + 'px');
    };
    requestAnimationFrame(placeTear);
    if (window.ResizeObserver) new ResizeObserver(placeTear).observe(hero);

    return h('div', { class: 'ref-page' },
      h('div', { class: 'ref-hero-wrap' }, hero),
      h('section', { class: 'ref-stats' },
        stat('blue', 'userPlus', 'Teman bergabung', String(invites.length)),
        stat('green', 'mail', 'Gmail diterima', String(gmails.length)),
        stat('amber', 'wallet', 'Total bonus', rupiah(total))),
      h('section', { class: 'ref-card' },
        h('h3', {}, 'Cara kerja'),
        h('ol', { class: 'ref-steps' },
          step('Bagikan tautanmu', 'Kirim ke teman lewat WhatsApp atau media sosial lain.'),
          step('Teman daftar dan isi nomor WhatsApp', 'Bonus masuk sekali untuk setiap teman baru.', '+' + rupiah(st.refInvite)),
          step('Teman menyetor Gmail', 'Setiap Gmail temanmu yang diterima menambah saldo.', '+' + rupiah(st.refGmail) + ' per Gmail'))),
      h('section', { class: 'ref-card' },
        h('h3', {}, 'Riwayat bonus'),
        mine.length
          ? h('ul', { class: 'ref-history' }, mine.slice(0, 50).map((t) => {
            const d = describe(t);
            const isGmail = t.ref === 'gmail';
            return h('li', { class: 'ref-item' },
              h('span', { class: 'ref-ico ' + (isGmail ? 'ref-ico-green' : 'ref-ico-blue') }, icon(isGmail ? 'mail' : 'userPlus', 22)),
              h('div', { class: 'ref-item-text' }, h('strong', {}, d.title), h('small', {}, d.sub + ' · ' + fmtDate(t.createdAt))),
              h('b', { class: 'ref-amt' }, '+' + rupiah(t.amount)));
          }))
          : empty('Belum ada bonus. Bagikan tautanmu ke teman.')),
      h('div', { class: 'ref-foot' },
        h('img', { src: 'images/onex-wordmark.png', alt: 'ONX' }),
        h('span', {}, 'Setor Gmail, pantau status, dapat saldo.')),
      h('p', { class: 'ref-note' }, 'Bonus masuk otomatis ke saldo saat diproses (teman baru biasanya dalam hitungan menit, Gmail saat diterima). Satu orang hanya bisa diundang sekali, dan akun yang sudah terdaftar tidak bisa diundang.'));
  }

  /* ---------- profil ---------- */
  /* ---------- profil: avatar, edit nama + foto, ubah password ---------- */
  const CAM_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 4h-5L8 6H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-3z"/><circle cx="12" cy="13" r="3.5"/></svg>';
  const initialOf = (name) => (Array.from(String(name || '').trim())[0] || '?').toUpperCase();

  /** Avatar: foto bila ada, kalau tidak huruf pertama nama di lingkaran gradasi. */
  function avatar(user, cls) {
    const letter = () => h('span', { class: cls + ' profile-fallback', 'aria-hidden': 'true' }, initialOf(user.name));
    if (!user.photo) return letter();
    const img = h('img', { class: cls, src: user.photo, alt: '', referrerPolicy: 'no-referrer' });
    img.addEventListener('error', () => img.replaceWith(letter())); // foto gagal dimuat -> huruf
    return img;
  }

  /** Muat berkas foto -> elemen Image. Gagal (mis. HEIC) -> pesan yang jelas. */
  function loadImage(file) {
    return new Promise((resolve, reject) => {
      if (!file || !/^image\//.test(file.type)) return reject(new Error('Pilih berkas gambar (JPG atau PNG).'));
      if (file.size > 12 * 1024 * 1024) return reject(new Error('Foto terlalu besar (maksimal 12 MB).'));
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Foto tidak bisa dibuka. Pakai format JPG atau PNG.')); };
      img.src = url;
    });
  }

  /** Pemangkas foto persegi: geser untuk memosisikan, slider untuk zoom. toDataURL() menghasilkan JPEG 256 px. */
  function cropper(img) {
    const SIZE = 248, OUT = 256;
    const canvas = h('canvas', { width: SIZE, height: SIZE, class: 'pe-canvas', 'aria-label': 'Geser foto untuk mengatur posisi' });
    const ctx = canvas.getContext('2d');
    const base = SIZE / Math.min(img.naturalWidth, img.naturalHeight);
    const st = { z: 1, ox: 0, oy: 0 };
    const dims = () => ({ dw: img.naturalWidth * base * st.z, dh: img.naturalHeight * base * st.z });
    const clamp = () => { const { dw, dh } = dims(); st.ox = Math.min(0, Math.max(SIZE - dw, st.ox)); st.oy = Math.min(0, Math.max(SIZE - dh, st.oy)); };
    const draw = () => { clamp(); const { dw, dh } = dims(); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, SIZE, SIZE); ctx.drawImage(img, st.ox, st.oy, dw, dh); };
    { const { dw, dh } = dims(); st.ox = (SIZE - dw) / 2; st.oy = (SIZE - dh) / 2; }
    draw();

    let drag = null;
    canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, ox: st.ox, oy: st.oy }; canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener('pointermove', (e) => { if (!drag) return; const k = SIZE / canvas.getBoundingClientRect().width; st.ox = drag.ox + (e.clientX - drag.x) * k; st.oy = drag.oy + (e.clientY - drag.y) * k; draw(); });
    const stop = () => { drag = null; };
    canvas.addEventListener('pointerup', stop); canvas.addEventListener('pointercancel', stop);

    const zoom = h('input', { type: 'range', class: 'pe-zoom', min: '1', max: '3', step: '0.01', value: '1', 'aria-label': 'Zoom foto' });
    zoom.addEventListener('input', () => {
      const before = dims(); const cx = (SIZE / 2 - st.ox) / before.dw, cy = (SIZE / 2 - st.oy) / before.dh;
      st.z = Number(zoom.value); const after = dims();
      st.ox = SIZE / 2 - cx * after.dw; st.oy = SIZE / 2 - cy * after.dh; draw();
    });

    const toDataURL = () => {
      const out = document.createElement('canvas'); out.width = out.height = OUT;
      const o = out.getContext('2d'); const k = OUT / SIZE; const { dw, dh } = dims();
      o.fillStyle = '#fff'; o.fillRect(0, 0, OUT, OUT); o.drawImage(img, st.ox * k, st.oy * k, dw * k, dh * k);
      let q = 0.86, url = out.toDataURL('image/jpeg', q);
      while (url.length > 60000 && q > 0.4) { q -= 0.1; url = out.toDataURL('image/jpeg', q); }
      return url;
    };
    const el = h('div', { class: 'pe-crop' }, h('div', { class: 'pe-stage' }, canvas), h('div', { class: 'pe-zoom-row' }, h('span', {}, '−'), zoom, h('span', {}, '+')),
      h('p', { class: 'field-hint', style: 'text-align:center' }, 'Geser foto untuk mengatur posisi, geser slider untuk zoom.'));
    return { el, toDataURL };
  }

  function profileForm(user, onDone) {
    const gPhoto = S.googlePhoto();
    const st = { photo: user.photo || '', crop: null, busy: false };
    const nameInput = h('input', { type: 'text', name: 'name', maxLength: S.NAME_MAX, required: true, autocomplete: 'nickname', value: user.name || '' });
    const preview = h('div', { class: 'pe-preview' });
    const cropBox = h('div', {});
    const file = h('input', { type: 'file', accept: 'image/*', hidden: true });
    const paint = () => {
      const shown = st.crop ? null : { name: nameInput.value || user.name, photo: st.photo };
      preview.replaceChildren(...(shown ? [avatar(shown, 'pe-avatar')] : []));
      preview.hidden = !shown;
      removeBtn.hidden = !(st.photo || st.crop);
      googleBtn.hidden = !gPhoto || (st.photo && st.photo.startsWith('data:'));
    };
    const pick = h('button', { class: 'btn btn-sm', type: 'button', onclick: () => file.click() }, 'Pilih foto');
    const removeBtn = h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => { st.photo = ''; st.crop = null; cropBox.replaceChildren(); paint(); } }, 'Hapus foto');
    const googleBtn = h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: async () => {
      googleBtn.disabled = true; googleBtn.textContent = 'Memuat…';
      const b64 = await S.photoToBase64(gPhoto);
      googleBtn.disabled = false; googleBtn.textContent = 'Pakai foto Google';
      if (!b64) return toast('Foto Google tidak bisa diambil sekarang. Coba lagi atau pilih foto sendiri.', 'bad');
      st.photo = b64; st.crop = null; cropBox.replaceChildren(); paint();
    } }, 'Pakai foto Google');
    file.addEventListener('change', () => attempt(async () => {
      const f = file.files && file.files[0]; file.value = '';
      if (!f) return;
      const img = await loadImage(f);
      st.crop = cropper(img); cropBox.replaceChildren(st.crop.el); paint();
    }));
    nameInput.addEventListener('input', () => { if (!st.crop) paint(); });

    const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Simpan');
    const cancel = h('button', { class: 'btn', type: 'button', onclick: () => onDone(false) }, 'Batal');
    const form = h('form', { class: 'pe-form', noValidate: true, onsubmit: async (e) => {
      e.preventDefault();
      if (st.busy) return;
      st.busy = true; submit.disabled = true; submit.textContent = 'Menyimpan…';
      const ok = await attempt(async () => {
        const photo = st.crop ? st.crop.toDataURL() : st.photo;
        await S.saveProfile(user.id, { name: nameInput.value, photo });
        return true;
      });
      st.busy = false; submit.disabled = false; submit.textContent = 'Simpan';
      if (ok) { toast('Profil diperbarui.', 'ok'); onDone(true); }
    } },
      preview, cropBox,
      h('div', { class: 'pe-photo-actions' }, pick, removeBtn, googleBtn, file),
      field('Nama tampilan', nameInput, 'Maksimal ' + S.NAME_MAX + ' karakter. Nama ini tampil di Peringkat Mingguan.'),
      h('div', { class: 'row row-end' }, cancel, submit));
    paint();
    return form;
  }

  function passwordForm(onDone) {
    const cur = passwordInput({ name: 'current', autocomplete: 'current-password', placeholder: 'Password saat ini' });
    const n1 = passwordInput({ name: 'new', autocomplete: 'new-password', placeholder: 'Minimal ' + S.PASSWORD_MIN + ' karakter, huruf + angka' });
    const n2 = passwordInput({ name: 'new2', autocomplete: 'new-password', placeholder: 'Ketik ulang password baru' });
    const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Ubah password');
    let busy = false;
    return h('form', { class: 'pe-form', noValidate: true, onsubmit: async (e) => {
      e.preventDefault();
      if (busy) return;
      busy = true; submit.disabled = true; submit.textContent = 'Menyimpan…';
      const ok = await attempt(async () => { await S.changePassword(cur.input.value, n1.input.value, n2.input.value); return true; });
      busy = false; submit.disabled = false; submit.textContent = 'Ubah password';
      if (ok) { toast('Password diubah.', 'ok'); onDone(); }
    } },
      field('Password saat ini', cur.wrap, null),
      field('Password baru', n1.wrap, null),
      field('Ulangi password baru', n2.wrap, null),
      h('div', { class: 'row row-end' }, h('button', { class: 'btn', type: 'button', onclick: onDone }, 'Batal'), submit));
  }

  function openProfileEditor(user) {
    modal('Edit profil', (close) => profileForm(user, (saved) => { close(); if (saved) render(); }));
  }

  function tabProfil(user, data) {
    const { icon } = ONEX.ui;
    const st = data.settings;
    const price = st.price ? rupiah(st.price) : 'yang ditetapkan owner';
    const minimum = minWithdraw(data);
    const minText = minimum ? rupiah(minimum) : 'Rp 2.000';
    const methods = Object.keys(st.methods || {}).filter((k) => st.methods[k].enabled).map((k) => S.methodName(k)).join(', ') || 'e-wallet yang tersedia';

    const section = (ico, title, items, open) => h('details', { class: 'acc', open: open || null },
      h('summary', {}, icon(ico, 22), h('span', {}, title), h('span', { class: 'acc-chev' }, icon('chevron', 20))),
      h('ol', { class: 'acc-list' }, items.map((t) => h('li', {}, t))));

    const rules = [
      'Daftarkan setiap Gmail memakai password wajib yang tertera di Beranda atau halaman Stor.',
      'Setor hanya Gmail yang dibagikan owner kepadamu lewat menu Gmail. Gmail di luar daftar milikmu ditolak otomatis. Gmail yang belum didaftarkan juga ditolak otomatis (alasan: Akun belum didaftarkan).',
      'Satu Gmail hanya boleh disetor satu kali. Setoran ganda dilewati otomatis.',
      'Generate Gmail otomatis 5 per ambil. Setor dulu semua Gmail yang sudah digenerate sebelum generate lagi.',
      'Waktu membuat Gmail maksimal 1 jam sejak generate. Bila lewat 1 jam Gmail belum dibuat, otomatis kembali ke stok. Gmail yang sudah dibuat (terdeteksi live) tidak dikembalikan walau belum distor.',
      'Jangan mengubah password, nomor pemulihan, atau data Gmail setelah disetor sampai statusnya final.',
      'Satu orang satu akun ONEX. Dilarang memakai akun ganda, data palsu, atau cara curang untuk menambah saldo.',
      'Storan dan penarikan bisa ditutup owner sewaktu-waktu. Saat ditutup, tombolnya tidak bisa dipakai.'
    ];
    const status = [
      'Menunggu: pengecekan otomatis belum bisa memastikan, jadi owner yang memeriksa manual.',
      'Ditinjau: Gmail terdeteksi terdaftar lewat pengecekan otomatis. Jika owner belum memprosesnya, otomatis Diterima dalam 24-30 jam.',
      'Captcha: Gmail terkena verifikasi dan belum bisa diproses.',
      'Diterima: Gmail lolos. Saldo bertambah sebesar ' + price + ' per Gmail dan tercatat di riwayat.',
      'Ditolak: Gmail tidak memenuhi syarat. Alasan tampil di kolom Keterangan pada Riwayat.',
      'Jika status Diterima diubah owner menjadi Ditolak, saldo dari Gmail itu ditarik kembali. Bila saldo sudah tidak cukup karena sudah ditarik, perubahan itu ditolak sistem.'
    ];
    const withdraw = [
      'Metode penarikan: ' + methods + '.',
      'Minimum tarik ' + minText + ' per permintaan. Batas maksimum dan biaya tiap metode tampil di halaman Tarik.',
      'Pastikan nomor tujuan benar (8–16 digit). Kesalahan nomor menjadi tanggung jawab penyetor.',
      'Saldo dipotong saat owner menyetujui penarikan. Selama menunggu, saldo yang tampil sudah dikurangi permintaan tersebut.',
      'Penarikan auto full membagi saldo menjadi beberapa permintaan bila melebihi batas maksimum metode.',
      'Penarikan yang ditolak tidak memotong saldo.'
    ];
    const terms = [
      'Dengan masuk dan memakai ONEX, kamu menyetujui aturan dan syarat di halaman ini.',
      'Kamu menyatakan berhak atas akun Gmail yang disetor dan tidak melanggar hukum atau ketentuan layanan Google.',
      'Owner berhak menolak setoran, membatalkan saldo hasil kecurangan, menunda penarikan untuk pemeriksaan, dan menutup akun yang melanggar aturan.',
      'Keputusan owner atas status setoran dan penarikan bersifat final.',
      'Akun dimasukkan lewat Google atau username dan password. ONEX menyimpan nama, email, foto profil, nomor WhatsApp, setoran, dan riwayat transaksimu untuk menjalankan layanan. Datamu hanya bisa dibaca olehmu dan owner. Hanya nama dan jumlah setoran mingguanmu yang tampil di Peringkat Mingguan.',
      'Aturan, harga, minimum tarik, dan metode penarikan dapat berubah sewaktu-waktu. Perubahan berlaku sejak diumumkan lewat halaman ini atau Beranda.'
    ];

    return h('div', { class: 'profile-page' },
      h('section', { class: 'panel profile' },
        h('button', { class: 'avatar-edit', type: 'button', 'aria-label': 'Ubah foto profil', onclick: () => openProfileEditor(user) },
          avatar(user, 'profile-avatar'),
          h('span', { class: 'avatar-cam', 'aria-hidden': 'true', innerHTML: CAM_SVG })),
        h('h2', {}, user.name),
        h('p', { class: 'lead' }, S.idLabel(user)),
        h('div', { class: 'profile-actions' },
          h('button', { class: 'btn btn-sm', type: 'button', onclick: () => openProfileEditor(user) }, 'Edit profil'),
          S.hasPassword() ? h('button', { class: 'btn btn-sm', type: 'button', onclick: () => modal('Ubah password', (close) => passwordForm(close)) }, 'Ubah password') : null),
        h('div', { class: 'wa-row' },
          ONEX.ui.whatsapp(40, true),
          h('div', { class: 'wa-row-text' }, h('span', {}, 'WhatsApp'), h('strong', {}, user.wa ? fmtWa(user.wa) : 'Belum diisi')),
          h('button', { class: 'btn btn-sm', type: 'button', onclick: () => modal('Nomor WhatsApp', (close) => waForm(user, () => { close(); render(); }, false)) }, 'Ubah')),
        h('button', { class: 'btn btn-block', type: 'button', onclick: () => attempt(leave) },
          icon('logout', 18), 'Keluar')),
      displayPanel(),
      appPanel(),
      h('section', { class: 'panel legal' },
        h('h2', {}, 'Aturan & Syarat Ketentuan'),
        h('p', { class: 'lead' }, 'Baca sebelum menyetor atau menarik saldo.'),
        section('shield', 'Aturan setoran', rules, true),
        section('check', 'Status setoran & saldo', status),
        section('download', 'Aturan penarikan', withdraw),
        section('key', 'Syarat & ketentuan', terms),
        h('p', { class: 'legal-note' }, 'Terakhir diperbarui 6 Desember 2026.')));
  }

  /* ---------- panel Tampilan (Profil): Liquid Glass ---------- */
  function displayPanel() {
    const { icon } = ONEX.ui;
    const T = ONEX.theme && ONEX.theme.liquid;
    if (!T) return null;
    const preview = h('div', { class: 'lg-preview', 'aria-hidden': 'true', dataset: { on: T.on() ? '1' : '0' } }, h('div', { class: 'lg-cap' }, h('i'), h('i'), h('i'), h('i'), h('i')));
    const sw = h('button', { class: 'ios-switch', type: 'button', role: 'switch', 'aria-checked': String(T.on()), 'aria-label': 'Liquid Glass',
      onclick: () => { const on = !T.on(); T.set(on); sw.setAttribute('aria-checked', String(on)); preview.dataset.on = on ? '1' : '0'; toast(on ? 'Liquid Glass aktif.' : 'Liquid Glass dimatikan.', 'ok'); } });
    return h('section', { class: 'panel app-panel' },
      h('h2', {}, 'Tampilan'),
      h('div', { class: 'app-row lg-row' },
        h('span', { class: 'app-row-ico' }, icon('layers', 22)),
        h('div', { class: 'app-row-text' }, h('strong', {}, 'Liquid Glass'), h('span', {}, 'Navigasi bawah jadi kapsul kaca melayang ala iOS. Warna tema tidak berubah.')),
        sw),
      preview);
  }

  /* ---------- panel Aplikasi (PWA): pasang + cek pembaruan ---------- */
  let appPanelOff = null; // hanya satu panel hidup; langganan lama dilepas saat profil dirender ulang

  function installHelp(state) {
    const steps = state.ios
      ? ['Buka ONEX di Safari (bukan dari dalam aplikasi lain).', 'Ketuk tombol Bagikan di bilah Safari.', 'Pilih Tambah ke Layar Utama, lalu ketuk Tambah.']
      : ['Buka ONEX di Chrome (bukan dari dalam aplikasi lain seperti WhatsApp atau Instagram).', 'Ketuk menu tiga titik di pojok browser.', 'Pilih Pasang aplikasi atau Tambahkan ke layar utama.'];
    modal('Pasang ONEX', (close) => h('div', {},
      h('p', { class: 'lead' }, 'Browser ini belum menampilkan pemasangan otomatis. Lakukan langkah berikut:'),
      h('ol', { class: 'steps' }, steps.map((t) => h('li', {}, t))),
      h('div', { class: 'row row-end' }, h('button', { class: 'btn btn-primary', type: 'button', onclick: close }, 'Mengerti'))));
  }

  function appPanel() {
    const P = ONEX.pwa;
    const { icon } = ONEX.ui;
    if (appPanelOff) appPanelOff();
    const box = h('section', { class: 'panel app-panel' });

    const row = (ico, title, text, action) => h('div', { class: 'app-row' },
      h('span', { class: 'app-row-ico' }, icon(ico, 22)),
      h('div', { class: 'app-row-text' }, h('strong', {}, title), h('span', {}, text)),
      action);

    const paint = (s) => {
      const installAction = s.installed ? h('span', { class: 'badge badge-ok' }, 'Terpasang')
        : h('button', { class: 'btn btn-sm', type: 'button', onclick: () => attempt(async () => {
          if (!s.canPrompt) return installHelp(s);
          if (await P.install() === 'accepted') toast('ONEX terpasang di layar utama.', 'ok');
        }) }, s.canPrompt ? 'Pasang' : 'Cara pasang');
      const checked = s.lastChecked ? ' Dicek ' + new Date(s.lastChecked).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) + '.' : '';
      const versionText = s.error || (s.version ? 'Versi ' + s.version + '.' : s.supported ? 'Membaca versi…' : 'Tidak didukung di browser ini.') + checked;
      const updateAction = s.updateReady
        ? h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => P.applyUpdate() }, 'Perbarui sekarang')
        : h('button', { class: 'btn btn-sm', type: 'button', disabled: s.checking || !s.supported, onclick: () => attempt(async () => {
          toast(await P.checkUpdate() === 'ready' ? 'Versi baru siap dipasang.' : 'ONEX sudah versi terbaru.', 'ok');
        }) }, s.checking ? 'Memeriksa…' : 'Cek pembaruan');
      box.replaceChildren(
        h('h2', {}, 'Aplikasi'),
        row('download', 'Pasang di layar utama', s.installed ? 'ONEX sudah berjalan sebagai aplikasi.' : 'Buka ONEX seperti aplikasi, tanpa bilah browser.', installAction),
        h('div', { class: 'app-row app-row-stack' },
          h('span', { class: 'app-row-ico' }, icon('layers', 22)),
          h('div', { class: 'app-row-text' }, h('strong', {}, 'Latar ikon aplikasi'),
            h('span', {}, (s.installed ? 'Ikon yang sudah terpasang tidak berubah; hapus aplikasi lalu pasang ulang. ' : 'Pilih sebelum menekan Pasang. ') + 'Tema aplikasi selalu terang; hanya latar ikon yang bisa kamu ubah.')),
          h('div', { class: 'bg-pick', role: 'radiogroup', 'aria-label': 'Latar ikon aplikasi' },
            [['white', 'Putih', 'white'], ['black', 'Hitam', 'black']].map(([pref, label, shown]) => h('button', { class: 'bg-opt', type: 'button', role: 'radio', 'aria-checked': String(s.iconPref === pref), onclick: () => { if (s.iconPref !== pref) P.setIconPref(pref); } },
              h('img', { src: 'images/icons/icon-' + shown + '-192.png', alt: '', width: 44, height: 44 }), h('span', {}, label))))),
        row('shield', s.updateReady ? 'Versi baru tersedia' : 'Pembaruan aplikasi', s.updateReady ? 'Versi ' + (s.nextVersion || 'terbaru') + ' siap dipasang. Halaman dimuat ulang sekali.' : versionText, updateAction));
    };
    paint(P.state());
    appPanelOff = P.subscribe(paint);
    return box;
  }

  /* ---------- navigasi bawah ---------- */
  function bottomNav() {
    const { icon } = ONEX.ui;
    const item = (id, ico, label) => h('button', { class: 'nav-item', type: 'button', 'aria-current': ui.tab === id ? 'page' : null, onclick: () => go(id) },
      h('span', { class: 'nav-ico' }, icon(ico, 24)), h('span', {}, label));
    return h('nav', { class: 'bottom-nav', 'aria-label': 'Navigasi utama' },
      item('home', 'home', 'Beranda'),
      item('riwayat', 'history', 'Riwayat'),
      h('button', { class: 'nav-fab', type: 'button', 'aria-label': 'Stor', 'aria-current': ui.tab === 'setor' ? 'page' : null, onclick: () => go('setor') },
        h('span', { class: 'fab-ico' }, icon('send', 30)), h('span', { class: 'fab-label' }, 'Stor')),
      item('saldo', 'wallet', 'Saldo'),
      item('profil', 'user', 'Profil'));
  }

  /* ---------- setor ---------- */
  const toastText = (parts) => parts.join(', ') + '.';

  /** Password wajib dari pengaturan owner: peringatan tegas + tombol salin. */
  function passwordAlert(settings) {
    const { icon } = ONEX.ui;
    const pw = settings.requiredPassword;
    if (!pw) return h('div', { class: 'notice warn' }, 'Owner belum mengatur password wajib. Tunggu sampai password tampil di sini sebelum mendaftarkan Gmail.');
    return h('div', { class: 'pw-alert', role: 'alert' },
      h('p', { class: 'pw-alert-title' }, icon('alert', 20), 'Password wajib'),
      h('div', { class: 'pw-alert-box' },
        h('code', { class: 'pw-alert-code' }, pw),
        h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => copy(pw, 'Password tersalin.') }, 'Salin')),
      h('p', { class: 'pw-alert-text' }, 'Daftarkan SETIAP Gmail dengan password ini. ', h('strong', {}, 'Gmail dengan password berbeda tidak akan diterima.')));
  }

  const ic = (n, s) => ONEX.ui.icon(n, s);
  const dt = (iso) => (iso ? new Date(iso).toLocaleString('id-ID') : '-');
  const RSTAT = { pending: ['Pending', 'clock'], review: ['Di Cek', 'search'], captcha: ['Captcha', 'shield'], accepted: ['Diterima', 'check'], rejected: ['Ditolak', 'x'] };
  const ORDER = ['pending', 'review', 'captcha', 'accepted', 'rejected'];
  const stPill = (st) => h('span', { class: 'st st-' + st }, ic((RSTAT[st] || RSTAT.pending)[1], 18), (RSTAT[st] || RSTAT.pending)[0]);

  /* chip waktu per Gmail: hitung mundur / sudah dibuat (aman) */
  function claimChip(p, pending) {
    if (!pending) return null;
    if (p.created) return h('span', { class: 'gm-timer is-safe' }, ic('check', 14), 'Sudah dibuat');
    const dl = S.claimDeadline(p);
    if (!Number.isFinite(dl)) return null;
    const left = dl - Date.now();
    const el = h('span', { class: 'gm-timer' + (left <= 0 ? ' is-over' : left < 10 * 60 * 1000 ? ' is-low' : '') }, ic('clock', 14));
    const t = h('b', { dataset: { deadline: String(dl) } }, left > 0 ? fmtLeft(left) : 'Mengecek…');
    t.classList.toggle('is-low', left > 0 && left < 10 * 60 * 1000);
    el.append(t);
    return el;
  }
  function timerNote(mine) {
    const open = mine.filter((p) => !p.created);
    const safe = mine.length - open.length;
    return h('div', { class: 'timer-note' }, ic('clock', 22),
      h('div', {},
        h('strong', {}, 'Buat Gmail dalam 1 jam'),
        h('span', {}, 'Lewat 1 jam sejak generate dan Gmail belum dibuat, otomatis kembali ke stok.' + (safe ? ' ' + safe + ' Gmail sudah dibuat, aman walau belum distor.' : ' Gmail yang sudah dibuat tetap aman walau belum distor.'))));
  }

  /* ---------- stor (Gmail + setor digabung) ---------- */
  function tabSetor(user, data) {
    const { settings } = data;
    const open = settings.open;
    const all = data.pool.filter((p) => p.assignedTo === user.id).sort((a, b) => (b.assignedAt || '').localeCompare(a.assignedAt || ''));
    const mine = S.pendingAssigned(data, user.id);
    const left = new Set(mine.map((p) => p.key));
    const room = Math.max(0, settings.maxHold - mine.length);
    const ask = h('button', { class: 'btn btn-primary', type: 'button', disabled: mine.length > 0, onclick: () => attempt(async () => {
      const got = await S.claimGmails(user.id);
      toast(got.length + ' Gmail dibagikan untukmu.', 'ok');
      render();
    }) }, 'Generate 5 Gmail');

    const area = h('textarea', { name: 'gmails', spellcheck: false, autocapitalize: 'off', disabled: !open, placeholder: 'namaakun123@gmail.com\nnamaakun456@gmail.com', value: ui.draft });
    const count = h('span', { class: 'hint-count' });
    const update = () => {
      ui.draft = area.value;
      const { valid, invalid } = S.parseGmails(area.value);
      count.textContent = area.value.trim() ? valid.length + ' Gmail valid' + (invalid.length ? ', ' + invalid.length + ' tidak valid' : '') : '';
    };
    area.addEventListener('input', update);
    update();
    const sendBtn = h('button', { class: 'btn btn-primary', type: 'submit', disabled: !open }, 'Kirim setoran');
    const form = h('form', { onsubmit: (e) => {
      e.preventDefault();
      if (sendBtn.disabled) return;
      sendBtn.disabled = true;
      sendBtn.textContent = 'Memeriksa Gmail…';
      attempt(async () => {
        try {
          const r = await S.submitGmails(user.id, area.value);
        const parts = [];
        if (r.review) parts.push(r.review + ' Gmail terdaftar, status Ditinjau');
        if (r.captcha) parts.push(r.captcha + ' Gmail terkena verifikasi, status Captcha');
        if (r.pending) parts.push(r.pending + ' Gmail menunggu dicek owner');
        if (r.unregistered) parts.push(r.unregistered + ' ditolak (akun belum didaftarkan)');
        if (r.autoStock) parts.push(r.autoStock + ' ditolak (bukan Gmail stok)');
        if (r.duplicate) parts.push(r.duplicate + ' duplikat dilewati');
        if (r.added || r.rejected) { ui.draft = ''; flash(toastText(parts), r.rejected || !r.added ? 'bad' : 'ok'); go('riwayat'); return; }
        toast(toastText(parts), 'bad');
        } finally { sendBtn.disabled = !open; sendBtn.textContent = 'Kirim setoran'; }
      });
    } }, area,
      h('div', { class: 'row form-actions', style: 'margin-top:10px' }, count, h('span', { class: 'spacer' }),
        h('button', { class: 'btn', type: 'button', disabled: !mine.length, onclick: () => { area.value = mine.map((p) => p.gmail).join('\n'); update(); } }, 'Isi dari daftar'),
        sendBtn));

    return h('div', {},
      open ? null : h('div', { class: 'closed-bar', role: 'alert' }, ic('alert', 26), h('div', {}, h('strong', {}, 'Storan sedang ditutup'), h('span', {}, 'Storan ditutup sementara oleh owner. Kamu masih bisa generate Gmail, tapi belum bisa menyetor.'))),
      h('div', { class: 'rules-card' }, h('span', { class: 'rc-ico' }, ic('layers', 28)),
        h('div', { class: 'rc-t' }, h('strong', {}, 'Cek Rules dulu sebelum stor'), h('span', {}, 'Wajib dibaca agar Gmail tidak ditolak.')),
        h('button', { class: 'btn', type: 'button', onclick: () => go('profil') }, 'Buka Rules')),
      h('section', { class: 'panel panel-flat' },
        h('h2', {}, 'Setor Daftar Gmail'),
        h('p', { class: 'lead' }, 'Tempel daftar, satu Gmail per baris. Duplikat otomatis dihapus. Hanya Gmail hasil "Generate Gmail" milik akun ini yang bisa disetor.'),
        passwordAlert(settings),
        h('div', { class: 'gm-card' },
          h('div', { class: 'gm-head' }, h('h3', {}, 'Generated Gmail'), h('small', {}, 'Total: ', h('b', {}, all.length), ' · Belum distor: ', h('b', {}, mine.length))),
          h('div', { class: 'claim-one' }, ask, h('span', { class: 'hint-count' }, mine.length ? 'Setor dulu ' + mine.length + ' Gmail yang belum disetor untuk generate lagi.' : 'Sekali generate dapat 5 Gmail. Waktu membuat: 1 jam.')),
          mine.length ? timerNote(mine) : null,
          all.length ? h('div', { class: 'gm-list' }, all.map((p) => h('button', { class: 'gm-row', type: 'button', onclick: () => copy(p.gmail, 'Gmail tersalin.') },
            ic('copy', 20), h('span', { class: 'gm-mail' }, p.gmail), claimChip(p, left.has(p.key)),
            h('span', { class: 'gm-badge' + (left.has(p.key) ? '' : ' done') }, left.has(p.key) ? 'Belum Distor' : 'Sudah Distor')))) : null,
          all.length ? h('p', { class: 'hint-count', style: 'margin-top:10px' }, 'Ketuk salah satu Gmail untuk menyalinnya satu per satu.') : null),
        form));
  }


  /** Podium top 3: urutan tampil 2-1-3, juara 1 di tengah dan paling tinggi. */
  function podium(top, user) {
    const order = [1, 0, 2].filter((i) => top[i]);
    return h('section', { class: 'podium', 'aria-label': 'Podium 3 besar' }, order.map((i) => {
      const r = top[i], place = i + 1;
      return h('div', { class: 'pod pod-' + place + (r.id === user.id ? ' is-me' : '') },
        h('div', { class: 'pod-who' },
          place === 1 ? h('span', { class: 'pod-crown', 'aria-hidden': 'true' }, '👑') : null,
          avatar({ name: r.name, photo: r.ph }, 'pod-avatar'),
          h('strong', { class: 'pod-name' }, r.name),
          r.id === user.id ? h('b', { class: 'lb-you' }, 'Kamu') : null,
          h('span', { class: 'pod-n' }, r.stor + ' Gmail')),
        h('div', { class: 'pod-block' }, h('span', {}, place)));
    }));
  }

  /* ---------- peringkat penyetor mingguan (data dihitung owner, dibaca dari board/main) ---------- */
  function tabPeringkat(user, data, mine) {
    const { icon } = ONEX.ui;
    const board = data.board;
    const wk = ui.lbWeek === 'prev' ? 'prev' : 'cur';
    const w = board && board.weeks ? board.weeks[wk] : null;
    const rows = (w && w.rows) || [];
    const fmt = (k, y) => new Date(k + 'T00:00:00').toLocaleDateString('id-ID', y ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' });

    // setoran sendiri minggu ini (dihitung dari data milik sendiri, selalu terbaru)
    const st = new Date(); st.setHours(0, 0, 0, 0); st.setDate(st.getDate() - ((st.getDay() + 6) % 7));
    const mineWeek = mine.filter((s) => !s.auto && s.status !== 'rejected' && new Date(s.createdAt) >= st).length;
    const myIdx = rows.findIndex((r) => r.id === user.id);

    const seg = h('div', { class: 'seg-wrap seg-fit', role: 'group', 'aria-label': 'Pilih minggu' },
      [['cur', 'Minggu ini'], ['prev', 'Minggu lalu']].map(([k, l]) => h('button', { class: 'seg-b', type: 'button', 'aria-pressed': String(wk === k), onclick: () => { ui.lbWeek = k; render(); } }, l)));

    return h('div', { class: 'lb-page' },
      h('section', { class: 'panel lb-me' },
        h('span', { class: 'lb-trophy' }, icon('trophy', 28)),
        h('div', {}, h('strong', {}, 'Setoranmu minggu ini: ' + mineWeek + ' Gmail'),
          h('span', { class: 'lb-sub' }, wk === 'cur'
            ? (myIdx >= 0 ? 'Peringkat kamu saat ini: #' + (myIdx + 1) : (rows.length ? 'Belum masuk 25 besar. Ayo setor lebih banyak!' : 'Belum ada peringkat minggu ini.'))
            : (myIdx >= 0 ? 'Peringkat kamu minggu lalu: #' + (myIdx + 1) : 'Kamu tidak masuk peringkat minggu lalu.')))),
      seg,
      h('p', { class: 'lb-range' }, w ? fmt(w.start) + ' – ' + fmt(w.end, true) + ' · diurutkan dari Gmail yang disetor (yang ditolak tidak dihitung)' : 'Peringkat belum tersedia.'),
      rows.length ? podium(rows.slice(0, 3), user) : null,
      rows.length > 3
        ? h('ol', { class: 'lb-list', start: '4' }, rows.slice(3, 25).map((r, i) => h('li', { class: 'lb-row' + (r.id === user.id ? ' is-me' : '') },
          h('span', { class: 'rank' }, i + 4),
          avatar({ name: r.name, photo: r.ph }, 'lb-avatar'),
          h('span', { class: 'lb-name' }, r.name, r.id === user.id ? h('b', { class: 'lb-you' }, 'Kamu') : null),
          h('strong', { class: 'lb-n' }, r.stor + ' Gmail'))))
        : (rows.length ? null : h('p', { class: 'empty' }, board ? 'Belum ada setoran pada minggu ini.' : 'Peringkat akan muncul setelah owner memperbaruinya.')),
      board && board.updatedAt ? h('p', { class: 'lb-range' }, 'Diperbarui ' + new Date(board.updatedAt).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + '. Nama yang tampil adalah nama akun penyetor.') : null);
  }

  /* ---------- checker Gmail (cek status akun lewat layanan checker eksternal) ---------- */
  const CHK_MAX = 100;        // maks. Gmail sekali cek
  const CHK_COOLDOWN = 5000;  // ms jeda antar cek
  const CHK = {
    live: ['Live', 'ok'],
    verify: ['Verify', 'cap'],
    unregistered: ['Belum terdaftar', 'bad'],
    disabled: ['Disabled', 'warn'],
    unknown: ['Tidak diketahui', 'warn']
  };
  const CHK_ORDER = ['live', 'verify', 'unregistered', 'disabled', 'unknown'];
  const chkKind = (v) => (CHK[v] ? v : 'unknown'); // 'other:xxx' dianggap tidak diketahui
  const chkLabel = (v) => CHK[chkKind(v)][0] + (String(v).startsWith('other:') ? ' (' + String(v).slice(6) + ')' : '');

  function tabChecker() {
    const st = ui.chk;
    const area = h('textarea', { name: 'gmails', spellcheck: false, autocapitalize: 'off', placeholder: 'namaakun123@gmail.com\nnamaakun456@gmail.com', value: st.draft });
    const count = h('span', { class: 'hint-count' });
    const update = () => {
      st.draft = area.value;
      const { valid, invalid } = S.parseGmails(area.value);
      count.textContent = area.value.trim() ? valid.length + ' Gmail valid' + (invalid.length ? ', ' + invalid.length + ' tidak valid' : '') + (valid.length > CHK_MAX ? ' (maks. ' + CHK_MAX + ')' : '') : '';
    };
    area.addEventListener('input', update);
    update();

    const out = h('div', {});
    const paint = () => {
      if (!st.res) { out.replaceChildren(); return; }
      const total = st.res.length;
      const counts = Object.fromEntries(CHK_ORDER.map((k) => [k, st.res.filter((r) => chkKind(r.status) === k).length]));
      const rows = st.f === 'all' ? st.res : st.res.filter((r) => chkKind(r.status) === st.f);
      const filters = [['all', 'Semua (' + total + ')']].concat(CHK_ORDER.filter((k) => counts[k]).map((k) => [k, CHK[k][0] + ' (' + counts[k] + ')']));
      out.replaceChildren(
        h('div', { class: 'gm-card' },
          h('div', { class: 'gm-head' }, h('h3', {}, 'Hasil cek'), h('small', {}, 'Total: ', h('b', {}, total))),
          h('div', { class: 'seg-wrap', role: 'tablist' }, filters.map(([k, l]) => h('button', { type: 'button', class: 'seg-b', role: 'tab', 'aria-pressed': String(st.f === k), onclick: () => { st.f = k; paint(); } }, l))),
          rows.length ? h('div', { class: 'gm-list' }, rows.map((r) => h('button', { class: 'gm-row', type: 'button', onclick: () => copy(r.gmail, 'Gmail tersalin.') },
            ic('copy', 20), h('span', { class: 'gm-mail' }, r.gmail), h('span', { class: 'badge badge-' + CHK[chkKind(r.status)][1] }, chkLabel(r.status))))) : h('p', { class: 'hint-count' }, 'Tidak ada Gmail di kategori ini.'),
          rows.length ? h('div', { class: 'row form-actions', style: 'margin-top:10px' }, h('span', { class: 'spacer' }),
            h('button', { class: 'btn', type: 'button', onclick: () => copy(rows.map((r) => r.gmail).join('\n'), rows.length + ' Gmail tersalin.') }, 'Salin ' + (st.f === 'all' ? 'semua' : CHK[st.f][0]))) : null,
          h('p', { class: 'hint-count', style: 'margin-top:10px' }, 'Ketuk satu Gmail untuk menyalinnya.')));
    };

    const btn = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Cek Gmail');
    const form = h('form', { onsubmit: (e) => {
      e.preventDefault();
      if (st.busy) return;
      attempt(async () => {
        const { valid } = S.parseGmails(area.value);
        if (!valid.length) throw new Error('Tempel minimal satu Gmail yang valid.');
        if (valid.length > CHK_MAX) throw new Error('Maksimal ' + CHK_MAX + ' Gmail sekali cek.');
        const wait = CHK_COOLDOWN - (Date.now() - st.at);
        if (wait > 0) throw new Error('Tunggu ' + Math.ceil(wait / 1000) + ' detik sebelum cek lagi.');
        st.busy = true; st.at = Date.now();
        btn.disabled = true; btn.textContent = 'Memeriksa ' + valid.length + ' Gmail…';
        try {
          const verdict = await S.checkGmails(valid.map((i) => i.gmail), { detailed: true });
          st.res = valid.map((i) => ({ gmail: i.gmail, status: verdict.get(i.gmail) || 'unknown' }));
          st.f = 'all';
          paint();
          if (st.res.every((r) => chkKind(r.status) === 'unknown')) toast('Layanan checker belum bisa memastikan status. Coba lagi sebentar lagi.', 'bad');
          else toast('Selesai memeriksa ' + st.res.length + ' Gmail.', 'ok');
        } finally { st.busy = false; btn.disabled = false; btn.textContent = 'Cek Gmail'; }
      });
    } }, area,
      h('div', { class: 'row form-actions', style: 'margin-top:10px' }, count, h('span', { class: 'spacer' }),
        h('button', { class: 'btn', type: 'button', onclick: () => { area.value = ''; st.res = null; update(); paint(); } }, 'Bersihkan'), btn));
    paint();

    return h('div', {},
      h('section', { class: 'panel panel-flat' },
        h('h2', {}, 'Checker Gmail'),
        h('p', { class: 'lead' }, 'Cek status Gmail sebelum stor. Tempel daftar, satu Gmail per baris (maks. ' + CHK_MAX + ' sekali cek).'),
        h('div', { class: 'notice' }, 'Live: akun terdaftar. Verify: kena verifikasi (Captcha). Belum terdaftar: akun belum dibuat. Disabled/Tidak diketahui: belum bisa dipastikan. Ini hanya pengecekan, bukan setoran.'),
        form),
      out);
  }

  /* ---------- riwayat ---------- */
  function proses(s) {
    modal('Proses Gmail', () => h('dl', { class: 'kv' },
      h('dt', {}, 'Gmail'), h('dd', { class: 'mono' }, s.gmail),
      h('dt', {}, 'Status'), h('dd', {}, stPill(s.status)),
      h('dt', {}, 'Stor'), h('dd', {}, dt(s.createdAt)),
      h('dt', {}, 'Verifikasi'), h('dd', {}, s.reviewedAt ? dt(s.reviewedAt) : 'Belum diverifikasi'),
      s.credited ? [h('dt', {}, 'Saldo masuk'), h('dd', {}, rupiah(s.credited))] : null,
      s.reason ? [h('dt', {}, 'Keterangan'), h('dd', {}, s.reason)] : null));
  }

  function tabRiwayat(mine, data) {
    const st = ui.r || (ui.r = { s: 'all', range: 'all', from: '', to: '', q: '', open: false });
    const priceTxt = data.settings.price ? rupiah(data.settings.price).replace('Rp ', 'Rp') : '';
    const pw = data.settings.requiredPassword;
    const inRange = (s) => {
      const t = new Date(s.createdAt).getTime(), n = Date.now(), day = 864e5;
      if (st.range === 'today') return new Date(t).toDateString() === new Date().toDateString();
      if (st.range === '7' && t < n - 7 * day) return false;
      if (st.range === '30' && t < n - 30 * day) return false;
      if (st.from && t < new Date(st.from + 'T00:00:00').getTime()) return false;
      if (st.to && t > new Date(st.to + 'T23:59:59.999').getTime()) return false;
      return true;
    };
    const count = (k) => mine.filter((s) => k === 'all' || s.status === k).length;

    const search = h('input', { type: 'search', class: 'rw-search', placeholder: 'Cari Gmail...', value: st.q, 'aria-label': 'Cari Gmail' });
    const tabsH = h('div', { class: 'seg-wrap', role: 'tablist' });
    const rangeH = h('div', { class: 'seg-wrap seg-fit' });
    const listH = h('div', {});
    const from = h('input', { type: 'date', value: st.from, 'aria-label': 'Dari tanggal' });
    const to = h('input', { type: 'date', value: st.to, 'aria-label': 'Sampai tanggal' });
    const dateBox = h('div', { class: 'date-box', hidden: !st.open }, from, to);
    const dateBtn = h('button', { class: 'date-btn', type: 'button', onclick: () => { st.open = !st.open; dateBox.hidden = !st.open; } }, ic('calendar', 22), h('span', {}, 'Filter Tanggal'), ic('chevron', 20));
    const onDate = () => { st.from = from.value; st.to = to.value; st.range = 'all'; ui.limit = PAGE; paint(); };
    from.addEventListener('change', onDate); to.addEventListener('change', onDate);
    search.addEventListener('input', () => { st.q = search.value; ui.limit = PAGE; paint(); });

    const card = (s) => h('article', { class: 'rw' },
      h('div', { class: 'rw-main' },
        h('p', { class: 'rw-mail' }, s.gmail),
        h('p', {}, 'Stor: ' + dt(s.createdAt)),
        s.reviewedAt && s.status !== 'pending' ? h('p', {}, 'Verifikasi: ' + dt(s.reviewedAt)) : null,
        s.status === 'review' ? h('p', {}, (S.autoAccOn() ? 'Otomatis diterima dalam 24-30 jam' : 'Menunggu diterima owner') + (S.autoAccAt(s) ? ' (±' + dt(new Date(S.autoAccAt(s)).toISOString()) + ')' : '')) : null,
        ['pending', 'review', 'captcha'].includes(s.status) && pw ? h('p', {}, 'PW : ' + pw + (priceTxt ? ': ' + priceTxt + ' jika di-ACC' : '')) : null,
        s.status === 'rejected' && s.reason ? h('p', { class: 'rw-bad' }, s.reason) : null),
      h('div', { class: 'rw-side' }, stPill(s.status),
        h('button', { class: 'rw-link', type: 'button', onclick: () => proses(s) }, 'Lihat proses', ic('chevron', 16))));

    function paint() {
      tabsH.replaceChildren(...[['all', 'Semua'], ['pending', 'Pending'], ['review', 'Di Cek'], ['captcha', 'Captcha'], ['accepted', 'Diterima'], ['rejected', 'Ditolak']]
        .filter(([k]) => k !== 'captcha' || count('captcha') || st.s === 'captcha')
        .map(([k, l]) => h('button', { type: 'button', class: 'seg-b', role: 'tab', 'aria-pressed': String(st.s === k), onclick: () => { st.s = k; ui.limit = PAGE; paint(); } }, k === 'all' ? l : l + ' (' + count(k) + ')')));
      rangeH.replaceChildren(...[['all', 'Semua'], ['today', 'Hari ini'], ['7', '7 Hari'], ['30', '30 Hari']]
        .map(([k, l]) => h('button', { type: 'button', class: 'seg-b', 'aria-pressed': String(st.range === k), onclick: () => { st.range = k; st.from = st.to = from.value = to.value = ''; ui.limit = PAGE; paint(); } }, l)));
      const q = st.q.trim().toLowerCase();
      const rows = mine.filter((s) => inRange(s) && (!q || s.gmail.includes(q)) && (st.s === 'all' || s.status === st.s)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const shown = rows.slice(0, ui.limit);
      if (!shown.length) return listH.replaceChildren(empty(mine.length ? 'Tidak ada Gmail yang cocok.' : 'Belum ada setoran.'));
      const out = [];
      for (const k of ORDER) {
        const g = shown.filter((s) => s.status === k);
        if (g.length) out.push(h('h3', { class: 'grp' }, RSTAT[k][0] + ' (' + rows.filter((s) => s.status === k).length + ')'), ...g.map(card));
      }
      if (rows.length > shown.length) out.push(h('div', { class: 'pager' }, h('button', { class: 'btn btn-sm', type: 'button', onclick: () => { ui.limit += PAGE; paint(); } }, 'Muat lebih banyak (' + (rows.length - shown.length) + ')')));
      listH.replaceChildren(...out);
    }
    paint();
    return h('section', { class: 'panel' }, search, tabsH, rangeH, dateBtn, dateBox, listH);
  }

  function blocked(kind, text) {
    return h('main', { class: 'auth', style: 'grid-template-columns:minmax(0,420px);justify-content:center' },
      h('div', { class: 'auth-box block-box' },
        h('div', { class: 'msg-icon' }, ic(kind === 'ban' ? 'ban' : 'wrench', 30)),
        h('h2', {}, kind === 'ban' ? 'Akun diblokir' : 'Sedang maintenance'),
        h('p', { class: 'lead', style: 'margin:8px 0 16px' }, text),
        h('button', { class: 'btn btn-block', type: 'button', onclick: () => attempt(leave) }, 'Keluar')));
  }

  /* ---------- saldo ---------- */
  function tabSaldo(user, data) {
    const pendingWd = data.wd.filter((w) => w.status === 'pending').reduce((n, w) => n + w.amount, 0);
    const enabled = Object.entries(data.settings.methods).filter(([, m]) => m.enabled);
    const myTx = data.tx.filter((t) => t.userId === user.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const myWd = data.wd.filter((w) => w.userId === user.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const minimum = enabled.length ? Math.min(...enabled.map(([, m]) => m.min)) : 0;

    return h('div', {},
      h('div', { class: 'balance' },
        h('div', {}, h('small', {}, 'Saldo saat ini'), h('strong', {}, rupiah(user.saldo)),
          pendingWd ? h('small', {}, 'Menunggu persetujuan penarikan: ' + rupiah(pendingWd)) : null),
        h('button', { class: 'btn', type: 'button', disabled: !enabled.length || user.saldo < minimum,
          title: !enabled.length ? 'Penarikan sedang ditutup' : user.saldo < minimum ? 'Saldo belum mencapai minimum ' + rupiah(minimum) : '',
          onclick: () => go('tarik') }, 'Tarik saldo')),
      h('h2', { class: 'section-title', style: 'margin-top:24px' }, 'Riwayat transaksi'),
      myTx.length
        ? h('div', { class: 'table-wrap' }, h('table', { class: 'stack' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Tanggal'), h('th', {}, 'Keterangan'), h('th', { class: 'num' }, 'Nominal'))),
          h('tbody', {}, myTx.slice(0, 50).map((t) => h('tr', {},
            h('td', { dataset: { label: 'Tanggal' } }, fmtDate(t.createdAt)),
            h('td', { dataset: { label: 'Keterangan' } }, t.note || (t.amount > 0 ? 'Saldo masuk' : 'Saldo keluar')),
            h('td', { class: 'num ' + (t.amount > 0 ? 'pos' : 'neg'), dataset: { label: 'Nominal' } }, (t.amount > 0 ? '+' : '−') + rupiah(Math.abs(t.amount)).replace('Rp ', 'Rp '))))))) 
        : h('div', { class: 'table-wrap' }, empty('Belum ada transaksi.')),
      h('h2', { class: 'section-title', style: 'margin-top:24px' }, 'Riwayat penarikan'),
      myWd.length
        ? h('div', { class: 'table-wrap' }, h('table', { class: 'stack' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Tanggal'), h('th', {}, 'Metode'), h('th', {}, 'Tujuan'), h('th', { class: 'num' }, 'Nominal'), h('th', {}, 'Status'), h('th', {}, ''))),
          h('tbody', {}, myWd.map((w) => h('tr', { class: 'row-click', onclick: () => wdDetail(w) },
            h('td', { dataset: { label: 'Tanggal' } }, fmtDate(w.createdAt)),
            h('td', { dataset: { label: 'Metode' } }, ewallet(w.method, S.methodName(w.method))),
            h('td', { dataset: { label: 'Tujuan' } }, w.number),
            h('td', { class: 'num', dataset: { label: 'Nominal' } }, rupiah(w.amount)),
            h('td', { dataset: { label: 'Status' } }, badge(w.status), w.note ? h('span', { class: 'sub' }, w.note) : null),
            h('td', { class: 'actions' }, h('button', { class: 'btn btn-sm', type: 'button', 'aria-label': 'Lihat rincian penarikan ' + rupiah(w.amount) }, 'Rincian')))))))
        : h('div', { class: 'table-wrap' }, empty('Belum ada penarikan.')));
  }

  /* ---------- rincian satu penarikan (klik baris di Riwayat penarikan) ---------- */
  function wdDetail(w) {
    const { icon } = ONEX.ui;
    const explain = {
      pending: 'Menunggu persetujuan owner. Saldo belum dipotong; dipotong saat penarikan disetujui.',
      approved: 'Disetujui owner. Saldo sudah dipotong sebesar ' + rupiah(w.amount) + '.',
      rejected: 'Ditolak owner. Saldo tidak terpotong.'
    }[w.status] || '';
    const copyBtn = (text, label, done) => h('button', { class: 'cp', type: 'button', 'aria-label': label, onclick: () => copy(text, done) }, icon('copy', 18));
    const row = (label, value) => h('div', { class: 'dl-row' }, h('dt', {}, label), h('dd', {}, value));
    modal('Rincian penarikan', (close) => h('div', { class: 'detail' },
      h('div', { class: 'detail-top' },
        badge(w.status),
        h('strong', { class: 'detail-amount' }, rupiah(w.amount)),
        explain ? h('p', { class: 'lead' }, explain) : null),
      h('dl', { class: 'dl' },
        row('Metode', ewallet(w.method, S.methodName(w.method))),
        row('Nomor tujuan', [w.number, copyBtn(w.number, 'Salin nomor tujuan', 'Nomor tujuan tersalin.')]),
        row('Nominal', rupiah(w.amount)),
        typeof w.fee === 'number' ? row('Biaya', rupiah(w.fee)) : null,
        row('Diajukan', fmtDate(w.createdAt)),
        row('Diproses', w.resolvedAt ? fmtDate(w.resolvedAt) : 'Belum diproses'),
        w.note ? row('Catatan owner', w.note) : null,
        row('ID permintaan', [h('span', { class: 'dl-id' }, w.id), copyBtn(w.id, 'Salin ID permintaan', 'ID tersalin.')])),
      h('div', { class: 'row row-end', style: 'margin-top:16px' }, h('button', { class: 'btn btn-primary', type: 'button', onclick: close }, 'Tutup'))));
  }

  /* ---------- tarik saldo (halaman sendiri) ---------- */
  function tabTarik(user, data) {
    const { icon } = ONEX.ui;
    const enabled = Object.entries(data.settings.methods).filter(([, m]) => m.enabled);
    const held = data.wd.filter((w) => w.status === 'pending').reduce((n, w) => n + w.amount, 0);
    if (!enabled.length) return h('div', { class: 'notice warn' }, 'Penarikan sedang ditutup oleh owner.');

    let savedNumber = '';
    try { savedNumber = localStorage.getItem('onex.wdnumber') || ''; } catch (e) { /* abaikan */ }
    if (!enabled.some(([k]) => k === ui.wdMethod)) ui.wdMethod = enabled[0][0];

    const method = { value: ui.wdMethod };
    const picker = h('div', { class: 'ew-picker', role: 'radiogroup', 'aria-label': 'Metode' }, enabled.map(([k]) => h('button', {
      type: 'button', class: 'ew-opt', role: 'radio', 'aria-checked': String(k === ui.wdMethod), 'aria-label': S.methodName(k), dataset: { key: k },
      onclick: () => { method.value = k; picker.querySelectorAll('.ew-opt').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.key === k))); sync(); }
    }, ewallet(k, S.methodName(k)))));
    const number = h('input', { type: 'text', name: 'number', inputMode: 'numeric', autocomplete: 'off', placeholder: '08xxxxxxxxxx', value: savedNumber });
    const amount = moneyInput({ name: 'amount', placeholder: 'Nominal (Rp)', 'aria-label': 'Nominal penarikan (Rp)' }, ui.wdAmount);
    const info = h('p', { class: 'field-hint' });
    const preview = h('div', { class: 'preview' });
    const fullBtn = h('button', { class: 'btn btn-primary btn-block', type: 'button' }, icon('download', 18), 'Tarik semua saldo');
    const manualBtn = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Tarik nominal ini');

    const cfgNow = () => data.settings.methods[method.value];
    const chip = (label, fn) => h('button', { class: 'chip', type: 'button', onclick: () => { setMoney(amount, fn()); ui.wdAmount = moneyValue(amount); } }, label);
    const cap = () => Math.min(cfgNow().max, user.saldo);

    const sync = () => {
      ui.wdMethod = method.value;
      const m = cfgNow();
      info.textContent = 'Min ' + rupiah(m.min) + ' · Maks ' + rupiah(m.max) + ' per permintaan · Biaya ' + rupiah(m.fee);
      const plan = S.planFullWithdraw(data, user.id, method.value);
      if (!plan.amounts.length) {
        preview.replaceChildren(h('p', {}, 'Saldo belum mencapai minimum ' + rupiah(m.min) + ' untuk ' + S.METHODS[method.value] + '.'));
        fullBtn.disabled = true;
      } else {
        preview.replaceChildren(...[
          h('strong', {}, rupiah(plan.total)),
          h('span', {}, plan.amounts.length > 1 ? ' dibagi ' + plan.amounts.length + ' permintaan (maks ' + rupiah(m.max) + ' tiap permintaan)' : ' dalam 1 permintaan'),
          plan.fee ? h('span', { class: 'sub' }, 'Total biaya ' + rupiah(plan.fee)) : null,
          plan.leftover ? h('span', { class: 'sub' }, 'Sisa ' + rupiah(plan.leftover) + ' tetap di saldo' + (plan.capped ? ' (melebihi batas ' + plan.amounts.length + ' permintaan sekaligus, tarik lagi setelahnya)' : ' (di bawah minimum)')) : null].filter(Boolean));
        fullBtn.disabled = false;
      }
    };
    amount.addEventListener('input', () => { ui.wdAmount = moneyValue(amount); });
    sync();

    const destination = () => {
      const n = number.value.replace(/[\s-]/g, '');
      if (!/^\d{8,16}$/.test(n)) throw new Error('Nomor tujuan harus 8–16 digit.');
      try { localStorage.setItem('onex.wdnumber', n); } catch (e) { /* abaikan */ }
      return n;
    };
    const finish = (text) => { ui.wdAmount = ''; flash(text, 'ok'); go('saldo'); };

    fullBtn.addEventListener('click', () => attempt(async () => {
      const dest = destination();
      const plan = S.planFullWithdraw(data, user.id, method.value);
      if (!plan.amounts.length) throw new Error('Saldo belum mencapai minimum.');
      const sure = await ONEX.ui.confirm({
        title: 'Tarik semua saldo?', icon: 'download', confirmText: 'Ya, tarik',
        message: 'Saldo dipotong setelah owner menyetujui penarikan.',
        details: [
          ['Metode', S.METHODS[method.value]], ['Nomor tujuan', dest], ['Total', rupiah(plan.total)],
          plan.amounts.length > 1 ? ['Dibagi jadi', plan.amounts.length + ' permintaan'] : null,
          plan.fee ? ['Total biaya', rupiah(plan.fee)] : null,
          plan.leftover ? ['Sisa saldo', rupiah(plan.leftover)] : null]
      });
      if (!sure) return;
      fullBtn.disabled = true;
      try { const n = await S.requestWithdrawMany(user.id, method.value, dest, plan.amounts); finish(n + ' permintaan penarikan dikirim (' + rupiah(plan.total) + ').'); }
      finally { fullBtn.disabled = false; }
    }));

    const manual = h('form', { onsubmit: (e) => {
      e.preventDefault();
      attempt(async () => {
        const dest = destination();
        manualBtn.disabled = true;
        try { await S.requestWithdraw(user.id, method.value, dest, moneyValue(amount)); finish('Permintaan penarikan dikirim.'); }
        finally { manualBtn.disabled = false; }
      });
    } },
      h('div', { class: 'chips' },
        chip('Min', () => cfgNow().min), chip('Setengah', () => Math.max(cfgNow().min, Math.min(cap(), Math.floor(user.saldo / 2)))), chip('Maks', cap)),
      amount, h('div', { class: 'row row-end', style: 'margin-top:12px' }, manualBtn));

    return h('div', { class: 'tarik' },
      h('section', { class: 'hero' },
        h('p', { class: 'hero-label' }, icon('wallet', 20), 'SALDO BISA DITARIK'),
        h('strong', { class: 'hero-amount' }, rupiah(user.saldo)),
        h('p', { class: 'hero-sub' }, held ? 'Menunggu persetujuan: ' + rupiah(held) : 'Tidak ada penarikan tertunda')),
      h('section', { class: 'panel' },
        h('h2', {}, 'Tujuan penarikan'),
        h('p', { class: 'lead' }, 'Pilih e-wallet dan isi nomor tujuan.'),
        h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Metode'), picker), field('Nomor tujuan', number), info),
      h('section', { class: 'panel' },
        h('h2', {}, 'Penarikan lebih'),
        h('p', { class: 'lead' }, 'Tarik dengan nominal yang kamu tentukan sendiri.'),
        manual),
      h('section', { class: 'panel panel-accent' },
        h('h2', {}, 'Penarikan auto full'),
        h('p', { class: 'lead' }, 'Tarik seluruh saldo sekali ketuk. Bila melebihi batas maksimum, otomatis dibagi beberapa permintaan.'),
        preview, fullBtn));
  }

  /* ---------- picu "backend ringan" saat index dibuka ----------
     POST /api/tick (Cloudflare Pages Function) menjalankan auto ACC + bonus undangan di server, dibatasi 1x/60 dtk.
     Bila fungsinya belum dipasang (404) atau gagal, berhenti diam-diam; dashboard owner tetap jadi cadangan. */
  let tickOff = false;
  async function pingTick() {
    if (tickOff || document.hidden) return;
    try { const r = await fetch('/api/tick', { method: 'POST', cache: 'no-store' }); if (r.status === 404 || r.status === 503) tickOff = true; } catch (e) { /* abaikan */ }
  }
  pingTick();
  setInterval(pingTick, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pingTick(); });

  /* ---------- mulai ---------- */
  render();
  S.onAuth(async (fbUser) => {
    ui.booting = false;
    if (!fbUser) { S.stopListening(); render(); return; }
    try {
      await S.ensureUser(fbUser);
      S.listenUser(fbUser.uid, scheduleRender, (e) => toast(e.message, 'bad'));
      setTimeout(sweepMine, 6000);
    } catch (e) {
      toast(e.message, 'bad');
    }
    render();
  });
})();
