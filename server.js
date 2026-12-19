// EcoPool - E-Waste Collection Pooling & Recycling Network
// Prototype backend: Express + JSON file store (swap for MongoDB if desired).
// DEMO ONLY: no real payments, no hazardous handling, no regulatory certificates.
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
app.use(express.json({ limit: '6mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------- helpers ----------
const uid = (p) => p + '-' + crypto.randomBytes(3).toString('hex').toUpperCase();
const now = () => new Date().toISOString();
const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371, rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

const CATEGORIES = ['IT waste', 'Small appliances', 'Mobile phones & accessories', 'Batteries & chargers', 'Misc. e-waste'];

function freshDb() {
  const hash = (p) => crypto.createHash('sha256').update(p).digest('hex');
  const pw = hash('demo123');
  return {
    settings: { radiusKm: 2.5, thresholdKg: 40, ratePerKg: 25 },
    users: [
      { id: 'u-col1', username: 'collector1', name: 'Ravi Kumar', role: 'collector', pw, approved: true },
      { id: 'u-col2', username: 'collector2', name: 'Meena Devi', role: 'collector', pw, approved: true },
      { id: 'u-col3', username: 'collector3', name: 'Imran Sheikh', role: 'collector', pw, approved: true },
      { id: 'u-rec1', username: 'recycler1', name: 'GreenLoop Recyclers Pvt Ltd', role: 'recycler', pw, approved: true },
      { id: 'u-rec2', username: 'recycler2', name: 'QuickScrap Traders (pending approval)', role: 'recycler', pw, approved: false },
      { id: 'u-adm', username: 'admin', name: 'Platform Admin', role: 'admin', pw, approved: true },
    ],
    batches: [], pools: [], audit: [], sessions: {},
  };
}

let db;
function load() {
  try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch { db = freshDb(); save(); }
}
function save() { fs.writeFileSync(DB_FILE, JSON.stringify(db)); }
load();

function log(actor, action, detail) {
  db.audit.unshift({ at: now(), actor: actor ? `${actor.name} (${actor.role})` : 'system', action, detail });
  db.audit = db.audit.slice(0, 300);
}
function addHistory(batch, status, by, note) {
  batch.status = status;
  batch.history.push({ at: now(), status, by, note });
}

// ---------- pooling ----------
function recomputePool(pool) {
  const members = db.batches.filter((b) => b.poolId === pool.id);
  const total = members.reduce((s, b) => s + b.estWeightKg, 0);
  pool.totalKg = round(total);
  pool.lat = members.reduce((s, b) => s + b.lat, 0) / members.length;
  pool.lng = members.reduce((s, b) => s + b.lng, 0) / members.length;
  pool.batchIds = members.map((b) => b.id);
  if (pool.status === 'open' && pool.totalKg >= db.settings.thresholdKg) pool.status = 'ready';
  if (pool.status === 'ready' && pool.totalKg < db.settings.thresholdKg) pool.status = 'open';
}

function assignToPool(batch, actor) {
  const { radiusKm } = db.settings;
  let best = null, bestD = Infinity;
  for (const p of db.pools) {
    if (!['open', 'ready'].includes(p.status)) continue;
    const d = haversine(batch.lat, batch.lng, p.lat, p.lng);
    if (d <= radiusKm && d < bestD) { best = p; bestD = d; }
  }
  if (!best) {
    best = { id: uid('POOL'), status: 'open', createdAt: now(), batchIds: [], totalKg: 0, lat: batch.lat, lng: batch.lng };
    db.pools.push(best);
    log(actor, 'POOL_CREATED', `${best.id} created around batch ${batch.id}`);
  }
  batch.poolId = best.id;
  batch.distToPoolKm = round(bestD === Infinity ? 0 : bestD);
  addHistory(batch, 'pooled', 'system', `Joined ${best.id} (${batch.distToPoolKm} km from pool centre, radius ${radiusKm} km)`);
  recomputePool(best);
  if (best.status === 'ready') log(null, 'POOL_READY', `${best.id} reached ${best.totalKg} kg (threshold ${db.settings.thresholdKg} kg)`);
  return best;
}

function poolView(p) {
  const batches = db.batches.filter((b) => b.poolId === p.id).map((b) => ({ ...b, photo: b.photo ? true : false }));
  const rec = db.users.find((u) => u.id === p.recyclerId);
  return { ...p, batches, recyclerName: rec ? rec.name : null };
}

// ---------- auth ----------
const hash = (p) => crypto.createHash('sha256').update(p).digest('hex');
function auth(req, res, next) {
  const t = (req.headers.authorization || '').replace('Bearer ', '');
  const uidv = db.sessions[t];
  const user = db.users.find((u) => u.id === uidv);
  if (!user) return res.status(401).json({ error: 'Please log in' });
  req.user = user; next();
}
const role = (...r) => (req, res, next) => (r.includes(req.user.role) ? next() : res.status(403).json({ error: 'Not allowed for your role' }));
const safeUser = (u) => ({ id: u.id, username: u.username, name: u.name, role: u.role, approved: u.approved });

app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {};
  const u = db.users.find((x) => x.username === username && x.pw === hash(password || ''));
  if (!u) return res.status(401).json({ error: 'Invalid username or password' });
  const token = crypto.randomBytes(16).toString('hex');
  db.sessions[token] = u.id; save();
  res.json({ token, user: safeUser(u) });
});
app.get('/api/me', auth, (req, res) => res.json(safeUser(req.user)));
app.get('/api/meta', (_req, res) => res.json({ categories: CATEGORIES, settings: db.settings }));

// ---------- batches ----------
app.post('/api/batches', auth, role('collector'), (req, res) => {
  const { category, estWeightKg, lat, lng, address, photo } = req.body || {};
  const w = Number(estWeightKg), la = Number(lat), lo = Number(lng);
  if (!CATEGORIES.includes(category)) return res.status(400).json({ error: 'Pick a valid e-waste category' });
  if (!(w > 0 && w <= 500)) return res.status(400).json({ error: 'Estimated weight must be between 0 and 500 kg' });
  if (!isFinite(la) || !isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) return res.status(400).json({ error: 'Valid location required (click the map)' });
  const batch = {
    id: uid('BATCH'), collectorId: req.user.id, collectorName: req.user.name, category,
    estWeightKg: round(w), lat: la, lng: lo, address: (address || '').slice(0, 200),
    photo: photo || null, status: 'submitted', poolId: null, history: [], createdAt: now(),
  };
  addHistory(batch, 'submitted', req.user.name, `Registered ${batch.estWeightKg} kg ${category}`);
  db.batches.push(batch);
  const pool = assignToPool(batch, req.user);
  log(req.user, 'BATCH_SUBMITTED', `${batch.id}: ${batch.estWeightKg} kg -> ${pool.id}`);
  save();
  res.json({ batch: { ...batch, photo: !!batch.photo }, pool: poolView(pool) });
});

app.get('/api/batches', auth, (req, res) => {
  let list = db.batches;
  if (req.user.role === 'collector') list = list.filter((b) => b.collectorId === req.user.id);
  res.json(list.map((b) => ({ ...b, photo: !!b.photo })).reverse());
});
app.get('/api/batches/:id/photo', (req, res) => {
  const b = db.batches.find((x) => x.id === req.params.id);
  if (!b || !b.photo) return res.status(404).end();
  const m = /^data:(.+?);base64,(.*)$/.exec(b.photo);
  if (!m) return res.status(404).end();
  res.type(m[1]).send(Buffer.from(m[2], 'base64'));
});
app.get('/api/batches/:id/trace', auth, (req, res) => {
  const b = db.batches.find((x) => x.id === req.params.id);
  if (!b) return res.status(404).json({ error: 'Batch not found' });
  if (req.user.role === 'collector' && b.collectorId !== req.user.id) return res.status(403).json({ error: 'Not your batch' });
  const pool = db.pools.find((p) => p.id === b.poolId);
  res.json({ batch: { ...b, photo: !!b.photo }, pool: pool ? { id: pool.id, status: pool.status, totalKg: pool.totalKg, verifiedKg: pool.verifiedKg, receipt: pool.receipt } : null });
});

// ---------- pools ----------
app.get('/api/pools', auth, (req, res) => {
  let list = db.pools;
  if (req.user.role === 'collector') list = list.filter((p) => db.batches.some((b) => b.poolId === p.id && b.collectorId === req.user.id));
  res.json(list.map(poolView).reverse());
});

function ownPool(req, res, allowed) {
  const p = db.pools.find((x) => x.id === req.params.id);
  if (!p) { res.status(404).json({ error: 'Pool not found' }); return null; }
  if (!allowed.includes(p.status)) { res.status(409).json({ error: `Pool is "${p.status}", expected ${allowed.join(' / ')}` }); return null; }
  if (p.recyclerId && p.recyclerId !== req.user.id) { res.status(403).json({ error: 'Pool is assigned to another recycler' }); return null; }
  return p;
}
const batchesOf = (p) => db.batches.filter((b) => b.poolId === p.id);

app.post('/api/pools/:id/request-pickup', auth, role('recycler'), (req, res) => {
  if (!req.user.approved) return res.status(403).json({ error: 'Your recycler account is not yet approved by an admin' });
  const p = ownPool(req, res, ['ready']); if (!p) return;
  const date = req.body.date;
  if (!date || isNaN(Date.parse(date))) return res.status(400).json({ error: 'Choose a pickup date' });
  p.status = 'pickup_scheduled'; p.recyclerId = req.user.id; p.pickupDate = date;
  batchesOf(p).forEach((b) => addHistory(b, 'pooled', req.user.name, `Pickup scheduled for ${date} by ${req.user.name}`));
  log(req.user, 'PICKUP_REQUESTED', `${p.id} for ${date}`);
  save(); res.json(poolView(p));
});

app.post('/api/pools/:id/picked-up', auth, role('recycler'), (req, res) => {
  const p = ownPool(req, res, ['pickup_scheduled']); if (!p) return;
  p.status = 'picked_up'; p.pickedUpAt = now();
  batchesOf(p).forEach((b) => addHistory(b, 'picked_up', req.user.name, 'Collected from collector location(s)'));
  log(req.user, 'PICKED_UP', p.id);
  save(); res.json(poolView(p));
});

app.post('/api/pools/:id/verify', auth, role('recycler'), (req, res) => {
  const p = ownPool(req, res, ['picked_up']); if (!p) return;
  const w = Number(req.body.actualWeightKg);
  if (!(w > 0)) return res.status(400).json({ error: 'Enter the actual measured weight (kg)' });
  if (!req.body.proof) return res.status(400).json({ error: 'Upload a handover proof photo' });
  p.status = 'verified'; p.verifiedKg = round(w); p.proof = req.body.proof; p.verifyNote = (req.body.note || '').slice(0, 300); p.verifiedAt = now();
  batchesOf(p).forEach((b) => addHistory(b, 'verified', req.user.name, `Pool weight verified at ${p.verifiedKg} kg (estimated ${p.totalKg} kg) with photo proof`));
  log(req.user, 'VERIFIED', `${p.id}: ${p.verifiedKg} kg (est ${p.totalKg})`);
  save(); res.json(poolView(p));
});

app.post('/api/pools/:id/settle', auth, role('recycler', 'admin'), (req, res) => {
  const p = db.pools.find((x) => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: 'Pool not found' });
  if (p.status !== 'verified') return res.status(409).json({ error: 'Only verified pools can be settled' });
  if (req.user.role === 'recycler' && p.recyclerId !== req.user.id) return res.status(403).json({ error: 'Not your pool' });
  const rate = Number(req.body.ratePerKg) > 0 ? Number(req.body.ratePerKg) : db.settings.ratePerKg;
  const members = batchesOf(p);
  const estTotal = members.reduce((s, b) => s + b.estWeightKg, 0);
  const total = round(p.verifiedKg * rate);
  const splits = {};
  members.forEach((b) => {
    const share = b.estWeightKg / estTotal;
    const key = b.collectorId;
    splits[key] = splits[key] || { collectorId: key, name: b.collectorName, batches: [], amount: 0 };
    splits[key].batches.push(b.id);
    splits[key].amount = round(splits[key].amount + total * share);
  });
  p.receipt = {
    receiptNo: uid('RCPT'), poolId: p.id, verifiedKg: p.verifiedKg, ratePerKg: rate, totalInr: total,
    formula: `${p.verifiedKg} kg x \u20B9${rate}/kg = \u20B9${total}`,
    payouts: Object.values(splits), issuedAt: now(), note: 'SIMULATED payout - no real money moved, not a regulatory certificate.',
  };
  p.status = 'settled'; p.settledAt = now();
  members.forEach((b) => addHistory(b, 'settled', req.user.name, `Simulated payout issued. Receipt ${p.receipt.receiptNo}`));
  log(req.user, 'SETTLED', `${p.id}: \u20B9${total} (${p.receipt.formula})`);
  save(); res.json(poolView(p));
});

app.get('/api/pools/:id/proof', (req, res) => {
  const p = db.pools.find((x) => x.id === req.params.id);
  const m = p && p.proof && /^data:(.+?);base64,(.*)$/.exec(p.proof);
  if (!m) return res.status(404).end();
  res.type(m[1]).send(Buffer.from(m[2], 'base64'));
});

// ---------- admin ----------
app.get('/api/admin/stats', auth, role('admin'), (_req, res) => {
  const count = (s) => db.pools.filter((p) => p.status === s).length;
  const settled = db.pools.filter((p) => p.status === 'settled');
  res.json({
    batches: db.batches.length, pools: db.pools.length,
    openPools: count('open'), readyPools: count('ready'), inProgress: count('pickup_scheduled') + count('picked_up'), verified: count('verified'), settled: settled.length,
    totalEstKg: round(db.batches.reduce((s, b) => s + b.estWeightKg, 0)),
    totalVerifiedKg: round(settled.concat(db.pools.filter((p) => p.status === 'verified')).reduce((s, p) => s + (p.verifiedKg || 0), 0)),
    totalPayoutInr: round(settled.reduce((s, p) => s + p.receipt.totalInr, 0)),
    settings: db.settings,
  });
});
app.get('/api/admin/audit', auth, role('admin'), (_req, res) => res.json(db.audit));
app.get('/api/admin/users', auth, role('admin'), (_req, res) => res.json(db.users.map(safeUser)));
app.post('/api/admin/users/:id/approve', auth, role('admin'), (req, res) => {
  const u = db.users.find((x) => x.id === req.params.id && x.role === 'recycler');
  if (!u) return res.status(404).json({ error: 'Recycler not found' });
  u.approved = !!req.body.approved;
  log(req.user, u.approved ? 'RECYCLER_APPROVED' : 'RECYCLER_REVOKED', u.name);
  save(); res.json(safeUser(u));
});
app.post('/api/admin/settings', auth, role('admin'), (req, res) => {
  const { radiusKm, thresholdKg, ratePerKg } = req.body || {};
  if (radiusKm > 0) db.settings.radiusKm = Number(radiusKm);
  if (thresholdKg > 0) db.settings.thresholdKg = Number(thresholdKg);
  if (ratePerKg > 0) db.settings.ratePerKg = Number(ratePerKg);
  db.pools.forEach((p) => { if (['open', 'ready'].includes(p.status)) recomputePool(p); });
  log(req.user, 'SETTINGS_CHANGED', JSON.stringify(db.settings));
  save(); res.json(db.settings);
});
app.post('/api/admin/seed-demo', auth, role('admin'), (req, res) => {
  // Synthetic demo from the brief: A=10kg, B=15kg, C=20kg within ~2-3 km -> 45 kg pool
  const demo = [
    { u: 'u-col1', category: 'IT waste', w: 10, lat: 12.9716, lng: 77.5946, address: 'Near MG Road (synthetic)' },
    { u: 'u-col2', category: 'Small appliances', w: 15, lat: 12.9788, lng: 77.5946, address: '~0.8 km north (synthetic)' },
    { u: 'u-col3', category: 'Misc. e-waste', w: 20, lat: 12.9716, lng: 77.6135, address: '~2.1 km east (synthetic)' },
  ];
  const created = [];
  for (const d of demo) {
    const c = db.users.find((x) => x.id === d.u);
    const batch = {
      id: uid('BATCH'), collectorId: c.id, collectorName: c.name, category: d.category, estWeightKg: d.w, lat: d.lat, lng: d.lng,
      address: d.address, photo: null, status: 'submitted', poolId: null, history: [], createdAt: now(),
    };
    addHistory(batch, 'submitted', c.name, `Registered ${d.w} kg ${d.category} (demo data)`);
    db.batches.push(batch); assignToPool(batch, req.user); created.push(batch.id);
  }
  log(req.user, 'DEMO_SEEDED', created.join(', '));
  save(); res.json({ created });
});
app.post('/api/admin/reset', auth, role('admin'), (_req, res) => { const s = db.sessions; db = freshDb(); db.sessions = s; save(); res.json({ ok: true }); });

const PORT = process.env.PORT || 3000;
if (require.main === module) app.listen(PORT, () => console.log(`EcoPool running at http://localhost:${PORT}`));
module.exports = app;
