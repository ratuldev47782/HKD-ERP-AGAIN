/**
 * backend/controllers/McControllers/bulkAdjustController.js
 * Stock adjustment WITHOUT a PO. The quantity is recorded on the BulkMaterialStock
 * document of the season that receives it (allocations[]).
 */
const crypto = require('crypto');
const { BulkMaterialStock, SalesStyle } = require('../../models/model');
const { HttpError } = require('../userControllers/userController');
const { EPS, norm, round3 } = require('../DevelopmentControllers/requirements');
const stock = require('./bulkStockController');

const keyOf = (k) => ({
  styleNo: norm(k.styleNo), modelCode: norm(k.modelCode),
  season: norm(k.season), articleCode: norm(k.articleCode),
});
// 'Released' = came from an ended season. 'Own' = already inside this document.
const movedIn = (sources) => round3(sources.filter((s) => s.bucket === 'Released').reduce((n, s) => n + s.qty, 0));

/** rowId -> stock adjusted for that BOM row. */
async function adjustedByRowBulk(rowIds) {
  const ids = [...new Set((rowIds || []).filter(Boolean))];
  if (!ids.length) return new Map();
  const agg = await BulkMaterialStock.aggregate([
    { $match: { 'allocations.rowId': { $in: ids } } },
    { $unwind: '$allocations' },
    { $match: { 'allocations.rowId': { $in: ids } } },
    { $group: { _id: '$allocations.rowId', qty: { $sum: '$allocations.qty' } } },
  ]);
  return new Map(agg.map((a) => [a._id, round3(a.qty)]));
}

async function removeAllocation(docId, a, ctx, note) {
  const moved = movedIn(a.sources);
  const res = await BulkMaterialStock.updateOne(
    { _id: docId, 'allocations.allocId': a.allocId },
    { $pull: { allocations: { allocId: a.allocId } }, $inc: { reservedQty: -a.qty, adjustedInQty: -moved } }
  );
  if (!res.modifiedCount) return;
  await stock.unreserve(a.sources.filter((s) => s.bucket === 'Released'), ctx, note);
}

/** items: [{ rowId, key, qty }]. All or nothing. Returns what is needed to roll back. */
async function allocate(items, { by, buyer }) {
  const done = [];
  try {
    for (const item of items) {
      const key = keyOf(item.key);
      if (await SalesStyle.exists({ styleNo: key.styleNo, modelCode: key.modelCode, season: key.season, seasonCompletedAt: { $ne: null } })) {
        throw new HttpError(409, `${key.styleNo} / ${key.season} is ended. Reopen it before you adjust stock into it.`);
      }
      const ctx = { by, buyer, rowId: item.rowId, ...key, note: 'Stock adjustment' };
      const { sources } = await stock.reserve(key, item.qty, ctx, { strict: true });
      const moved = movedIn(sources);
      const allocation = { allocId: crypto.randomUUID(), rowId: item.rowId, qty: round3(item.qty), sources, at: new Date(), by };
      let doc;
      try {
        doc = await BulkMaterialStock.findOneAndUpdate(
          key,
          { $inc: { reservedQty: moved, adjustedInQty: moved }, $push: { allocations: allocation } },
          { upsert: true, new: true }
        ).lean();
      } catch (error) {
        await stock.unreserve(sources, ctx, 'Rollback: stock adjustment failed');
        throw error;
      }
      done.push({ docId: doc._id, allocation, ctx });
    }
  } catch (error) {
    await rollback(done);
    throw error;
  }
  return done;
}

async function rollback(done) {
  for (const d of done) await removeAllocation(d.docId, d.allocation, d.ctx, 'Rollback');
}

/** POST /bulk/stock/undo-adjust  { styleNo, modelCode, season, articleCode } */
async function undoAdjust(req, res, next) {
  try {
    const key = keyOf(req.body);
    const doc = await BulkMaterialStock.findOne(key).lean();
    if (!doc?.allocations?.length) throw new HttpError(404, 'No stock adjustment to undo.');
    const moved = round3(doc.allocations.reduce((n, a) => n + movedIn(a.sources), 0));
    if (stock.balanceOf(doc) - moved < -EPS) {
      throw new HttpError(409, 'This adjusted stock is already used. Reduce "Used in production" first.');
    }
    const ctx = { by: stock.whoIs(req.currentUser), ...key };
    for (const a of doc.allocations) await removeAllocation(doc._id, a, ctx, 'Stock adjustment undone');
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
}

module.exports = { adjustedByRowBulk, allocate, rollback, undoAdjust };