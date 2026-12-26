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
const { BulkMaterialStock, DevelopmentPurchaseOrder, SalesStyle } = require('../../models/model');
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

/* ---------- HTTP: Bulk Stock Management (bulk data only, separate from Development) ---------- */

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const styleKeyOf = (k) => `${norm(k.styleNo)}|${norm(k.modelCode)}|${norm(k.season)}`;

/** Free bulk stock of one stock document (same rule as the Bulk PO pool). */
const freeOf = (doc, poTotals) => {
  const left = Math.max(leftOf(doc), 0);
  if (!left) return 0;
  return round3(Math.max(left - committedReceivedOf(poTotals, poolKeyOf(doc)), 0));
};

/** GET /bulk/stock/records?styleNo=&modelCode=&season= — bulk stock per style, model and season. */
async function listStockRecords(req, res, next) {
  try {
    await syncStockFromReceipts();
    const rx = (v) => new RegExp(escapeRe(String(v || '').trim()), 'i');
    const filter = { 'boms.0': { $exists: true } };
    if (req.query.styleNo) filter.styleNo = rx(req.query.styleNo);
    if (req.query.modelCode) filter.modelCode = rx(req.query.modelCode);
    if (req.query.season) filter.season = rx(req.query.season);

    const styles = await SalesStyle.find(filter).sort({ styleNo: 1, modelCode: 1, season: 1 }).limit(500).lean();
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
      let availableQty = 0;
      for (const a of articles) {
        const d = myDocs.find((x) => norm(x.articleCode) === a);
        if (!d) continue;
        receivedQty += d.receivedQty || 0;
        reservedQty += d.reservedQty || 0;
        availableQty += freeOf(d, poTotals);
      }
      return {
        bomNo: s.boms?.[0]?.bomNo || '',
        styleNo: s.styleNo,
        modelCode: s.modelCode,
        season: s.season,
        materialCount: rows.length,
        receivedQty: round3(receivedQty),
        reservedQty: round3(reservedQty),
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
    const style = await SalesStyle.findOne({ styleNo, modelCode, season }).lean();
    if (!style || !(style.boms || []).length) throw new HttpError(404, 'No style record found for this style no, model and season.');
    const docs = await BulkMaterialStock.find({ styleNo, modelCode, season }).select('-ledger').lean();
    const docOf = (a) => docs.find((d) => norm(d.articleCode) === norm(a)) || null;
    const poTotals = await activePoTotals();

    const pos = await DevelopmentPurchaseOrder.find({
      orderType: 'Bulk',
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
      availableQty += freeOf(d, poTotals);
    }

    res.json({
      bomNo: style.boms?.[0]?.bomNo || '',
      styleNo: style.styleNo,
      modelCode: style.modelCode,
      season: style.season,
      materials,
      totals: {
        receivedQty: round3(receivedQty),
        reservedQty: round3(reservedQty),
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

/** GET /bulk/stock/by-article — bulk stock grouped by article code (one row per PO + style + model + season + article). */
async function listStockByArticle(req, res, next) {
  try {
    await syncStockFromReceipts();
    const pos = await DevelopmentPurchaseOrder.find({ orderType: 'Bulk', status: 'Active' })
      .select(
        'poNo supplier orderDate status lines.rowId lines.styleNo lines.modelCode lines.season lines.articleCode lines.materialName lines.unit lines.qty receipts.rowId receipts.styleNo receipts.modelCode receipts.season receipts.articleCode receipts.qty receipts.voided'
      )
      .sort({ createdAt: 1 })
      .lean();

    const rows = [];
    const rowByKey = new Map();
    const receivedByPool = new Map();
    const poQtyByPool = new Map();

    for (const po of pos) {
      const receivedByRow = new Map();
      for (const r of po.receipts || []) {
        if (r.voided || !(Number(r.qty) > 0)) continue;
        receivedByRow.set(r.rowId, round3((receivedByRow.get(r.rowId) || 0) + Number(r.qty)));
        if (norm(r.articleCode)) {
          const pk = poolKeyOf(r);
          receivedByPool.set(pk, round3((receivedByPool.get(pk) || 0) + Number(r.qty)));
        }
      }
      for (const l of po.lines || []) {
        if (!norm(l.articleCode)) continue;
        if (!(round3(l.qty) > EPS)) continue;
        const qty = round3(l.qty);
        const got = receivedByRow.get(l.rowId) || 0;
        const remaining = round3(Math.max(qty - got, 0));
        const pk = poolKeyOf(l);
        poQtyByPool.set(pk, round3((poQtyByPool.get(pk) || 0) + qty));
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
    const availableByPool = new Map();
    const docByPool = new Map();
    for (const d of docs) {
      if (!norm(d.articleCode)) continue;
      const pk = poolKeyOf(d);
      if (!docByPool.has(pk)) docByPool.set(pk, d);
      const committed = Math.min(poQtyByPool.get(pk) || 0, receivedByPool.get(pk) || 0);
      const available = round3(Math.max(leftOf(d) - committed, 0));
      if (available > EPS) availableByPool.set(pk, round3((availableByPool.get(pk) || 0) + available));
    }

    const poolsWithRows = new Set(rows.map((r) => r.poolKey));
    for (const [pk, d] of docByPool) {
      const available = availableByPool.get(pk) || 0;
      if (!poolsWithRows.has(pk) && available > EPS) {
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

    for (const row of rows) row.availableStock = availableByPool.get(row.poolKey) || 0;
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
  listStockRecords,
  listStockMaterials,
  listStockByArticle,
};
