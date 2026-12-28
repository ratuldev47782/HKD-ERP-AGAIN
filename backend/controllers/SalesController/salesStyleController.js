/**
 * backend/controllers/SalesController/salesStyleController.js
 *
 * Sales Style List: list, create, edit and delete the styles of the Sales team.
 * Requires the x-user-id header (authMiddleware sets req.currentUser).
 *
 * A style is identified by style no + model code + season, so the same style and
 * model can be registered again in another season.
 * No role check: every signed-in user can work with these records.
 * rd-lookup: gives the common info of an R&D style (customer, brand, description,
 * color, product type, image) so the Sales form can fill it when the user types
 * only the style no and the model.
 *
 * Edit rule:   style no, model code and season are locked once the style has a BOM.
 * Delete rule: only when the style has no BOM. Delete the BOMs first.
 *
 * Total FOB is never stored: it is always total order qty x FOB per piece.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');

const { BulkStyle, DevelopmentStyle } = require('../../models/model');
const { HttpError } = require('../userControllers/userController');
const { round3 } = require('../DevelopmentControllers/requirements');

const UPLOAD_DIR = path.join(__dirname, '../../uploads');
const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp' };

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_DIR),
    filename: (req, file, cb) => cb(null, `${crypto.randomUUID()}${EXT[file.mimetype] || ''}`),
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) =>
    EXT[file.mimetype] ? cb(null, true) : cb(new HttpError(400, 'Image must be JPG, PNG, GIF or WEBP.')),
});

const uploadStyleImage = upload.single('image');

const SUPPLY_METHODS = ['CPT MAX', 'MTS', 'MTO', 'FULL LEADTIME', 'Other'];

const norm = (value) => String(value || '').trim().toUpperCase();

const removeFile = (publicPath) => {
  if (!publicPath) return;
  fs.unlink(path.join(UPLOAD_DIR, path.basename(publicPath)), () => {});
};

const numberOrNull = (value) => {
  if (value === '' || value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isNaN(n) ? null : n;
};

/** Style + calculated Total FOB + a short summary of each BOM. */
const toClient = (doc) => {
  const { _id, boms = [], ...rest } = doc;
  return {
    id: String(_id),
    ...rest,
    totalFob: round3((Number(doc.totalOrderQty) || 0) * (Number(doc.fob) || 0)),
    bomCount: boms.length,
    boms: boms.map((b) => ({
      bomId: String(b._id),
      bomNo: b.bomNo,
      qty: b.qty,
      status: b.status,
      rowCount: (b.rows || []).length,
      sentToCadAt: b.sentToCadAt,
      cadCompletedAt: b.cadCompletedAt,
    })),
  };
};

/** Parses the `data` JSON field and validates the editable fields. */
function readFields(req) {
  let data;
  try {
    data = JSON.parse(req.body.data || '{}');
  } catch {
    throw new HttpError(400, 'Invalid form data.');
  }

  const byDate = new Date(data.byDate);
  if (Number.isNaN(byDate.getTime())) throw new HttpError(400, 'By date / release date is invalid.');

  const supplyMethod = String(data.supplyMethod || '').trim();
  if (!SUPPLY_METHODS.includes(supplyMethod)) throw new HttpError(400, 'Select a valid supply method.');

  const supplyMethodOther = supplyMethod === 'Other' ? String(data.supplyMethodOther || '').trim() : '';
  if (supplyMethod === 'Other' && !supplyMethodOther) {
    throw new HttpError(400, 'Type the supply method name for "Other".');
  }

  const totalOrderQty = Number(data.totalOrderQty);
  const fob = Number(data.fob);
  const selectionQty = Number(data.selectionQty) || 0;
  const componentStockQty = numberOrNull(data.componentStockQty);
  const fgStockQty = numberOrNull(data.fgStockQty);

  if (!Number.isFinite(totalOrderQty) || totalOrderQty < 1) {
    throw new HttpError(400, 'Total order quantity must be at least 1.');
  }
  if (!Number.isFinite(fob) || fob < 0) throw new HttpError(400, 'FOB per piece cannot be negative.');
  if (selectionQty < 0) throw new HttpError(400, 'Selection quantity cannot be negative.');
  if (componentStockQty !== null && componentStockQty < 0) {
    throw new HttpError(400, 'Component stock qty cannot be negative.');
  }
  if (fgStockQty !== null && fgStockQty < 0) throw new HttpError(400, 'FG stock qty cannot be negative.');

  const sizes = Array.isArray(data.sizes)
    ? data.sizes
        .filter((s) => String(s.size || '').trim() && Number(s.qty) > 0)
        .map((s) => ({ size: String(s.size).trim(), qty: Math.round(Number(s.qty)) }))
    : [];

  return {
    removeImage: Boolean(data.removeImage),
    rdStyleId: String(data.rdStyleId || '').trim(), // R&D style to copy the image from
    fields: {
      customer: data.customer,
      brandName: data.brandName,
      season: `${String(data.seasonType || '').trim()} ${String(data.year || '').trim()}`.trim(),
      seasonType: data.seasonType,
      year: data.year,
      styleNo: data.styleNo,
      description: data.description,
      modelCode: data.modelCode,
      colorName: data.colorName,
      productType: data.productType,
      totalOrderQty: Math.round(totalOrderQty),
      fob,
      byDate,
      selectionQty: Math.round(selectionQty),
      componentStockQty,
      fgStockQty,
      supplyMethod,
      supplyMethodOther,
      sizes,
    },
  };
}

const mapSaveError = (error) => {
  if (error.code === 11000) return new HttpError(409, 'This style no, model code and season are already registered.');
  if (error.name === 'ValidationError') return new HttpError(400, Object.values(error.errors)[0].message);
  return error;
};

/**
 * GET /api/sales/styles/rd-lookup?styleNo=&modelCode=&season=
 * The R&D style with this style no + model code + season.
 * The Sales form fills the common info from it.
 */
async function lookupRdStyle(req, res, next) {
  try {
    const styleNo = norm(req.query.styleNo);
    const modelCode = norm(req.query.modelCode);
    const season = norm(req.query.season);
    if (!styleNo || !modelCode || !season) return res.json({ matches: [] });

    const found = await DevelopmentStyle.find({ styleNo, modelCode, season }).sort({ createdAt: -1 }).lean();
    res.json({
      matches: found.map((s) => ({
        id: String(s._id),
        styleNo: s.styleNo,
        modelCode: s.modelCode,
        season: s.season,
        seasonType: s.seasonType,
        year: s.year,
        customer: s.customer,
        brandName: s.brandName,
        description: s.description || '',
        colorName: s.colorName,
        productType: s.productType,
        image: s.image || null,
      })),
    });
  } catch (error) {
    next(error);
  }
}

/** Escapes a user search value for a case-insensitive partial match. */
const like = (value) => new RegExp(String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

/**
 * GET /api/sales/styles/rd-styles?styleNo=&modelCode=&season=
 * The styles of the R&D Style List, so the user picks one instead of typing a
 * new style. Searches by style no, model and season (partial, case-insensitive).
 */
async function searchRdStyles(req, res, next) {
  try {
    const styleNo = String(req.query.styleNo || '').trim();
    const modelCode = String(req.query.modelCode || '').trim();
    const season = String(req.query.season || '').trim();

    const filter = {};
    if (styleNo) filter.styleNo = like(norm(styleNo));
    if (modelCode) filter.modelCode = like(norm(modelCode));
    if (season) filter.season = like(norm(season));

    const styles = await DevelopmentStyle.find(filter).sort({ createdAt: -1 }).limit(100).lean();
    res.json({
      styles: styles.map((s) => ({
        id: String(s._id),
        styleNo: s.styleNo,
        modelCode: s.modelCode,
        season: s.season,
        seasonType: s.seasonType,
        year: s.year,
        customer: s.customer,
        brandName: s.brandName,
        description: s.description || '',
        colorName: s.colorName,
        productType: s.productType,
        orderQty: s.orderQty,
        orderDate: s.orderDate,
        image: s.image || null,
        tackpack: s.tackpack ? { fileName: s.tackpack.fileName, size: s.tackpack.size } : null,
      })),
    });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/sales/styles/check?styleNo=&modelCode=&season=&excludeId=
 * count     = how many Sales records already use this style no
 * duplicate = this exact style no + model code + season is already registered
 */
async function checkBulkStyle(req, res, next) {
  try {
    const styleNo = norm(req.query.styleNo);
    const modelCode = norm(req.query.modelCode);
    const season = norm(req.query.season);
    const excludeId = String(req.query.excludeId || '').trim();
    const notSelf = excludeId && BulkStyle.base.isValidObjectId(excludeId) ? { _id: { $ne: excludeId } } : {};

    const count = styleNo ? await BulkStyle.countDocuments({ styleNo, ...notSelf }) : 0;
    const duplicate = styleNo && modelCode && season ? Boolean(await BulkStyle.exists({ styleNo, modelCode, season, ...notSelf })) : false;
    res.json({ count, duplicate });
  } catch (error) {
    next(error);
  }
}

/** Copies the R&D image, so the new style owns its own file. Null when there is none. */
async function copyRdImage(rdStyleId) {
  if (!rdStyleId || !DevelopmentStyle.base.isValidObjectId(rdStyleId)) return null;
  try {
    const rd = await DevelopmentStyle.findById(rdStyleId).lean();
    if (!rd || !rd.image) return null;
    const source = path.join(UPLOAD_DIR, path.basename(rd.image));
    const name = `${crypto.randomUUID()}${path.extname(source)}`;
    await fs.promises.copyFile(source, path.join(UPLOAD_DIR, name));
    return `/uploads/${name}`;
  } catch {
    return null; // the R&D image file is missing: save the style without an image
  }
}

/** GET /api/sales/styles */
async function listBulkStyles(req, res, next) {
  try {
    const styles = await BulkStyle.find().sort({ createdAt: -1 }).lean();
    res.json({ styles: styles.map(toClient) });
  } catch (error) {
    next(error);
  }
}

/** POST /api/sales/styles */
async function createStyle(req, res, next) {
  const uploaded = req.file ? `/uploads/${req.file.filename}` : null;
  let newImage = uploaded;
  try {
    const { fields, rdStyleId } = readFields(req);

    // A Sales style can only come from the R&D Style List. The server checks it again.
    const rdStyle = await DevelopmentStyle.findOne({
      styleNo: norm(fields.styleNo),
      modelCode: norm(fields.modelCode),
      season: norm(fields.season),
    })
      .select('_id')
      .lean();
    if (!rdStyle) {
      throw new HttpError(400, 'This style is not in the R&D Style List. Select an R&D style first.');
    }

    // No upload: take the image of the R&D style the form was filled from.
    if (!uploaded) newImage = await copyRdImage(rdStyleId || String(rdStyle._id));

    const style = await BulkStyle.create({
      ...fields,
      registeredBy: { userId: req.currentUser._id, username: req.currentUser.username }, // never trusted from the browser
      image: newImage,
    });

    res.status(201).json({ style: toClient(style.toObject()) });
  } catch (error) {
    removeFile(newImage);
    next(mapSaveError(error));
  }
}

/** PATCH /api/sales/styles/:id */
async function updateStyle(req, res, next) {
  const newImage = req.file ? `/uploads/${req.file.filename}` : null;
  try {
    const { id } = req.params;
    if (!BulkStyle.base.isValidObjectId(id)) throw new HttpError(404, 'Style not found.');

    const style = await BulkStyle.findById(id);
    if (!style) throw new HttpError(404, 'Style not found.');

    const { fields, removeImage } = readFields(req);

    // The BOM numbers follow style no + season, so the key is frozen while a BOM exists.
    const keyChanged =
      String(fields.styleNo || '').trim().toUpperCase() !== style.styleNo ||
      String(fields.modelCode || '').trim().toUpperCase() !== style.modelCode ||
      String(fields.season || '').trim().toUpperCase() !== style.season;
    if (keyChanged && style.boms.length) {
      throw new HttpError(409, 'Style no, model code and season cannot be changed because this style has a BOM.');
    }

    const oldImage = style.image;

    style.set(fields); // registeredBy and createdAt stay as they were
    if (newImage) style.image = newImage;
    else if (removeImage) style.image = null;

    await style.save();
    if (oldImage && oldImage !== style.image) removeFile(oldImage);

    res.json({ style: toClient(style.toObject()) });
  } catch (error) {
    removeFile(newImage);
    next(mapSaveError(error));
  }
}

/** DELETE /api/sales/styles/:id */
async function deleteStyle(req, res, next) {
  try {
    const { id } = req.params;
    if (!BulkStyle.base.isValidObjectId(id)) throw new HttpError(404, 'Style not found.');

    const style = await BulkStyle.findById(id);
    if (!style) throw new HttpError(404, 'Style not found.');

    if (style.boms.length) {
      throw new HttpError(409, `Cannot delete: this style has ${style.boms.length} BOM${style.boms.length === 1 ? '' : 's'}. Delete the BOMs first.`);
    }

    const image = style.image;
    await style.deleteOne();
    removeFile(image);

    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  uploadStyleImage,
  listBulkStyles,
  lookupRdStyle,
  searchRdStyles,
  checkBulkStyle,
  createStyle,
  updateStyle,
  deleteStyle,
};
