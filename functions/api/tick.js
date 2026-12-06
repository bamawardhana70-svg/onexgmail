/* ONEX — "backend ringan" di Cloudflare Pages Functions, dipicu saat index.html dibuka.
   Menjalankan tugas yang butuh hak owner TANPA membuka izin di browser penyetor:
     1) auto ACC setoran Ditinjau (24-30 jam) + saldo + bonus Gmail untuk pengundang
     2) bonus undang teman (teman daftar + WhatsApp + sidik IP berbeda)
   Memakai akun layanan Firebase lewat REST (melewati aturan keamanan), jadi kuncinya HARUS rahasia:
   simpan di Cloudflare Pages > Settings > Variables and Secrets sebagai FIREBASE_SERVICE_ACCOUNT (isi JSON akun layanan).
   Dibatasi 1 eksekusi tiap 60 detik (kunci di settings/edge); tugas bonus undangan tiap 3 menit.
   Detak jantung ditulis ke settings/edge; dashboard owner membacanya dan tidak menjalankan tugas yang sama
   di browser selama aktif. Tugas lain (auto cek stok, batas 1 jam, peringkat) tetap di dashboard owner / backend/. */

import { SA } from '../_sa.js';

const HOUR = 3600000;
const LOCK_MS = 60000;
const INVITE_EVERY_MS = 180000;
const enc = new TextEncoder();
const iso = (ms) => new Date(ms).toISOString();

/* ---------- Auth Google (JWT RS256 -> access token) ---------- */
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
let tokenCache = { value: '', exp: 0 };
async function accessToken(sa) {
  if (tokenCache.value && Date.now() < tokenCache.exp - 60000) return tokenCache.value;
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const body = b64u(enc.encode(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })));
  const pem = sa.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(head + '.' + body));
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer') + '&assertion=' + head + '.' + body + '.' + b64u(sig)
  });
  const j = await res.json();
  if (!j.access_token) throw new Error('token: ' + (j.error_description || j.error || res.status));
  tokenCache = { value: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return tokenCache.value;
}

/* ---------- klien Firestore REST ---------- */
function toVal(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toVal) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toVal(x)])) } };
}
function fromVal(v) {
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('stringValue' in v) return v.stringValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromVal);
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, fromVal(x)]));
  return null;
}
const fromDoc = (d) => ({ id: d.name.split('/').pop(), ...Object.fromEntries(Object.entries(d.fields || {}).map(([k, v]) => [k, fromVal(v)])) });

function client(sa) {
  const base = 'https://firestore.googleapis.com/v1/projects/' + sa.project_id + '/databases/(default)/documents';
  const name = (path) => 'projects/' + sa.project_id + '/databases/(default)/documents/' + path;
  const call = async (url, body) => {
    const res = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer ' + (await accessToken(sa)), 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
    const j = await res.json();
    if (!res.ok) { const e = new Error((j.error && j.error.message) || ('HTTP ' + res.status)); e.code = res.status; throw e; }
    return j;
  };
  const g = {
    name,
    async begin() { return (await call(base + ':beginTransaction', { options: { readWrite: {} } })).transaction; },
    async get(path, txn) {
      const j = await call(base + ':batchGet', { documents: [name(path)], ...(txn ? { transaction: txn } : {}) });
      const r = j[0];
      return r && r.found ? fromDoc(r.found) : null;
    },
    async query(collection, filters, txn, limit) {
      const fs = filters.map(([field, op, value]) => ({ fieldFilter: { field: { fieldPath: field }, op, value: toVal(value) } }));
      const sq = { from: [{ collectionId: collection }], ...(fs.length ? { where: fs.length === 1 ? fs[0] : { compositeFilter: { op: 'AND', filters: fs } } } : {}), ...(limit ? { limit } : {}) };
      const j = await call(base + ':runQuery', { structuredQuery: sq, ...(txn ? { transaction: txn } : {}) });
      return j.filter((r) => r.document).map((r) => fromDoc(r.document));
    },
    async commit(writes, txn) { return call(base + ':commit', { writes, ...(txn ? { transaction: txn } : {}) }); },
    // penulisan
    update(path, obj, mustExist) {
      return { update: { name: name(path), fields: Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, toVal(v)])) }, updateMask: { fieldPaths: Object.keys(obj) }, ...(mustExist ? { currentDocument: { exists: true } } : {}) };
    },
    create(path, obj) { return { update: { name: name(path), fields: Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, toVal(v)])) }, currentDocument: { exists: false } }; },
    inc(path, field, n) { return { transform: { document: name(path), fieldTransforms: [{ fieldPath: field, increment: { integerValue: String(n) } }] } }; }
  };
  return g;
}
const newId = () => { const a = new Uint8Array(15); crypto.getRandomValues(a); return b64u(a).slice(0, 20); };

/* ---------- auto ACC (padanan backend/jobs.js) ---------- */
const AUTO_MIN_H = 24, AUTO_MAX_H = 30;
async function sha8(text) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
  return ((d[0] << 24) | (d[1] << 16) | (d[2] << 8) | d[3]) >>> 0; // 8 hex pertama
}
async function delayMs(sub) {
  const frac = ((await sha8(String(sub.key || sub.id || ''))) % 10000) / 10000;
  return Math.round((AUTO_MIN_H + frac * (AUTO_MAX_H - AUTO_MIN_H)) * HOUR);
}
async function autoAccTimes(subs) {
  const map = new Map();
  const list = subs.filter((x) => !x.auto && !x.released)
    .sort((p, q) => Date.parse(p.createdAt || '') - Date.parse(q.createdAt || '') || String(p.key).localeCompare(String(q.key)));
  let i = 0;
  while (i < list.length) {
    const t0 = Date.parse(list[i].createdAt || '');
    let j = i;
    while (j + 1 < list.length && Number.isFinite(t0) && Date.parse(list[j + 1].createdAt || '') - t0 < HOUR) j++;
    const group = list.slice(i, j + 1);
    const revs = group.filter((x) => x.status === 'review').map((x) => Date.parse(x.reviewedAt || '')).filter(Number.isFinite);
    if (revs.length) { const at = Math.max(...revs) + await delayMs(group[0]); for (const x of group) if (x.status === 'review') map.set(x.id, at); }
    i = j + 1;
  }
  return map;
}

async function acceptOne(g, id, price, nowMs, ref) {
  const txn = await g.begin();
  const s = await g.get('subs/' + id, txn);
  if (!s || s.status !== 'review' || s.auto || s.released) return false;
  const u = await g.get('users/' + s.userId, txn);
  if (!u) return false;
  const t = iso(nowMs);
  const inviterId = u.referredBy;
  let refPay = 0;
  if (ref.on && ref.gmail > 0 && inviterId && inviterId !== s.userId && u.refPaid !== 'skip' && !(Number(s.refCredited) > 0)) {
    if (await g.get('users/' + inviterId, txn)) refPay = ref.gmail;
  }
  const diff = price - (Number(s.credited) || 0);
  const w = [g.update('subs/' + id, { status: 'accepted', reason: '', reviewedAt: t, credited: price, ...(refPay ? { refCredited: refPay } : {}) }, true)];
  if (refPay) {
    w.push(g.inc('users/' + inviterId, 'saldo', refPay));
    w.push(g.create('tx/' + newId(), { userId: inviterId, type: 'credit', amount: refPay, ref: 'gmail', note: 'Bonus undangan: Gmail ' + String(u.name || 'teman').slice(0, 30) + ' diterima', by: 'auto', createdAt: t }));
  }
  if (diff) {
    w.push(g.inc('users/' + s.userId, 'saldo', diff));
    w.push(g.create('tx/' + newId(), { userId: s.userId, type: diff > 0 ? 'credit' : 'debit', amount: diff, note: 'Gmail diterima otomatis (Ditinjau lewat 24-30 jam): ' + String(s.gmail || '').slice(0, 80), by: 'auto', createdAt: t }));
  }
  await g.commit(w, txn);
  return true;
}

async function runAutoAcc(g, cfg, nowMs) {
  if (cfg.autoAcc === false) return 0;
  const price = Math.trunc(Number(cfg.price)) || 0;
  if (price <= 0) return 0;
  const ref = { on: cfg.refEnabled !== false, gmail: Math.max(0, Math.trunc(Number(cfg.refGmail)) || 0) };
  const rev = await g.query('subs', [['status', 'EQUAL', 'review']]);
  const cutoff = nowMs - AUTO_MIN_H * HOUR;
  const users = new Set();
  for (const s of rev) { if (s.auto || s.released) continue; const r = Date.parse(s.reviewedAt || ''); if (Number.isFinite(r) && r <= cutoff) users.add(s.userId); }
  let done = 0;
  for (const uid of users) {
    const all = await g.query('subs', [['userId', 'EQUAL', uid]]);
    for (const [id, at] of await autoAccTimes(all)) {
      if (at > nowMs) continue;
      try { if (await acceptOne(g, id, price, nowMs, ref)) done++; } catch (e) { /* bentrok transaksi: coba lagi putaran berikutnya */ }
    }
  }
  return done;
}

/* ---------- bonus undang teman (padanan backend/jobs.js runInviteBonuses) ---------- */
async function runInviteBonuses(g, cfg, nowMs) {
  if (cfg.refEnabled === false) return 0;
  const amount = Math.max(0, Math.trunc(Number(cfg.refInvite)) || 0);
  if (amount <= 0) return 0;
  const list = await g.query('users', [['referredBy', 'GREATER_THAN', '']]);
  let paid = 0;
  for (const u of list) {
    if (!u.wa || !u.ip || u.refPaid || u.referredBy === u.id) continue;
    try {
      const txn = await g.begin();
      const f = await g.get('users/' + u.id, txn);
      const inv = await g.get('users/' + u.referredBy, txn);
      if (!f || !inv || f.refPaid || !inv.ip) continue;
      const dup = await g.query('users', [['referredBy', 'EQUAL', u.referredBy], ['refPaid', 'EQUAL', true], ['ip', 'EQUAL', u.ip]], txn, 1);
      const why = inv.banned ? 'banned' : (inv.wa && inv.wa === u.wa) ? 'wa' : (inv.email && inv.email === u.email) ? 'email' : (inv.ip === u.ip) ? 'ip' : dup.length ? 'ip-dup' : '';
      if (why) { await g.commit([g.update('users/' + u.id, { refPaid: 'skip', refSkip: why }, true)], txn); continue; }
      const t = iso(nowMs);
      await g.commit([
        g.update('users/' + u.id, { refPaid: true, refPaidAt: t }, true),
        g.inc('users/' + u.referredBy, 'saldo', amount),
        g.create('tx/' + newId(), { userId: u.referredBy, type: 'credit', amount, ref: 'invite', note: 'Bonus undangan: ' + String(u.name || 'teman').slice(0, 30) + ' bergabung', by: 'auto', createdAt: t })
      ], txn);
      paid++;
    } catch (e) { /* coba lagi putaran berikutnya */ }
  }
  return paid;
}

/* ---------- handler ---------- */
export async function onRequest({ request, env }) {
  const json = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  if (request.method !== 'POST') return json({ ok: false, error: 'POST saja' }, 405);
  const origin = request.headers.get('origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) return json({ ok: false, error: 'asal tidak diizinkan' }, 403);
  // Secret Cloudflare diutamakan; bila kosong dipakai kunci hardcode di functions/_sa.js.
  let sa = SA;
  if (env.FIREBASE_SERVICE_ACCOUNT) { try { sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT); } catch (e) { return json({ ok: false, error: 'FIREBASE_SERVICE_ACCOUNT bukan JSON valid' }, 503); } }
  if (!sa || !sa.private_key) return json({ ok: false, error: 'kunci akun layanan belum diisi' }, 503);
  const g = client(sa);
  const nowMs = Date.now();
  const errors = {};
  try {
    // kunci: satu eksekusi per 60 detik
    const txn = await g.begin();
    const edge = (await g.get('settings/edge', txn)) || {};
    if (Number(edge.lockUntil) > nowMs) return json({ ok: true, skipped: 'sibuk' });
    await g.commit([g.update('settings/edge', { lockUntil: nowMs + LOCK_MS })], txn);

    const cfg = (await g.get('settings/main')) || {};
    const step = async (name, fn) => { try { return await fn(); } catch (e) { errors[name] = String((e && e.message) || e).slice(0, 200); return 0; } };
    const accepted = await step('autoAcc', () => runAutoAcc(g, cfg, nowMs));
    let invites = 0, inviteAt = Number(edge.inviteAt) || 0;
    if (nowMs - inviteAt >= INVITE_EVERY_MS) { invites = await step('invites', () => runInviteBonuses(g, cfg, nowMs)); inviteAt = nowMs; }
    await g.commit([g.update('settings/edge', { at: iso(nowMs), inviteAt, version: '2026.12.06-1', last: { accepted, invites }, errors })]);
    return json({ ok: true, accepted, invites, errors });
  } catch (e) {
    return json({ ok: false, error: String((e && e.message) || e).slice(0, 200) }, 500);
  }
}
