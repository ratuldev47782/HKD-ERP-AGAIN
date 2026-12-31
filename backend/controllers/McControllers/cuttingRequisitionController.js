/**
 * backend/controllers/McControllers/cuttingRequisitionController.js
 *
 * Cutting Department material requisitions, issued by MC Bulk Stock.
 *
 * Cutting creates a requisition for one Style + Model + Season with one or more
 * Article Codes (Required Quantity + Unit: Yds / PCS). Submitting does not touch stock.
 *
 * MC Bulk Stock issues full or partial quantities. Order of use:
 *   1. stock reserved for this style by its POs (marked consumed on the PO),
 *   2. this style's own unreserved stock,
 *   3. Global Free Stock (ended seasons).
 * Every issue keeps its exact sources. Voiding an issue puts them back.
 */

const mongoose = require('mongoose');
const crypto = require('crypto');
const { BulkStyle, BulkMaterialStock, CuttingRequisition } = require('../../models/model');
const { HttpError } = require('../userControllers/userController');
const { EPS, round3, norm } = require('../DevelopmentControllers/requirements');
const stock = require('./bulkStockController');
const { atomic } = require('./stockTx');

const T = (v) => String(v || '').trim();
const whoIs = (u) => ({ userId: u._id, username: u.username });
const toClient = ({ _id, ...rest }) => ({ id: String(_id), ...rest });

/** Accepts Yds / Yard / Yards / yd and PCS / Pc / Pieces; returns the stored unit or ''. */
function readUnit(v) {
  const u = T(v).toLowerCase();
  if (['yds', 'yd', 'yard', 'yards'].includes(u)) return 'Yds';
  if (['pcs', 'pc', 'piece', 'pieces'].includes(u)) return 'PCS';
  return '';
}

async function nextRequisitionNo() {
  const d = new Date();
  const prefix = `CRQ-${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}-`;
  const last = await CuttingRequisition.findOne({ requisitionNo: new RegExp(`^${prefix}`) })
    .sort({ requisitionNo: -1 })
    .select('requisitionNo')
    .lean();
  const n = last ? Number(last.requisitionNo.slice(prefix.length)) + 1 : 1;
  return `${prefix}${String(n).padStart(4, '0')}`;
}

const withRemaining = (doc) => ({
  ...toClient(doc),
  items: (doc.items || []).map((it) => ({
    ...(it.toObject ? it.toObject() : it),
    remainingQty: round3(Math.max((Number(it.requiredQty) || 0) - (Number(it.issuedQty) || 0), 0)),
  })),
});

/* ---------- read APIs ---------- */

/** GET /api/cutting-requisitions/options — styles (with model, season and article codes) and available stock. */
async function listOptions(req, res, next) {
  try {
    await stock.syncStockFromReceipts();
    const [styles, stockDocs] = await Promise.all([
      BulkStyle.find({}).select('styleNo modelCode season boms.rows.articleCode boms.rows.unit').lean(),
      BulkMaterialStock.find({ articleCode: { $exists: true, $ne: '' } })
        .select('articleCode styleNo modelCode season')
        .lean(),
    ]);
    const styleMap = new Map();
    const entryOf = (v) => {
      const id = `${norm(v.styleNo)}|${norm(v.modelCode)}|${norm(v.season)}`;
      let e = styleMap.get(id);
      if (!e) {
        e = { styleNo: v.styleNo, modelCode: v.modelCode, season: v.season, materials: new Map() };
        styleMap.set(id, e);
      }
      return e;
    };
    for (const s of styles) {
      const e = entryOf(s);
      for (const b of s.boms || []) {
        for (const r of b.rows || []) {
          const code = norm(r.articleCode);
          if (!code) continue;
          const unit = readUnit(r.unit);
          const cur = e.materials.get(code) || { articleCode: code, unit: unit || r.unit || 'Yds' };
          if (unit) cur.unit = unit;
          e.materials.set(code, cur);
        }
      }
    }
    for (const d of stockDocs) {
      const code = norm(d.articleCode);
      if (!code) continue;
      const e = entryOf(d);
      if (!e.materials.has(code)) e.materials.set(code, { articleCode: code, unit: 'Yds' });
    }

    const entries = [...styleMap.values()];
    const keys = entries.flatMap((e) =>
      [...e.materials.keys()].map((articleCode) => ({
        styleNo: e.styleNo,
        modelCode: e.modelCode,
        season: e.season,
        articleCode,
      }))
    );
    const pools = await stock.cuttingPools(keys);
    const codeSet = new Set();
    for (const e of entries) {
      const materials = [];
      for (const m of e.materials.values()) {
        const pool = pools.get(
          stock.poolKeyOf({ styleNo: e.styleNo, modelCode: e.modelCode, season: e.season, articleCode: m.articleCode })
        );
        materials.push({
          articleCode: m.articleCode,
          unit: m.unit,
          availableQty: round3(pool?.available || 0),
          globalFreeQty: round3(pool?.globalFree || 0),
        });
        codeSet.add(m.articleCode);
      }
      e.materials = materials.sort((a, b) => a.articleCode.localeCompare(b.articleCode));
    }

    res.json({
      styles: entries
        .map(({ materials, ...rest }) => ({ ...rest, materials }))
        .sort(
          (a, b) =>
            String(a.styleNo).localeCompare(String(b.styleNo)) ||
            String(a.modelCode).localeCompare(String(b.modelCode)) ||
            String(a.season).localeCompare(String(b.season))
        ),
      articleCodes: [...codeSet].sort((a, b) => a.localeCompare(b)),
    });
  } catch (error) {
    next(error);
  }
}

/** GET /api/cutting-requisitions?status=&styleNo=&season= — list for Cutting and MC Stock. */
async function listRequisitions(req, res, next) {
  try {
    const filter = {};
    if (T(req.query.status)) filter.status = T(req.query.status);
    if (T(req.query.styleNo)) filter.styleNo = norm(req.query.styleNo);
    if (T(req.query.modelCode)) filter.modelCode = norm(req.query.modelCode);
    if (T(req.query.season)) filter.season = norm(req.query.season);
    if (T(req.query.articleCode)) filter['items.articleCode'] = norm(req.query.articleCode);
    const docs = await CuttingRequisition.find(filter)
      .sort({ createdAt: -1, requisitionNo: -1 })
      .limit(500)
      .lean();
    res.json({ requisitions: docs.map(withRemaining) });
  } catch (error) {
    next(error);
  }
}

/** GET /api/cutting-requisitions/:id — full requisition with today's global available stock. */
async function getRequisition(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Requisition not found.');
    const doc = await CuttingRequisition.findById(req.params.id).lean();
    if (!doc) throw new HttpError(404, 'Requisition not found.');
    await stock.syncStockFromReceipts();

    const items = [];
    for (const it of doc.items || []) {
      const pool = await stock.cuttingPool({
        styleNo: doc.styleNo,
        modelCode: doc.modelCode,
        season: doc.season,
        articleCode: it.articleCode,
      });
      items.push({
        ...it,
        remainingQty: round3(Math.max((Number(it.requiredQty) || 0) - (Number(it.issuedQty) || 0), 0)),
        availableQty: round3(pool?.available || 0),
        reservedQty: round3(pool?.reservedQty || 0),
        ownQty: round3(pool?.ownQty || 0),
        globalFreeQty: round3(pool?.globalFree || 0),
      });
    }
    res.json({ requisition: { ...toClient(doc), items } });
  } catch (error) {
    next(error);
  }
}

/* ---------- create ---------- */

/** POST /api/cutting-requisitions — body: { date, styleNo, modelCode, season, items: [{ articleCode, requiredQty, unit }] } */
async function createRequisition(req, res, next) {
  try {
    const date = req.body?.date ? new Date(req.body.date) : null;
    if (!date || Number.isNaN(date.getTime())) throw new HttpError(400, 'Date is required.');

    const styleNo = norm(req.body?.styleNo);
    const modelCode = norm(req.body?.modelCode);
    const season = norm(req.body?.season);
    if (!styleNo || !modelCode || !season) throw new HttpError(400, 'Style, model and season are required.');

    if (!Array.isArray(req.body?.items) || !req.body.items.length) {
      throw new HttpError(400, 'Add at least one material article code.');
    }

    const style = await BulkStyle.findOne({ styleNo, modelCode, season }).select('boms.rows.articleCode boms.rows.unit').lean();
    if (!style && !(await BulkMaterialStock.exists({ styleNo, modelCode, season }))) {
      throw new HttpError(404, `No bulk style found for ${styleNo} / ${modelCode} / ${season}.`);
    }
    const bomUnits = new Map();
    for (const b of style?.boms || []) {
      for (const r of b.rows || []) {
        const u = readUnit(r.unit);
        if (u) bomUnits.set(norm(r.articleCode), u);
      }
    }

    const seen = new Set();
    const items = [];
    for (const raw of req.body.items) {
      const code = norm(raw?.articleCode);
      if (!code) throw new HttpError(400, 'Article code is required for every material.');
      if (seen.has(code)) throw new HttpError(400, `Article code ${code} is added more than once.`);
      seen.add(code);

      const requiredQty = round3(Number(raw?.requiredQty));
      if (!Number.isFinite(requiredQty) || !(requiredQty > 0)) {
        throw new HttpError(400, `Required quantity of article ${code} must be greater than 0.`);
      }
      const unit = readUnit(raw?.unit);
      if (!unit) throw new HttpError(400, `Select the unit (Yds or PCS) for article ${code}.`);

      if (bomUnits.has(code) && bomUnits.get(code) !== unit) {
        throw new HttpError(400, `Article ${code} is measured in ${bomUnits.get(code)} in the BOM, not ${unit}.`);
      }

      items.push({
        itemId: crypto.randomUUID(),
        articleCode: code,
        requiredQty,
        unit,
        issuedQty: 0,
        issues: [],
      });
    }

    const now = new Date();
    let saved = null;
    for (let attempt = 0; attempt < 5 && !saved; attempt += 1) {
      try {
        saved = await CuttingRequisition.create({
          requisitionNo: await nextRequisitionNo(),
          date,
          styleNo,
          modelCode,
          season,
          requestedBy: whoIs(req.currentUser),
          status: 'Pending',
          items,
          history: [
            {
              at: now,
              by: req.currentUser.username,
              action: 'Submitted',
              text: `Cutting requisition submitted with ${items.length} article code${items.length === 1 ? '' : 's'}.`,
            },
          ],
        });
      } catch (error) {
        if (error.code === 11000 && error.keyPattern?.requisitionNo && attempt < 4) continue;
        throw error;
      }
    }
    res.status(201).json({ requisition: withRemaining(saved.toObject()) });
  } catch (error) {
    if (error.name === 'ValidationError') return next(new HttpError(400, Object.values(error.errors)[0].message));
    next(error);
  }
}

/* ---------- issue (full or partial), void, cancel ---------- */

const statusOf = (doc) => {
  const items = doc.items || [];
  if (items.every((it) => (Number(it.issuedQty) || 0) + EPS >= (Number(it.requiredQty) || 0))) return 'Completed';
  return items.some((it) => (Number(it.issuedQty) || 0) > EPS) ? 'Partially Issued' : 'Pending';
};

const sourceText = (sources) =>
  sources
    .map((s) => `${s.qty} from ${s.styleNo} / ${s.modelCode} / ${s.season}${s.kind === 'Reserved' ? ` (reserved by ${s.poNo})` : s.bucket === 'Released' ? ' (global free)' : ''}`)
    .join('; ');

const ctxOf = (doc, user, note) => ({
  by: whoIs(user),
  requisitionId: String(doc._id),
  requisitionNo: doc.requisitionNo,
  styleNo: doc.styleNo,
  modelCode: doc.modelCode,
  season: doc.season,
  note: `${note} ${doc.requisitionNo}`,
});

async function findRequisition(id) {
  if (!mongoose.isValidObjectId(id)) throw new HttpError(404, 'Requisition not found.');
  const doc = await CuttingRequisition.findById(id);
  if (!doc) throw new HttpError(404, 'Requisition not found.');
  return doc;
}

/** body: { itemId, qty, requestId? }. The same requestId is never issued twice. */
async function issue(req, doc) {
  const itemId = T(req.body?.itemId);
  const qty = round3(Number(req.body?.qty));
  const requestId = T(req.body?.requestId).slice(0, 40);
  if (!itemId) throw new HttpError(400, 'Select the material to issue.');
  if (!Number.isFinite(qty) || !(qty > 0)) throw new HttpError(400, 'Issue quantity must be greater than 0.');

  const item = doc.items.find((it) => it.itemId === itemId);
  if (!item) throw new HttpError(404, 'Material not found in this requisition.');
  if (requestId && item.issues.some((i) => i.issueId === requestId)) return;
  if (doc.status === 'Cancelled') throw new HttpError(409, 'This requisition is cancelled.');

  const remaining = round3(Math.max((Number(item.requiredQty) || 0) - (Number(item.issuedQty) || 0), 0));
  if (!(remaining > EPS)) throw new HttpError(409, `Article ${item.articleCode} is already fully issued.`);
  if (qty > remaining + EPS) {
    throw new HttpError(400, `Only ${remaining} ${item.unit} of article ${item.articleCode} is still required.`);
  }

  await stock.syncStockFromReceipts();
  const ctx = ctxOf(doc, req.currentUser, 'Cutting requisition');
  const result = await stock.issueToCutting(
    { styleNo: doc.styleNo, modelCode: doc.modelCode, season: doc.season, articleCode: item.articleCode },
    qty,
    ctx
  );

  const now = new Date();
  item.issuedQty = round3((Number(item.issuedQty) || 0) + qty);
  item.issues.push({ issueId: requestId || crypto.randomUUID(), at: now, by: req.currentUser.username, qty, sources: result.sources });
  doc.status = statusOf(doc);
  doc.history.push({
    at: now,
    by: req.currentUser.username,
    action: 'Issued',
    text: `${item.articleCode}: ${qty} ${item.unit} issued (${sourceText(result.sources)}).`.slice(0, 500),
  });

  try {
    await doc.save();
  } catch (error) {
    await stock.reverseCutting(result.sources, { ...ctx, note: 'Rollback: issue was not saved' });
    throw error;
  }
}

/** body: { action: 'void', issueId, reason } */
async function voidIssue(req, doc) {
  const issueId = T(req.body?.issueId);
  const reason = T(req.body?.reason).slice(0, 200);
  if (!reason) throw new HttpError(400, 'Enter the reason for voiding this issue.');
  const item = doc.items.find((it) => it.issues.some((i) => i.issueId === issueId));
  const entry = item?.issues.find((i) => i.issueId === issueId);
  if (!entry) throw new HttpError(404, 'Issue entry not found.');
  if (entry.voided) throw new HttpError(409, 'This issue is already voided.');

  const style = await BulkStyle.findOne({ styleNo: doc.styleNo, modelCode: doc.modelCode, season: doc.season })
    .select('seasonCompletedAt')
    .lean();
  const sources = entry.sources.map((s) => (s.toObject ? s.toObject() : s));
  await stock.reverseCutting(sources, ctxOf(doc, req.currentUser, `Issue voided (${reason.slice(0, 120)})`), {
    seasonEnded: Boolean(style?.seasonCompletedAt),
  });

  const now = new Date();
  entry.voided = true;
  entry.voidedAt = now;
  entry.voidedBy = req.currentUser.username;
  entry.voidReason = reason;
  item.issuedQty = round3(Math.max((Number(item.issuedQty) || 0) - entry.qty, 0));
  doc.status = statusOf(doc);
  doc.history.push({
    at: now,
    by: req.currentUser.username,
    action: 'Voided',
    text: `${item.articleCode}: issue of ${entry.qty} ${item.unit} voided. ${reason}`.slice(0, 500),
  });
  await doc.save();
}

/** body: { action: 'cancel' }. Only when nothing is issued. */
async function cancel(req, doc) {
  if (doc.status === 'Cancelled') throw new HttpError(409, 'This requisition is already cancelled.');
  if (doc.items.some((it) => (Number(it.issuedQty) || 0) > EPS)) {
    throw new HttpError(409, 'Material is already issued. Void the issues first, then cancel.');
  }
  doc.status = 'Cancelled';
  doc.history.push({ at: new Date(), by: req.currentUser.username, action: 'Cancelled', text: 'Requisition cancelled.' });
  await doc.save();
}

/** POST /api/cutting-requisitions/:id/issue — body.action: 'issue' (default), 'void' or 'cancel'. */
async function issueRequisition(req, res, next) {
  try {
    const action = T(req.body?.action) || 'issue';
    const run = { issue, void: voidIssue, cancel }[action];
    if (!run) throw new HttpError(400, 'Unknown action.');
    const doc = await findRequisition(req.params.id);
    await run(req, doc);
    res.json({ requisition: withRemaining(doc.toObject()) });
  } catch (error) {
    if (error.name === 'ValidationError') return next(new HttpError(400, Object.values(error.errors)[0].message));
    next(error);
  }
}

module.exports = {
  listOptions,
  listRequisitions,
  getRequisition,
  createRequisition,
  issueRequisition: atomic(issueRequisition),
};