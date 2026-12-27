/**
 * backend/controllers/SalesController/bookingBomController.js
 *
 * Booking / BOM Management of the Sales team.
 *
 * Every registered Sales style appears here with all its information.
 * One style can have several BOMs. Each BOM has its own BOM number and its own
 * quantity, for example:
 *   BOM-123-SS-2026-01  100,000 pcs
 *   BOM-123-SS-2026-02  130,000 pcs
 *   BOM-123-SS-2026-03   20,000 pcs
 *
 * The BOM number is made from the style no and the season, and a running number:
 *   BOM-<style no>-<season type>-<year>-<NN>
 *
 * Sales adds the materials and the unit price. Consumption is NOT entered here:
 * the CAD team enters it after "CAD Proceed".
 *
 * Total Price of a material row:
 *   no consumption yet -> Unit Price x BOM qty
 *   consumption entered -> Unit Price x Consumption x BOM qty
 *
 * Required Qty  = Consumption x BOM qty x (1 + Wastage % / 100)
 * Ordered Qty   = qty of this row on ACTIVE purchase orders (0 when it has none)
 * Remaining Qty = Required Qty - Ordered Qty
 * None of these is stored; they are calculated when the data is read.
 *
 * BOM status: 'Sales' -> 'CAD' (after CAD Proceed) -> 'Sales Review' (CAD sent it back).
 * No role check: every signed-in user can work with these records.
 */

const crypto = require('crypto');

const { SalesStyle, DevelopmentBom } = require('../../models/model');
const { HttpError } = require('../userControllers/userController');
const { norm, round3, orderedByRow } = require('../DevelopmentControllers/requirements');

const ROW_FIELDS = [
  'category',
  'consumption',
  'materialName',
  'materialModelCode',
  'materialDescription',
  'articleCode',
  'materialColorName',
  'cuttableWidth',
  'size',
  'unit',
  'supplier',
  'countryOrigin',
  'unitPrice',
  'wastage',
];

const CATEGORIES = ['Fabric', 'Accessories', 'Print & Embroidery', 'Packing', 'Others'];

const money = (unitPrice, consumption, wastage, qty) => {
  const c = Number(consumption) || 0;
  const w = Number(wastage) || 0;
  const units = c > 0 ? c * Number(qty) * (1 + w / 100) : Number(qty);
  return round3((Number(unitPrice) || 0) * units);
};

/** One BOM with its rows, prices, quantities and workflow status. `ordered` is rowId -> ordered qty. */
function toBom(b, ordered = new Map()) {
  const qty = Number(b.qty) || 0;
  const rows = (b.rows || []).map((r) => {
    const unitPrice = Number(r.unitPrice) || 0;
    const consumption = Number(r.consumption) || 0;
    const wastage = Number(r.wastage) || 0;
    const requiredQty = round3(consumption * qty * (1 + wastage / 100));
    const orderedQty = ordered.get(r.rowId) || 0;
    return {
      ...r,
      unitPrice,
      consumption,
      wastage,
      requiredQty,
      orderedQty,
      remainingQty: round3(requiredQty - orderedQty),
      totalPrice: money(unitPrice, consumption, wastage, qty),
    };
  });

  return {
    bomId: String(b._id),
    bomNo: b.bomNo,
    qty,
    status: b.status,
    rows,
    totalPrice: round3(rows.reduce((n, r) => n + r.totalPrice, 0)),
    registeredBy: b.registeredBy,
    sentToCadAt: b.sentToCadAt,
    cadCompletedAt: b.cadCompletedAt,
    cadBy: b.cadBy,
  };
}

/** Ordered qty of every row of this BOM, from the active purchase orders. */
async function orderedOf(boms) {
  const ids = boms.flatMap((b) => (b.rows || []).map((r) => r.rowId));
  return orderedByRow(ids);
}

/** One BOM with its calculated quantities. */
async function bomWithCalcs(b) {
  const plain = typeof b.toObject === 'function' ? b.toObject() : b;
  return toBom(plain, await orderedOf([plain]));
}

/** Style + calculated Total FOB + every BOM with its rows. */
async function toStyle(doc) {
  const { _id, boms = [], ...rest } = doc;
  const ordered = await orderedOf(boms);
  return {
    id: String(_id),
    ...rest,
    totalFob: round3((Number(doc.totalOrderQty) || 0) * (Number(doc.fob) || 0)),
    boms: boms.map((b) => toBom(b, ordered)),
  };
}

/** BOM-<style no>-<season type>-<year>-<NN>, the next free running number of this style. */
function nextBomNo(style) {
  const seasonKey = String(style.season || '').trim().toUpperCase().replace(/\s+/g, '-');
  const base = `BOM-${String(style.styleNo || '').trim().toUpperCase()}-${seasonKey}`;
  let max = 0;
  for (const b of style.boms) {
    if (!String(b.bomNo || '').startsWith(`${base}-`)) continue;
    const n = Number(String(b.bomNo).slice(base.length + 1));
    if (Number.isInteger(n) && n > max) max = n;
  }
  return `${base}-${String(max + 1).padStart(2, '0')}`;
}

/** Loads the style that owns the BOM. */
async function findBom(bomId) {
  if (!SalesStyle.base.isValidObjectId(bomId)) throw new HttpError(404, 'BOM not found.');
  const style = await SalesStyle.findOne({ 'boms._id': bomId });
  if (!style) throw new HttpError(404, 'BOM not found.');
  return { style, bom: style.boms.id(bomId) };
}

/** GET /api/sales/booking  — every style, with all its information and BOMs. */
async function listBookingStyles(req, res, next) {
  try {
    const styles = await SalesStyle.find().sort({ createdAt: -1 }).lean();
    res.json({ styles: await Promise.all(styles.map(toStyle)) });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/sales/boms/dev-materials?styleNo=&modelCode=&season=
 * The material rows of the Development BOM of this style, ready to import.
 * Consumption is NOT copied: the CAD team enters it later.
 */
async function listDevMaterials(req, res, next) {
  try {
    const styleNo = norm(req.query.styleNo);
    const modelCode = norm(req.query.modelCode);
    const season = norm(req.query.season);
    if (!styleNo || !modelCode || !season) throw new HttpError(400, 'Style no, model code and season are required.');

    const doc = await DevelopmentBom.findOne({ styleNo, modelCode, season }).lean();
    const materials = (doc?.rows || []).map((r, i) => ({
      key: r.rowId || `dev-${i}`,
      category: CATEGORIES.includes(r.category) ? r.category : 'Others',
      materialName: r.materialName || '',
      materialModelCode: r.materialModelCode || '',
      materialDescription: r.materialDescription || '',
      articleCode: r.articleCode || '',
      materialColorName: r.materialColorName || '',
      cuttableWidth: r.cuttableWidth || '',
      wastage: Number(r.wastage) || 0,
      size: r.size || '',
      unit: r.unit || '',
      supplier: r.supplier || '',
      countryOrigin: r.countryOrigin || '',
    }));

    res.json({ materials });
  } catch (error) {
    next(error);
  }
}

/** POST /api/sales/boms  { styleId, qty } */
async function createBom(req, res, next) {
  try {
    const { styleId } = req.body || {};
    if (!SalesStyle.base.isValidObjectId(styleId)) throw new HttpError(404, 'Style not found.');

    const style = await SalesStyle.findById(styleId);
    if (!style) throw new HttpError(404, 'Style not found.');

        // The first BOM defaults to the Total order qty / CPT booked qty of the style.
    const rawQty = req.body.qty === '' || req.body.qty === null || req.body.qty === undefined
      ? (style.boms.length === 0 ? style.totalOrderQty : undefined)
      : req.body.qty;
    const qty = Number(rawQty);
    if (!Number.isFinite(qty) || qty < 1) throw new HttpError(400, 'BOM quantity must be at least 1.');

    // Material info is copied from the previous BOM of this style (if any),
    // so the next BOM does not have to be entered again. Consumption is copied too.
    let copiedRows = [];
    if (style.boms.length > 0) {
      const prev = style.boms[style.boms.length - 1];
      const plainPrev = typeof prev.toObject === 'function' ? prev.toObject() : prev;
      copiedRows = (plainPrev.rows || []).map((r) => {
        const { _id, ...rest } = (typeof r.toObject === 'function' ? r.toObject() : r);
        return { ...rest, rowId: crypto.randomUUID() };
      });
    }

    style.boms.push({
      bomNo: nextBomNo(style),
      qty: Math.round(qty),
      status: 'Sales',
      rows: copiedRows,
      registeredBy: { userId: req.currentUser._id, username: req.currentUser.username },
    });
    await style.save();

    const bom = style.boms[style.boms.length - 1];
    res.status(201).json({ bom: await bomWithCalcs(bom) });
  } catch (error) {
    next(error);
  }
}

/** Reads and checks the material rows sent by the browser. Keeps the CAD consumption of known rows. */
function readRows(body, oldRows, allowConsumption = false) {
  if (!Array.isArray(body.rows)) throw new HttpError(400, 'Invalid BOM data.');

  const old = oldRows.map((r) => (typeof r.toObject === 'function' ? r.toObject() : r));
  const known = new Set(old.filter((r) => r.rowId).map((r) => r.rowId));
  const seen = new Set();

  return body.rows.map((r, i) => {
    const clean = Object.fromEntries(ROW_FIELDS.map((k) => [k, r[k]]));

    if (!CATEGORIES.includes(clean.category)) throw new HttpError(400, `Row ${i + 1}: category is not valid.`);
    if (!String(clean.materialName || '').trim()) throw new HttpError(400, `Row ${i + 1}: material name is required.`);
    if (!String(clean.unit || '').trim()) throw new HttpError(400, `Row ${i + 1}: unit is required.`);

    const price = Number(clean.unitPrice);
    if (Number.isNaN(price) || price < 0) throw new HttpError(400, `Row ${i + 1}: unit price cannot be negative.`);
    clean.unitPrice = price || 0;

    const wastage = Number(clean.wastage);
    if (Number.isNaN(wastage) || wastage < 0 || wastage > 100) {
      throw new HttpError(400, `Row ${i + 1}: wastage % must be between 0 and 100.`);
    }
    clean.wastage = wastage || 0;

    const keep = r.rowId && known.has(r.rowId) && !seen.has(r.rowId);
    clean.rowId = keep ? r.rowId : crypto.randomUUID();
    seen.add(clean.rowId);

    // Consumption belongs to CAD for the first BOM. Later BOMs let Sales enter it.
    if (allowConsumption) {
      const cons = Number(clean.consumption);
      if (Number.isNaN(cons) || cons < 0) throw new HttpError(400, `Row ${i + 1}: consumption cannot be negative.`);
      clean.consumption = cons || 0;
    } else {
      clean.consumption = keep ? Number(old.find((o) => o.rowId === r.rowId)?.consumption) || 0 : 0;
    }

    return clean;
  });
}

/** PUT /api/sales/boms/:bomId  { rows } */
async function saveBom(req, res, next) {
  try {
    const { style, bom } = await findBom(req.params.bomId);

    if (bom.status === 'CAD') {
      throw new HttpError(409, 'This BOM is with CAD, so it cannot be edited. Wait until CAD sends it back.');
    }

    const isFirstBom = style.boms.length > 0 && String(style.boms[0]._id) === String(bom._id);
    bom.rows = readRows(req.body || {}, bom.rows, !isFirstBom);
    await style.save();

    res.json({ bom: await bomWithCalcs(bom) });
  } catch (error) {
    if (error.name === 'ValidationError') return next(new HttpError(400, Object.values(error.errors)[0].message));
    next(error);
  }
}

/** PATCH /api/sales/boms/:bomId/cad  — the "CAD Proceed" button. */
async function sendBomToCad(req, res, next) {
  try {
    const { style, bom } = await findBom(req.params.bomId);

    if (bom.status === 'CAD') throw new HttpError(409, 'This BOM is already with CAD.');
    if (!bom.rows.length) throw new HttpError(400, 'Add at least one material before you send the BOM to CAD.');

    bom.status = 'CAD';
    bom.sentToCadAt = new Date();
    bom.cadCompletedAt = null;
    bom.cadBy = null;
    await style.save();

    res.json({ bom: await bomWithCalcs(bom) });
  } catch (error) {
    next(error);
  }
}

/** DELETE /api/sales/boms/:bomId */
async function deleteBom(req, res, next) {
  try {
    const { style, bom } = await findBom(req.params.bomId);

    if (bom.status === 'CAD') {
      throw new HttpError(409, 'This BOM is with CAD, so it cannot be deleted. Wait until CAD sends it back.');
    }

    await bom.deleteOne();
    await style.save();

    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
}

module.exports = { listBookingStyles, listDevMaterials, createBom, saveBom, sendBomToCad, deleteBom };
