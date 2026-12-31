/**
 * backend/controllers/McControllers/bulkStockController.js
 *
 * MC bulk material stock. Physical stock comes ONLY from the Bulk Material Receiving
 * Store (valid, not voided receipts of Bulk purchase orders).
 *
 * One BulkMaterialStock document = Style No + Model Code + Season + Article Code.
 *
 *   receivedQty       valid received qty of this record
 *   reservedQty       reserved by POs of the same style/model/season, not yet used
 *   releasedUsedQty   reserved by POs of OTHER records (Global Free Stock), not yet used
 *   bookedUsedQty     reserved stock that has been used (issued to Cutting)
 *   cuttingIssuedQty  unreserved stock issued to Cutting
 *   issuedQty         older production usage
 *
 *   left = received - reserved - releasedUsed - bookedUsed - cuttingIssued - issued  (never < 0)
 *
 * Ownership rules
 *   - An open season keeps its stock: only its own style/model/season can use it.
 *   - Global Free Stock = what is left on records whose season is ended (any season may use it).
 *   - Cutting issue order: this style's PO reservations, then its own unreserved stock,
 *     then Global Free Stock.
 *   - A new PO can reserve: own stock that is not already bought for an active PO line,
 *     then Global Free Stock.
 *   - Ending a season releases the unused reservations of that style's POs.
 */

const crypto = require('crypto');
const { BulkMaterialStock, BulkPurchaseOrder, BulkStyle, CuttingRequisition } = require('../../models/model');
const { HttpError } = require('../userControllers/userController');
const { EPS, round3, norm } = require('../DevelopmentControllers/requirements');
const { locked, atomic } = require('./stockTx');

const whoIs = (u) => ({ userId: u._id, username: u.username });
const normalizeKey = (k = {}) => ({
  styleNo: norm(k.styleNo),
  modelCode: norm(k.modelCode),
  season: norm(k.season),
  articleCode: norm(k.articleCode),
});
const poolKeyOf = (k) => {
  const n = normalizeKey(k);
  return `${n.styleNo}|${n.modelCode}|${n.season}|${n.articleCode}`;
};
const styleKeyOf = (k) => `${norm(k.styleNo)}|${norm(k.modelCode)}|${norm(k.season)}`;

// "SS 2026" / "FW 2027" / "AW 2027" -> sortable number, or null when the label is not understood.
const seasonRank = (season) => {
  const m = /^(SS|SU|FW|AW)\s*-?\s*(\d{2,4})$/.exec(norm(season));
  if (!m) return null;
  let year = Number(m[2]);
  if (year < 100) year += 2000;
  return year * 10 + (m[1] === 'SS' || m[1] === 'SU' ? 1 : 2);
};

// Received - reserved (own) - reserved (pool) - production issued - booked used - cutting issued.
const leftOf = (d) =>
  round3(
    (d.receivedQty || 0) -
      (d.reservedQty || 0) -
      (d.releasedUsedQty || 0) -
      (d.issuedQty || 0) -
      (d.bookedUsedQty || 0) -
      (d.cuttingIssuedQty || 0)
  );

function ledgerEntry(type, bucket, qty, ctx = {}) {
  return {
    entryId: crypto.randomUUID(),
    type,
    bucket,
    qty: round3(qty),
    at: new Date(),
    by: ctx.by || null,
    poId: ctx.poId ? String(ctx.poId) : '',
    poNo: ctx.poNo || '',
    buyer: ctx.buyer || '',
    rowId: ctx.rowId || '',
    styleNo: ctx.styleNo || '',
    modelCode: ctx.modelCode || '',
    season: ctx.season || '',
    requisitionId: ctx.requisitionId || '',
    requisitionNo: ctx.requisitionNo || '',
    note: String(ctx.note || '').slice(0, 200),
  };
}

/** Rebuild receivedQty of every BulkMaterialStock document from valid bulk PO receipts. */
async function syncStockNow() {
  const agg = await BulkPurchaseOrder.aggregate([
    { $match: { status: 'Active' } },
    { $unwind: '$receipts' },
    { $match: { 'receipts.voided': { $ne: true }, 'receipts.qty': { $gt: 0 } } },
    {
      $group: {
        _id: {
          styleNo: '$receipts.styleNo',
          modelCode: '$receipts.modelCode',
          season: '$receipts.season',
          articleCode: '$receipts.articleCode',
        },
        qty: { $sum: '$receipts.qty' },
      },
    },
  ]);

  const totals = new Map();
  for (const g of agg) {
    const k = normalizeKey(g._id);
    if (!k.styleNo || !k.season || !k.articleCode) continue;
    const id = poolKeyOf(k);
    const row = totals.get(id) || { ...k, qty: 0 };
    row.qty = round3(row.qty + (Number(g.qty) || 0));
    totals.set(id, row);
  }

  const docs = await BulkMaterialStock.find({ styleNo: { $exists: true, $ne: '' } })
    .select('styleNo modelCode season articleCode receivedQty')
    .lean();
  const seen = new Set();
  const ops = [];
  for (const d of docs) {
    const k = normalizeKey(d);
    if (!k.styleNo || !k.season || !k.articleCode) continue;
    const id = poolKeyOf(k);
    seen.add(id);
    const qty = totals.get(id)?.qty || 0;
    if (round3(d.receivedQty || 0) !== qty) {
      const diff = round3(qty - (d.receivedQty || 0));
      ops.push({
        updateOne: {
          filter: { _id: d._id },
          update: {
            $set: { receivedQty: qty },
            $push: { ledger: ledgerEntry(diff > 0 ? 'Receive-in' : 'Adjust', '', diff, { ...k, note: diff > 0 ? 'Material received' : 'Receiving entry reduced' }) },
          },
        },
      });
    }
  }
  for (const [id, t] of totals) {
    if (seen.has(id) || !(t.qty > 0)) continue;
    ops.push({
      updateOne: {
        filter: { styleNo: t.styleNo, modelCode: t.modelCode, season: t.season, articleCode: t.articleCode },
        update: {
          $set: { receivedQty: t.qty },
          $push: { ledger: ledgerEntry('Receive-in', '', t.qty, { ...t, qty: undefined, note: 'Material received' }) },
        },
        upsert: true,
      },
    });
  }
  if (ops.length) await BulkMaterialStock.bulkWrite(ops, { ordered: false });
  return totals;
}

const syncStockFromReceipts = () => locked(syncStockNow);

/** Stock committed to active Bulk POs: min(PO qty, received), counted per PO line. */
async function activePoTotals() {
  const pos = await BulkPurchaseOrder.find({ status: 'Active' })
    .select('poNo lines.rowId lines.styleNo lines.modelCode lines.season lines.articleCode lines.qty receipts.rowId receipts.qty receipts.voided')
    .sort({ createdAt: 1 })
    .lean();
  const committed = new Map();
  const byPo = new Map();
  for (const po of pos) {
    const received = new Map();
    for (const r of po.receipts || []) {
      if (r.voided || !(Number(r.qty) > 0)) continue;
      received.set(r.rowId, round3((received.get(r.rowId) || 0) + Number(r.qty)));
    }
    const local = new Map();
    for (const l of po.lines || []) {
      if (!norm(l.articleCode)) continue;
      const qty = Math.min(Number(l.qty) || 0, received.get(l.rowId) || 0);
      if (!(qty > 0)) continue;
      const k = poolKeyOf(l);
      local.set(k, round3((local.get(k) || 0) + qty));
    }
    for (const [k, qty] of local) {
      committed.set(k, round3((committed.get(k) || 0) + qty));
      if (!byPo.has(k)) byPo.set(k, []);
      byPo.get(k).push({ poNo: po.poNo, qty });
    }
  }
  const ended = await BulkStyle.find({ seasonCompletedAt: { $ne: null } }).select('styleNo modelCode season').lean();
  return { committed, byPo, ended: new Set(ended.map((s) => styleKeyOf(s))) };
}

/** Stops a receipt from being reduced when that stock is already booked or used. */
async function assertCanReduce(receipt, lineQty, rowReceived, less) {
  const k = normalizeKey(receipt);
  const d = await BulkMaterialStock.findOne(k).select('-ledger').lean();
  if (!d) return;
  if (leftOf(d) - less < -EPS) {
    throw new HttpError(409, 'Cannot reduce by ' + less + ': part of this stock is already booked or used.');
  }
}

/** Set of "STYLE|MODEL|SEASON" whose season is ended. */
async function completedSet(keys) {
  const unique = new Map();
  for (const k of keys) {
    if (!norm(k.styleNo) || !norm(k.season)) continue;
    unique.set(styleKeyOf(k), {
      styleNo: norm(k.styleNo),
      modelCode: norm(k.modelCode),
      season: norm(k.season),
    });
  }
  if (!unique.size) return new Set();
  const styles = await BulkStyle.find({
    $or: [...unique.values()],
    seasonCompletedAt: { $ne: null },
  })
    .select('styleNo modelCode season')
    .lean();
  return new Set(styles.map((s) => styleKeyOf(s)));
}

/** Unreserved, unused qty of one stock document. */
function freeOf(doc) {
  return round3(Math.max(leftOf(doc), 0));
}

/**
 * Own stock a NEW PO may reserve. Material received against an active PO line was bought
 * for that line, so it cannot cover another line as well (it stays usable by Cutting).
 */
function reservableOf(doc, totals) {
  const key = poolKeyOf(doc);
  const used = (doc.issuedQty || 0) + (doc.cuttingIssuedQty || 0);
  const committed = Math.max(round3((totals.committed.get(key) || 0) - used), 0);
  return round3(Math.max(leftOf(doc) - committed, 0));
}

const bySeason = (a, b) =>
  (seasonRank(a.season) ?? 0) - (seasonRank(b.season) ?? 0) || styleKeyOf(a).localeCompare(styleKeyOf(b));

/** Stock a NEW PO of this key can reserve: own (open season), then Global Free Stock. */
function buildPool(k, docs, completed, totals) {
  const key = normalizeKey(k);
  const pk = poolKeyOf(key);
  const ownDoc = docs.find((d) => poolKeyOf(d) === pk) || null;
  const own = completed.has(styleKeyOf(key)) ? null : ownDoc;

  // Each stock document is counted exactly once. An ended style's own record comes first.
  const released = docs
    .filter((d) => norm(d.articleCode) === key.articleCode && completed.has(styleKeyOf(d)))
    .sort((a, b) => (poolKeyOf(a) === pk ? -1 : poolKeyOf(b) === pk ? 1 : bySeason(a, b)))
    .map((d) => ({ doc: d, left: freeOf(d) }));

  const ownAvailable = own ? reservableOf(own, totals) : 0;
  const releasedAvailable = round3(released.reduce((n, r) => n + r.left, 0));
  const available = round3(ownAvailable + releasedAvailable);
  const poolTotal = round3(
    released.reduce((n, r) => n + (r.doc.receivedQty || 0), 0) + (own ? own.receivedQty || 0 : 0)
  );
  return {
    articleCode: key.articleCode,
    styleNo: key.styleNo,
    modelCode: key.modelCode,
    season: key.season,
    own,
    released,
    ownAvailable,
    releasedAvailable,
    otherAvailable: 0,
    globalFree: releasedAvailable,
    available,
    poolTotal,
    previouslyAdjusted: round3(Math.max(poolTotal - available, 0)),
  };
}

const summary = (p) => ({
  articleCode: p.articleCode,
  season: p.season,
  ownAvailable: p.ownAvailable,
  releasedAvailable: p.releasedAvailable,
  otherAvailable: p.otherAvailable,
  globalFree: p.globalFree,
  available: p.available,
  poolTotal: p.poolTotal,
  previouslyAdjusted: p.previouslyAdjusted,
});

async function poolsFor(keys) {
  const list = keys.map(normalizeKey).filter((k) => k.articleCode && k.season);
  if (!list.length) return new Map();
  const codes = [...new Set(list.map((k) => k.articleCode))];
  const docs = await BulkMaterialStock.find({ articleCode: { $in: codes }, styleNo: { $exists: true, $ne: '' } })
    .select('-ledger')
    .lean();
  const completed = await completedSet([...list, ...docs]);
  const totals = await activePoTotals();
  const out = new Map();
  for (const k of list) {
    const id = poolKeyOf(k);
    if (out.has(id)) continue;
    const articleDocs = docs.filter((d) => norm(d.articleCode) === k.articleCode);
    out.set(id, buildPool(k, articleDocs, completed, totals));
  }
  return out;
}

async function getPool(key) {
  const k = normalizeKey(key);
  const pools = await poolsFor([k]);
  return pools.get(poolKeyOf(k));
}

/** Atomic reservation of one BulkMaterialStock document. */
async function tryReserve(id, bucket, take, ctx) {
  const field = bucket === 'Own' ? 'reservedQty' : 'releasedUsedQty';
  const available = {
    $subtract: [
      {
        $subtract: [
          {
            $subtract: [
              { $ifNull: ['$receivedQty', 0] },
              { $ifNull: ['$reservedQty', 0] },
            ],
          },
          { $ifNull: ['$releasedUsedQty', 0] },
        ],
      },
      {
        $add: [
          { $ifNull: ['$issuedQty', 0] },
          { $ifNull: ['$bookedUsedQty', 0] },
          { $ifNull: ['$cuttingIssuedQty', 0] },
        ],
      },
    ],
  };
  return BulkMaterialStock.findOneAndUpdate(
    { _id: id, $expr: { $gte: [available, round3(take - EPS)] } },
    { $inc: { [field]: take }, $push: { ledger: ledgerEntry('Reserve', bucket, take, ctx) } },
    { new: true }
  ).lean();
}

/**
 * Reserves up to `want` from the free bulk stock of key:
 * own material first (open season), then material of ended seasons (any season).
 * strict = true: all or nothing (rolls back and throws 409).
 */
async function reserve(key, want, ctx, { strict = false } = {}) {
  const k = normalizeKey(key);
  let left = round3(want);
  const sources = [];
  const skipped = new Set();
  const srcKey = (doc, bucket) => `${String(doc._id)}|${bucket}`;

  while (left > EPS) {
    const pool = await getPool(k);
    let target = null;
    let bucket = '';
    let avail = 0;
    if (pool && pool.own && pool.ownAvailable > EPS && !skipped.has(srcKey(pool.own, 'Own'))) {
      target = pool.own;
      bucket = 'Own';
      avail = pool.ownAvailable;
    } else {
      // Then Global Free Stock (ended seasons) only.
      const r = (pool?.released || []).find(
        (x) => x.left > EPS && !skipped.has(srcKey(x.doc, 'Released'))
      );
      if (r) {
        target = r.doc;
        bucket = 'Released';
        avail = r.left;
      }
    }
    if (!target) break;

    const take = round3(Math.min(left, avail));
    const ok = await tryReserve(target._id, bucket, take, { ...ctx, season: k.season });
    if (!ok) {
      skipped.add(srcKey(target, bucket));
      continue;
    }
    left = round3(left - take);
    const same = sources.find((x) => x.stockId === String(target._id) && x.bucket === bucket);
    if (same) same.qty = round3(same.qty + take);
    else sources.push({ stockId: String(target._id), bucket, qty: take });
  }

  const got = round3(round3(want) - left);
  if (strict && left > EPS) {
    await unreserve(sources, ctx, 'Rollback: not enough stock');
    throw new HttpError(
      409,
      `Bulk stock of article ${k.articleCode} (${k.styleNo} / ${k.modelCode} / ${k.season}) changed: only ${got} of ${round3(want)} could be reserved. Reload and try again.`
    );
  }
  return { qty: got, sources };
}

/* ---------- Cutting issue ---------- */

/** Unused reservations of active PO lines, grouped by the style/model/season/article of the line. */
async function openReservations(codes) {
  const pos = await BulkPurchaseOrder.find({ status: 'Active', 'lines.stockSources.0': { $exists: true } })
    .select('poNo customer lines.rowId lines.styleNo lines.modelCode lines.season lines.articleCode lines.stockSources')
    .sort({ createdAt: 1 })
    .lean();
  const out = new Map();
  for (const po of pos) {
    for (const l of po.lines || []) {
      if (!codes.has(norm(l.articleCode))) continue;
      const key = poolKeyOf(l);
      for (const src of l.stockSources || []) {
        const open = round3((src.qty || 0) - (src.usedQty || 0));
        if (!(open > EPS)) continue;
        if (!out.has(key)) out.set(key, []);
        out.get(key).push({
          poId: String(po._id),
          poNo: po.poNo,
          buyer: po.customer,
          rowId: l.rowId,
          stockId: String(src.stockId),
          bucket: src.bucket || 'Own',
          open,
        });
      }
    }
  }
  return out;
}

/**
 * What Cutting can be issued for each key: reserved for this style + own unreserved
 * stock (open season) + Global Free Stock. No quantity appears in two of these.
 */
async function cuttingPools(keys) {
  const list = keys.map(normalizeKey).filter((k) => k.articleCode && k.season);
  const out = new Map();
  if (!list.length) return out;
  const codes = new Set(list.map((k) => k.articleCode));
  const docs = await BulkMaterialStock.find({ articleCode: { $in: [...codes] }, styleNo: { $exists: true, $ne: '' } })
    .select('-ledger')
    .lean();
  const completed = await completedSet([...list, ...docs]);
  const reservations = await openReservations(codes);
  const byId = new Map(docs.map((d) => [String(d._id), d]));

  for (const k of list) {
    const pk = poolKeyOf(k);
    if (out.has(pk)) continue;
    const ownDoc = docs.find((d) => poolKeyOf(d) === pk) || null;
    const ownId = ownDoc ? String(ownDoc._id) : '';
    const ended = completed.has(styleKeyOf(k));
    // Reservations from the style's own record first, then those allocated from other records.
    const reserved = [...(reservations.get(pk) || [])].sort((a, b) => Number(a.stockId !== ownId) - Number(b.stockId !== ownId));
    const free = [];
    if (ownDoc && !ended) free.push({ doc: ownDoc, qty: freeOf(ownDoc), bucket: 'Own' });
    const released = docs
      .filter((d) => norm(d.articleCode) === k.articleCode && completed.has(styleKeyOf(d)))
      .sort((a, b) => (poolKeyOf(a) === pk ? -1 : poolKeyOf(b) === pk ? 1 : bySeason(a, b)));
    for (const d of released) free.push({ doc: d, qty: freeOf(d), bucket: 'Released' });

    const reservedQty = round3(reserved.reduce((n, r) => n + r.open, 0));
    const ownQty = ownDoc && !ended ? freeOf(ownDoc) : 0;
    const globalFree = round3(released.reduce((n, d) => n + freeOf(d), 0));
    out.set(pk, {
      reserved,
      free,
      byId,
      reservedQty,
      ownQty,
      globalFree,
      available: round3(reservedQty + ownQty + globalFree),
    });
  }
  return out;
}

async function cuttingPool(key) {
  return (await cuttingPools([key])).get(poolKeyOf(key));
}

const sourceOf = (doc) => ({
  stockId: String(doc._id),
  styleNo: norm(doc.styleNo),
  modelCode: norm(doc.modelCode),
  season: norm(doc.season),
  articleCode: norm(doc.articleCode),
});

const mismatch = () =>
  new HttpError(409, 'Stock does not match the PO reservation records. Nothing was changed. Check the Stock Summary warnings.');

/** Moves qty between "reserved" and "used" on one PO line. delta > 0 marks as used. */
async function moveUsed(src, delta, { release = false } = {}) {
  const po = await BulkPurchaseOrder.findById(src.poId).lean();
  const line = po?.lines?.find((l) => l.rowId === src.rowId);
  if (!line) throw mismatch();
  const sources = line.stockSources.map((s) => ({ ...s }));
  let left = round3(Math.abs(delta));
  let removed = 0;
  for (const s of sources) {
    if (left <= EPS) break;
    if (String(s.stockId) !== src.stockId || (s.bucket || 'Own') !== src.bucket) continue;
    const room = delta > 0 ? round3(s.qty - (s.usedQty || 0)) : s.usedQty || 0;
    const t = round3(Math.min(left, Math.max(room, 0)));
    if (!(t > 0)) continue;
    s.usedQty = round3((s.usedQty || 0) + (delta > 0 ? t : -t));
    if (release) {
      s.qty = round3(s.qty - t);
      removed = round3(removed + t);
    }
    left = round3(left - t);
  }
  if (left > EPS) throw mismatch();
  const set = { 'lines.$[l].stockSources': sources.filter((s) => s.qty > EPS) };
  if (release) set['lines.$[l].stockQty'] = round3(Math.max((line.stockQty || 0) - removed, 0));
  await BulkPurchaseOrder.updateOne({ _id: po._id }, { $set: set }, { arrayFilters: [{ 'l.rowId': src.rowId }] });
}

const poCtx = (ctx, src) => ({ ...ctx, poId: src.poId, poNo: src.poNo, rowId: src.rowId });
const reservedField = (bucket) => (bucket === 'Own' ? 'reservedQty' : 'releasedUsedQty');
const atLeast = (field, qty) => ({ $expr: { $gte: [{ $ifNull: [`$${field}`, 0] }, round3(qty - EPS)] } });

/** Takes one planned source out of stock. Guarded: throws when the balance is not there. */
async function takeSource(src, ctx) {
  if (src.kind === 'Reserved') {
    const field = reservedField(src.bucket);
    const res = await BulkMaterialStock.updateOne(
      { _id: src.stockId, ...atLeast(field, src.qty) },
      {
        $inc: { [field]: -src.qty, bookedUsedQty: src.qty },
        $push: { ledger: ledgerEntry('Issue', src.bucket, src.qty, poCtx(ctx, src)) },
      }
    );
    if (!res.matchedCount) throw mismatch();
    try {
      await moveUsed(src, src.qty);
    } catch (error) {
      await BulkMaterialStock.updateOne({ _id: src.stockId }, { $inc: { [field]: src.qty, bookedUsedQty: -src.qty } });
      throw error;
    }
    return;
  }
  const res = await BulkMaterialStock.updateOne(
    {
      _id: src.stockId,
      $expr: {
        $gte: [
          {
            $subtract: [
              { $ifNull: ['$receivedQty', 0] },
              {
                $add: ['reservedQty', 'releasedUsedQty', 'issuedQty', 'bookedUsedQty', 'cuttingIssuedQty'].map((f) => ({
                  $ifNull: [`$${f}`, 0],
                })),
              },
            ],
          },
          round3(src.qty - EPS),
        ],
      },
    },
    { $inc: { cuttingIssuedQty: src.qty }, $push: { ledger: ledgerEntry('Issue', src.bucket, src.qty, ctx) } }
  );
  if (!res.matchedCount) throw new HttpError(409, 'Stock changed while issuing. Nothing was issued. Reload and try again.');
}

/**
 * Puts issued sources back exactly where they came from.
 * seasonEnded: a used reservation of an ended style is freed instead of reserved again.
 */
async function reverseCutting(sources, ctx, { seasonEnded = false } = {}) {
  for (const src of [...(sources || [])].reverse()) {
    const qty = round3(src.qty);
    if (!(qty > EPS)) continue;
    const reserved = src.kind === 'Reserved';
    const usedField = reserved ? 'bookedUsedQty' : 'cuttingIssuedQty';
    const inc = { [usedField]: -qty };
    if (reserved && !seasonEnded) inc[reservedField(src.bucket)] = qty;
    const res = await BulkMaterialStock.updateOne(
      { _id: src.stockId, ...atLeast(usedField, qty) },
      { $inc: inc, $push: { ledger: ledgerEntry('Adjust', src.bucket || 'Own', qty, reserved ? poCtx(ctx, src) : ctx) } }
    );
    if (!res.matchedCount) throw mismatch();
    if (reserved) await moveUsed(src, -qty, { release: seasonEnded });
  }
}

/** Issues `want` to Cutting. All or nothing. Returns the exact sources used. */
async function issueToCutting(key, want, ctx) {
  const k = normalizeKey(key);
  const need = round3(want);
  const pool = await cuttingPool(k);
  const plan = [];
  let left = need;
  for (const r of pool?.reserved || []) {
    if (left <= EPS) break;
    const doc = pool.byId.get(r.stockId);
    if (!doc) throw mismatch();
    const qty = round3(Math.min(left, r.open));
    plan.push({ ...sourceOf(doc), bucket: r.bucket, kind: 'Reserved', poId: r.poId, poNo: r.poNo, rowId: r.rowId, qty });
    left = round3(left - qty);
  }
  for (const f of pool?.free || []) {
    if (left <= EPS) break;
    const qty = round3(Math.min(left, f.qty));
    if (!(qty > 0)) continue;
    plan.push({ ...sourceOf(f.doc), bucket: f.bucket, kind: 'Free', poId: '', poNo: '', rowId: '', qty });
    left = round3(left - qty);
  }
  if (left > EPS) {
    throw new HttpError(
      409,
      `Not enough stock for article ${k.articleCode}: ${round3(need - left)} available, ${need} needed. Nothing was issued.`
    );
  }
  const done = [];
  try {
    for (const src of plan) {
      await takeSource(src, ctx);
      done.push(src);
    }
  } catch (error) {
    await reverseCutting(done, { ...ctx, note: 'Rollback: cutting issue failed' });
    throw error;
  }
  return { qty: need, sources: plan };
}

/** Put back reservations that were just released (exact stock documents, no new picking). */
async function restoreReserved(sources, ctx, note) {
  for (const src of sources || []) {
    const qty = round3(src.qty);
    if (qty <= EPS) continue;
    const field = src.bucket === 'Own' ? 'reservedQty' : 'releasedUsedQty';
    const res = await BulkMaterialStock.updateOne(
      { _id: src.stockId },
      {
        $inc: { [field]: qty },
        $push: { ledger: ledgerEntry('Reserve', src.bucket || 'Own', qty, { ...ctx, note: note || ctx.note }) },
      }
    );
    if (!res.matchedCount) {
      throw new HttpError(500, 'Bulk stock ledger mismatch while restoring stock. Contact the administrator.');
    }
  }
}

/** Returns reserved bulk stock to its pool. All or nothing: a failed return restores what it already returned. */
async function unreserve(sources, ctx, note) {
  const done = [];
  try {
    for (const src of [...(sources || [])].reverse()) {
      const qty = round3(src.qty);
      if (qty <= EPS) continue;
      const field = src.bucket === 'Own' ? 'reservedQty' : 'releasedUsedQty';
      const doc = await BulkMaterialStock.findOneAndUpdate(
        { _id: src.stockId, [field]: { $gte: round3(qty - EPS) } },
        {
          $inc: { [field]: -qty },
          $push: { ledger: ledgerEntry('Unreserve', src.bucket || 'Own', qty, { ...ctx, note: note || ctx.note }) },
        },
        { new: true }
      ).lean();
      if (!doc) {
        throw new HttpError(500, 'Bulk stock ledger mismatch while returning stock. Nothing was lost; contact the administrator.');
      }
      done.push(src);
    }
  } catch (error) {
    if (done.length) {
      try {
        await restoreReserved(done, ctx, 'Rollback: stock return failed');
      } catch (rollbackError) {
        throw new HttpError(500, `${error.message} ${rollbackError.message}`);
      }
    }
    throw error;
  }
}

/* ---------- HTTP: Bulk Stock Management (bulk data only, separate from Development) ---------- */

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** GET /bulk/stock/records?styleNo=&modelCode=&season= — bulk stock per style, model and season. */
async function listStockRecords(req, res, next) {
  try {
    await syncStockFromReceipts();
    const rx = (v) => new RegExp(escapeRe(String(v || '').trim()), 'i');
    const filter = { 'boms.0': { $exists: true } };
    if (req.query.styleNo) filter.styleNo = rx(req.query.styleNo);
    if (req.query.modelCode) filter.modelCode = rx(req.query.modelCode);
    if (req.query.season) filter.season = rx(req.query.season);

    const styles = await BulkStyle.find(filter).sort({ styleNo: 1, modelCode: 1, season: 1 }).lean();
    const styleNos = [...new Set(styles.map((s) => norm(s.styleNo)))];
    const docs = styleNos.length
      ? await BulkMaterialStock.find({ styleNo: { $in: styleNos } }).select('-ledger').lean()
      : [];
    const poTotals = await activePoTotals();

    const records = styles.map((s) => {
      const myKey = styleKeyOf(s);
      const myDocs = docs.filter((d) => styleKeyOf(d) === myKey);
      const rows = (s.boms || []).flatMap((b) => b.rows || []);
      const articles = [...new Set(rows.map((r) => norm(r.articleCode)).filter(Boolean))];
      let receivedQty = 0;
      let reservedQty = 0;
      let releasedUsedQty = 0;
      let availableQty = 0;
      for (const a of articles) {
        const d = myDocs.find((x) => norm(x.articleCode) === a);
        if (!d) continue;
        receivedQty += d.receivedQty || 0;
        reservedQty += d.reservedQty || 0;
        releasedUsedQty += d.releasedUsedQty || 0;
        availableQty += freeOf(d, poTotals);
      }
      return {
        bomNo: s.boms?.[0]?.bomNo || '',
        styleNo: s.styleNo,
        modelCode: s.modelCode,
        season: s.season,
        completed: Boolean(s.seasonCompletedAt),
        completedAt: s.seasonCompletedAt || null,
        materialCount: rows.length,
        receivedQty: round3(receivedQty),
        reservedQty: round3(reservedQty),
        releasedUsedQty: round3(releasedUsedQty),
        availableQty: round3(availableQty),
      };
    });
    res.json({ records });
  } catch (error) {
    next(error);
  }
}

/** GET /bulk/stock/materials?styleNo=&modelCode=&season= — all bulk material of one style record. */
async function listStockMaterials(req, res, next) {
  try {
    const styleNo = norm(req.query.styleNo);
    const modelCode = norm(req.query.modelCode);
    const season = norm(req.query.season);
    if (!styleNo || !modelCode || !season) throw new HttpError(400, 'Style no, model and season are required.');

    await syncStockFromReceipts();
    const style = await BulkStyle.findOne({ styleNo, modelCode, season }).lean();
    if (!style || !(style.boms || []).length) throw new HttpError(404, 'No style record found for this style no, model and season.');
    const docs = await BulkMaterialStock.find({ styleNo, modelCode, season }).select('-ledger').lean();
    const docOf = (a) => docs.find((d) => norm(d.articleCode) === norm(a)) || null;
    const poTotals = await activePoTotals();

    const pos = await BulkPurchaseOrder.find({
      status: 'Active',
      'lines.styleNo': styleNo,
      'lines.modelCode': modelCode,
      'lines.season': season,
    })
      .select(
        'poNo supplier orderDate lines.rowId lines.styleNo lines.modelCode lines.season lines.articleCode lines.materialName lines.unit lines.qty receipts.rowId receipts.qty receipts.voided'
      )
      .sort({ createdAt: 1 })
      .lean();

    const poByArticle = new Map();
    const poOf = (a) => {
      const code = norm(a);
      if (!poByArticle.has(code)) poByArticle.set(code, { poQty: 0, poReceivedQty: 0, remainingToReceiveQty: 0, previousPos: [] });
      return poByArticle.get(code);
    };
    for (const po of pos) {
      const receivedByRow = new Map();
      for (const r of po.receipts || []) {
        if (r.voided || !(Number(r.qty) > 0)) continue;
        receivedByRow.set(r.rowId, round3((receivedByRow.get(r.rowId) || 0) + Number(r.qty)));
      }
      for (const l of po.lines || []) {
        if (!norm(l.articleCode)) continue;
        if (norm(l.styleNo) !== styleNo || norm(l.modelCode) !== modelCode || norm(l.season) !== season) continue;
        if (!(round3(l.qty) > EPS)) continue;
        const qty = round3(l.qty);
        const got = receivedByRow.get(l.rowId) || 0;
        const remaining = round3(Math.max(qty - got, 0));
        const bucket = poOf(l.articleCode);
        bucket.poQty = round3(bucket.poQty + qty);
        bucket.poReceivedQty = round3(bucket.poReceivedQty + got);
        bucket.remainingToReceiveQty = round3(bucket.remainingToReceiveQty + remaining);
        bucket.previousPos.push({
          poId: String(po._id),
          poNo: po.poNo,
          orderDate: po.orderDate || null,
          supplier: po.supplier || '',
          styleNo: l.styleNo,
          modelCode: l.modelCode,
          season: l.season,
          articleCode: l.articleCode,
          materialName: l.materialName || '',
          unit: l.unit || '',
          qty,
          receivedQty: got,
          remainingQty: remaining,
          overQty: round3(Math.max(got - qty, 0)),
        });
      }
    }
    for (const bucket of poByArticle.values()) bucket.previousPos.sort((a, b) => String(a.poNo).localeCompare(String(b.poNo)));

    const rows = (style.boms || []).flatMap((b) => b.rows || []);
    const materials = rows.map((r) => {
      const d = norm(r.articleCode) ? docOf(r.articleCode) : null;
      const po = norm(r.articleCode) ? poOf(r.articleCode) : { poQty: 0, poReceivedQty: 0, remainingToReceiveQty: 0, previousPos: [] };
      return {
        rowId: r.rowId,
        category: r.category,
        materialName: r.materialName,
        articleCode: r.articleCode || '',
        unit: r.unit,
        receivedQty: round3(d?.receivedQty || 0),
        reservedQty: round3(d?.reservedQty || 0),
        releasedUsedQty: round3(d?.releasedUsedQty || 0),
        issuedQty: round3(d?.issuedQty || 0),
        availableQty: d ? freeOf(d, poTotals) : 0,
        poQty: po.poQty,
        poReceivedQty: po.poReceivedQty,
        remainingToReceiveQty: po.remainingToReceiveQty,
        previousPos: po.previousPos,
      };
    });

    const articles = [...new Set(rows.map((r) => norm(r.articleCode)).filter(Boolean))];
    let receivedQty = 0;
    let reservedQty = 0;
    let releasedUsedQty = 0;
    let availableQty = 0;
    let poQty = 0;
    let poReceivedQty = 0;
    let remainingToReceiveQty = 0;
    for (const a of articles) {
      const d = docOf(a);
      const po = poOf(a);
      poQty = round3(poQty + po.poQty);
      poReceivedQty = round3(poReceivedQty + po.poReceivedQty);
      remainingToReceiveQty = round3(remainingToReceiveQty + po.remainingToReceiveQty);
      if (!d) continue;
      receivedQty += d.receivedQty || 0;
      reservedQty += d.reservedQty || 0;
      releasedUsedQty += d.releasedUsedQty || 0;
      availableQty += freeOf(d, poTotals);
    }

    res.json({
      bomNo: style.boms?.[0]?.bomNo || '',
      styleNo: style.styleNo,
      modelCode: style.modelCode,
      season: style.season,
      completed: Boolean(style.seasonCompletedAt),
      completedAt: style.seasonCompletedAt || null,
      materials,
      totals: {
        receivedQty: round3(receivedQty),
        reservedQty: round3(reservedQty),
        releasedUsedQty: round3(releasedUsedQty),
        availableQty: round3(availableQty),
        poQty: round3(poQty),
        poReceivedQty: round3(poReceivedQty),
        remainingToReceiveQty: round3(remainingToReceiveQty),
      },
    });
  } catch (error) {
    next(error);
  }
}

/** GET /bulk/stock/by-article — bulk stock by article code (one row per PO + style + model + season + article). */
async function listStockByArticle(req, res, next) {
  try {
    await syncStockFromReceipts();
    const pos = await BulkPurchaseOrder.find({ status: 'Active' })
      .select(
        'poNo supplier orderDate status lines.rowId lines.styleNo lines.modelCode lines.season lines.articleCode lines.materialName lines.unit lines.qty receipts.rowId receipts.styleNo receipts.modelCode receipts.season receipts.articleCode receipts.qty receipts.voided'
      )
      .sort({ createdAt: 1 })
      .lean();

    const rows = [];
    const rowByKey = new Map();

    for (const po of pos) {
      const receivedByRow = new Map();
      for (const r of po.receipts || []) {
        if (r.voided || !(Number(r.qty) > 0)) continue;
        receivedByRow.set(r.rowId, round3((receivedByRow.get(r.rowId) || 0) + Number(r.qty)));
      }
      for (const l of po.lines || []) {
        if (!norm(l.articleCode)) continue;
        if (!(round3(l.qty) > EPS)) continue;
        const qty = round3(l.qty);
        const got = receivedByRow.get(l.rowId) || 0;
        const remaining = round3(Math.max(qty - got, 0));
        const pk = poolKeyOf(l);
        const key = `${po._id}|${pk}`;
        let row = rowByKey.get(key);
        if (!row) {
          row = {
            key,
            poolKey: pk,
            articleCode: l.articleCode,
            styleNo: l.styleNo,
            modelCode: l.modelCode,
            season: l.season,
            poId: String(po._id),
            poNo: po.poNo,
            orderDate: po.orderDate || null,
            supplier: po.supplier || '',
            poQty: 0,
            receivedQty: 0,
            remainingQty: 0,
            overQty: 0,
            availableStock: 0,
          };
          rowByKey.set(key, row);
          rows.push(row);
        }
        row.poQty = round3(row.poQty + qty);
        row.receivedQty = round3(row.receivedQty + got);
        row.remainingQty = round3(row.remainingQty + remaining);
        row.overQty = round3(row.overQty + Math.max(got - qty, 0));
      }
    }

    const docs = await BulkMaterialStock.find({ styleNo: { $exists: true, $ne: '' }, articleCode: { $exists: true, $ne: '' } })
      .select('-ledger')
      .lean();
    const docByPool = new Map();
    for (const d of docs) {
      if (!norm(d.articleCode)) continue;
      const pk = poolKeyOf(d);
      if (!docByPool.has(pk)) docByPool.set(pk, d);
    }

    const keys = [...rows.map((r) => ({ ...r })), ...docs];
    const pools = await poolsFor(keys);
    const availableOf = (poolKey) => pools.get(poolKey)?.available || 0;

    const poolsWithRows = new Set(rows.map((r) => r.poolKey));
    for (const [pk, d] of docByPool) {
      if (!poolsWithRows.has(pk) && availableOf(pk) > EPS) {
        rows.push({
          key: `stock|${pk}`,
          poolKey: pk,
          articleCode: d.articleCode,
          styleNo: d.styleNo,
          modelCode: d.modelCode,
          season: d.season,
          poId: '',
          poNo: '',
          orderDate: null,
          supplier: '',
          poQty: 0,
          receivedQty: 0,
          remainingQty: 0,
          overQty: 0,
          availableStock: 0,
        });
      }
    }

    for (const row of rows) row.availableStock = availableOf(row.poolKey);
    rows.sort(
      (a, b) =>
        String(a.articleCode).localeCompare(String(b.articleCode)) ||
        String(a.styleNo).localeCompare(String(b.styleNo)) ||
        String(a.modelCode).localeCompare(String(b.modelCode)) ||
        String(a.season).localeCompare(String(b.season)) ||
        String(a.poNo).localeCompare(String(b.poNo))
    );
    res.json({ rows });
  } catch (error) {
    next(error);
  }
}

/** Every movement of one style/model/season/article, from the stock ledgers. */
async function stockHistory(pk) {
  const [styleNo, modelCode, season, articleCode] = String(pk).split('|').map(norm);
  const docs = await BulkMaterialStock.find({ articleCode }).select('styleNo modelCode season articleCode ledger').lean();
  const own = styleKeyOf({ styleNo, modelCode, season });
  const out = [];
  for (const d of docs) {
    for (const e of d.ledger || []) {
      const mine = styleKeyOf(d) === own;
      // PO entries carry the style of the PO line; receipt entries only belong to the record.
      const forStyle = e.styleNo ? styleKeyOf(e) : styleKeyOf(d);
      if (!mine && forStyle !== own) continue;
      out.push({
        entryId: e.entryId,
        at: e.at,
        type: e.type,
        bucket: e.bucket,
        qty: e.qty,
        poNo: e.poNo || '',
        requisitionNo: e.requisitionNo || '',
        by: e.by?.username || '',
        note: e.note || '',
        source: `${d.styleNo} / ${d.modelCode} / ${d.season}`,
        usedFor: forStyle.split('|').join(' / '),
      });
    }
  }
  return out.sort((a, b) => new Date(b.at) - new Date(a.at));
}

/**
 * One row per Style + Model + Season + Article Code, built from BOM rows, stock records,
 * PO lines and cutting requisitions, so no stock can drop out of the list.
 *
 *   totalReceived = PO received + qty allocated from OTHER stock records
 *   totalIssued   = issued to Cutting for this style (any source) + older production usage
 *   available     = own unreserved stock (open season) + unused reservations of this style
 *   totalUsable   = available + Global Free Stock   (same figure the Cutting page shows)
 *
 * `problems` lists every balance that does not agree between the records.
 */
async function buildSummary() {
  const [styles, docs, pos, reqs] = [
    await BulkStyle.find({}).lean(),
    await BulkMaterialStock.find({ styleNo: { $exists: true, $ne: '' } }).select('-ledger').lean(),
    await BulkPurchaseOrder.find({ status: 'Active' })
      .select('poNo lines.rowId lines.styleNo lines.modelCode lines.season lines.articleCode lines.unit lines.materialName lines.stockSources receipts.styleNo receipts.modelCode receipts.season receipts.articleCode receipts.qty receipts.voided')
      .sort({ createdAt: 1 })
      .lean(),
    await CuttingRequisition.find({}).lean(),
  ];

  const styleOf = new Map(styles.map((s) => [styleKeyOf(s), s]));
  const ended = new Set(styles.filter((s) => s.seasonCompletedAt).map((s) => styleKeyOf(s)));
  const rows = new Map();
  const rowOf = (k) => {
    const n = normalizeKey(k);
    if (!n.styleNo || !n.season || !n.articleCode) return null;
    const pk = poolKeyOf(n);
    let row = rows.get(pk);
    if (!row) {
      const style = styleOf.get(styleKeyOf(n));
      row = {
        key: pk,
        ...n,
        buyer: style?.customer || '',
        completed: ended.has(styleKeyOf(n)),
        unit: '',
        items: new Set(),
        stockId: '',
        poReceivedQty: 0,
        adjustedQty: 0,
        cuttingIssuedQty: 0,
        allocatedQty: 0,
        consumedQty: 0,
        reservedQty: 0,
        allocations: new Map(),
        givenOut: new Map(),
        record: { received: 0, reserved: 0, consumed: 0, issued: 0, left: 0 },
        problems: [],
      };
      rows.set(pk, row);
    }
    return row;
  };
  const describe = (r, name, unit) => {
    if (!r) return;
    if (name) r.items.add(name);
    if (!r.unit && unit) r.unit = unit;
  };

  for (const s of styles) {
    for (const b of s.boms || []) {
      for (const m of b.rows || []) {
        describe(rowOf({ ...normalizeKey(s), articleCode: m.articleCode }), m.materialName, m.unit);
      }
    }
  }

  const docById = new Map();
  for (const d of docs) {
    docById.set(String(d._id), d);
    const r = rowOf(d);
    if (!r) continue;
    r.stockId = String(d._id);
    r.record = {
      received: round3(d.receivedQty || 0),
      reserved: round3((d.reservedQty || 0) + (d.releasedUsedQty || 0)),
      consumed: round3(d.bookedUsedQty || 0),
      issued: round3((d.cuttingIssuedQty || 0) + (d.issuedQty || 0)),
      left: leftOf(d),
    };
  }

  // What the source records should hold, according to PO lines and requisitions.
  const expected = new Map();
  const expectedOf = (id) => {
    if (!expected.has(id)) expected.set(id, { reserved: 0, used: 0, free: 0 });
    return expected.get(id);
  };
  const receipts = new Map();
  const reservedKindUsed = new Map(); // row key -> qty consumed by cutting from reservations

  for (const po of pos) {
    for (const rc of po.receipts || []) {
      if (rc.voided || !(Number(rc.qty) > 0)) continue;
      const r = rowOf(rc);
      if (r) receipts.set(r.key, round3((receipts.get(r.key) || 0) + rc.qty));
    }
    for (const l of po.lines || []) {
      const r = rowOf(l);
      describe(r, l.materialName, l.unit);
      for (const src of l.stockSources || []) {
        const qty = round3(src.qty || 0);
        const used = round3(src.usedQty || 0);
        if (!(qty > EPS)) continue;
        const stockId = String(src.stockId);
        const e = expectedOf(stockId);
        e.reserved = round3(e.reserved + qty - used);
        e.used = round3(e.used + used);
        if (!r) continue;
        const d = docById.get(stockId);
        const own = stockId === r.stockId;
        if (!d) r.problems.push(`${po.poNo}: the source stock record of ${qty} is missing.`);
        const id = `${po.poNo}|${stockId}`;
        const a = r.allocations.get(id) || {
          poNo: po.poNo,
          from: d ? `${d.styleNo} / ${d.modelCode} / ${d.season}` : 'Missing record',
          own,
          allocated: 0,
          consumed: 0,
          remaining: 0,
        };
        a.allocated = round3(a.allocated + qty);
        a.consumed = round3(a.consumed + used);
        a.remaining = round3(a.allocated - a.consumed);
        r.allocations.set(id, a);
        r.allocatedQty = round3(r.allocatedQty + qty);
        r.consumedQty = round3(r.consumedQty + used);
        r.reservedQty = round3(r.reservedQty + qty - used);
        if (!own) {
          r.adjustedQty = round3(r.adjustedQty + qty);
          const owner = d ? rows.get(poolKeyOf(d)) : null;
          if (owner) {
            const gid = `po|${po.poNo}|${r.key}`;
            const g = owner.givenOut.get(gid) || { type: 'PO allocation', ref: po.poNo, to: r.key.split('|').slice(0, 3).join(' / '), qty: 0, consumed: 0 };
            g.qty = round3(g.qty + qty);
            g.consumed = round3(g.consumed + used);
            owner.givenOut.set(gid, g);
          }
        }
      }
    }
  }

  for (const q of reqs) {
    for (const item of q.items || []) {
      const r = rowOf({ styleNo: q.styleNo, modelCode: q.modelCode, season: q.season, articleCode: item.articleCode });
      describe(r, '', item.unit);
      if (!r) continue;
      let total = 0;
      for (const issue of item.issues || []) {
        if (issue.voided) continue;
        total = round3(total + issue.qty);
        const fromSources = round3((issue.sources || []).reduce((n, x) => n + x.qty, 0));
        if (Math.abs(fromSources - issue.qty) > EPS) r.problems.push(`${q.requisitionNo}: issue of ${issue.qty} has sources for ${fromSources}.`);
        for (const src of issue.sources || []) {
          if (src.kind === 'Reserved') {
            reservedKindUsed.set(r.key, round3((reservedKindUsed.get(r.key) || 0) + src.qty));
            continue;
          }
          const e = expectedOf(String(src.stockId));
          e.free = round3(e.free + src.qty);
          const d = docById.get(String(src.stockId));
          const owner = d ? rows.get(poolKeyOf(d)) : null;
          if (!d) r.problems.push(`${q.requisitionNo}: the source stock record of ${src.qty} is missing.`);
          if (owner && owner !== r) {
            const gid = `req|${q.requisitionNo}|${r.key}`;
            const g = owner.givenOut.get(gid) || { type: 'Cutting issue', ref: q.requisitionNo, to: r.key.split('|').slice(0, 3).join(' / '), qty: 0, consumed: 0 };
            g.qty = round3(g.qty + src.qty);
            g.consumed = g.qty;
            owner.givenOut.set(gid, g);
          }
        }
      }
      r.cuttingIssuedQty = round3(r.cuttingIssuedQty + total);
      if (Math.abs(total - (item.issuedQty || 0)) > EPS) r.problems.push(`${q.requisitionNo}: issued qty ${item.issuedQty} does not match its issue entries ${total}.`);
    }
  }

  const globalFree = new Map();
  for (const d of docs) {
    if (!ended.has(styleKeyOf(d))) continue;
    const code = norm(d.articleCode);
    globalFree.set(code, round3((globalFree.get(code) || 0) + freeOf(d)));
  }

  return [...rows.values()]
    .map((r) => {
      const d = r.stockId ? docById.get(r.stockId) : null;
      const e = expected.get(r.stockId) || { reserved: 0, used: 0, free: 0 };
      const check = (label, stored, should) => {
        if (Math.abs(round3(stored) - round3(should)) > EPS) r.problems.push(`${label}: stock record has ${round3(stored)}, documents show ${round3(should)}.`);
      };
      if (d) {
        check('Reserved', r.record.reserved, e.reserved);
        check('Used reservations', d.bookedUsedQty || 0, e.used);
        check('Issued from free stock', d.cuttingIssuedQty || 0, e.free);
      }
      check('Received', r.record.received, receipts.get(r.key) || 0);
      if (r.record.left < -EPS) r.problems.push(`Negative balance ${r.record.left}: more was reserved or used than received.`);

      const olderUsed = round3((d?.issuedQty || 0) + Math.max(r.consumedQty - (reservedKindUsed.get(r.key) || 0), 0));
      const ownFree = r.completed || !d ? 0 : freeOf(d);
      const available = round3(ownFree + r.reservedQty);
      const free = globalFree.get(r.articleCode) || 0;
      const { stockId, items, allocations, givenOut, ...rest } = r;
      return {
        ...rest,
        items: [...items],
        poReceivedQty: r.record.received,
        totalReceivedQty: round3(r.record.received + r.adjustedQty),
        otherIssuedQty: olderUsed,
        totalIssuedQty: round3(r.cuttingIssuedQty + olderUsed),
        ownFreeQty: ownFree,
        availableQty: available,
        givenOutQty: round3([...givenOut.values()].reduce((n, g) => n + g.qty, 0)),
        globalFreeQty: free,
        totalUsableQty: round3(available + free),
        allocations: [...allocations.values()],
        givenOut: [...givenOut.values()],
      };
    })
    .sort(
      (a, b) =>
        a.styleNo.localeCompare(b.styleNo) ||
        a.modelCode.localeCompare(b.modelCode) ||
        a.season.localeCompare(b.season) ||
        a.articleCode.localeCompare(b.articleCode)
    );
}

/** GET /bulk/stock/summary  (?history=STYLE|MODEL|SEASON|ARTICLE returns the movements of one row) */
async function listStockSummary(req, res, next) {
  try {
    if (req.query.history) return res.json({ movements: await stockHistory(req.query.history) });
    // Read inside the stock queue, so a half-saved change is never shown.
    const rows = await locked(async () => {
      await syncStockNow();
      return buildSummary();
    });
    res.json({ rows });
  } catch (error) {
    next(error);
  }
}

/** Returns the unused reservations of an ended style's POs to the stock they came from. */
async function releaseSeasonReservations(style, by) {
  const match = { styleNo: style.styleNo, modelCode: style.modelCode, season: style.season };
  const pos = await BulkPurchaseOrder.find({ status: 'Active', 'lines.styleNo': match.styleNo }).lean();
  for (const po of pos) {
    for (const l of po.lines || []) {
      if (styleKeyOf(l) !== styleKeyOf(match)) continue;
      const open = (l.stockSources || [])
        .map((x) => ({ stockId: x.stockId, bucket: x.bucket || 'Own', qty: round3(x.qty - (x.usedQty || 0)) }))
        .filter((x) => x.qty > EPS);
      if (!open.length) continue;
      const total = round3(open.reduce((n, x) => n + x.qty, 0));
      const ctx = { by, poId: po._id, poNo: po.poNo, buyer: po.customer, rowId: l.rowId, ...match, note: 'Season ended: unused reservation released' };
      await unreserve(open, ctx, ctx.note);
      const kept = l.stockSources.map((x) => ({ ...x, qty: round3(x.usedQty || 0) })).filter((x) => x.qty > EPS);
      await BulkPurchaseOrder.updateOne(
        { _id: po._id },
        {
          $set: {
            'lines.$[l].stockSources': kept,
            'lines.$[l].stockQty': round3(Math.max((l.stockQty || 0) - total, 0)),
          },
          $push: {
            stockAdjustments: {
              adjId: crypto.randomUUID(),
              kind: 'Update',
              rowId: l.rowId,
              buyer: po.customer,
              articleCode: l.articleCode,
              ...match,
              materialName: l.materialName,
              requiredQty: l.requiredQty,
              adjustedQty: -total,
              newPoQty: l.qty,
              at: new Date(),
              by: by.username,
            },
          },
        },
        { arrayFilters: [{ 'l.rowId': l.rowId }] }
      );
    }
  }
}

/**
 * POST /bulk/stock/complete-season  body: { styleNo, modelCode, season }
 * Ends the season of one style + model (not per BOM): unused PO reservations are released
 * and all leftover material becomes Global Free Stock. Repeating this is harmless.
 */
async function completeSeason(req, res, next) {
  try {
    const styleNo = norm(req.body.styleNo);
    const modelCode = norm(req.body.modelCode);
    const season = norm(req.body.season);
    if (!styleNo || !modelCode || !season) throw new HttpError(400, 'Style no, model and season are required.');

    const style = await BulkStyle.findOne({ styleNo, modelCode, season });
    if (!style || !(style.boms || []).length) throw new HttpError(404, 'No style record found for this style no, model and season.');
    await syncStockFromReceipts();
    if (!style.seasonCompletedAt) {
      style.seasonCompletedAt = new Date();
      await style.save();
    }
    await releaseSeasonReservations({ styleNo, modelCode, season }, whoIs(req.currentUser));

    const docs = await BulkMaterialStock.find({ styleNo, modelCode, season }).select('-ledger').lean();
    const availableQty = round3(docs.reduce((n, d) => n + freeOf(d), 0));
    res.json({
      styleNo,
      modelCode,
      season,
      completedAt: style.seasonCompletedAt,
      availableQty,
      materials: docs.filter((d) => freeOf(d) > EPS).map((d) => ({ articleCode: d.articleCode, availableQty: freeOf(d) })),
    });
  } catch (error) {
    next(error);
  }
}

/** POST /bulk/stock/reopen-season  body: { styleNo, modelCode, season } */
async function reopenSeason(req, res, next) {
  try {
    const key = { styleNo: norm(req.body.styleNo), modelCode: norm(req.body.modelCode), season: norm(req.body.season) };
    const style = await BulkStyle.findOne(key);
    if (!style || !style.seasonCompletedAt) throw new HttpError(409, 'This season is not ended.');
    if (await BulkMaterialStock.exists({ ...key, releasedUsedQty: { $gt: EPS } })) {
      throw new HttpError(409, 'Freed stock of this style is already booked. Cancel that booking first.');
    }
    const docs = await BulkMaterialStock.find(key).select('-ledger').lean();
    const short = docs.find((d) => leftOf(d) < -EPS);
    if (short) throw new HttpError(409, 'Cannot reopen: stock of article ' + short.articleCode + ' is already booked, used or issued.');
    style.seasonCompletedAt = null;
    await style.save();
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  whoIs,
  poolKeyOf,
  leftOf,
  assertCanReduce,
  syncStockFromReceipts,
  poolsFor,
  getPool,
  summary,
  reserve,
  unreserve,
  restoreReserved,
  issueToCutting,
  reverseCutting,
  cuttingPool,
  cuttingPools,
  listStockRecords,
  listStockMaterials,
  listStockByArticle,
  listStockSummary,
  completeSeason: atomic(completeSeason),
  reopenSeason: atomic(reopenSeason),
};