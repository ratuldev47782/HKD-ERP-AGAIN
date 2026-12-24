/**
 * backend/controllers/DevelopmentControllers/stockController.js
 *
 * Development material stock. Stock comes ONLY from Material Receiving Store entries
 * (valid, not voided). No opening stock.
 *
 * One MaterialStock document = Style No + Model Code + Season + Article Code.
 * BUYER IS NOT PART OF THE KEY: every buyer draws from the same pool.
 *
 *   receivedQty       total valid received qty of this style/model/season/article (synced from receipts)
 *   reservedQty       reserved by POs of this same style/model/season (own stock)
 *   releasedUsedQty   reserved by POs of any season once the season is completed (free stock)
 *
 * Material of a style + model + season belongs to that style record until its season is
 * completed (DevelopmentBom.seasonCompletedAt). After that, all its material is free to
 * use in ANY season (matched by Article Code).
 *
 * Available for a PO line (Style, Model, Season, Article A):
 *   own left of (Style, Model, Season, A) when the season is not completed
 *   + left of every completed style record of Article A (any style, any season)
 *
 * Every change is also appended to the embedded `ledger`. Nothing is ever deleted.
 */

const crypto = require('crypto');
const { DevelopmentMaterialStock, DevelopmentBom, DevelopmentPurchaseOrder } = require('../../models/model');
const { HttpError } = require('../userControllers/userController');
const { EPS, round3, norm, bomNoOf } = require('./requirements');

/* ---------- helpers ---------- */

// "SS 2026" / "FW 2027" / "AW 2027" -> sortable number, or null when the label is not understood.
const seasonRank = (season) => {
  const m = /^(SS|SU|FW|AW)\s*-?\s*(\d{2,4})$/.exec(norm(season));
  if (!m) return null;
  let year = Number(m[2]);
  if (year < 100) year += 2000;
  return year * 10 + (m[1] === 'SS' || m[1] === 'SU' ? 1 : 2);
};

const styleKeyOf = (k) => `${norm(k.styleNo)}|${norm(k.modelCode)}|${norm(k.season)}`;
const poolKeyOf = (k) => `${styleKeyOf(k)}|${norm(k.articleCode)}`;

// Received - reserved (own) - reserved (free pool) - deducted by approved CAD requisitions.
const leftOf = (d) => round3((d.receivedQty || 0) - (d.reservedQty || 0) - (d.releasedUsedQty || 0) - (d.requisitionUsedQty || 0));
const whoIs = (u) => ({ userId: u._id, username: u.username });
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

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
    buyer: ctx.buyer || '', // history only, never restricts usage
    rowId: ctx.rowId || '',
    styleNo: ctx.styleNo || '',
    modelCode: ctx.modelCode || '',
    season: ctx.season || '',
    note: ctx.note || '',
  };
}

/* ---------- received qty sync (from Material Receiving Store) ---------- */

/** Rebuilds receivedQty of every MaterialStock document from valid (not voided) receipts. */
async function syncStockFromReceipts() {
  const agg = await DevelopmentPurchaseOrder.aggregate([
    { $match: { orderType: { $ne: 'Bulk' } } },
    { $unwind: '$receipts' },
    { $match: { 'receipts.voided': { $ne: true } } },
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
    const k = {
      styleNo: norm(g._id.styleNo),
      modelCode: norm(g._id.modelCode),
      season: norm(g._id.season),
      articleCode: norm(g._id.articleCode),
    };
    if (!k.styleNo || !k.season || !k.articleCode) continue;
    const id = poolKeyOf(k);
    totals.set(id, round3((totals.get(id) || 0) + (Number(g.qty) || 0)));
  }

  const docs = await DevelopmentMaterialStock.find({ styleNo: { $exists: true, $ne: '' } })
    .select('styleNo modelCode season articleCode receivedQty')
    .lean();
  const seen = new Set();
  const ops = [];
  for (const d of docs) {
    const id = poolKeyOf(d);
    if (!norm(d.styleNo) || !norm(d.season) || !norm(d.articleCode)) continue;
    seen.add(id);
    const qty = totals.get(id) || 0;
    if (round3(d.receivedQty || 0) !== qty) {
      ops.push({ updateOne: { filter: { _id: d._id }, update: { $set: { receivedQty: qty } } } });
    }
  }
  for (const [id, qty] of totals) {
    if (seen.has(id) || !(qty > 0)) continue;
    const [styleNo, modelCode, season, articleCode] = id.split('|');
    ops.push({
      updateOne: {
        filter: { styleNo, modelCode, season, articleCode },
        update: { $set: { receivedQty: qty } },
        upsert: true,
      },
    });
  }
  if (ops.length) await DevelopmentMaterialStock.bulkWrite(ops, { ordered: false });
  return totals;
}

/* ---------- pool calculation ---------- */

/** Set of "STYLE|MODEL|SEASON" whose season is completed. */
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
  const boms = await DevelopmentBom.find({
    $or: [...unique.values()],
    seasonCompletedAt: { $ne: null },
  })
    .select('styleNo modelCode season')
    .lean();
  return new Set(boms.map((b) => styleKeyOf(b)));
}

function buildPool(k, docs, completed) {
  const key = {
    styleNo: norm(k.styleNo),
    modelCode: norm(k.modelCode),
    season: norm(k.season),
    articleCode: norm(k.articleCode),
  };
  const myStyleKey = styleKeyOf(key);
  const ownCompleted = completed.has(myStyleKey);
  const ownDoc =
    docs.find((d) => styleKeyOf(d) === myStyleKey && norm(d.articleCode) === key.articleCode) || null;
  const own = ownCompleted ? null : ownDoc;

  const released = docs
    .filter((d) => norm(d.articleCode) === key.articleCode && completed.has(styleKeyOf(d)) && (d.receivedQty || 0) > 0)
    .sort((a, b) => (seasonRank(a.season) ?? 0) - (seasonRank(b.season) ?? 0) || styleKeyOf(a).localeCompare(styleKeyOf(b)))
    .map((d) => ({ doc: d, left: Math.max(leftOf(d), 0) }));

  const ownAvailable = own ? Math.max(leftOf(own), 0) : 0;
  const releasedAvailable = round3(released.reduce((n, r) => n + Math.max(r.left, 0), 0));
  const available = round3(ownAvailable + releasedAvailable);
  const poolTotal = round3(
    (own ? own.receivedQty || 0 : 0) + released.reduce((n, r) => n + (r.doc.receivedQty || 0), 0)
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
    available,
    poolTotal,
    previouslyAdjusted: round3(Math.max(poolTotal - available, 0)),
  };
}

/** Plain numbers only (safe to send to the browser or store in history). */
const summary = (p) => ({
  articleCode: p.articleCode,
  season: p.season,
  ownAvailable: p.ownAvailable,
  releasedAvailable: p.releasedAvailable,
  available: p.available,
  poolTotal: p.poolTotal,
  previouslyAdjusted: p.previouslyAdjusted,
});

/** keys: [{ styleNo, modelCode, season, articleCode }] -> Map(poolKey -> pool). One query for all. */
async function poolsFor(keys) {
  const list = keys
    .map((k) => ({
      styleNo: norm(k.styleNo),
      modelCode: norm(k.modelCode),
      season: norm(k.season),
      articleCode: norm(k.articleCode),
    }))
    .filter((k) => k.articleCode && k.season);
  const codes = [...new Set(list.map((k) => k.articleCode))];
  const docs = codes.length
    ? await DevelopmentMaterialStock.find({ articleCode: { $in: codes }, styleNo: { $exists: true, $ne: '' } })
        .select('-ledger')
        .lean()
    : [];
  const completed = await completedSet([...list, ...docs]);
  const out = new Map();
  for (const k of list) {
    const id = poolKeyOf(k);
    if (out.has(id)) continue;
    const articleDocs = docs.filter((d) => norm(d.articleCode) === k.articleCode);
    out.set(id, buildPool(k, articleDocs, completed));
  }
  return out;
}

async function getPool(key) {
  const k = {
    styleNo: norm(key.styleNo),
    modelCode: norm(key.modelCode),
    season: norm(key.season),
    articleCode: norm(key.articleCode),
  };
  const pools = await poolsFor([k]);
  return pools.get(poolKeyOf(k));
}

/* ---------- atomic reserve / unreserve ---------- */

async function tryReserve(id, bucket, take, ctx) {
  const field = bucket === 'Own' ? 'reservedQty' : 'releasedUsedQty';
  const avail = {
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
      { $ifNull: ['$requisitionUsedQty', 0] },
    ],
  };
  // The guard and the increment are ONE atomic operation: two POs can never take the same stock.
  return DevelopmentMaterialStock.findOneAndUpdate(
    { _id: id, $expr: { $gte: [avail, round3(take - EPS)] } },
    { $inc: { [field]: take }, $push: { ledger: ledgerEntry('Reserve', bucket, take, ctx) } },
    { new: true }
  ).lean();
}

/**
 * Reserves up to `want` for key = { styleNo, modelCode, season, articleCode }:
 * own material first (not completed), then material of completed seasons (any season).
 * strict = true: all or nothing (everything is rolled back and a 409 is thrown).
 * Returns { qty, sources: [{ stockId, bucket, qty }] }.
 */
async function reserve(key, want, ctx, { strict = false } = {}) {
  const k = {
    styleNo: norm(key.styleNo),
    modelCode: norm(key.modelCode),
    season: norm(key.season),
    articleCode: norm(key.articleCode),
  };
  let left = round3(want);
  const sources = [];

  for (let i = 0; i < 30 && left > EPS; i += 1) {
    const pool = await getPool(k);
    let target = null;
    let bucket = '';
    let avail = 0;
    if (pool.own && pool.ownAvailable > EPS) {
      target = pool.own;
      bucket = 'Own';
      avail = pool.ownAvailable;
    } else {
      const r = pool.released.find((x) => x.left > EPS);
      if (r) {
        target = r.doc;
        bucket = 'Released';
        avail = r.left;
      }
    }
    if (!target) break;

    const take = round3(Math.min(left, avail));
    const ok = await tryReserve(target._id, bucket, take, { ...ctx, season: k.season });
    if (!ok) continue; // somebody else took it first: look again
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
      `Stock of article ${k.articleCode} (${k.styleNo} / ${k.modelCode} / ${k.season}) changed: only ${got} of ${round3(want)} could be reserved. Reload and try again.`
    );
  }
  return { qty: got, sources };
}

/** Returns reserved stock to its pool (newest source first). Ledger gets an Unreserve entry. */
async function unreserve(sources, ctx, note) {
  for (const src of [...(sources || [])].reverse()) {
    const qty = round3(src.qty);
    if (qty <= EPS) continue;
    const field = src.bucket === 'Own' ? 'reservedQty' : 'releasedUsedQty';
    const doc = await DevelopmentMaterialStock.findOneAndUpdate(
      { _id: src.stockId, [field]: { $gte: round3(qty - EPS) } },
      { $inc: { [field]: -qty }, $push: { ledger: ledgerEntry('Unreserve', src.bucket, qty, { ...ctx, note: note || ctx.note }) } },
      { new: true }
    ).lean();
    if (!doc) {
      throw new HttpError(500, 'Stock ledger mismatch while returning stock. Nothing was lost; contact the administrator.');
    }
  }
}

/* ---------- HTTP: search style record, see its materials, complete season ---------- */

/** GET /stock/records?styleNo=&modelCode=&season=  — style records with their stock summary. */
async function listStockRecords(req, res, next) {
  try {
    await syncStockFromReceipts();
    const rx = (v) => new RegExp(escapeRe(String(v || '').trim()), 'i');
    const filter = {};
    if (req.query.styleNo) filter.styleNo = rx(req.query.styleNo);
    if (req.query.modelCode) filter.modelCode = rx(req.query.modelCode);
    if (req.query.season) filter.season = rx(req.query.season);

    const boms = await DevelopmentBom.find(filter).sort({ styleNo: 1, modelCode: 1, season: 1 }).limit(500).lean();
    const styleNos = [...new Set(boms.map((b) => norm(b.styleNo)))];
    const docs = styleNos.length
      ? await DevelopmentMaterialStock.find({ styleNo: { $in: styleNos } }).select('-ledger').lean()
      : [];

    const records = boms.map((b) => {
      const myKey = styleKeyOf(b);
      const myDocs = docs.filter((d) => styleKeyOf(d) === myKey);
      const articles = [...new Set(b.rows.map((r) => norm(r.articleCode)).filter(Boolean))];
      const stockOf = (a) => myDocs.find((d) => norm(d.articleCode) === a);
      let receivedQty = 0;
      let reservedQty = 0;
      let availableQty = 0;
      for (const a of articles) {
        const d = stockOf(a);
        if (!d) continue;
        receivedQty += d.receivedQty || 0;
        reservedQty += d.reservedQty || 0;
        availableQty += Math.max(leftOf(d), 0);
      }
      return {
        bomNo: b.bomNo || bomNoOf(b.styleNo, b.modelCode, b.season),
        styleNo: b.styleNo,
        modelCode: b.modelCode,
        season: b.season,
        completed: Boolean(b.seasonCompletedAt),
        completedAt: b.seasonCompletedAt || null,
        materialCount: b.rows.length,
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

/** GET /stock/materials?styleNo=&modelCode=&season= — all material of one style record. */
async function listStockMaterials(req, res, next) {
  try {
    const styleNo = norm(req.query.styleNo);
    const modelCode = norm(req.query.modelCode);
    const season = norm(req.query.season);
    if (!styleNo || !modelCode || !season) throw new HttpError(400, 'Style no, model and season are required.');

    await syncStockFromReceipts();
    const bom = await DevelopmentBom.findOne({ styleNo, modelCode, season }).lean();
    if (!bom) throw new HttpError(404, 'No style record found for this style no, model and season.');
    const docs = await DevelopmentMaterialStock.find({ styleNo, modelCode, season }).select('-ledger').lean();
    const docOf = (a) => docs.find((d) => norm(d.articleCode) === norm(a)) || null;

    const materials = bom.rows.map((r) => {
      const d = norm(r.articleCode) ? docOf(r.articleCode) : null;
      return {
        rowId: r.rowId,
        category: r.category,
        materialName: r.materialName,
        articleCode: r.articleCode || '',
        unit: r.unit,
        receivedQty: round3(d?.receivedQty || 0),
        reservedQty: round3(d?.reservedQty || 0),
        availableQty: d ? Math.max(leftOf(d), 0) : 0,
      };
    });

    const articles = [...new Set(bom.rows.map((r) => norm(r.articleCode)).filter(Boolean))];
    let receivedQty = 0;
    let reservedQty = 0;
    let availableQty = 0;
    for (const a of articles) {
      const d = docOf(a);
      if (!d) continue;
      receivedQty += d.receivedQty || 0;
      reservedQty += d.reservedQty || 0;
      availableQty += Math.max(leftOf(d), 0);
    }

    res.json({
      bomNo: bom.bomNo || bomNoOf(bom.styleNo, bom.modelCode, bom.season),
      styleNo: bom.styleNo,
      modelCode: bom.modelCode,
      season: bom.season,
      completed: Boolean(bom.seasonCompletedAt),
      completedAt: bom.seasonCompletedAt || null,
      materials,
      totals: { receivedQty: round3(receivedQty), reservedQty: round3(reservedQty), availableQty: round3(availableQty) },
    });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /stock/by-article — stock grouped by article code.
 * allocatedQty = received material of open seasons (kept for that season).
 * freeQty      = material of completed seasons still free to use in any season.
 */
async function listStockByArticle(req, res, next) {
  try {
    await syncStockFromReceipts();
    const docs = await DevelopmentMaterialStock.find({ styleNo: { $exists: true, $ne: '' }, articleCode: { $exists: true, $ne: '' } })
      .select('-ledger')
      .lean();
    const completed = await completedSet(docs);
    const map = new Map();
    for (const d of docs) {
      const code = norm(d.articleCode);
      if (!code) continue;
      if (!map.has(code)) map.set(code, { articleCode: d.articleCode, allocatedQty: 0, freeQty: 0 });
      const row = map.get(code);
      if (completed.has(styleKeyOf(d))) {
        row.freeQty = round3(row.freeQty + Math.max(leftOf(d), 0));
      } else {
        row.allocatedQty = round3(row.allocatedQty + (d.receivedQty || 0));
      }
    }
    const rows = [...map.values()].sort((a, b) => a.articleCode.localeCompare(b.articleCode));
    res.json({ rows });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /stock/complete-season  body: { styleNo, modelCode, season }
 * Completes the season of one style + model: all its material becomes free to use in any season.
 * Repeating this is harmless.
 */
async function completeSeason(req, res, next) {
  try {
    const styleNo = norm(req.body.styleNo);
    const modelCode = norm(req.body.modelCode);
    const season = norm(req.body.season);
    if (!styleNo || !modelCode || !season) throw new HttpError(400, 'Style no, model and season are required.');

    const bom = await DevelopmentBom.findOne({ styleNo, modelCode, season });
    if (!bom) throw new HttpError(404, 'No style record found for this style no, model and season.');
    if (!bom.seasonCompletedAt) {
      bom.seasonCompletedAt = new Date();
      await bom.save();
    }

    await syncStockFromReceipts();
    const docs = await DevelopmentMaterialStock.find({ styleNo, modelCode, season }).select('-ledger').lean();
    const availableQty = round3(docs.reduce((n, d) => n + Math.max(leftOf(d), 0), 0));
    res.json({
      styleNo,
      modelCode,
      season,
      completedAt: bom.seasonCompletedAt,
      availableQty,
      materials: docs
        .filter((d) => leftOf(d) > EPS)
        .map((d) => ({ articleCode: d.articleCode, availableQty: round3(Math.max(leftOf(d), 0)) })),
    });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  // used by poController / receivingController / requisitionController
  leftOf,
  seasonRank,
  poolKeyOf,
  syncStockFromReceipts,
  getPool,
  poolsFor,
  summary,
  reserve,
  unreserve,
  // routes
  listStockRecords,
  listStockMaterials,
  listStockByArticle,
  completeSeason,
};
