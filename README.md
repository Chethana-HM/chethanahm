# ♻ EcoPool — E-Waste Collection Pooling & Recycling Network
Prototype for challenge **CV-P03-009** (Protocol 03 · Hostile Takeover).

Connects informal e-waste collectors with authorised recyclers through geographic pooling,
transparent settlement and traceable handover.

## Run
```
npm install
npm start          # http://localhost:3000
npm test           # end-to-end check of the 10 kg + 15 kg + 20 kg = 45 kg scenario
```
Stack: Node.js + Express, JSON-file store (`data/db.json`, zero setup), vanilla JS + Leaflet/OpenStreetMap.

## Demo accounts (password `demo123`)
collector1/2/3 · recycler1 (approved) · recycler2 (pending approval) · admin

## Core MVP coverage
1. Role-based access – Collector / Recycler / Admin views, server-enforced.
2. Batch registration – category, est. weight, location (map click / GPS), photo.
3. Geographic pooling – Haversine distance; configurable radius (default 2.5 km) and threshold (default 40 kg).
4. Recycler actions – view pooled lots on map, request pickup (date).
5. Handover & verification – mark picked up, enter actual weight, upload proof photo.
6. Settlement – simulated payout (verified kg × ₹/kg), split per collector, digital receipt.
7. Traceability – per-batch timeline: submitted → pooled → picked up → verified → settled.

Optional extras: admin recycler approval, platform activity audit log, settings editor, demo-data loader.

## 2-minute demo flow
1. Log in as **admin** → *Load demo batches* (A 10 kg, B 15 kg, C 20 kg → 45 kg pool, READY).
2. **recycler1** → Request pickup → Mark picked up → Verify (weight + photo) → Settle (45 × ₹25 = ₹1,125).
3. **collector1** → *Trace* a batch and see the receipt.

## Attribution
Built from an anonymized concept (CV-P03-009) assigned in Round 2. All data is synthetic; payouts are simulated.
