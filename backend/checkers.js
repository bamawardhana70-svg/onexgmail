'use strict';
/* Checker Gmail untuk server. Padanan js/checker-config.js + adapter di js/store.js (versi browser).
   Dicoba berurutan; hanya Gmail yang hasilnya belum pasti diteruskan ke checker berikutnya.
   Gagal / offline / respons aneh = 'unknown' (tidak pernah memicu penolakan salah). */

const TIMEOUT = 20000;
const CHECK_BATCH = 300;

const CHECKERS = [
  { id: 'k1god', type: 'k1god', url: 'https://gmail.k1god.com/api/v1/check', key: () => '' , needsKey: false },
  { id: 'mbahbabat', type: 'mbahbabat', url: 'https://gmail-validation.mbahbabat.workers.dev', key: () => process.env.MBAHBABAT_KEY || '', needsKey: true },
  { id: 'emailscan', type: 'emailscan', url: 'https://emailscan.in/api/v1/email-check', key: () => process.env.EMAILSCAN_KEY || '', needsKey: true },
  { id: 'netnit', type: 'netnit', url: 'https://apikey.netnit.net', key: () => process.env.NETNIT_KEY || '', needsKey: true }
];

const emailOf = (x) => String(x || '').trim().toLowerCase();

function normalizeCheck(s) {
  const v = String(s || '').toLowerCase();
  if (v === 'live' || v === 'alive' || v === 'active') return 'live';
  if (v === 'unregistered' || v === 'not_found' || v === 'not registered') return 'unregistered';
  if (v === 'verify' || v === 'ver' || v === 'verification' || v === 'verification_required') return 'verify';
  return 'unknown';
}
function normalizeCheckDetailed(s) {
  const raw = String(s || '').trim().toLowerCase();
  const base = normalizeCheck(raw);
  if (base !== 'unknown') return base;
  if (raw === 'disabled' || raw === 'suspended' || raw === 'banned') return 'disabled';
  return raw ? 'other:' + raw.slice(0, 24) : 'unknown';
}
const isDefinite = (v) => v !== 'unknown' && !String(v).startsWith('other:');

async function postJson(url, headers, body, fetchImpl) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT);
  try {
    const res = await (fetchImpl || fetch)(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch (e) { return null; } finally { clearTimeout(timer); }
}

const ADAPTERS = {
  async k1god(c, emails, norm, f) {
    const out = new Map();
    for (let i = 0; i < emails.length; i += CHECK_BATCH) {
      const data = await postJson(c.url, {}, { emails: emails.slice(i, i + CHECK_BATCH), mode: 'precision-detailed' }, f);
      if (!data || data.success === false || !Array.isArray(data.results)) continue;
      for (const it of data.results) out.set(emailOf(it && it.email), norm(it.status));
    }
    return out;
  },
  async mbahbabat(c, emails, norm, f) {
    const out = new Map();
    const key = c.key();
    if (!key) return out;
    const headers = { Authorization: 'Bearer ' + key };
    const base = c.url.replace(/\/$/, '');
    for (let i = 0; i < emails.length; i += 100) {
      const part = emails.slice(i, i + 100);
      let data = await postJson(base + '/check1', headers, { mail: part }, f);
      if (!Array.isArray(data)) data = await postJson(base + '/check2', headers, { mail: part }, f);
      if (!Array.isArray(data)) continue;
      for (const it of data) out.set(emailOf(it && it.email), norm(it.status === 'bad' ? '' : it.status));
    }
    return out;
  },
  async netnit(c, emails, norm, f) {
    const out = new Map();
    const key = c.key();
    if (!key) return out;
    const base = c.url.replace(/\/$/, '');
    const toList = (v) => (Array.isArray(v) ? v : String(v || '').split(/\s+/)).map((x) => emailOf(typeof x === 'string' ? x : x && (x.email || x.mail))).filter((x) => x.includes('@'));
    for (let i = 0; i < emails.length; i += 500) {
      const data = await postJson(base + '/deepcheck', { Authorization: 'Bearer ' + key }, { mail: emails.slice(i, i + 500) }, f);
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
  async emailscan(c, emails, norm, f) {
    const out = new Map();
    const key = c.key();
    if (!key) return out;
    for (let i = 0; i < emails.length; i += 5000) {
      const data = await postJson(c.url, { 'x-api-key': key }, emails.slice(i, i + 5000), f);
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

/** Map(email -> 'live' | 'unregistered' | 'verify' | 'disabled' | 'other:..' | 'unknown'). */
async function checkGmails(emails, opts) {
  const norm = opts && opts.detailed ? normalizeCheckDetailed : normalizeCheck;
  const f = opts && opts.fetch;
  const out = new Map(emails.map((e) => [e, 'unknown']));
  for (const c of CHECKERS) {
    if (c.needsKey && !c.key()) continue;
    const left = emails.filter((e) => !isDefinite(out.get(e)));
    if (!left.length) break;
    let got;
    try { got = await ADAPTERS[c.type](c, left, norm, f); } catch (e) { continue; }
    for (const [email, v] of got) { if (out.has(email) && isDefinite(v)) out.set(email, v); }
  }
  return out;
}

module.exports = { checkGmails, normalizeCheck, normalizeCheckDetailed };
