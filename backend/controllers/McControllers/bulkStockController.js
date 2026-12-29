/**
 * backend/controllers/McControllers/bulkStockController.js
 *
 * MC bulk material stock. Stock comes ONLY from the Bulk Material Receiving Store
 * (valid, not voided receipts of Bulk purchase orders).
 *
 * One BulkMaterialStock document = Style No + Model Code + Season + Article Code.
 * Buyer is not part of the key: every buyer draws from the same bulk pool.
 *
 *   receivedQty       total valid received qty of this style/model/season/article
 *   reservedQty       reserved by POs of this same style/model/season (own stock)
 *   releasedUsedQty   reserved by POs of any season after the season is ended (free stock)
 *
 * Bulk material belongs to its style + model + season until that season is ended
 * (BulkStyle.seasonCompletedAt). After that, all its material is free to use in ANY
 * season (matched by Article Code). Season end is per style + model + season, NOT per BOM.
 *
 * Actual free stock for a Bulk PO line (Style, Model, Season, Article A):
 *   own left of (Style, Model, Season, A) when the season is not ended
 *   + left of every ended style record of Article A (any style, any season)
 * The received qty of an active PO stays inside that PO's ordered qty. It is not
 * counted again as free available stock for a new PO.
 */

const crypto = require('crypto');
const { BulkMaterialStock, BulkPurchaseOrder, BulkStyle } = require('../../models/model');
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
const styleKeyOf = (k) => `${norm(k.styleNo)}|${norm(k.modelCode)}|${norm(k.season)}`;

// "SS 2026" / "FW 2027" / "AW 2027" -> sortable number, or null when the label is not understood.
const seasonRank = (season) => {
  const m = /^(SS|SU|FW|AW)\s*-?\s*(\d{2,4})$/.exec(norm(season));
  if (!m) return null;
  let year = Number(m[2]);
  if (year < 100) year += 2000;
  return year * 10 + (m[1] === 'SS' || m[1] === 'SU' ? 1 : 2);
};

// Received - reserved (own) - reserved (free pool from ended seasons).
const leftOf = (d) => round3((d.receivedQty || 0) - (d.reservedQty || 0) - (d.releasedUsedQty || 0) - (d.issuedQty || 0) - (d.bookedUsedQty || 0));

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

const committedReceivedOf = (totals, key, issued = 0) => {
  // An ended season keeps nothing for its POs: everything not booked or used is free.
  if (totals.ended.has(key.split('|').slice(0, 3).join('|'))) return 0;
  return Math.max(round3((totals.committed.get(key) || 0) - (Number(issued) || 0)), 0);
};

/** Stops a receipt from being reduced when that stock is already booked or used. */
async function assertCanReduce(receipt, lineQty, rowReceived, less) {
  const k = normalizeKey(receipt);
  const d = await BulkMaterialStock.findOne(k).select('-ledger').lean();
  if (!d) return;
  const totals = await activePoTotals();
  const pk = poolKeyOf(k);
  const ended = totals.ended.has(styleKeyOf(k));
  const committed = totals.committed.get(pk) || 0;
  const drop = Math.min(lineQty, rowReceived) - Math.min(lineQty, rowReceived - less);
  const freeWith = (left, c) => round3(left - (ended ? 0 : Math.max(c - (d.issuedQty || 0), 0)));
  const now = freeWith(leftOf(d), committed);
  const after = freeWith(leftOf(d) - less, committed - drop);
  if (after < -EPS && after < now - EPS) {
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

/**
 * Qty of one stock document that is genuinely free. Receipts already received against an
 * active Bulk PO of the same style + model + season + article code stay committed to that
 * PO, even after the season is ended. They become free only when the season's PO is
 * cancelled/closed or the received qty is marked used in production.
 */
function freeOf(doc, poTotals) {
  const left = Math.max(leftOf(doc), 0);
  if (!left) return 0;
  return round3(Math.max(left - committedReceivedOf(poTotals, poolKeyOf(doc), doc.issuedQty), 0));
}

function buildPool(k, docs, completed, poTotals) {
  const key = normalizeKey(k);
  const pk = poolKeyOf(key);
  const ownDoc = docs.find((d) => poolKeyOf(d) === pk) || null;
  const own = completed.has(styleKeyOf(key)) ? null : ownDoc;
  const capacityOf = (d) => round3(Math.max(leftOf(d) - committedReceivedOf(poTotals, poolKeyOf(d), d.issuedQty), 0));

  const released = docs
    .filter((d) => norm(d.articleCode) === key.articleCode && completed.has(styleKeyOf(d)) && (d.receivedQty || 0) > 0)
    .sort((a, b) => (seasonRank(a.season) ?? 0) - (seasonRank(b.season) ?? 0) || styleKeyOf(a).localeCompare(styleKeyOf(b)))
    .map((d) => ({ doc: d, left: Math.max(capacityOf(d), 0) }));

  const ownAvailable = own ? capacityOf(own) : 0;
  const releasedAvailable = round3(released.reduce((n, r) => n + Math.max(r.left, 0), 0));
  const available = round3(ownAvailable + releasedAvailable);
  const poolTotal = round3((own ? own.receivedQty || 0 : 0) + released.reduce((n, r) => n + (r.doc.receivedQty || 0), 0));
  return {
    articleCode: key.articleCode,
    styleNo: key.styleNo,
    modelCode: key.modelCode,
    season: key.season,
    own,
    released,
    ownAvailable,
    releasedAvailable,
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
  const poTotals = await activePoTotals();
  const out = new Map();
  for (const k of list) {
    const id = poolKeyOf(k);
    if (out.has(id)) continue;
    const articleDocs = docs.filter((d) => norm(d.articleCode) === k.articleCode);
    out.set(id, buildPool(k, articleDocs, completed, poTotals));
  }
  return out;
}

async function getPool(key) {
  const k = normalizeKey(key);
  const pools = await poolsFor([k]);
  return pools.get(poolKeyOf(k));
}

/** Atomic reservation of one BulkMaterialStock document. */
async function tryReserve(id, bucket, take, committed, ctx) {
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
      { $add: [round3(committed || 0), { $ifNull: ['$issuedQty', 0] }, { $ifNull: ['$bookedUsedQty', 0] }] },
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
      const r = pool?.released?.find((x) => x.left > EPS && !skipped.has(srcKey(x.doc, 'Released')));
      if (r) {
        target = r.doc;
        bucket = 'Released';
        avail = r.left;
      }
    }
    if (!target) break;

    const poTotals = await activePoTotals();
    const committed = committedReceivedOf(poTotals, poolKeyOf(target), target.issuedQty);
    const take = round3(Math.min(left, avail));
    const ok = await tryReserve(target._id, bucket, take, committed, { ...ctx, season: k.season });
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

/**
 * GET /bulk/stock/summary — flat stock table: one row per bulk style material row.
 * Columns: Buyer, Season, Style, Model, Item, Article Code, Color, Details, Supplier, Avail.
 */
async function listStockSummary(req, res, next) {
  try {
    await syncStockFromReceipts();
    const styles = await BulkStyle.find({ 'boms.0': { $exists: true } })
      .sort({ styleNo: 1, modelCode: 1, season: 1 })
      .lean();
    const styleNos = [...new Set(styles.map((s) => norm(s.styleNo)).filter(Boolean))];
    // Ledger is read only to show which PO reserved the material (Reserve - Unreserve per PO).
    const docs = styleNos.length
      ? await BulkMaterialStock.find({ styleNo: { $in: styleNos } })
          .select('styleNo modelCode season articleCode receivedQty reservedQty issuedQty bookedUsedQty releasedUsedQty ledger.type ledger.bucket ledger.qty ledger.poNo')
          .lean()
      : [];
    const completed = new Set(styles.filter((s) => s.seasonCompletedAt).map((s) => styleKeyOf(s)));
    const poTotals = await activePoTotals();

    // Free-pool stock booked for a style by PO lines (stockSources on another style's stock doc).
    // Example: STK-BLK PO line for BULK-002 books 400 Yds from the ended BULK-001 free pool.
    const sourcePos = await BulkPurchaseOrder.find({ status: 'Active', 'lines.stockSources.0': { $exists: true } })
      .select('poNo lines.styleNo lines.modelCode lines.season lines.articleCode lines.stockSources')
      .sort({ createdAt: 1 })
      .lean();
    const poolBookings = new Map(); // poolKey -> Map(poNo|stockId|bucket -> { poNo, bucket, stockId, qty, usedQty })
    for (const po of sourcePos) {
      for (const l of po.lines || []) {
        if (!norm(l.articleCode)) continue;
        const key = poolKeyOf(l);
        for (const src of l.stockSources || []) {
          const qty = round3(Number(src.qty) || 0);
          if (!src.stockId || !(qty > EPS)) continue;
          if (!poolBookings.has(key)) poolBookings.set(key, new Map());
          const bucketKey = `${po.poNo}|${src.stockId}|${src.bucket || 'Own'}`;
          const map = poolBookings.get(key);
          const cur = map.get(bucketKey) || { poNo: po.poNo, bucket: src.bucket || 'Own', stockId: String(src.stockId), qty: 0, usedQty: 0 };
          cur.qty = round3(cur.qty + qty);
          cur.usedQty = round3(cur.usedQty + (Number(src.usedQty) || 0));
          map.set(bucketKey, cur);
        }
      }
    }
    const reservedCache = new Map();
    const reservedByOf = (d) => {
      if (!d) return [];
      const cacheKey = String(d._id);
      if (reservedCache.has(cacheKey)) return reservedCache.get(cacheKey);
      const map = new Map();
      const used = new Map();
      for (const e of d.ledger || []) {
        if (!e.poNo || !['Reserve', 'Unreserve', 'Issue'].includes(e.type)) continue;
        const k = `${e.poNo}|${e.bucket || 'Own'}`;
        const q = Number(e.qty) || 0;
        if (e.type === 'Issue') used.set(k, round3((used.get(k) || 0) + q));
        map.set(k, round3((map.get(k) || 0) + (e.type === 'Reserve' ? q : -q)));
      }
      // Receipts received against active POs are also kept for a PO even without a Reserve entry.
      const pk = poolKeyOf(d);
      let remaining = committedReceivedOf(poTotals, pk, d.issuedQty);
      for (const po of poTotals.byPo.get(pk) || []) {
        if (remaining <= EPS) break;
        const take = round3(Math.min(po.qty, remaining));
        if (take > EPS) {
          map.set(`${po.poNo}|Received`, round3((map.get(`${po.poNo}|Received`) || 0) + take));
        }
        remaining = round3(remaining - take);
      }
      const out = [...map.entries()]
        .filter(([k, qty]) => qty > EPS || (used.get(k) || 0) > EPS)
        .map(([k, qty]) => ({ poNo: k.split('|')[0], bucket: k.split('|')[1], qty: round3(qty), usedQty: used.get(k) || 0, stockId: String(d._id), pool: false }));
      reservedCache.set(cacheKey, out);
      return out;
    };
    const docOf = (s, articleCode) =>
      docs.find(
        (d) =>
          norm(d.styleNo) === norm(s.styleNo) &&
          norm(d.modelCode) === norm(s.modelCode) &&
          norm(d.season) === norm(s.season) &&
          norm(d.articleCode) === norm(articleCode)
      ) || null;

    const rows = [];
    for (const s of styles) {
      for (const b of s.boms || []) {
        for (const r of b.rows || []) {
          const d = norm(r.articleCode) ? docOf(s, r.articleCode) : null;
          const pk = norm(r.articleCode) ? poolKeyOf({ styleNo: s.styleNo, modelCode: s.modelCode, season: s.season, articleCode: r.articleCode }) : '';
          // Booked free-pool stock of another style/season belongs to this style material too.
          const poolEntries = pk ? [...(poolBookings.get(pk)?.values() || [])].filter((e) => !d || e.stockId !== String(d._id)) : [];
          const poolQty = round3(poolEntries.reduce((n, e) => n + e.qty, 0));
          const poolUsedQty = round3(poolEntries.reduce((n, e) => n + e.usedQty, 0));
          const ownReceivedQty = round3(d?.receivedQty || 0);
          const reservedBy = [...reservedByOf(d)];
          for (const e of poolEntries) {
            const same = reservedBy.find((x) => x.poNo === e.poNo && x.bucket === e.bucket && x.stockId === e.stockId);
            const leftQty = round3(Math.max(e.qty - e.usedQty, 0));
            if (same) {
              same.qty = round3(same.qty + leftQty);
              same.usedQty = round3((same.usedQty || 0) + e.usedQty);
            } else {
              reservedBy.push({ poNo: e.poNo, bucket: e.bucket, qty: leftQty, usedQty: e.usedQty, stockId: e.stockId, pool: true });
            }
          }
          rows.push({
            key: `${s._id}|${b._id}|${r.rowId}`,
            styleId: String(s._id),
            bomId: String(b._id),
            bomNo: b.bomNo || '',
            rowId: r.rowId || '',
            buyer: s.customer || '',
            season: s.season,
            styleNo: s.styleNo,
            modelCode: s.modelCode,
            item: r.materialName || '',
            materialModelCode: r.materialModelCode || '',
            articleCode: r.articleCode || '',
            color: r.materialColorName || '',
            details: r.materialDescription || '',
            supplier: r.supplier || '',
            category: r.category || '',
            cuttableWidth: r.cuttableWidth || '',
            size: r.size || '',
            countryOrigin: r.countryOrigin || '',
            unitPrice: round3(r.unitPrice || 0),
            consumption: round3(r.consumption || 0),
            wastage: round3(r.wastage || 0),
            unit: r.unit || '',
            completed: completed.has(styleKeyOf(s)),
            receivedQty: round3(ownReceivedQty + poolQty),
            ownReceivedQty,
            poolQty,
            poolUsedQty,
            reservedQty: round3(d?.reservedQty || 0),
            releasedUsedQty: round3(d?.releasedUsedQty || 0),
            issuedQty: round3(d?.issuedQty || 0),
            bookedUsedQty: round3(d?.bookedUsedQty || 0),
            reservedBy,
            availableQty: d ? freeOf(d, poTotals) : 0,
          });
        }
      }
    }
    res.json({ rows });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /bulk/stock/complete-season  body: { styleNo, modelCode, season }
 * Ends the season of one style + model (not per BOM): all its bulk material becomes free
 * to use in any season. Repeating this is harmless.
 */
async function completeSeason(req, res, next) {
  try {
    const styleNo = norm(req.body.styleNo);
    const modelCode = norm(req.body.modelCode);
    const season = norm(req.body.season);
    if (!styleNo || !modelCode || !season) throw new HttpError(400, 'Style no, model and season are required.');

    const style = await BulkStyle.findOne({ styleNo, modelCode, season });
    if (!style || !(style.boms || []).length) throw new HttpError(404, 'No style record found for this style no, model and season.');
    if (!style.seasonCompletedAt) {
      style.seasonCompletedAt = new Date();
      await style.save();
    }

    await syncStockFromReceipts();
    const docs = await BulkMaterialStock.find({ styleNo, modelCode, season }).select('-ledger').lean();
    const poTotals = await activePoTotals();
    const freeQtyOf = (d) => round3(Math.max(leftOf(d) - committedReceivedOf(poTotals, poolKeyOf(d), d.issuedQty), 0));
    const availableQty = round3(docs.reduce((n, d) => n + freeQtyOf(d), 0));
    res.json({
      styleNo,
      modelCode,
      season,
      completedAt: style.seasonCompletedAt,
      availableQty,
      materials: docs
        .filter((d) => freeQtyOf(d) > EPS)
        .map((d) => ({ articleCode: d.articleCode, availableQty: freeQtyOf(d) })),
    });
  } catch (error) {
    next(error);
  }
}

/** POST /bulk/stock/issue  body: { styleNo, modelCode, season, articleCode, qty }  (qty = TOTAL used so far) */
async function issueStock(req, res, next) {
  try {
    const k = normalizeKey(req.body);
    const qty = round3(Number(req.body.qty));
    if (!k.styleNo || !k.modelCode || !k.season || !k.articleCode) throw new HttpError(400, 'Style, model, season and article code are required.');
    if (!Number.isFinite(qty) || qty < 0) throw new HttpError(400, 'Used quantity must be 0 or more.');

    await syncStockFromReceipts();
    const doc = await BulkMaterialStock.findOne(k).select('-ledger').lean();
    if (!doc) throw new HttpError(404, 'No received stock for this material.');

    const ok = await BulkMaterialStock.findOneAndUpdate(
      {
        _id: doc._id,
        $expr: {
          $gte: [
            { $subtract: [{ $ifNull: ['$receivedQty', 0] }, { $add: [{ $ifNull: ['$reservedQty', 0] }, { $ifNull: ['$releasedUsedQty', 0] }, { $ifNull: ['$bookedUsedQty', 0] }] }] },
            round3(qty - EPS),
          ],
        },
      },
      {
        $set: { issuedQty: qty },
        $push: {
          ledger: ledgerEntry('Issue', 'Own', round3(qty - (doc.issuedQty || 0)), {
            by: whoIs(req.currentUser), ...k, note: `Used in production set to ${qty}`,
          }),
        },
      },
      { new: true }
    ).lean();
    if (!ok) throw new HttpError(409, 'Used quantity is more than the stock in store that is not booked by a PO.');
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
}

/** POST /bulk/stock/use-booked  body: { stockId, bucket, poNo, qty }  (qty = TOTAL used from this booking) */
async function useBookedStock(req, res, next) {
  try {
    const stockId = String(req.body.stockId || '');
    const poNo = String(req.body.poNo || '');
    const bucket = req.body.bucket === 'Released' ? 'Released' : 'Own';
    const qty = round3(Number(req.body.qty));
    if (!BulkMaterialStock.base.isValidObjectId(stockId) || !poNo) throw new HttpError(400, 'Stock and PO are required.');
    if (req.body.qty === '' || !Number.isFinite(qty) || qty < 0) throw new HttpError(400, 'Used quantity must be 0 or more.');

    const po = await BulkPurchaseOrder.findOne({ poNo, status: 'Active' });
    if (!po) throw new HttpError(404, 'Purchase order not found.');
    const matches = po.lines.flatMap((l) => (l.stockSources || []).filter((s) => s.stockId === stockId && s.bucket === bucket));
    if (!matches.length) throw new HttpError(404, 'This PO has no such stock booking.');
    const booked = round3(matches.reduce((n, s) => n + s.qty, 0));
    if (qty > booked + EPS) throw new HttpError(400, `Only ${booked} is booked on ${poNo}.`);
    const delta = round3(qty - matches.reduce((n, s) => n + (s.usedQty || 0), 0));
    if (Math.abs(delta) <= EPS) return res.json({ ok: true });

    const field = bucket === 'Own' ? 'reservedQty' : 'releasedUsedQty';
    const ctx = { by: whoIs(req.currentUser), poId: po._id, poNo, buyer: po.customer, note: `Booked stock used set to ${qty}` };
    const move = (d) =>
      BulkMaterialStock.updateOne(
        { _id: stockId, ...(d > 0 ? { [field]: { $gte: round3(d - EPS) } } : { bookedUsedQty: { $gte: round3(-d - EPS) } }) },
        { $inc: { [field]: -d, bookedUsedQty: d }, $push: { ledger: ledgerEntry('Issue', bucket, d, ctx) } }
      );
    if (!(await move(delta)).matchedCount) throw new HttpError(409, 'The stock changed. Reload and try again.');

    let left = qty;
    matches.forEach((s) => {
      s.usedQty = round3(Math.min(s.qty, left));
      left = round3(left - s.usedQty);
    });
    try {
      await po.save();
    } catch (error) {
      await move(-delta);
      throw error;
    }
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /bulk/stock/issue-total  body: { styleNo, modelCode, season, articleCode, qty }
 * qty = TOTAL material used in production for this style + model + season + article.
 * The server splits the total: own stock first, then own PO bookings, then free-pool bookings.
 */
async function issueTotalStock(req, res, next) {
  try {
    const k = normalizeKey(req.body);
    const total = round3(Number(req.body.qty));
    if (!k.styleNo || !k.modelCode || !k.season || !k.articleCode) {
      throw new HttpError(400, 'Style, model, season and article code are required.');
    }
    if (req.body.qty === '' || req.body.qty === null || req.body.qty === undefined || !Number.isFinite(total) || total < 0) {
      throw new HttpError(400, 'Used quantity must be 0 or more.');
    }

    await syncStockFromReceipts();
    const doc = await BulkMaterialStock.findOne(k).select('-ledger').lean();
    const pos = await BulkPurchaseOrder.find({ status: 'Active', 'lines.stockSources.0': { $exists: true } })
      .select('poNo customer lines.styleNo lines.modelCode lines.season lines.articleCode lines.stockSources')
      .sort({ createdAt: 1 });

    const keyOf = (o) => `${norm(o.styleNo)}|${norm(o.modelCode)}|${norm(o.season)}|${norm(o.articleCode)}`;
    const wantKey = poolKeyOf(k);
    const ownId = doc ? String(doc._id) : '';
    const ownMap = new Map();
    const poolMap = new Map();
    for (const po of pos) {
      for (const l of po.lines || []) {
        const lineMatches = keyOf(l) === wantKey;
        for (const src of l.stockSources || []) {
          const stockId = String(src.stockId || '');
          if (!stockId) continue;
          const bucket = src.bucket === 'Released' ? 'Released' : 'Own';
          const isOwn = Boolean(ownId) && stockId === ownId;
          if (!isOwn && !lineMatches) continue;
          const map = isOwn ? ownMap : poolMap;
          const mkey = `${po._id}|${stockId}|${bucket}`;
          if (!map.has(mkey)) map.set(mkey, { po, stockId, bucket, qty: 0, usedQty: 0, refs: [] });
          const e = map.get(mkey);
          const q = round3(Number(src.qty) || 0);
          e.qty = round3(e.qty + q);
          e.usedQty = round3(e.usedQty + (Number(src.usedQty) || 0));
          e.refs.push({ source: src, qty: q });
        }
      }
    }
    const bookings = [...ownMap.values(), ...poolMap.values()];

    const ownIssued = round3(doc?.issuedQty || 0);
    const capOwn = doc
      ? round3(Math.max((doc.receivedQty || 0) - (doc.reservedQty || 0) - (doc.releasedUsedQty || 0) - (doc.bookedUsedQty || 0), 0))
      : 0;
    const capBooked = round3(bookings.reduce((n, e) => n + e.qty, 0));
    const maxTotal = round3(capOwn + capBooked);
    if (total > maxTotal + EPS) {
      throw new HttpError(409, `Used quantity is more than the received stock. Maximum is ${maxTotal}.`);
    }

    let left = total;
    const newIssued = round3(Math.min(left, capOwn));
    left = round3(left - newIssued);
    const moves = [];
    for (const e of bookings) {
      const target = round3(Math.min(left, e.qty));
      left = round3(left - target);
      e.target = target;
      const delta = round3(target - e.usedQty);
      if (Math.abs(delta) > EPS) moves.push({ e, delta });
    }

    const by = whoIs(req.currentUser);
    const applyMove = async (m) => {
      const { e, delta } = m;
      const field = e.bucket === 'Own' ? 'reservedQty' : 'releasedUsedQty';
      const filter = {
        _id: e.stockId,
        ...(delta > 0 ? { [field]: { $gte: round3(delta - EPS) } } : { bookedUsedQty: { $gte: round3(-delta - EPS) } }),
      };
      const ctx = {
        by,
        poId: e.po._id,
        poNo: e.po.poNo,
        buyer: e.po.customer,
        styleNo: k.styleNo,
        modelCode: k.modelCode,
        season: k.season,
        note: `Used in production total set to ${total}`,
      };
      const out = await BulkMaterialStock.updateOne(filter, {
        $inc: { [field]: -delta, bookedUsedQty: delta },
        $push: { ledger: ledgerEntry('Issue', e.bucket, delta, ctx) },
      });
      if (!out.matchedCount) throw new HttpError(409, 'The stock changed. Reload and try again.');
    };

    const applied = [];
    let issuedApplied = 0;
    try {
      const issuedDelta = round3(newIssued - ownIssued);
      if (doc && Math.abs(issuedDelta) > EPS) {
        const out = await BulkMaterialStock.updateOne(
          {
            _id: doc._id,
            $expr: {
              $gte: [
                {
                  $subtract: [
                    { $ifNull: ['$receivedQty', 0] },
                    { $add: [{ $ifNull: ['$reservedQty', 0] }, { $ifNull: ['$releasedUsedQty', 0] }, { $ifNull: ['$bookedUsedQty', 0] }] },
                  ],
                },
                round3(newIssued - EPS),
              ],
            },
          },
          {
            $set: { issuedQty: newIssued },
            $push: { ledger: ledgerEntry('Issue', 'Own', issuedDelta, { by, ...k, note: `Used in production total set to ${total}` }) },
          }
        );
        if (!out.matchedCount) throw new HttpError(409, 'The stock changed. Reload and try again.');
        issuedApplied = issuedDelta;
      }
      for (const m of moves) {
        await applyMove(m);
        applied.push(m);
      }
      for (const e of bookings) {
        if (Math.abs(e.target - e.usedQty) <= EPS) continue;
        let rem = e.target;
        for (const ref of e.refs) {
          const u = round3(Math.min(ref.qty, rem));
          ref.source.usedQty = u;
          rem = round3(rem - u);
        }
        await e.po.save();
      }
    } catch (error) {
      for (const m of [...applied].reverse()) {
        await applyMove({ e: m.e, delta: -m.delta }).catch(() => {});
      }
      if (issuedApplied) {
        await BulkMaterialStock.updateOne(
          { _id: doc._id },
          {
            $inc: { issuedQty: -issuedApplied },
            $push: { ledger: ledgerEntry('Issue', 'Own', -issuedApplied, { by, ...k, note: 'Rollback' }) },
          }
        ).catch(() => {});
      }
      throw error;
    }
    res.json({ ok: true });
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
    // Reopening gives received stock back to its POs. Refuse if it was used meanwhile.
    const totals = await activePoTotals();
    const docs = await BulkMaterialStock.find(key).select('-ledger').lean();
    const short = docs.find(
      (d) => leftOf(d) - Math.max((totals.committed.get(poolKeyOf(d)) || 0) - (d.issuedQty || 0), 0) < -EPS
    );
    if (short) throw new HttpError(409, 'Cannot reopen: freed stock of article ' + short.articleCode + ' is already used.');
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
  listStockRecords,
  listStockMaterials,
  listStockByArticle,
  listStockSummary,
  completeSeason,
  issueStock,
  issueTotalStock,
  useBookedStock,
  reopenSeason,
};
