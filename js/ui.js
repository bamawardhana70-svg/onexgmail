(function () {
  'use strict';

  /** Pembuat elemen DOM. Teks selalu lewat textContent, jadi aman dari XSS. */
  function h(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value == null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'dataset') Object.assign(node.dataset, value);
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
      else if (key in node && key !== 'list') node[key] = value;
      else node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat(Infinity)) {
      if (child == null || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  const rupiah = (n) => 'Rp ' + Number(n || 0).toLocaleString('id-ID');
  /* ---------- input nominal: 1000 → 1.000 otomatis (format id-ID) ---------- */
  const moneyValue = (input) => input.value.replace(/\D/g, '');
  const formatMoney = (digits) => (digits ? Number(digits).toLocaleString('id-ID') : '');
  function setMoney(input, value) {
    input.value = formatMoney(String(value ?? '').replace(/\D/g, '').replace(/^0+(?=\d)/, ''));
  }
  /** Kolom nominal berupa teks (type=number tidak bisa diberi pemisah ribuan). Nilai angka diambil lewat moneyValue(). */
  function moneyInput(attrs, initial) {
    const input = h('input', { type: 'text', inputMode: 'numeric', autocomplete: 'off', ...attrs });
    setMoney(input, initial);
    input.addEventListener('input', () => {
      // Jaga posisi kursor: hitung jumlah digit di kiri kursor, lalu cari posisi yang sama setelah diformat.
      const caret = input.selectionStart ?? input.value.length;
      const digitsLeft = input.value.slice(0, caret).replace(/\D/g, '').length;
      setMoney(input, input.value);
      let pos = 0;
      for (let seen = 0; pos < input.value.length && seen < digitsLeft; pos++) if (/\d/.test(input.value[pos])) seen++;
      input.setSelectionRange(pos, pos);
    });
    return input;
  }
  const fmtDate = (iso) => {
    if (!iso) return '-';
    return new Date(iso).toLocaleString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  };

  const STATUS = {
    pending: ['Menunggu', 'warn'],
    accepted: ['Diterima', 'ok'],
    rejected: ['Ditolak', 'bad'],
    approved: ['Disetujui', 'ok'],
    review: ['Ditinjau', 'info'],
    captcha: ['Captcha', 'cap']
  };
  const badge = (status) => {
    const [label, tone] = STATUS[status] || [status, 'warn'];
    return h('span', { class: 'badge badge-' + tone }, label);
  };

  /* ---------- notifikasi (toast) ----------
     Kartu kaca di atas layar (tidak menabrak navigasi bawah), ikon status, judul + pesan,
     tombol tutup, bar waktu, geser untuk menutup, jeda saat disentuh, maksimal 3 tumpuk. */
  const TOAST_META = {
    ok:   { title: 'Berhasil',  svg: '<path d="M20 6 9 17l-5-5"/>' },
    bad:  { title: 'Gagal',     svg: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>' },
    warn: { title: 'Perhatian', svg: '<path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/>' },
    info: { title: 'Info',      svg: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>' }
  };
  const TOAST_MAX = 3;

  function toastStack() {
    let stack = document.getElementById('toasts');
    if (!stack) {
      stack = h('div', { id: 'toasts', role: 'region', 'aria-label': 'Notifikasi' });
      try { stack.setAttribute('popover', 'manual'); } catch (e) { /* abaikan */ }
      document.body.append(stack);
    }
    return stack;
  }

  function dismissToast(node) {
    if (!node || node.dataset.leaving) return;
    node.dataset.leaving = '1';
    clearTimeout(node._timer);
    node.classList.add('leaving');
    const remove = () => node.remove();
    node.addEventListener('animationend', remove, { once: true });
    setTimeout(remove, 400);
  }

  /** toast(pesan, jenis, { title, duration }) — jenis: ok | bad | warn | info. */
  function toast(message, kind, opts) {
    const tone = TOAST_META[kind] ? kind : 'info';
    const meta = TOAST_META[tone];
    const text = String(message == null ? '' : message);
    if (!text) return null;
    const stack = toastStack();

    // pesan yang sama masih tampil: segarkan saja, jangan menumpuk.
    const dup = [...stack.children].find((n) => !n.dataset.leaving && n.dataset.key === tone + '|' + text);
    if (dup) { dup.classList.remove('bump'); void dup.offsetWidth; dup.classList.add('bump'); dup._start(); return dup; }

    const live = [...stack.children].filter((n) => !n.dataset.leaving);
    while (live.length >= TOAST_MAX) dismissToast(live.shift());

    const duration = (opts && opts.duration) || Math.min(9000, 3200 + text.length * 45) + (tone === 'bad' ? 1200 : 0);
    const icon = h('span', { class: 'toast-ico', 'aria-hidden': 'true' });
    icon.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">' + meta.svg + '</svg>';
    const bar = h('span', { class: 'toast-bar', 'aria-hidden': 'true' });
    const closeBtn = h('button', { type: 'button', class: 'toast-x', 'aria-label': 'Tutup notifikasi' }, '×');
    const node = h('div', { class: 'toast toast-' + tone, role: tone === 'bad' ? 'alert' : 'status', dataset: { key: tone + '|' + text } },
      icon,
      h('div', { class: 'toast-body' }, h('strong', { class: 'toast-title' }, (opts && opts.title) || meta.title), h('span', { class: 'toast-msg' }, text)),
      closeBtn, bar);

    // timer + jeda saat disentuh / diarahkan
    let remaining = duration, startedAt = 0;
    node._start = () => {
      clearTimeout(node._timer);
      remaining = duration;
      bar.style.animation = 'none'; void bar.offsetWidth;
      bar.style.animation = 'toast-bar ' + duration + 'ms linear forwards';
      bar.style.animationPlayState = 'running';
      startedAt = Date.now();
      node._timer = setTimeout(() => dismissToast(node), remaining);
    };
    const pause = () => { clearTimeout(node._timer); remaining -= Date.now() - startedAt; bar.style.animationPlayState = 'paused'; };
    const resume = () => { startedAt = Date.now(); bar.style.animationPlayState = 'running'; node._timer = setTimeout(() => dismissToast(node), Math.max(1200, remaining)); };
    node.addEventListener('mouseenter', pause);
    node.addEventListener('mouseleave', resume);
    closeBtn.addEventListener('click', () => dismissToast(node));

    // geser (ke atas / samping) untuk menutup
    let sx = 0, sy = 0, dragging = false;
    node.addEventListener('pointerdown', (e) => {
      if (e.target === closeBtn) return;
      dragging = true; sx = e.clientX; sy = e.clientY; node.style.transition = 'none'; pause();
      try { node.setPointerCapture(e.pointerId); } catch (x) { /* abaikan */ }
    });
    node.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - sx, dy = Math.min(0, e.clientY - sy);
      node.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
      node.style.opacity = String(Math.max(.2, 1 - Math.max(Math.abs(dx) / 220, Math.abs(dy) / 90)));
    });
    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      const dx = e.clientX - sx, dy = e.clientY - sy;
      node.style.transition = '';
      if (Math.abs(dx) > 80 || dy < -36) { dismissToast(node); return; }
      node.style.transform = ''; node.style.opacity = ''; resume();
    };
    node.addEventListener('pointerup', endDrag);
    node.addEventListener('pointercancel', endDrag);

    stack.append(node);
    // naikkan ke top layer agar tetap di atas dialog yang sedang terbuka
    try { if (stack.hidePopover && stack.matches(':popover-open')) stack.hidePopover(); if (stack.showPopover) stack.showPopover(); } catch (e) { /* abaikan */ }
    node._start();
    return node;
  }

  async function copy(text, okMessage) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (e) {
      const area = h('textarea', { value: text, style: 'position:fixed;opacity:0' });
      document.body.append(area);
      area.select();
      const done = document.execCommand('copy');
      area.remove();
      if (!done) return toast('Salin gagal. Salin manual dari daftar.', 'bad');
    }
    toast(okMessage || 'Tersalin.', 'ok');
  }

  function download(filename, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type: type || 'text/plain' }));
    const a = h('a', { href: url, download: filename });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /** Dialog modal. build(close) mengembalikan isi dialog. */
  function modal(title, build, opts) {
    const dialog = h('dialog', { class: 'modal' + (opts && opts.wide ? ' modal-wide' : '') });
    // onClose dipanggil sekali, apa pun cara ditutupnya (tombol, klik latar, Esc).
    let finished = false;
    const finish = () => { if (!finished) { finished = true; if (opts && opts.onClose) opts.onClose(); } };
    const close = () => { dialog.close(); dialog.remove(); finish(); };
    dialog.append(
      h('header', { class: 'modal-head' },
        h('h2', {}, title),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Tutup', onclick: close }, '×')),
      h('div', { class: 'modal-body' }, build(close))
    );
    dialog.addEventListener('cancel', () => { dialog.remove(); finish(); });
    dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });
    document.body.append(dialog);
    dialog.showModal();
    return close;
  }

  /** Dialog konfirmasi (pengganti window.confirm). Mengembalikan Promise<boolean>.
     opts: { title, message, details: [[label, nilai]], confirmText, cancelText, danger, icon }. Esc, klik latar, atau Batal = false. */
  function confirmDialog(opts) {
    const o = typeof opts === 'string' ? { message: opts } : opts || {};
    const titleId = 'cf-' + Math.random().toString(36).slice(2, 8);
    const details = (o.details || []).filter(Boolean);
    return new Promise((resolve) => {
      let settled = false;
      const dialog = h('dialog', { class: 'modal modal-confirm', 'aria-labelledby': titleId });
      const done = (value) => {
        if (settled) return;
        settled = true;
        dialog.close();
        dialog.remove();
        resolve(value);
      };
      const cancel = h('button', { class: 'btn', type: 'button', onclick: () => done(false) }, o.cancelText || 'Batal');
      const ok = h('button', { class: 'btn ' + (o.danger ? 'btn-danger-solid' : 'btn-primary'), type: 'button', onclick: () => done(true) }, o.confirmText || 'Ya, lanjut');
      const ico = h('span', { class: 'confirm-ico' + (o.danger ? ' is-danger' : ''), 'aria-hidden': 'true' });
      ico.append(icon(o.icon || (o.danger ? 'alert' : 'check'), 24));
      dialog.append(h('div', { class: 'modal-body confirm-body' },
        ico,
        h('h2', { class: 'confirm-title', id: titleId }, o.title || 'Konfirmasi'),
        o.message ? h('p', { class: 'confirm-msg' }, o.message) : null,
        details.length ? h('dl', { class: 'dl' }, details.map(([label, value]) => h('div', { class: 'dl-row' }, h('dt', {}, label), h('dd', {}, value)))) : null,
        h('div', { class: 'confirm-actions' }, cancel, ok)));
      dialog.addEventListener('cancel', (e) => { e.preventDefault(); done(false); });
      dialog.addEventListener('click', (e) => { if (e.target === dialog) done(false); });
      document.body.append(dialog);
      dialog.showModal();
      (o.danger ? cancel : ok).focus(); // aksi merusak: fokus awal di Batal
    });
  }

  function field(label, input, hint) {
    return h('label', { class: 'field' },
      h('span', { class: 'field-label' }, label),
      input,
      hint ? h('span', { class: 'field-hint' }, hint) : null);
  }

  function tabs(items, active, onChange) {
    return h('nav', { class: 'tabs', role: 'tablist' },
      items.map(([id, label, count]) => h('button', {
        type: 'button', role: 'tab', class: 'tab', 'aria-selected': String(id === active),
        onclick: () => onChange(id)
      }, label, count != null ? h('span', { class: 'tab-count' }, count) : null)));
  }

  const empty = (text) => h('p', { class: 'empty' }, text);

  /** Jalankan aksi (boleh async); tampilkan pesan error sebagai toast. */
  async function attempt(fn) {
    try { return await fn(); } catch (e) { toast((e && e.message) || 'Terjadi kesalahan.', 'bad'); return undefined; }
  }

  const GOOGLE_SVG = '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.5 5.8c4.4-4.1 7.1-10.1 7.1-17.5z"/><path fill="#FBBC05" d="M10.5 28.7A14.5 14.5 0 0 1 9.5 24c0-1.6.3-3.2.8-4.7l-7.9-6.1A24 24 0 0 0 0 24c0 3.9.9 7.5 2.6 10.8l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.9 2.3-8.4 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z"/></svg>';
  function googleButton(label, onclick) {
    const btn = h('button', { class: 'btn btn-google btn-block', type: 'button', onclick });
    btn.innerHTML = GOOGLE_SVG;
    btn.append(document.createTextNode(label));
    return btn;
  }


  /* Ikon garis (gaya Lucide), dipakai di dashboard. */
  const ICONS = {
    trophy: '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>',
    send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
    history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
    wallet: '<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
    home: '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    user: '<circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/>',
    key: '<path d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.3-2.3a1 1 0 0 0 0-1.4L19 4"/><path d="m21 2-9.6 9.6"/><circle cx="7.5" cy="15.5" r="5.5"/>',
    mail: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
    check: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    x: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
    layers: '<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
    chevron: '<path d="m9 18 6-6-6-6"/>',
    menu: '<path d="M4 7h16"/><path d="M4 12h16"/><path d="M4 17h10"/>',
    close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>'
,
    copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    calendar: '<rect width="18" height="18" x="3" y="4" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
    moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
    monitor: '<rect width="20" height="14" x="2" y="3" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/>',
    wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94z"/>',
    zap: '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>',
    sparkles: '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/><path d="M4 17v2"/><path d="M5 18H3"/>',
    rocket: '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>',
    banknote: '<rect width="20" height="12" x="2" y="6" rx="2"/><circle cx="12" cy="12" r="2"/><path d="M6 12h.01M18 12h.01"/>',
    timer: '<path d="M10 2h4"/><path d="m12 14 3-3"/><circle cx="12" cy="14" r="8"/>',
    userPlus: '<path d="M2 21a8 8 0 0 1 13.292-6"/><circle cx="10" cy="8" r="5"/><path d="M19 16v6"/><path d="M22 19h-6"/>',
    gift: '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13"/><path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5"/>',
    chevronLeft: '<path d="m15 18-6-6 6-6"/>',
    refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
    server: '<rect width="20" height="8" x="2" y="2" rx="2"/><rect width="20" height="8" x="2" y="14" rx="2"/><path d="M6 6h.01"/><path d="M6 18h.01"/>'
  };
  function icon(name, size) {
    const span = h('span', { class: 'ico', 'aria-hidden': 'true' });
    span.innerHTML = '<svg viewBox="0 0 24 24" width="' + (size || 24) + '" height="' + (size || 24) + '" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' + (ICONS[name] || '') + '</svg>';
    return span;
  }

  /** Logo WhatsApp (merek, bukan bagian set ikon garis). badge=true: lingkaran hijau dengan logo putih. */
  const WA_PATH = 'M17.47 14.38c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.16-.17.2-.35.22-.65.07-.3-.15-1.26-.46-2.4-1.48-.89-.8-1.49-1.77-1.66-2.07-.17-.3-.02-.46.13-.61.14-.13.3-.35.45-.52.15-.18.2-.3.3-.5.1-.2.05-.38-.02-.53-.08-.15-.67-1.62-.92-2.2-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.8.37-.27.3-1.04 1.02-1.04 2.48s1.07 2.87 1.22 3.07c.15.2 2.1 3.2 5.08 4.48.71.3 1.26.49 1.7.63.71.23 1.36.2 1.87.12.57-.08 1.76-.72 2-1.41.25-.7.25-1.29.17-1.41-.07-.13-.27-.2-.57-.35M12.05 21.78a9.87 9.87 0 0 1-5.03-1.38l-.36-.21-3.74.98 1-3.65-.24-.37a9.86 9.86 0 0 1-1.51-5.26c0-5.45 4.44-9.88 9.89-9.88 2.64 0 5.12 1.03 6.99 2.9a9.82 9.82 0 0 1 2.89 6.99c0 5.45-4.44 9.88-9.89 9.88m8.41-18.3A11.8 11.8 0 0 0 12.05 0C5.5 0 .16 5.34.16 11.9c0 2.1.55 4.14 1.59 5.95L.06 24l6.3-1.65a11.9 11.9 0 0 0 5.69 1.45c6.55 0 11.89-5.34 11.89-11.9 0-3.18-1.24-6.17-3.48-8.41';
  function whatsapp(size, badge) {
    const px = size || 24;
    const span = h('span', { class: badge ? 'wa-badge' : 'wa-glyph', 'aria-hidden': 'true', style: badge ? 'width:' + px + 'px;height:' + px + 'px' : null });
    const inner = badge ? Math.round(px * 0.58) : px;
    span.innerHTML = '<svg viewBox="0 0 24 24" width="' + inner + '" height="' + inner + '" fill="currentColor"><path d="' + WA_PATH + '"/></svg>';
    return span;
  }

  /** Logo e-wallet (images/ewallet/*.png); metode tanpa logo tampil sebagai teks. */
  const EW_LOGOS = { dana: 'images/ewallet/dana.png', gopay: 'images/ewallet/gopay.png', shopeepay: 'images/ewallet/shopeepay.png', linkaja: 'images/ewallet/linkaja.png' };
  function ewallet(key, name) {
    return EW_LOGOS[key]
      ? h('img', { class: 'ew-logo ew-' + key, src: EW_LOGOS[key], alt: name || key })
      : h('span', { class: 'ew-text' }, name || String(key || '').toUpperCase());
  }

  /** Logo ONEX (images/onex-wordmark.png, latar transparan). Ukuran diatur CSS lewat kelas logo-sm / logo-lg. */
  const logo = (extra) => h('img', { class: 'logo-img' + (extra ? ' ' + extra : ''), src: 'images/onex-wordmark.png', alt: 'ONEX', width: 720, height: 211 });

  window.ONEX = window.ONEX || {};
  window.ONEX.ui = { h, rupiah, moneyInput, moneyValue, setMoney, fmtDate, badge, toast, copy, download, modal, confirm: confirmDialog, field, tabs, empty, attempt, googleButton, icon, whatsapp, ewallet, logo };
})();
