'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { FakeDb } = require('./fake');
const jobs = require('../jobs');
const { checkGmails } = require('../checkers');

let passed = 0;
const t = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ' + name); } catch (e) { console.error('FAIL ' + name + '\n', e); process.exitCode = 1; } };
const H = 3600000;
const NOW = Date.parse('2026-12-04T10:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

(async () => {
  /* sha di server harus sama dengan sha buatan sendiri di browser (js/store.js) supaya jadwal auto ACC identik */
  await t('sha server == sha browser', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../js/store.js'), 'utf8');
    const start = src.indexOf('const sha = ');
    assert(start > 0, 'sha tidak ditemukan');
    const end = src.indexOf('const now = () =>');
    const fn = new Function(src.slice(start, end) + '\nreturn sha;')();
    for (const s of ['abc', 'onex48213', 'budi.santoso12', '', 'x:foo@bar']) {
      const a = fn(s), b = require('crypto').createHash('sha256').update(s).digest('hex');
      assert.strictEqual(a, b, s);
    }
  });

  await t('jadwal auto ACC: 24-30 jam, satu kelompok serentak', () => {
    const base = NOW - 40 * H;
    const subs = [
      { id: 'a', key: 'aaaaaa', userId: 'u1', status: 'review', createdAt: iso(base), reviewedAt: iso(base + 1000) },
      { id: 'b', key: 'bbbbbb', userId: 'u1', status: 'review', createdAt: iso(base + 20 * 60000), reviewedAt: iso(base + 60000) },
      { id: 'c', key: 'cccccc', userId: 'u1', status: 'review', createdAt: iso(base + 3 * H), reviewedAt: iso(base + 3 * H) }
    ];
    const m = jobs.autoAccTimes(subs);
    assert.strictEqual(m.get('a'), m.get('b'), 'a dan b satu kelompok');
    assert.notStrictEqual(m.get('a'), m.get('c'));
    const d = m.get('a') - (base + 60000);
    assert(d >= 24 * H && d <= 30 * H, 'jeda 24-30 jam: ' + d / H);
  });

  await t('auto ACC: kredit saldo, tx, tidak dobel', async () => {
    const old = NOW - 31 * H;
    const db = new FakeDb({
      settings: { main: { autoAcc: true, price: 1500 } },
      users: { u1: { name: 'Budi', saldo: 100 } },
      subs: {
        aaaaaa: { userId: 'u1', gmail: 'aaaaaa@gmail.com', key: 'aaaaaa', status: 'review', auto: false, createdAt: iso(old), reviewedAt: iso(old) },
        bbbbbb: { userId: 'u1', gmail: 'bbbbbb@gmail.com', key: 'bbbbbb', status: 'review', auto: false, createdAt: iso(NOW - H), reviewedAt: iso(NOW - H) }
      }
    });
    assert.strictEqual(await jobs.runAutoAcc(db, NOW), 1);
    assert.strictEqual(db.data.subs.aaaaaa.status, 'accepted');
    assert.strictEqual(db.data.subs.aaaaaa.credited, 1500);
    assert.strictEqual(db.data.subs.bbbbbb.status, 'review');
    assert.strictEqual(db.data.users.u1.saldo, 1600);
    const txs = Object.values(db.data.tx);
    assert.strictEqual(txs.length, 1);
    assert.strictEqual(txs[0].amount, 1500); assert.strictEqual(txs[0].by, 'auto');
    assert.strictEqual(await jobs.runAutoAcc(db, NOW), 0, 'putaran kedua tidak mengkredit lagi');
    assert.strictEqual(db.data.users.u1.saldo, 1600);
  });

  await t('auto ACC: mati bila saklar off atau harga 0', async () => {
    const mk = (cfg) => new FakeDb({ settings: { main: cfg }, users: { u1: { saldo: 0 } },
      subs: { a: { userId: 'u1', key: 'a', status: 'review', createdAt: iso(NOW - 40 * H), reviewedAt: iso(NOW - 40 * H) } } });
    assert.strictEqual(await jobs.runAutoAcc(mk({ autoAcc: false, price: 1000 }), NOW), 0);
    assert.strictEqual(await jobs.runAutoAcc(mk({ price: 0 }), NOW), 0);
  });

  await t('pool: Live ditandai dibuat; Unregistered lewat 1 jam kembali ke stok; belum 1 jam dibiarkan', async () => {
    const db = new FakeDb({
      pool: {
        live111: { gmail: 'live111@gmail.com', key: 'live111', assignedTo: 'u1', assignedAt: iso(NOW - 10 * 60000) },
        unreg1: { gmail: 'unreg1@gmail.com', key: 'unreg1', assignedTo: 'u1', assignedAt: iso(NOW - 2 * H) },
        unreg2: { gmail: 'unreg2@gmail.com', key: 'unreg2', assignedTo: 'u1', assignedAt: iso(NOW - 5 * 60000) },
        unkn11: { gmail: 'unkn11@gmail.com', key: 'unkn11', assignedTo: 'u1', assignedAt: iso(NOW - 2 * H) },
        sent11: { gmail: 'sent11@gmail.com', key: 'sent11', assignedTo: 'u1', assignedAt: iso(NOW - 2 * H) },
        locked: { gmail: 'locked@gmail.com', key: 'locked', assignedTo: 'u1', assignedAt: iso(NOW - 2 * H), created: true },
        free111: { gmail: 'free111@gmail.com', key: 'free111', assignedTo: null, assignedAt: null }
      },
      subs: { sent11: { userId: 'u1', key: 'sent11', status: 'pending', auto: false } }
    });
    const fake = async (emails) => new Map(emails.map((e) => [e, { 'live111@gmail.com': 'live', 'unreg1@gmail.com': 'unregistered', 'unreg2@gmail.com': 'unregistered', 'unkn11@gmail.com': 'unknown' }[e] || 'unknown']));
    const r = await jobs.runPoolSweep(db, fake, NOW);
    assert.strictEqual(db.data.pool.live111.created, true);
    assert.strictEqual(db.data.pool.live111.assignedTo, 'u1');
    assert.strictEqual(db.data.pool.unreg1.assignedTo, null, 'lewat 1 jam + belum terdaftar -> stok');
    assert.strictEqual(db.data.pool.unreg2.assignedTo, 'u1', 'belum 1 jam -> tetap');
    assert.strictEqual(db.data.pool.unkn11.assignedTo, 'u1', 'checker tidak pasti -> tidak dikembalikan');
    assert.strictEqual(db.data.pool.sent11.assignedTo, 'u1', 'sudah disetor tidak disentuh');
    assert.strictEqual(db.data.pool.locked.created, true);
    assert.deepStrictEqual([r.made, r.released, r.checked], [1, 1, 4]);
  });

  await t('pool: Disabled hanya dikunci bila sudah lewat 1 jam', async () => {
    const db = new FakeDb({ pool: {
      d1: { gmail: 'd1@gmail.com', key: 'd1', assignedTo: 'u1', assignedAt: iso(NOW - 2 * H) },
      d2: { gmail: 'd2@gmail.com', key: 'd2', assignedTo: 'u1', assignedAt: iso(NOW - 60000) } } });
    await jobs.runPoolSweep(db, async (e) => new Map(e.map((x) => [x, 'disabled'])), NOW);
    assert.strictEqual(db.data.pool.d1.created, true);
    assert.strictEqual(db.data.pool.d2.created, undefined);
  });

  await t('peringkat mingguan: Senin-Minggu WIB, tanpa yang ditolak', () => {
    // 2026-12-04 adalah Jumat. Minggu ini Senin 2026-11-30 00:00 WIB.
    const wb = jobs.weekBounds(0, NOW);
    assert.strictEqual(jobs.dayKey(wb.st), '2026-11-30');
    assert.strictEqual(jobs.dayKey(wb.en - 24 * H), '2026-12-06');
    assert.strictEqual(wb.st, Date.parse('2026-11-29T17:00:00.000Z'));
    const subs = [
      { userId: 'u1', status: 'accepted', createdAt: '2026-12-01T03:00:00.000Z' },
      { userId: 'u1', status: 'review', createdAt: '2026-12-02T03:00:00.000Z' },
      { userId: 'u1', status: 'rejected', createdAt: '2026-12-02T03:00:00.000Z' },
      { userId: 'u2', status: 'accepted', createdAt: '2026-12-01T03:00:00.000Z' },
      { userId: 'u2', status: 'accepted', createdAt: '2026-11-29T16:59:00.000Z' }, // Minggu 23:59 WIB -> minggu lalu
      { userId: 'u2', status: 'rejected', auto: true, createdAt: '2026-12-01T03:00:00.000Z' }
    ];
    const tx = [{ userId: 'u2', amount: 5000, createdAt: '2026-12-01T05:00:00.000Z' }];
    const users = new Map([['u1', { name: 'Budi' }], ['u2', { name: 'Ani' }]]);
    const b = jobs.boardCompute(subs, tx, users, NOW);
    assert.deepStrictEqual(b.weeks.cur.rows, [{ id: 'u1', name: 'Budi', stor: 2, acc: 1 }, { id: 'u2', name: 'Ani', stor: 1, acc: 1 }]);
    assert.deepStrictEqual(b.weeks.prev.rows, [{ id: 'u2', name: 'Ani', stor: 1, acc: 1 }]);
    assert.strictEqual(b.weeks.cur.start, '2026-11-30'); assert.strictEqual(b.weeks.prev.start, '2026-11-23');
  });

  await t('board: tulis hanya bila berubah (sidik jari)', async () => {
    const db = new FakeDb({
      users: { u1: { name: 'Budi' } },
      subs: { a: { userId: 'u1', status: 'accepted', createdAt: '2026-12-01T03:00:00.000Z' } },
      tx: {}
    });
    const r1 = await jobs.runBoard(db, {}, NOW);
    assert.strictEqual(r1.changed, true);
    assert.strictEqual(db.data.board.main.weeks.cur.rows[0].name, 'Budi');
    const r2 = await jobs.runBoard(db, { boardFp: r1.fp }, NOW);
    assert.strictEqual(r2.changed, false);
  });

  await t('checker: urut K1GOD lalu lanjut; gagal = unknown; tidak menolak salah', async () => {
    const calls = [];
    const fetchImpl = async (url, o) => {
      calls.push(url);
      const body = JSON.parse(o.body);
      return { ok: true, json: async () => ({ success: true, results: body.emails.map((e) => ({ email: e, status: e.startsWith('a') ? 'Live' : e.startsWith('b') ? 'Unregistered' : 'error' })) }) };
    };
    const m = await checkGmails(['a1@gmail.com', 'b1@gmail.com', 'c1@gmail.com'], { detailed: true, fetch: fetchImpl });
    assert.strictEqual(m.get('a1@gmail.com'), 'live');
    assert.strictEqual(m.get('b1@gmail.com'), 'unregistered');
    assert.strictEqual(m.get('c1@gmail.com'), 'unknown');
    const down = await checkGmails(['a1@gmail.com'], { fetch: async () => { throw new Error('offline'); } });
    assert.strictEqual(down.get('a1@gmail.com'), 'unknown');
  });

  console.log('\n' + passed + ' tes lulus' + (process.exitCode ? ', ADA YANG GAGAL' : ''));
})();
