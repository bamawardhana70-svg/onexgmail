'use strict';
/* ONEX — backend otomatis (Cloud Functions v2, dijadwalkan tiap 1 menit).
   Berjalan di server Google, TIDAK butuh halaman owner/penyetor terbuka:
   1) auto cek Gmail yang dibagikan (tandai "sudah dibuat" -> terkunci)
   2) batas 1 jam: Gmail belum terdaftar kembali ke stok otomatis
   3) auto ACC setoran Ditinjau (24-30 jam) + saldo masuk + mutasi
   4) peringkat mingguan (board/main)
   Detak jantung ditulis ke settings/server; dashboard owner membacanya dan berhenti menjalankan
   penyapu yang sama di browser selama server aktif (mencegah ganda). */
const admin = require('firebase-admin');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { setGlobalOptions, logger } = require('firebase-functions/v2');
const { checkGmails } = require('./checkers');
const jobs = require('./jobs');

admin.initializeApp();
const db = admin.firestore();
setGlobalOptions({ region: 'asia-southeast1', maxInstances: 1 });

const VERSION = '2026.12.04-1';
const LOCK_MS = 4 * 60 * 1000;
const BOARD_EVERY_MS = 5 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();

/** Kunci sederhana supaya dua eksekusi tidak tumpang tindih. */
async function acquire(ref, nowMs) {
  return db.runTransaction(async (tx) => {
    const s = await tx.get(ref);
    const d = s.exists ? s.data() : {};
    if (Number(d.lockUntil) > nowMs) return null;
    tx.set(ref, { lockUntil: nowMs + LOCK_MS }, { merge: true });
    return d;
  });
}

async function runAll() {
  const nowMs = Date.now();
  const ref = db.collection('settings').doc('server');
  const state = await acquire(ref, nowMs);
  if (!state) { logger.info('eksekusi sebelumnya masih berjalan, dilewati'); return; }

  const result = { at: iso(nowMs), version: VERSION, errors: {} };
  const step = async (name, fn) => { try { return await fn(); } catch (e) { result.errors[name] = String((e && e.message) || e).slice(0, 200); logger.error(name, e); return null; } };

  const pool = await step('pool', () => jobs.runPoolSweep(db, checkGmails, nowMs));
  const acc = await step('autoAcc', () => jobs.runAutoAcc(db, nowMs));
  await step('invites', () => jobs.runInviteBonuses(db, nowMs));
  let boardFp = state.boardFp || '';
  let boardAt = Number(state.boardAt) || 0;
  let boardChanged = false;
  if (nowMs - boardAt >= BOARD_EVERY_MS) {
    const b = await step('board', () => jobs.runBoard(db, state, nowMs));
    if (b) { boardFp = b.fp || ''; boardAt = nowMs; boardChanged = b.changed; }
  }

  await ref.set({
    ...result,
    lockUntil: 0,
    boardFp, boardAt,
    last: {
      accepted: acc || 0,
      created: (pool && pool.made) || 0,
      released: (pool && pool.released) || 0,
      checked: (pool && pool.checked) || 0,
      boardChanged
    }
  }, { merge: true });
  logger.info('selesai', { accepted: acc, pool, boardChanged, errors: result.errors });
}

exports.onexAuto = onSchedule({
  schedule: 'every 1 minutes',
  timeZone: 'Asia/Jakarta',
  timeoutSeconds: 240,
  memory: '256MiB',
  retryCount: 0
}, runAll);
