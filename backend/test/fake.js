'use strict';
/* Firestore palsu di memori, cukup untuk menguji jobs.js. */
const clone = (x) => JSON.parse(JSON.stringify(x));
const isInc = (v) => v && typeof v === 'object' && v.constructor && v.constructor.name === 'NumericIncrementTransform';
function applyUpdate(cur, patch) {
  const out = { ...cur };
  for (const [k, v] of Object.entries(patch)) out[k] = isInc(v) ? (Number(out[k]) || 0) + v.operand : v;
  return out;
}
class Snap { constructor(id, data) { this.id = id; this._d = data; this.exists = data !== undefined; this.ref = null; } data() { return this._d === undefined ? undefined : clone(this._d); } }
class Ref {
  constructor(db, col, id) { this.db = db; this.col = col; this.id = id; }
  async get() { const d = this.db.data[this.col] && this.db.data[this.col][this.id]; const s = new Snap(this.id, d); s.ref = this; return s; }
  async set(v, o) { this.db._set(this.col, this.id, v, o); }
  async update(p) { this.db._update(this.col, this.id, p); }
}
class Query {
  constructor(db, col, filters) { this.db = db; this.col = col; this.f = filters || []; }
  where(field, op, val) { return new Query(this.db, this.col, [...this.f, { field, op, val }]); }
  _rows() {
    const all = Object.entries(this.db.data[this.col] || {});
    return all.filter(([, d]) => this.f.every(({ field, op, val }) => {
      const v = d[field];
      if (op === '==') return v === val;
      if (op === '!=') return v !== undefined && v !== val;
      if (op === '>=') return v !== undefined && v >= val;
      throw new Error('op ' + op);
    }));
  }
  async get() { const docs = this._rows().map(([id, d]) => { const s = new Snap(id, d); s.ref = new Ref(this.db, this.col, id); return s; }); return { docs, size: docs.length, empty: !docs.length }; }
  count() { return { get: async () => ({ data: () => ({ count: this._rows().length }) }) }; }
}
class Col extends Query {
  constructor(db, col) { super(db, col, []); }
  doc(id) { return new Ref(this.db, this.col, id || 'auto' + (++this.db.n)); }
}
class FakeDb {
  constructor(seed) { this.data = clone(seed || {}); this.n = 0; }
  _set(c, id, v, o) { (this.data[c] = this.data[c] || {}); this.data[c][id] = o && o.merge ? applyUpdate(this.data[c][id] || {}, v) : applyUpdate({}, v); }
  _update(c, id, p) { if (!this.data[c] || !this.data[c][id]) throw new Error('NOT_FOUND ' + c + '/' + id); this.data[c][id] = applyUpdate(this.data[c][id], p); }
  collection(n) { return new Col(this, n); }
  async getAll(...refs) { return Promise.all(refs.map((r) => r.get())); }
  batch() { const ops = []; return { update: (r, p) => ops.push(() => r.update(p)), set: (r, v) => ops.push(() => r.set(v)), commit: async () => ops.forEach((f) => f()) }; }
  async runTransaction(fn) {
    const writes = [];
    const tx = { get: (r) => r.get(), update: (r, p) => writes.push(() => r.update(p)), set: (r, v, o) => writes.push(() => r.set(v, o)) };
    const res = await fn(tx);
    writes.forEach((f) => f());
    return res;
  }
}
module.exports = { FakeDb };
