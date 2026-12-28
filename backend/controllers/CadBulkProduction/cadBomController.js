1/**
 * backend/controllers/CadBulkProduction/cadBomController.js
 *
 * CAD Bulk Production: the BOMs that Sales sent with "CAD Proceed".
 *
 * A BOM appears here automatically when its status becomes 'CAD'. The CAD team
 * enters the consumption (per piece) of every material. Then "Proceed to Sales"
 * sends the BOM back to the Sales team: its status becomes 'Sales Review'.
 *
 * Total Price of a material row = Unit Price x Consumption x BOM qty.
 * Required Qty  = Consumption x BOM qty x (1 + Wastage % / 100)
 * Ordered Qty   = qty of this row on ACTIVE purchase orders (0 when it has none)
 * Remaining Qty = Required Qty - Ordered Qty
 * None of these is stored; they are calculated when the data is read.
 *
 * The collection (BulkStyle) and the API paths stay unchanged.
 * No role check: every signed-in user can work with these records.
 */

const { BulkStyle } = require('../../models/model');
const { HttpError } = require('../userControllers/userController');
const { EPS, round3, calcRequiredExact } = require('../DevelopmentControllers/requirements');
const { orderedByRowBulk, adjustedByRowBulk } = require('../McControllers/bulkPoController');

/** Sales BOM rows are bought on Bulk (MC) POs: rowId -> { qty: PO qty, stock: booked from stock }. */
async function orderedByRow(rowIds) {
  const [qty, stock] = await Promise.all([orderedByRowBulk(rowIds), adjustedByRowBulk(rowIds)]);
  return new Map(rowIds.map((id) => [id, { qty: qty.get(id) || 0, stock: stock.get(id) || 0 }]));
}

const toBom = (style, b, ordered = new Map()) => {
  const qty = Number(b.qty) || 0;
  const rows = (b.rows || []).map((r) => {
    const unitPrice = Number(r.unitPrice) || 0;
    const consumption = Number(r.consumption) || 0;
    const wastage = Number(r.wastage) || 0;
    const requiredQty = round3(consumption * qty * (1 + wastage / 100));
    const orderedQty = ordered.get(r.rowId)?.qty || 0;
    const bookedQty = ordered.get(r.rowId)?.stock || 0;
    return {
      ...r,
      unitPrice,
      consumption,
      wastage,
      requiredQty,
      orderedQty,
      bookedQty,
      remainingQty: round3(requiredQty - orderedQty - bookedQty),
      totalPrice: round3(unitPrice * consumption * qty * (1 + wastage / 100)),
    };
  });

  return {
    bomId: String(b._id),
    bomNo: b.bomNo,
    qty,
    status: b.status,
    rows,
    totalPrice: round3(rows.reduce((n, r) => n + r.totalPrice, 0)),
    sentToCadAt: b.sentToCadAt,
    cadCompletedAt: b.cadCompletedAt,
    cadBy: b.cadBy,
    style: {
      id: String(style._id),
      styleNo: style.styleNo,
      modelCode: style.modelCode,
      season: style.season,
      colorName: style.colorName,
      customer: style.customer,
      brandName: style.brandName,
      productType: style.productType,
      description: style.description,
      image: style.image,
      supplyMethod: style.supplyMethod,
      supplyMethodOther: style.supplyMethodOther,
      byDate: style.byDate,
      fob: style.fob,
      totalOrderQty: style.totalOrderQty,
      sizes: style.sizes || [],
    },
  };
};

/** Loads the style that owns the BOM. */
async function findBom(bomId) {
  if (!BulkStyle.base.isValidObjectId(bomId)) throw new HttpError(404, 'BOM not found.');
  const style = await BulkStyle.findOne({ 'boms._id': bomId });
  if (!style) throw new HttpError(404, 'BOM not found.');
  return { style, bom: style.boms.id(bomId) };
}

/** GET /api/cad/boms  — every BOM that is with CAD. */
async function listCadBoms(req, res, next) {
  try {
    const styles = await BulkStyle.find({ 'boms.status': 'CAD' }).sort({ createdAt: -1 }).lean();
    const ordered = await orderedByRow(styles.flatMap((s) => s.boms.flatMap((b) => (b.rows || []).map((r) => r.rowId))));
    const boms = [];
    for (const style of styles) {
      for (const b of style.boms) {
        if (b.status === 'CAD') boms.push(toBom(style, b, ordered));
      }
    }
    res.json({ boms });
  } catch (error) {
    next(error);
  }
}

/** PUT /api/cad/boms/:bomId  { rows: [{ rowId, consumption, wastage }] } */
async function saveConsumption(req, res, next) {
  try {
    const { style, bom } = await findBom(req.params.bomId);

    if (bom.status !== 'CAD') throw new HttpError(409, 'This BOM is not with CAD.');
    if (!Array.isArray(req.body?.rows)) throw new HttpError(400, 'Invalid consumption data.');

    const values = new Map();
    const wastages = new Map();
    for (const r of req.body.rows) {
      const n = Number(r.consumption);
      if (!r.rowId || Number.isNaN(n) || n < 0) throw new HttpError(400, 'Consumption must be zero or more.');
      values.set(r.rowId, n);

      if (r.wastage === undefined || r.wastage === '') continue;
      const w = Number(r.wastage);
      if (Number.isNaN(w) || w < 0 || w > 100) throw new HttpError(400, 'Wastage % must be between 0 and 100.');
      wastages.set(r.rowId, w);
    }

    const committed = await orderedByRow(bom.rows.map((r) => r.rowId));
    for (const row of bom.rows) {
      const next = {
        consumption: values.has(row.rowId) ? values.get(row.rowId) : Number(row.consumption) || 0,
        wastage: wastages.has(row.rowId) ? wastages.get(row.rowId) : Number(row.wastage) || 0,
      };
      const oldRequired = calcRequiredExact(row, bom.qty);
      const newRequired = calcRequiredExact(next, bom.qty);
      const onPos = round3((committed.get(row.rowId)?.qty || 0) + (committed.get(row.rowId)?.stock || 0));
      if (newRequired < oldRequired - EPS && newRequired < onPos - EPS) {
        throw new HttpError(
          409,
          `"${row.materialName}" already has ${onPos} on active POs (PO + stock booking). Its required quantity cannot be reduced to ${newRequired}.`
        );
      }
    }

    bom.rows.forEach((row) => {
      if (values.has(row.rowId)) row.consumption = values.get(row.rowId);
      if (wastages.has(row.rowId)) row.wastage = wastages.get(row.rowId);
    });

    await style.save();
    const ordered = await orderedByRow(bom.rows.map((r) => r.rowId));
    res.json({ bom: toBom(style.toObject(), bom.toObject(), ordered) });
  } catch (error) {
    next(error);
  }
}

/** PATCH /api/cad/boms/:bomId/proceed  — send the BOM back to the Sales team. */
async function proceedToSales(req, res, next) {
  try {
    const { style, bom } = await findBom(req.params.bomId);

    if (bom.status !== 'CAD') throw new HttpError(409, 'This BOM is not with CAD.');
    if (!bom.rows.length) throw new HttpError(400, 'This BOM has no material rows.');

    const missing = bom.rows.find((r) => !(Number(r.consumption) > 0));
    if (missing) {
      throw new HttpError(400, `Enter the consumption of "${missing.materialName}" before you proceed to Sales.`);
    }

    bom.status = 'Sales Review';
    bom.cadCompletedAt = new Date();
    bom.cadBy = { userId: req.currentUser._id, username: req.currentUser.username };
    await style.save();

    const ordered = await orderedByRow(bom.rows.map((r) => r.rowId));
    res.json({ bom: toBom(style.toObject(), bom.toObject(), ordered) });
  } catch (error) {
    next(error);
  }
}

module.exports = { listCadBoms, saveConsumption, proceedToSales };
