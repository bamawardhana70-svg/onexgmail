'use strict';
/* Logika otomatis ONEX di server (Admin SDK, tidak kena aturan keamanan).
   Padanan dari js/store.js (autoAcc*, checkAssigned, expireAssigned) dan js/owner.js (boardPayload). */
const crypto = require('crypto');
const { FieldValue } = require('firebase-admin/firestore');

const iso = (ms) => new Date(ms === undefined ? Date.now() : ms).toISOString();
const sha = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');
const HOUR = 3600000;

/* ---------- auto ACC: Ditinjau -> Diterima setelah 24-30 jam ---------- */
const AUTO_ACC_MIN_H = 24;
const AUTO_ACC_MAX_H = 30;
const AUTO_ACC_BATCH_MS = HOUR;

function autoAccDelayMs(sub) {
  const hex = sha(String(sub.key || sub.id || '')).slice(0, 8);
  const frac = (parseInt(hex, 16) % 10000) / 10000;
  return Math.round((AUTO_ACC_MIN_H + frac * (AUTO_ACC_MAX_H - AUTO_ACC_MIN_H)) * HOUR);
}

/** subs: semua setoran SATU penyetor. Mengembalikan Map(id -> waktu ms auto ACC) untuk yang berstatus review. */
function autoAccTimes(subs) {
  const map = new Map();
  const list = subs.filter((x) => !x.auto && !x.released)
    .sort((p, q) => Date.parse(p.createdAt || '') - Date.parse(q.createdAt || '') || String(p.key).localeCompare(String(q.key)));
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
  return map;
}

async function acceptOne(db, id, price, nowMs, ref) {
  ref = ref || { on: false, gmail: 0 };
  return db.runTransaction(async (tx) => {
    const ref0 = db.collection('subs').doc(id);
    const snap = await tx.get(ref0);
    if (!snap.exists) return false;
    const s = snap.data();
    if (s.status !== 'review' || s.auto || s.released) return false;
    const uref = db.collection('users').doc(s.userId);
    const usnap = await tx.get(uref);
    if (!usnap.exists) return false;
    const diff = price - (Number(s.credited) || 0);
    const t = iso(nowMs);
    // Bonus pengundang (sekali per Gmail). Semua pembacaan dilakukan sebelum penulisan.
    const inviterId = usnap.data().referredBy;
    let refPay = 0;
    if (ref.on && ref.gmail > 0 && inviterId && inviterId !== s.userId && usnap.data().refPaid !== 'skip' && !(Number(s.refCredited) > 0)) {
      const isnap = await tx.get(db.collection('users').doc(inviterId));
      if (isnap.exists) refPay = ref.gmail;
    }
    tx.update(ref0, { status: 'accepted', reason: '', reviewedAt: t, credited: price, ...(refPay ? { refCredited: refPay } : {}) });
    if (refPay) {
      tx.update(db.collection('users').doc(inviterId), { saldo: FieldValue.increment(refPay) });
      tx.set(db.collection('tx').doc(), {
        userId: inviterId, type: 'credit', amount: refPay, ref: 'gmail',
        note: 'Bonus undangan: Gmail ' + String(usnap.data().name || 'teman').slice(0, 30) + ' diterima',
        by: 'auto', createdAt: t
      });
    }
    if (diff) {
      tx.update(uref, { saldo: FieldValue.increment(diff) });
      tx.set(db.collection('tx').doc(), {
        userId: s.userId, type: diff > 0 ? 'credit' : 'debit', amount: diff,
        note: 'Gmail diterima otomatis (Ditinjau lewat 24-30 jam): ' + String(s.gmail || '').slice(0, 80),
        by: 'auto', createdAt: t
      });
    }
    return true;
  });
}

async function runAutoAcc(db, nowMs) {
  const cfgSnap = await db.collection('settings').doc('main').get();
  const cfg = cfgSnap.exists ? cfgSnap.data() : {};
  if (cfg.autoAcc === false) return 0;
  const price = Math.trunc(Number(cfg.price)) || 0;
  if (price <= 0) return 0;
  const refCfg = { on: cfg.refEnabled !== false, gmail: Math.max(0, Math.trunc(Number(cfg.refGmail)) || 0) };

  const rev = await db.collection('subs').where('status', '==', 'review').get();
  const cutoff = nowMs - AUTO_ACC_MIN_H * HOUR;
  // Setoran yang baru Ditinjau < 24 jam lalu mustahil jatuh tempo; lewati penyetornya.
  const users = new Set();
  rev.docs.forEach((d) => {
    const s = d.data();
    if (s.auto || s.released) return;
    const r = Date.parse(s.reviewedAt || '');
    if (Number.isFinite(r) && r <= cutoff) users.add(s.userId);
  });
  let done = 0;
  for (const uid of users) {
    const all = (await db.collection('subs').where('userId', '==', uid).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
    for (const [id, at] of autoAccTimes(all)) {
      if (at <= nowMs && (await acceptOne(db, id, price, nowMs, refCfg))) done++;
    }
  }
  return done;
}

/* ---------- undang teman: bonus per teman yang daftar (padanan S.payInviteBonuses di js/store.js) ---------- */
async function runInviteBonuses(db, nowMs) {
  const cfgSnap = await db.collection('settings').doc('main').get();
  const cfg = cfgSnap.exists ? cfgSnap.data() : {};
  if (cfg.refEnabled === false) return 0;
  const amount = Math.max(0, Math.trunc(Number(cfg.refInvite)) || 0);
  if (amount <= 0) return 0;
  const snap = await db.collection('users').where('referredBy', '>', '').get();
  let paid = 0;
  for (const d of snap.docs) {
    const u = d.data();
    if (!u.wa || !u.ip || u.refPaid || u.referredBy === d.id) continue;
    const ok = await db.runTransaction(async (tx) => {
      const fRef = db.collection('users').doc(d.id);
      const iRef = db.collection('users').doc(u.referredBy);
      const [fs, is] = await Promise.all([tx.get(fRef), tx.get(iRef)]);
      if (!fs.exists || !is.exists || fs.data().refPaid) return false;
      const inv = is.data();
      if (!inv.ip) return false; // sidik IP pengundang belum ada: tunda
      const dup = await tx.get(db.collection('users').where('referredBy', '==', u.referredBy).where('refPaid', '==', true).where('ip', '==', u.ip).limit(1));
      const why = inv.banned ? 'banned' : (inv.wa && inv.wa === u.wa) ? 'wa' : (inv.email && inv.email === u.email) ? 'email' : (inv.ip === u.ip) ? 'ip' : !dup.empty ? 'ip-dup' : '';
      if (why) { tx.update(fRef, { refPaid: 'skip', refSkip: why }); return false; }
      const t = iso(nowMs);
      tx.update(fRef, { refPaid: true, refPaidAt: t });
      tx.update(iRef, { saldo: FieldValue.increment(amount) });
      tx.set(db.collection('tx').doc(), {
        userId: u.referredBy, type: 'credit', amount, ref: 'invite',
        note: 'Bonus undangan: ' + String(u.name || 'teman').slice(0, 30) + ' bergabung', by: 'auto', createdAt: t
      });
      return true;
    });
    if (ok) paid++;
  }
  return paid;
}

/* ---------- auto cek Gmail yang dibagikan + batas 1 jam (kembali ke stok) ---------- */
const CLAIM_TTL_MS = HOUR;
const CHECK_CAP = 300;

async function releaseOne(db, p) {
  return db.runTransaction(async (tx) => {
    const ref = db.collection('pool').doc(p.id);
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    const d = snap.data();
    if (d.assignedTo !== p.assignedTo || d.assignedAt !== p.assignedAt || d.created) return false;
    tx.update(ref, { assignedTo: null, assignedAt: null });
    return true;
  });
}

async function runPoolSweep(db, checkGmails, nowMs) {
  const snap = await db.collection('pool').where('assignedTo', '!=', null).get();
  let pool = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((p) => !p.created);
  if (!pool.length) return { made: 0, released: 0, checked: 0 };

  // Sudah disetor = ada setoran dengan id sama dengan kunci Gmail (bukan catatan auto / released).
  const submitted = new Set();
  for (let i = 0; i < pool.length; i += 300) {
    const part = pool.slice(i, i + 300);
    const snaps = await db.getAll(...part.map((p) => db.collection('subs').doc(p.key)));
    snaps.forEach((s, k) => { if (s.exists) { const v = s.data(); if (!v.auto && !v.released) submitted.add(part[k].key); } });
  }
  pool = pool.filter((p) => !submitted.has(p.key))
    .sort((a, b) => String(a.assignedAt || '').localeCompare(String(b.assignedAt || '')))
    .slice(0, CHECK_CAP);
  if (!pool.length) return { made: 0, released: 0, checked: 0 };

  const verdict = await checkGmails(pool.map((p) => p.gmail), { detailed: true });
  const due = (p) => { const t = Date.parse(p.assignedAt || ''); return Number.isFinite(t) && t + CLAIM_TTL_MS <= nowMs; };
  // Sudah dibuat penyetor (Live / Verify) -> kunci. Disabled hanya dianggap dibuat bila waktunya sudah habis.
  const made = pool.filter((p) => { const v = verdict.get(p.gmail); return v === 'live' || v === 'verify' || (v === 'disabled' && due(p)); });
  if (made.length) {
    for (let i = 0; i < made.length; i += 400) {
      const b = db.batch();
      made.slice(i, i + 400).forEach((p) => b.update(db.collection('pool').doc(p.id), { created: true, createdSeenAt: iso(nowMs) }));
      await b.commit();
    }
  }
  // Lewat 1 jam + checker memastikan BELUM terdaftar -> kembali ke stok. Selain itu dibiarkan.
  let released = 0;
  for (const p of pool.filter((x) => due(x) && verdict.get(x.gmail) === 'unregistered')) {
    try { if (await releaseOne(db, p)) released++; } catch (e) { /* coba lagi di putaran berikutnya */ }
  }
  return { made: made.length, released, checked: pool.length };
}

/* ---------- peringkat mingguan (zona waktu Asia/Jakarta, UTC+7 tanpa DST) ---------- */
const TZ_MS = 7 * HOUR;
const DAY = 24 * HOUR;
function weekBounds(off, nowMs) {
  const local = nowMs + TZ_MS;
  const dayStart = Math.floor(local / DAY) * DAY;
  const dow = (new Date(local).getUTCDay() + 6) % 7; // Senin = 0
  const st = dayStart - dow * DAY + off * 7 * DAY - TZ_MS;
  return { st, en: st + 7 * DAY };
}
const dayKey = (utcMs) => new Date(utcMs + TZ_MS).toISOString().slice(0, 10);

/** subs, tx = dokumen yang sudah diambil; users = Map(id -> data). Mengembalikan payload board/main. */
function boardCompute(subs, tx, users, nowMs) {
  const mk = (off) => {
    const { st, en } = weekBounds(off, nowMs);
    const m = new Map();
    const row = (id) => { let r = m.get(id); if (!r) { r = { id, stor: 0, acc: 0, credit: 0 }; m.set(id, r); } return r; };
    for (const x of subs) {
      if (x.auto) continue;
      const t = Date.parse(x.createdAt || '');
      if (!(t >= st && t < en)) continue;
      if (x.status === 'rejected') continue;
      const r = row(x.userId); r.stor++; if (x.status === 'accepted') r.acc++;
    }
    for (const t of tx) {
      if (!(t.amount > 0)) continue;
      const ts = Date.parse(t.createdAt || '');
      if (!(ts >= st && ts < en)) continue;
      if (m.has(t.userId)) m.get(t.userId).credit += t.amount;
    }
    const nameOf = (id) => String((users.get(id) || {}).name || 'Penyetor').slice(0, 30);
    const rows = [...m.values()].filter((r) => r.stor > 0 && users.has(r.id))
      .sort((a, b) => b.stor - a.stor || b.acc - a.acc || b.credit - a.credit || nameOf(a.id).localeCompare(nameOf(b.id)))
      .slice(0, 25).map((r) => { const th = String((users.get(r.id) || {}).thumb || ''); return { id: r.id, name: nameOf(r.id), stor: r.stor, acc: r.acc, ph: /^data:image\/jpeg;base64,/.test(th) && th.length <= 6000 ? th : '' }; });
    return { start: dayKey(st), end: dayKey(en - DAY), rows };
  };
  return { weeks: { cur: mk(0), prev: mk(-1) } };
}

async function aggCount(q) { const s = await q.count().get(); return s.data().count; }

/** Sidik jari murah (query count) -> hanya hitung ulang peringkat bila ada perubahan. */
async function boardFingerprint(db, nowMs) {
  const from = iso(weekBounds(-1, nowMs).st);
  const subs = db.collection('subs');
  const parts = await Promise.all([
    aggCount(subs.where('createdAt', '>=', from)),
    aggCount(subs.where('status', '==', 'accepted')),
    aggCount(subs.where('status', '==', 'rejected')),
    aggCount(db.collection('tx').where('createdAt', '>=', from))
  ]);
  return parts.join('|');
}

async function runBoard(db, state, nowMs) {
  let fp = '';
  try { fp = await boardFingerprint(db, nowMs); } catch (e) { fp = ''; }
  if (fp && fp === state.boardFp) return { changed: false, fp };

  const from = iso(weekBounds(-1, nowMs).st);
  const [subSnap, txSnap] = await Promise.all([
    db.collection('subs').where('createdAt', '>=', from).get(),
    db.collection('tx').where('createdAt', '>=', from).get()
  ]);
  const subs = subSnap.docs.map((d) => d.data());
  const tx = txSnap.docs.map((d) => d.data());
  const ids = [...new Set(subs.filter((s) => !s.auto && s.status !== 'rejected').map((s) => s.userId))];
  const users = new Map();
  for (let i = 0; i < ids.length; i += 300) {
    const snaps = await db.getAll(...ids.slice(i, i + 300).map((id) => db.collection('users').doc(id)));
    snaps.forEach((s) => { if (s.exists) users.set(s.id, s.data()); });
  }
  const payload = boardCompute(subs, tx, users, nowMs);
  const cur = await db.collection('board').doc('main').get();
  const same = cur.exists && JSON.stringify((cur.data() || {}).weeks) === JSON.stringify(payload.weeks);
  if (!same) await db.collection('board').doc('main').set({ ...payload, updatedAt: iso(nowMs) });
  return { changed: !same, fp };
}

module.exports = { runInviteBonuses, autoAccTimes, autoAccDelayMs, runAutoAcc, runPoolSweep, runBoard, boardCompute, weekBounds, dayKey, acceptOne, CLAIM_TTL_MS };
