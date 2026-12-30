const { DevelopmentStyle, DevelopmentBom, DevelopmentPurchaseOrder } = require('../../models/model');
const { HttpError } = require('../userControllers/userController');
const { EPS, norm, round3, calcRequired, useKey, requisitionUsage } = require('../DevelopmentControllers/requirements');

const CHOICES = {
  tackpackStatus: ['Uploaded', 'New Tackpack Upload'],
  patternStatus: ['Ok', 'Not Ok'],
  tackpackDiscrepancy: ['Ok', 'Not Ok'],
};
const DATES = ['tackpackDate', 'patternDate', 'materialDate', 'actualDate'];
const EDITABLE = [...Object.keys(CHOICES), ...DATES, 'remark'];

// Development request opens when the pattern status is Ok. Sample status is OK when a sample was submitted.
function autoFields(work) {
  let opened = false;
  if (work.patternStatus === 'Ok' && !work.devRequestDate) {
    work.devRequestDate = work.patternDate || day(new Date());
    opened = true;
  }
  work.sampleStatus = work.actualDate ? 'OK' : 'Pending';
  return opened;
}

// Stored on the DevelopmentStyles document (cadWork + techpackVersions): no extra collection.
const day = (d) => new Date(d).toISOString().slice(0, 10);
const log = (style, by, text) => style.cadWork.history.push({ at: new Date(), by, text });

/** Adds a Tackpack file to the style's version list (once). The caller saves the style. */
function addVersion(style, tp) {
  if (!tp || style.techpackVersions.some((v) => v.path === tp.path)) return;
  const version = tp.version || 1;
  style.techpackVersions.push({ version, fileName: tp.fileName, path: tp.path, size: tp.size, uploadedAt: tp.uploadedAt, uploadedBy: tp.uploadedBy });
  style.cadWork.tackpackStatus = version > 1 ? 'New Tackpack Upload' : 'Uploaded';
  style.cadWork.tackpackDate = day(tp.uploadedAt);
  log(style, tp.uploadedBy, `Techpack V-${version} uploaded`);
}

/**
 * Every BOM row must be covered by this style's own material: booked stock, received material,
 * stock used by requisitions, or own surplus. Unbooked stock of other styles does not count.
 */
async function materialsReady(style) {
  const stock = require('../DevelopmentControllers/stockController');
  const key = { styleNo: norm(style.styleNo), modelCode: norm(style.modelCode), season: norm(style.season) };
  const bom = await DevelopmentBom.findOne(key).lean();
  if (!bom?.rows.length) return false;
  if (bom.seasonCompletedAt) return Boolean(style.cadWork?.materialReadyAt); // finished season: keep as it is
  const ids = bom.rows.map((r) => r.rowId);
  const pos = await DevelopmentPurchaseOrder.find({ orderType: { $ne: 'Bulk' }, status: 'Active', 'lines.rowId': { $in: ids } }).lean();

  const usage = await requisitionUsage(key);
  const groups = new Map(); // article code (or row) -> totals
  for (const r of bom.rows) {
    const required = calcRequired(r, style.orderQty);
    if (!(required > 0)) return false; // consumption not entered yet
    const article = norm(r.articleCode);
    const g = groups.get(article || r.rowId) || { article, required: 0, booked: 0, received: 0 };
    g.required += required;
    for (const po of pos) {
      po.lines.filter((l) => l.rowId === r.rowId).forEach((l) => { g.booked += l.stockQty || 0; });
      const ordered = po.lines.filter((l) => l.rowId === r.rowId).reduce((n, l) => n + l.qty, 0);
      const got = (po.receipts || []).filter((x) => !x.voided && x.rowId === r.rowId).reduce((n, x) => n + (x.qty || 0), 0);
      g.received += Math.min(got, ordered); // surplus is counted in ownAvailable
    }
    groups.set(article || r.rowId, g);
  }
  for (const g of groups.values()) {
    const pool = g.article ? await stock.getPool({ ...key, articleCode: g.article }) : null;
    const fromReq = g.article ? usage.get(useKey({ ...key, articleCode: g.article }))?.covered || 0 : 0;
    if (round3(g.booked + g.received + fromReq + (pool?.ownAvailable || 0)) + EPS < round3(g.required)) return false;
  }
  return true;
}

async function listCadStatus(req, res, next) {
  try {
    const styles = await DevelopmentStyle.find({
      $or: [{ tackpack: { $ne: null } }, { 'cad.status': 'Sent' }, { 'techpackVersions.0': { $exists: true } }],
    }).sort({ createdAt: -1 });
    const records = [];
    for (const s of styles) {
      addVersion(s, s.tackpack);
      const work = s.cadWork;
      const ready = await materialsReady(s);
      if (ready && !work.materialReadyAt) {
        work.materialReadyAt = new Date();
        work.materialSeen = false;
        work.materialDate = day(work.materialReadyAt);
        log(s, 'System', 'All materials in-house');
      } else if (!ready && work.materialReadyAt) {
        work.materialReadyAt = null;
        work.materialDate = '';
        log(s, 'System', 'Materials no longer complete');
      }
      if (!work.sampleDate && s.submissionDate) work.sampleDate = day(s.submissionDate);
      if (autoFields(work)) log(s, 'System', `Development request opened: ${work.devRequestDate}`);
      if (s.isModified()) await s.save({ validateModifiedOnly: true });
      const { cadWork, techpackVersions, ...style } = s.toObject();
      records.push({ style: { ...style, id: String(s._id) }, status: { ...cadWork, versions: techpackVersions } });
    }
    res.json({ records });
  } catch (error) {
    next(error);
  }
}

/** PUT body: any editable field. Saving also marks the notifications of this style as read. */
async function saveCadStatus(req, res, next) {
  try {
    const { styleId } = req.params;
    const style = DevelopmentStyle.base.isValidObjectId(styleId) && (await DevelopmentStyle.findById(styleId));
    if (!style) throw new HttpError(404, 'Style not found.');
    const work = style.cadWork;
    for (const k of EDITABLE) {
      if (req.body[k] === undefined) continue;
      const v = String(req.body[k] || '').trim().slice(0, 1000);
      if (CHOICES[k] && !CHOICES[k].includes(v)) throw new HttpError(400, `Invalid ${k}.`);
      if (DATES.includes(k) && v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new HttpError(400, `Invalid ${k}.`);
      if (v !== work[k]) {
        log(style, req.currentUser.username, `${k}: ${work[k] || 'empty'} → ${v || 'empty'}`);
        work[k] = v;
      }
    }
    // Sample submission date always comes from the R&D style list submission date.
    const submission = style.submissionDate ? day(style.submissionDate) : '';
    const opened = autoFields(work);
    if (opened) log(style, req.currentUser.username, `Development request opened: ${work.devRequestDate}`);
    if (work.sampleDate !== submission) {
      work.sampleDate = submission;
      log(style, req.currentUser.username, `Sample submission date: ${submission || 'empty'}`);
    }
    // Only the version the user actually saw is marked as read.
    work.seenVersion = Math.max(work.seenVersion, Number(req.body.seenVersion) || 1);
    work.materialSeen = Boolean(work.materialReadyAt);
    await style.save({ validateModifiedOnly: true });
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
}

module.exports = { addVersion, listCadStatus, saveCadStatus };