/**
 * backend/controllers/McControllers/bulkStockController.js
 *
 * MC bulk material stock. Stock comes ONLY from the Bulk Material Receiving Store
 * (valid, not voided receipts of Bulk purchase orders).
 *
 * One BulkMaterialStock document = Style No + Model Code + Season + Article Code.
 * Buyer is not part of the key: every buyer draws from the same bulk pool.
 *
 *   receivedQty   total valid received qty of this style/model/season/article
 *   reservedQty   reserved by active Bulk PO lines that took stock from the pool
 *
 * Actual free stock for a Bulk PO line (Style, Model, Season, Article A):
 *   received - reserved - received qty already committed to active Bulk POs of this key
 * The received qty of an active PO stays inside that PO's ordered qty. It is not
 * counted again as free available stock for a new PO.
 */

const crypto = require('crypto');
const { BulkMaterialStock, DevelopmentPurchaseOrder } = require('../../models/model');
const { HttpError } = require('../userControllers/userController');
const { EPS, round3, norm } = require('../DevelopmentControllers/requirements');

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

const leftOf = (d) => round3((d.receivedQty || 0) - (d.reservedQty || 0));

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
    note: ctx.note || '',
  };
}

/** Rebuild receivedQty of every BulkMaterialStock document from valid bulk PO receipts. */
async function syncStockFromReceipts() {
  const agg = await DevelopmentPurchaseOrder.aggregate([
    { $match: { orderType: 'Bulk', status: 'Active' } },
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
      ops.push({ updateOne: { filter: { _id: d._id }, update: { $set: { receivedQty: qty } } } });
    }
  }
  for (const [id, t] of totals) {
    if (seen.has(id) || !(t.qty > 0)) continue;
    ops.push({
      updateOne: {
        filter: { styleNo: t.styleNo, modelCode: t.modelCode, season: t.season, articleCode: t.articleCode },
        update: { $set: { receivedQty: t.qty } },
        upsert: true,
      },
    });
  }
  if (ops.length) await BulkMaterialStock.bulkWrite(ops, { ordered: false });
  return totals;
}

/** Active Bulk PO ordered qty and valid received qty per pool key. */
async function activePoTotals() {
  const pos = await DevelopmentPurchaseOrder.find({ orderType: 'Bulk', status: 'Active' })
    .select('lines.styleNo lines.modelCode lines.season lines.articleCode lines.qty receipts.styleNo receipts.modelCode receipts.season receipts.articleCode receipts.qty receipts.voided')
    .lean();
  const poQty = new Map();
  const received = new Map();
  for (const po of pos) {
    for (const l of po.lines || []) {
      if (!norm(l.articleCode)) continue;
      const k = poolKeyOf(l);
      poQty.set(k, round3((poQty.get(k) || 0) + (Number(l.qty) || 0)));
    }
    for (const r of po.receipts || []) {
      if (r.voided || !(Number(r.qty) > 0) || !norm(r.articleCode)) continue;
      const k = poolKeyOf(r);
      received.set(k, round3((received.get(k) || 0) + Number(r.qty)));
    }
  }
  return { poQty, received };
}

const committedReceivedOf = (totals, key) => Math.min(totals.poQty.get(key) || 0, totals.received.get(key) || 0);

function buildPool(k, docs, poTotals) {
  const key = normalizeKey(k);
  const pk = poolKeyOf(key);
  const ownDoc = docs.find((d) => poolKeyOf(d) === pk) || null;
  const committed = ownDoc ? committedReceivedOf(poTotals, pk) : 0;
  const ownAvailable = ownDoc ? round3(Math.max(leftOf(ownDoc) - committed, 0)) : 0;
  const poolTotal = round3(ownDoc?.receivedQty || 0);
  return {
    articleCode: key.articleCode,
    styleNo: key.styleNo,
    modelCode: key.modelCode,
    season: key.season,
    own: ownDoc,
    committed,
    ownAvailable,
    releasedAvailable: 0,
    available: ownAvailable,
    poolTotal,
    previouslyAdjusted: round3(Math.max(poolTotal - ownAvailable, 0)),
  };
}

const summary = (p) => ({
  articleCode: p.articleCode,
  season: p.season,
  ownAvailable: p.ownAvailable,
  releasedAvailable: p.releasedAvailable,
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
  const poTotals = await activePoTotals();
  const out = new Map();
  for (const k of list) {
    const id = poolKeyOf(k);
    if (out.has(id)) continue;
    const articleDocs = docs.filter((d) => norm(d.articleCode) === k.articleCode);
    out.set(id, buildPool(k, articleDocs, poTotals));
  }
  return out;
}

async function getPool(key) {
  const k = normalizeKey(key);
  const pools = await poolsFor([k]);
  return pools.get(poolKeyOf(k));
}

/** Atomic reservation of one BulkMaterialStock document. */
async function tryReserve(id, take, committed, ctx) {
  const available = {
    $subtract: [
      {
        $subtract: [
          { $ifNull: ['$receivedQty', 0] },
          { $ifNull: ['$reservedQty', 0] },
        ],
      },
      round3(committed || 0),
    ],
  };
  return BulkMaterialStock.findOneAndUpdate(
    { _id: id, $expr: { $gte: [available, round3(take - EPS)] } },
    { $inc: { reservedQty: take }, $push: { ledger: ledgerEntry('Reserve', 'Own', take, ctx) } },
    { new: true }
  ).lean();
}

/**
 * Reserves up to `want` from the free bulk stock of key.
 * strict = true: all or nothing (rolls back and throws 409).
 */
async function reserve(key, want, ctx, { strict = false } = {}) {
  const k = normalizeKey(key);
  let left = round3(want);
  const sources = [];

  for (let i = 0; i < 30 && left > EPS; i += 1) {
    const pool = await getPool(k);
    if (!pool || !pool.own || pool.ownAvailable <= EPS) break;
    const take = round3(Math.min(left, pool.ownAvailable));
    const ok = await tryReserve(pool.own._id, take, pool.committed, ctx);
    if (!ok) continue;
    left = round3(left - take);
    const same = sources.find((x) => x.stockId === String(pool.own._id) && x.bucket === 'Own');
    if (same) same.qty = round3(same.qty + take);
    else sources.push({ stockId: String(pool.own._id), bucket: 'Own', qty: take });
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

/** Returns reserved bulk stock to its pool. */
async function unreserve(sources, ctx, note) {
  for (const src of [...(sources || [])].reverse()) {
    const qty = round3(src.qty);
    if (qty <= EPS) continue;
    const doc = await BulkMaterialStock.findOneAndUpdate(
      { _id: src.stockId, reservedQty: { $gte: round3(qty - EPS) } },
      {
        $inc: { reservedQty: -qty },
        $push: { ledger: ledgerEntry('Unreserve', src.bucket || 'Own', qty, { ...ctx, note: note || ctx.note }) },
      },
      { new: true }
    ).lean();
    if (!doc) {
      throw new HttpError(500, 'Bulk stock ledger mismatch while returning stock. Nothing was lost; contact the administrator.');
    }
  }
}

module.exports = {
  whoIs,
  poolKeyOf,
  leftOf,
  syncStockFromReceipts,
  poolsFor,
  getPool,
  summary,
  reserve,
  unreserve,
};
