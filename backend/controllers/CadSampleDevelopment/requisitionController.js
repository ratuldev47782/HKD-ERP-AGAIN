/**
 * backend/controllers/CadSampleDevelopment/requisitionController.js
 *
 * CAD Sample Development: Material Requisition + Development Store approval.
 *
 * CAD creates a requisition for one style record (Buyer + Season + Style + Model).
 * Every item is an Article Code of that style's Development BOM:
 *   requestedQty = Pcs x Consumption x (1 + Wastage % / 100)
 *
 * Available stock of an article code (the buyer must own the style):
 *   all stock left of this styleNo + modelCode + season (season completion not needed)
 *   + stock left of other style records whose season is completed
 *
 * Submitting a requisition does NOT touch stock.
 * On approval, every item is deducted from its exact stock document
 * (`requisitionUsedQty` + a ledger entry) inside a MongoDB transaction.
 * If any item has too little stock, nothing is deducted and the status stays Pending.
 * On a standalone MongoDB (no replica set) transactions are not available, so the same
 * all-or-nothing check runs with compensating rollback instead.
 *
 * No role check: every signed-in user can work with these records (same as the other pages).
 */

const mongoose = require('mongoose');
const crypto = require('crypto');
const {
  DevelopmentStyle,
  DevelopmentBom,
  DevelopmentMaterialStock,
  MaterialRequisition,
} = require('../../models/model');
const { HttpError } = require('../userControllers/userController');
const { EPS, round3, norm } = require('../DevelopmentControllers/requirements');
const stock = require('../DevelopmentControllers/stockController');
const { leftOf } = stock;
const { locked } = require('../DevelopmentControllers/lock');

const T = (v) => String(v || '').trim();
const U = (v) => norm(v);
const whoIs = (u) => ({ userId: u._id, username: u.username });
const toClient = ({ _id, ...rest }) => ({ id: String(_id), ...rest });

// "Available" of one exact stock document (received - reserved by POs - used by other pools - requisitions).
const availableOf = (d) => (d ? Math.max(leftOf(d), 0) : 0);

// Same formula as leftOf(), as an aggregation expression: used in the atomic stock guard.
const AVAIL_EXPR = {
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

/** "Pcs x Consumption x (1 + Wastage % / 100)", 3 decimals. */
const requestedQtyOf = (pcs, consumption, wastage) =>
  round3((Number(pcs) || 0) * (Number(consumption) || 0) * (1 + (Number(wastage) || 0) / 100));

/* ---------- helpers ---------- */

/** The development style of this buyer + season + style + model (must be the buyer's own style). */
async function styleOf({ buyer, season, styleNo, modelCode }) {
  const style = await DevelopmentStyle.findOne({
    styleNo: U(styleNo),
    modelCode: U(modelCode),
    season: U(season),
  }).lean();
  if (!style) throw new HttpError(404, 'Style not found for this season, style and model.');
  if (norm(style.customer) !== norm(buyer)) {
    throw new HttpError(400, `Style ${style.styleNo} / ${style.modelCode} does not belong to buyer "${buyer}".`);
  }
  return style;
}

/** Exact stock document: styleNo + modelCode + season + articleCode (never another style record). */
async function exactStock(key, session) {
  const q = DevelopmentMaterialStock.findOne({
    styleNo: U(key.styleNo),
    modelCode: U(key.modelCode),
    season: U(key.season),
    articleCode: U(key.articleCode),
  });
  if (session) q.session(session);
  return q;
}

/** BOM materials of one style record with the exact available stock of each article code. */
async function materialsOf({ buyer, season, styleNo, modelCode }) {
  await styleOf({ buyer, season, styleNo, modelCode });
  const key = { styleNo: U(styleNo), modelCode: U(modelCode), season: U(season) };
  const bom = await DevelopmentBom.findOne(key).lean();
  if (!bom) throw new HttpError(404, 'This style has no Development BOM.');
  const docs = await DevelopmentMaterialStock.find(key).select('-ledger').lean();
  const docOf = (a) => docs.find((d) => norm(d.articleCode) === norm(a)) || null;

  const articles = [...new Set(bom.rows.map((r) => norm(r.articleCode)).filter(Boolean))];
  const pools = await stock.poolsFor(
    articles.map((a) => ({ styleNo, modelCode, season, articleCode: a })),
    { forRequisition: true }
  );

  // One article code on several BOM rows: add the consumption of all rows.
  const usage = new Map();
  for (const r of bom.rows) {
    const u = usage.get(norm(r.articleCode)) || { c: 0, total: 0 };
    u.c += Number(r.consumption) || 0;
    u.total += (Number(r.consumption) || 0) * (1 + (Number(r.wastage) || 0) / 100);
    usage.set(norm(r.articleCode), u);
  }

  const seen = new Set();
  const materials = [];
  for (const r of bom.rows) {
    const code = norm(r.articleCode);
    if (!code || seen.has(code)) continue;
    seen.add(code);
    const pool = pools.get(stock.poolKeyOf({ styleNo, modelCode, season, articleCode: code }));
    materials.push({
      articleCode: T(r.articleCode),
      category: r.category || '',
      materialName: r.materialName || '',
      materialColorName: r.materialColorName || '',
      unit: r.unit || '',
      consumption: round3(usage.get(code).c),
      wastage: usage.get(code).c ? round3((usage.get(code).total / usage.get(code).c - 1) * 100) : 0,
      availableQty: round3(pool ? pool.available : availableOf(docOf(code))),
    });
  }
  materials.sort((a, b) => a.category.localeCompare(b.category) || a.articleCode.localeCompare(b.articleCode));
  return { bom, materials };
}

/** REQ-YYMM-0001 (unique index on requisitionNo protects two people at the same time). */
async function nextRequisitionNo() {
  const d = new Date();
  const prefix = `REQ-${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}-`;
  const last = await MaterialRequisition.findOne({ requisitionNo: new RegExp(`^${prefix}`) })
    .sort({ requisitionNo: -1 })
    .select('requisitionNo')
    .lean();
  const n = last ? Number(last.requisitionNo.slice(prefix.length)) + 1 : 1;
  return `${prefix}${String(n).padStart(4, '0')}`;
}

const summaryOf = (d) => ({
  id: String(d._id),
  requisitionNo: d.requisitionNo,
  date: d.date,
  buyer: d.buyer,
  season: d.season,
  styleNo: d.styleNo,
  modelCode: d.modelCode,
  totalArticles: (d.items || []).length,
  requestedBy: d.requestedBy?.username || '',
  status: d.status,
  createdAt: d.createdAt || null,
  approvedBy: d.approval?.approvedBy?.username || '',
  approvedAt: d.approval?.approvedAt || null,
  rejectedBy: d.rejection?.rejectedBy?.username || '',
  rejectedAt: d.rejection?.rejectedAt || null,
  rejectionReason: d.rejection?.reason || '',
});

/* ---------- read APIs ---------- */

/** GET /api/requisitions/options — buyers, seasons and styles that have a Development BOM. */
async function listOptions(req, res, next) {
  try {
    const [styles, boms] = await Promise.all([
      DevelopmentStyle.find({}).select('styleNo modelCode season customer brandName productType orderQty').lean(),
      DevelopmentBom.find({}).select('styleNo modelCode season').lean(),
    ]);
    const hasBom = new Set(boms.map((b) => `${U(b.styleNo)}|${U(b.modelCode)}|${U(b.season)}`));
    const list = styles
      .filter((s) => hasBom.has(`${U(s.styleNo)}|${U(s.modelCode)}|${U(s.season)}`))
      .map((s) => ({
        styleNo: s.styleNo,
        modelCode: s.modelCode,
        season: s.season,
        buyer: s.customer,
        brandName: s.brandName || '',
        productType: s.productType || '',
        orderQty: s.orderQty || 0,
      }))
      .sort((a, b) => a.buyer.localeCompare(b.buyer) || a.season.localeCompare(b.season) || a.styleNo.localeCompare(b.styleNo) || a.modelCode.localeCompare(b.modelCode));
    const unique = (values) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b));
    res.json({
      buyers: unique(list.map((s) => s.buyer)),
      seasons: unique(list.map((s) => s.season)),
      styles: list,
    });
  } catch (error) {
    next(error);
  }
}

/** GET /api/requisitions/materials?buyer=&season=&styleNo=&modelCode= */
async function getMaterials(req, res, next) {
  try {
    const { buyer, season, styleNo, modelCode } = req.query;
    if (!T(buyer) || !T(season) || !T(styleNo) || !T(modelCode)) {
      throw new HttpError(400, 'Buyer, season, style and model are required.');
    }
    const { bom, materials } = await materialsOf({ buyer, season, styleNo, modelCode });
    res.json({
      bomNo: bom.bomNo || '',
      styleNo: bom.styleNo,
      modelCode: bom.modelCode,
      season: bom.season,
      buyer: bom.customer,
      materials,
    });
  } catch (error) {
    next(error);
  }
}

/** GET /api/requisitions?status=&styleNo=&season= — list for CAD history and the Store tab. */
async function listRequisitions(req, res, next) {
  try {
    const filter = {};
    if (T(req.query.status)) filter.status = T(req.query.status);
    if (T(req.query.styleNo)) filter.styleNo = U(req.query.styleNo);
    if (T(req.query.modelCode)) filter.modelCode = U(req.query.modelCode);
    if (T(req.query.season)) filter.season = U(req.query.season);
    if (T(req.query.buyer)) filter.buyer = new RegExp(String(T(req.query.buyer)).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const docs = await MaterialRequisition.find(filter).sort({ createdAt: -1, requisitionNo: -1 }).limit(500).lean();
    res.json({ requisitions: docs.map(summaryOf) });
  } catch (error) {
    next(error);
  }
}

/** GET /api/requisitions/:id — full requisition with today's exact stock of every item. */
async function getRequisition(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Requisition not found.');
    const doc = await MaterialRequisition.findById(req.params.id).lean();
    if (!doc) throw new HttpError(404, 'Requisition not found.');

    const items = await Promise.all(
      (doc.items || []).map(async (it) => {
        const pool = await stock.getPool(
          { styleNo: doc.styleNo, modelCode: doc.modelCode, season: doc.season, articleCode: it.articleCode },
          { forRequisition: true }
        );
        const currentAvailableQty = round3(pool ? pool.available : 0);
        return {
          ...it,
          currentAvailableQty,
          stockFound: Boolean(pool && (pool.poolTotal || 0) > EPS),
          sufficient: currentAvailableQty + EPS >= round3(it.requestedQty),
        };
      })
    );

    res.json({ requisition: { ...toClient(doc), items } });
  } catch (error) {
    next(error);
  }
}

/* ---------- create ---------- */

/** POST /api/requisitions — body: { date, buyer, season, styleNo, modelCode, items: [{ articleCode, pcs }] } */
async function createRequisition(req, res, next) {
  try {
    const date = req.body?.date ? new Date(req.body.date) : null;
    if (!date || Number.isNaN(date.getTime())) throw new HttpError(400, 'Date is required.');

    const buyer = T(req.body?.buyer);
    const season = U(req.body?.season);
    const styleNo = U(req.body?.styleNo);
    const modelCode = U(req.body?.modelCode);
    if (!buyer || !season || !styleNo || !modelCode) {
      throw new HttpError(400, 'Buyer, season, style and model are required.');
    }

    const style = await styleOf({ buyer, season, styleNo, modelCode });
    const { materials } = await materialsOf({ buyer: style.customer, season, styleNo, modelCode });
    const byCode = new Map(materials.map((m) => [norm(m.articleCode), m]));

    if (!Array.isArray(req.body?.items) || !req.body.items.length) {
      throw new HttpError(400, 'Add at least one article code.');
    }

    const seen = new Set();
    const items = [];
    for (const raw of req.body.items) {
      const code = norm(raw?.articleCode);
      if (!code) throw new HttpError(400, 'Article code is required for every material.');
      if (seen.has(code)) throw new HttpError(400, `Article code ${code} is added more than once.`);
      seen.add(code);

      const m = byCode.get(code);
      if (!m) {
        throw new HttpError(400, `Article code ${code} is not in the BOM of ${styleNo} / ${modelCode} / ${season}.`);
      }
      const pcs = Number(raw.pcs);
      if (!Number.isInteger(pcs) || pcs < 1) {
        throw new HttpError(400, `Pcs of article ${m.articleCode} must be a whole number of 1 or more.`);
      }
      if (!(m.consumption > 0)) {
        throw new HttpError(400, `Consumption of article ${m.articleCode} is 0 in the BOM. Set it on the BOM page first.`);
      }
      items.push({
        articleCode: m.articleCode,
        category: m.category,
        materialName: m.materialName,
        materialColorName: m.materialColorName,
        unit: m.unit,
        pcs,
        wastage: m.wastage,
        consumption: m.consumption,
        requestedQty: requestedQtyOf(pcs, m.consumption, m.wastage),
        availableAtRequest: m.availableQty,
      });
    }

    const now = new Date();
    let saved = null;
    for (let attempt = 0; attempt < 5 && !saved; attempt += 1) {
      try {
        saved = await MaterialRequisition.create({
          requisitionNo: await nextRequisitionNo(),
          date,
          buyer: style.customer,
          season,
          styleNo,
          modelCode,
          requestedBy: whoIs(req.currentUser),
          status: 'Pending',
          items,
          history: [
            {
              at: now,
              by: req.currentUser.username,
              action: 'Submitted',
              text: `Requisition submitted by CAD with ${items.length} article code${items.length === 1 ? '' : 's'}.`,
            },
          ],
        });
      } catch (error) {
        if (error.code === 11000 && error.keyPattern?.requisitionNo && attempt < 4) continue;
        throw error;
      }
    }

    res.status(201).json({ requisition: toClient(saved.toObject()) });
  } catch (error) {
    if (error.name === 'ValidationError') return next(new HttpError(400, Object.values(error.errors)[0].message));
    next(error);
  }
}

/* ---------- approval ---------- */

let txSupported = null;
/** True when the connected MongoDB supports transactions (replica set or mongos). */
async function supportsTransactions() {
  if (txSupported !== null) return txSupported;
  try {
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    txSupported = Boolean(hello.setName || hello.msg === 'isdbgrid');
  } catch {
    txSupported = false;
  }
  return txSupported;
}

const deductionEntry = (reqDoc, item, qty, by, at, note) => ({
  entryId: crypto.randomUUID(),
  type: 'Requisition',
  bucket: '',
  qty,
  at,
  by,
  buyer: reqDoc.buyer,
  rowId: '',
  styleNo: U(reqDoc.styleNo),
  modelCode: U(reqDoc.modelCode),
  season: U(reqDoc.season),
  requisitionId: String(reqDoc._id),
  requisitionNo: reqDoc.requisitionNo,
  note: String(note).slice(0, 200),
});

/**
 * Deducts every item inside the open transaction.
 * Throws (and so aborts the transaction) when one article code has too little stock.
 */
async function deductInTransaction(reqDoc, by, session) {
  const now = new Date();
  const deductions = [];
  for (const item of reqDoc.items) {
    const qty = round3(item.requestedQty);
    if (qty <= EPS) continue;

    const key = { styleNo: reqDoc.styleNo, modelCode: reqDoc.modelCode, season: reqDoc.season, articleCode: item.articleCode };
    const availableBefore = await stock.poolAvailable(key);
    if (availableBefore + EPS < qty) {
      throw new HttpError(
        409,
        `Not enough stock for article ${item.articleCode}: available ${availableBefore}, requested ${qty}. Nothing was deducted.`
      );
    }

    const result = await stock.deductRequisitionPool(
      key,
      qty,
      { by, note: `CAD requisition ${reqDoc.requisitionNo} approved` },
      { session }
    );

    deductions.push({
      stockId: result.sources[0]?.stockId || '',
      sources: result.sources,
      articleCode: item.articleCode,
      styleNo: reqDoc.styleNo,
      modelCode: reqDoc.modelCode,
      season: reqDoc.season,
      unit: item.unit,
      qty,
      availableBefore: round3(availableBefore),
      remainingAfter: round3(Math.max(availableBefore - qty, 0)),
    });
  }

  const history = [
    {
      at: now,
      by: by.username,
      action: 'Approved',
      text: `Approved. Stock deducted for ${deductions.length} article code${deductions.length === 1 ? '' : 's'}.`,
    },
    ...deductions.map((d) => ({
      at: now,
      by: by.username,
      action: 'Stock deducted',
      text: `${d.articleCode}: ${d.qty} ${d.unit} from ${d.styleNo} / ${d.modelCode} / ${d.season}. Remaining ${d.remainingAfter}.`,
    })),
  ];

  const updatedReq = await MaterialRequisition.findOneAndUpdate(
    { _id: reqDoc._id, status: 'Pending' },
    {
      $set: {
        status: 'Approved',
        approval: { approvedBy: by, approvedAt: now, deductions, mode: 'transaction' },
        updatedAt: now,
      },
      $push: { history: { $each: history } },
    },
    { new: true, session }
  ).lean();
  if (!updatedReq) throw new HttpError(409, 'This requisition was already approved or rejected. Nothing was deducted.');
  return updatedReq;
}

/**
 * Standalone MongoDB has no transactions. Claim the requisition first, deduct each item with an
 * atomic guard, and undo every deduction when one item fails, so it is still all or nothing.
 */
async function approveCompensating(id, by) {
  const now = new Date();
  const claimed = await MaterialRequisition.findOneAndUpdate(
    { _id: id, status: 'Pending' },
    {
      $set: {
        status: 'Approved',
        approval: { approvedBy: by, approvedAt: now, deductions: [], mode: 'compensating' },
        updatedAt: now,
      },
    },
    { new: true }
  ).lean();
  if (!claimed) {
    const exists = await MaterialRequisition.exists({ _id: id });
    if (!exists) throw new HttpError(404, 'Requisition not found.');
    throw new HttpError(409, 'This requisition was already approved or rejected.');
  }

  const done = [];
  try {
    for (const item of claimed.items) {
      const qty = round3(item.requestedQty);
      if (qty <= EPS) continue;

      const key = {
        styleNo: U(claimed.styleNo),
        modelCode: U(claimed.modelCode),
        season: U(claimed.season),
        articleCode: U(item.articleCode),
      };
      const availableBefore = await stock.poolAvailable(key);
      if (availableBefore + EPS < qty) {
        throw new HttpError(
          409,
          `Not enough stock for article ${item.articleCode}: available ${availableBefore}, requested ${qty}. Nothing was deducted.`
        );
      }
      const result = await stock.deductRequisitionPool(
        key,
        qty,
        { by, note: `CAD requisition ${claimed.requisitionNo} approved` },
        { session: null }
      );
      done.push({
        stockId: result.sources[0]?.stockId || '',
        sources: result.sources,
        item,
        qty,
        availableBefore: round3(availableBefore),
        remainingAfter: round3(Math.max(availableBefore - qty, 0)),
      });
    }

    const deductions = done.map((d) => ({
      stockId: d.stockId,
      sources: d.sources,
      articleCode: d.item.articleCode,
      styleNo: claimed.styleNo,
      modelCode: claimed.modelCode,
      season: claimed.season,
      unit: d.item.unit,
      qty: d.qty,
      availableBefore: d.availableBefore,
      remainingAfter: d.remainingAfter,
    }));
    const history = [
      {
        at: now,
        by: by.username,
        action: 'Approved',
        text: `Approved. Stock deducted for ${deductions.length} article code${deductions.length === 1 ? '' : 's'}.`,
      },
      ...deductions.map((d) => ({
        at: now,
        by: by.username,
        action: 'Stock deducted',
        text: `${d.articleCode}: ${d.qty} ${d.unit} from ${d.styleNo} / ${d.modelCode} / ${d.season}. Remaining ${d.remainingAfter}.`,
      })),
    ];
    return MaterialRequisition.findByIdAndUpdate(
      id,
      { $set: { 'approval.deductions': deductions, updatedAt: now }, $push: { history: { $each: history } } },
      { new: true }
    ).lean();
  } catch (error) {
    // Undo every deduction already done, then put the requisition back to Pending.
    for (const d of [...done].reverse()) {
      const sources = d.sources || [{ stockId: d.stockId, qty: d.qty }];
      await stock.undoDeduction(sources, { by, requisitionNo: claimed.requisitionNo }).catch(() => {});
    }
    await MaterialRequisition.updateOne(
      { _id: id },
      {
        $set: { status: 'Pending', approval: null, updatedAt: new Date() },
        $push: {
          history: {
            at: new Date(),
            by: by.username,
            action: 'Approval rolled back',
            text: String(error.message || 'Approval failed.').slice(0, 500),
          },
        },
      }
    ).catch(() => {});
    throw error;
  }
}

/** POST /api/requisitions/:id/approve — Development Store approval with atomic stock deduction. */
async function approveRequisition(req, res, next) {
  try {
    const id = req.params.id;
    if (!mongoose.isValidObjectId(id)) throw new HttpError(404, 'Requisition not found.');
    const by = whoIs(req.currentUser);
    const exists = await MaterialRequisition.exists({ _id: id });
    if (!exists) throw new HttpError(404, 'Requisition not found.');

    let approved;
    if (await supportsTransactions()) {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          const reqDoc = await MaterialRequisition.findById(id).session(session);
          if (!reqDoc) throw new HttpError(404, 'Requisition not found.');
          if (reqDoc.status !== 'Pending') {
            throw new HttpError(409, `This requisition is already ${reqDoc.status}.`);
          }
          approved = await deductInTransaction(reqDoc, by, session);
        });
      } finally {
        await session.endSession();
      }
    } else {
      approved = await approveCompensating(id, by);
    }

    res.json({ requisition: toClient(approved) });
  } catch (error) {
    next(error);
  }
}

/* ---------- reject ---------- */

/** POST /api/requisitions/:id/reject — body: { reason } (required). Stock is not changed. */
async function rejectRequisition(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Requisition not found.');
    const reason = T(req.body?.reason);
    if (!reason) throw new HttpError(400, 'Enter the rejection reason.');
    if (reason.length > 500) throw new HttpError(400, 'The rejection reason must be 500 characters or fewer.');

    const now = new Date();
    const by = whoIs(req.currentUser);
    const rejected = await MaterialRequisition.findOneAndUpdate(
      { _id: req.params.id, status: 'Pending' },
      {
        $set: {
          status: 'Rejected',
          rejection: { rejectedBy: by, rejectedAt: now, reason },
          updatedAt: now,
        },
        $push: {
          history: { at: now, by: req.currentUser.username, action: 'Rejected', text: reason },
        },
      },
      { new: true }
    ).lean();
    if (!rejected) {
      const exists = await MaterialRequisition.exists({ _id: req.params.id });
      if (!exists) throw new HttpError(404, 'Requisition not found.');
      throw new HttpError(409, 'This requisition was already approved or rejected.');
    }
    res.json({ requisition: toClient(rejected) });
  } catch (error) {
    next(error);
  }
}

/** POST /api/requisitions/:id/reverse — returns the stock of an approved requisition. */
async function reverseRequisition(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Requisition not found.');
    const by = whoIs(req.currentUser);
    const doc = await MaterialRequisition.findOneAndUpdate(
      { _id: req.params.id, status: 'Approved', 'approval.deductions.sources.0': { $exists: true } },
      { $set: { status: 'Reversed' }, $push: { history: { at: new Date(), by: by.username, action: 'Reversed', text: 'Stock returned.' } } },
      { new: true }
    ).lean();
    if (!doc) throw new HttpError(409, 'Only requisitions approved after this update can be reversed. Use a stock adjustment for older ones.');
    await stock.undoDeduction(doc.approval.deductions.flatMap((d) => d.sources), { by, requisitionNo: doc.requisitionNo, note: 'Requisition reversed' });
    // A completed season keeps no bookings, so returned booked stock is released again.
    const key = { styleNo: doc.styleNo, modelCode: doc.modelCode, season: doc.season };
    if (await DevelopmentBom.exists({ ...key, seasonCompletedAt: { $ne: null } })) await stock.releaseBookings(key, by);
    res.json({ requisition: toClient(doc) });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  listOptions,
  getMaterials,
  listRequisitions,
  getRequisition,
  createRequisition,
  approveRequisition: locked(approveRequisition),
  rejectRequisition,
  reverseRequisition: locked(reverseRequisition),
};