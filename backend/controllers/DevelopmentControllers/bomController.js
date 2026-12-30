/**
 * backend/controllers/DevelopmentControllers/bomController.js
 *
 * Development BOM Registration: load, save and delete the BOM of a style.
 * A BOM is identified by style no + model code + season (NOT the color name).
 * Requires the x-user-id header (authMiddleware sets req.currentUser).
 *
 * Edit rule: anyone signed in can create a BOM; after that only the person who
 * created it, or an admin, can change or delete it.
 *
 * Every row has a stable `rowId`. Purchase orders point to it, so:
 *  - a row that is already on an active PO cannot be deleted,
 *  - its supplier and unit cannot be changed.
 *
 * The "Model" of every row (stored as gmtsModel) is always the model code of the
 * style this BOM belongs to. It is set by the server, never trusted from the browser.
 *
 * Delete rule: the whole BOM can only be deleted when no PO (Active or
 * Cancelled) has a line of this style. Delete the PO first.
 */

const crypto = require('crypto');
const { DevelopmentStyle, DevelopmentBom } = require('../../models/model');
const { HttpError, isAdmin } = require('../userControllers/userController');
const { locked } = require('./lock');
const { norm, bomNoOf, fmtList, orderedByRow, adjustedByRow, ensureRowIds, withCalcs, usageOf } = require('./requirements');

const FIELDS = [
  'category',
  'gmtsModel',
  'materialName',
  'materialModelCode',
  'materialDescription',
  'articleCode',
  'materialColorName',
  'cuttableWidth',
  'consumption',
  'wastage',
  'unitPrice',
  'size',
  'unit',
  'supplier',
  'countryOrigin',
];

const toClient = ({ _id, ...rest }) => ({ id: String(_id), ...rest });
const sameText = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

function readKey(source) {
  const styleNo = norm(source.styleNo);
  const modelCode = norm(source.modelCode);
  const season = norm(source.season);
  if (!styleNo || !modelCode || !season) throw new HttpError(400, 'Style no, model code and season are required.');
  return { styleNo, modelCode, season };
}

async function getBom(req, res, next) {
  try {
    const key = readKey(req.query);

    const doc = await DevelopmentBom.findOne(key);
    if (!doc) return res.json({ bom: null });

    await ensureRowIds(doc);
    res.json({ bom: toClient(await withCalcs(doc.toObject())) });
  } catch (error) {
    next(error);
  }
}

async function saveBom(req, res, next) {
  try {
    const key = readKey(req.body);
    if (!Array.isArray(req.body.rows)) throw new HttpError(400, 'Invalid BOM data.');

    // The BOM must belong to a registered development style.
    if (!(await DevelopmentStyle.exists(key))) throw new HttpError(404, 'Style not found.');

    let doc = await DevelopmentBom.findOne(key);
    if (!doc) {
      doc = new DevelopmentBom({
        ...key,
        bomNo: bomNoOf(key.styleNo, key.modelCode, key.season),
        registeredBy: { userId: req.currentUser._id, username: req.currentUser.username }, // never trusted from the browser
      });
    } else {
      if (String(doc.registeredBy?.userId) !== String(req.currentUser._id) && !isAdmin(req.currentUser)) {
        throw new HttpError(403, 'Only the person who created this BOM or an admin can edit it.');
      }
      if (!doc.bomNo) doc.bomNo = bomNoOf(key.styleNo, key.modelCode, key.season);
    }

    // Keep a row's id only if it really belongs to this BOM (and no other BOM uses it);
    // everything else gets a new id.
    const oldRows = doc.rows.map((r) => r.toObject());
    const knownIds = new Set(oldRows.map((r) => r.rowId).filter(Boolean));
    const candidateIds = req.body.rows.map((r) => r.rowId).filter((id) => knownIds.has(id));
    const usedElsewhere = new Set();
    if (candidateIds.length) {
      const others = await DevelopmentBom.find({ _id: { $ne: doc._id }, 'rows.rowId': { $in: candidateIds } })
        .select('rows.rowId')
        .lean();
      others.forEach((b) => b.rows.forEach((r) => usedElsewhere.add(r.rowId)));
    }
    const seen = new Set();
    const rows = req.body.rows.map((r) => {
      const clean = Object.fromEntries(FIELDS.map((k) => [k, r[k]]));
      clean.gmtsModel = key.modelCode; // "Model" is always the registered style's model code
      const keep = r.rowId && knownIds.has(r.rowId) && !seen.has(r.rowId) && !usedElsewhere.has(r.rowId);
      clean.rowId = keep ? r.rowId : crypto.randomUUID();
      const prev = keep && oldRows.find((o) => o.rowId === r.rowId);
      if (prev) Object.assign(clean, { track: prev.track, stockQty: prev.stockQty }); // keep tracking notes on BOM save
      seen.add(clean.rowId);
      return clean;
    });

    // Rows already used on purchase orders are protected.
    const oldIds = oldRows.map((r) => r.rowId);
    const [ordered, booked] = await Promise.all([orderedByRow(oldIds), adjustedByRow(oldIds)]);
    for (const old of oldRows) {
      if (!(ordered.get(old.rowId) > 0 || booked.get(old.rowId) > 0)) continue;
      const next = rows.find((r) => r.rowId === old.rowId);
      if (!next) {
        throw new HttpError(409, `"${old.materialName}" is on a purchase order and cannot be deleted. Cancel the PO first.`);
      }
      if (!sameText(next.supplier, old.supplier) || !sameText(next.unit, old.unit) || !sameText(next.articleCode, old.articleCode)) {
        throw new HttpError(409, `"${old.materialName}" is on a purchase order, so its supplier, unit and article code cannot be changed.`);
      }
    }

    const firstOf = new Map();
    for (const r of rows) {
      const code = norm(r.articleCode);
      if (!code) continue;
      const f = firstOf.get(code);
      if (!f) firstOf.set(code, r);
      else if (!sameText(f.unit, r.unit) || !sameText(f.materialColorName, r.materialColorName)) {
        throw new HttpError(400, `Article code ${code} is used with a different unit or color. Give each one its own article code.`);
      }
    }
    // Stock is shared by article code across styles, so unit and color must match everywhere.
    const changed = rows.filter((r) => {
      const old = oldRows.find((o) => o.rowId === r.rowId);
      return norm(r.articleCode) && !(old && sameText(old.articleCode, r.articleCode) && sameText(old.unit, r.unit) && sameText(old.materialColorName, r.materialColorName));
    });
    if (changed.length) {
      const exact = (v) => new RegExp(`^\\s*${String(v).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i');
      const others = await DevelopmentBom.find({ _id: { $ne: doc._id }, 'rows.articleCode': { $in: changed.map((r) => exact(r.articleCode)) } }).lean();
      for (const r of changed) {
        for (const b of others) {
          const clash = b.rows.find((o) => norm(o.articleCode) === norm(r.articleCode) && !(sameText(o.unit, r.unit) && sameText(o.materialColorName, r.materialColorName)));
          if (clash) {
            throw new HttpError(400, `Article code ${norm(r.articleCode)} is already used on ${b.styleNo} / ${b.modelCode} / ${b.season} with unit "${clash.unit}" and color "${clash.materialColorName || '-'}".`);
          }
        }
      }
    }
    doc.rows = rows;
    await doc.save();
    res.json({ bom: toClient(await withCalcs(doc.toObject())) });
  } catch (error) {
    if (error.code === 11000) return next(new HttpError(409, 'This BOM was just created by someone else. Reload and try again.'));
    if (error.name === 'ValidationError') return next(new HttpError(400, Object.values(error.errors)[0].message));
    next(error);
  }
}

async function deleteBom(req, res, next) {
  try {
    const key = readKey(req.query);

    const doc = await DevelopmentBom.findOne(key);
    if (!doc) throw new HttpError(404, 'BOM not found.');

    if (String(doc.registeredBy?.userId) !== String(req.currentUser._id) && !isAdmin(req.currentUser)) {
      throw new HttpError(403, 'Only the person who created this BOM or an admin can delete it.');
    }

    const use = await usageOf(key.styleNo, key.modelCode, key.season);
    if (use.poNos.length) {
      throw new HttpError(
        409,
        `Cannot delete: this style is on ${use.poNos.length} purchase order${use.poNos.length === 1 ? '' : 's'} (${fmtList(use.poNos)}). Delete the PO first, then the BOM.`
      );
    }

    await doc.deleteOne();
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
}

module.exports = { getBom, saveBom: locked(saveBom), deleteBom: locked(deleteBom) };