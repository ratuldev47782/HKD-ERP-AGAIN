/**
 * backend/controllers/CadSampleDevelopment/cadTackpackController.js
 *
 * CAD Sample Development: Tackpack list.
 *
 * GET /api/cad/tackpacks
 * The R&D styles that were sent to CAD. Each one carries its Tackpack file
 * information, embedded in the same R&D style document (no copy, no duplicate).
 */

const { DevelopmentStyle } = require('../../models/model');
const { norm } = require('../DevelopmentControllers/requirements');

/** Escapes a user search value for a case-insensitive partial match. */
const like = (value) => new RegExp(String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

/** GET /api/cad/tackpacks?styleNo=&modelCode=&season= */
async function listCadTackpacks(req, res, next) {
  try {
    const filter = { 'cad.status': 'Sent' };
    const styleNo = String(req.query.styleNo || '').trim();
    const modelCode = String(req.query.modelCode || '').trim();
    const season = String(req.query.season || '').trim();
    if (styleNo) filter.styleNo = like(norm(styleNo));
    if (modelCode) filter.modelCode = like(norm(modelCode));
    if (season) filter.season = like(norm(season));

    const styles = await DevelopmentStyle.find(filter).sort({ 'cad.sentAt': -1 }).lean();
    const tackpacks = styles.map((s) => ({
      styleId: String(s._id),
      styleNo: s.styleNo,
      modelCode: s.modelCode,
      productDescription: s.description || '',
      customer: s.customer,
      brandName: s.brandName,
      season: s.season,
      colorName: s.colorName,
      productType: s.productType,
      orderQty: s.orderQty,
      image: s.image || null,
      tackpack: s.tackpack
        ? {
            fileName: s.tackpack.fileName,
            path: s.tackpack.path,
            size: s.tackpack.size,
            uploadedAt: s.tackpack.uploadedAt,
            uploadedBy: s.tackpack.uploadedBy || '',
            version: s.tackpack.version || 1,
          }
        : null,
      // A Tackpack uploaded after the Send to CAD is a change CAD must see.
      tackpackChanged: Boolean(
        s.tackpack && s.cad?.sentAt && new Date(s.tackpack.uploadedAt).getTime() > new Date(s.cad.sentAt).getTime()
      ),
      uploadStatus: s.tackpack ? 'Uploaded' : 'Missing',
      cadStatus: s.cad?.status || 'Sent',
      sentAt: s.cad?.sentAt || null,
      sentBy: s.cad?.sentBy?.username || '',
    }));

    res.json({ tackpacks });
  } catch (error) {
    next(error);
  }
}

module.exports = { listCadTackpacks };
