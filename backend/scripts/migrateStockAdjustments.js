/**
 * backend/scripts/migrateStockAdjustments.js   (run ONCE, server stopped, after a DB backup)
 * Moves old PO stock adjustments (STK-BLK and PO line stockQty) to the season's stock.
 */
try { require('dotenv').config(); } catch {}
const mongoose = require('mongoose');
const { DevelopmentPurchaseOrder, BulkMaterialStock } = require('../models/model');
const { norm, round3 } = require('../controllers/DevelopmentControllers/requirements');

(async () => {
  await mongoose.connect(process.env.MONGO_URI || process.env.MONGODB_URI);
  const pos = await DevelopmentPurchaseOrder.find({ orderType: 'Bulk', status: 'Active', 'lines.stockQty': { $gt: 0 } });
  for (const po of pos) {
    for (const l of po.lines) {
      if (!(l.stockQty > 0)) continue;
      const key = { styleNo: norm(l.styleNo), modelCode: norm(l.modelCode), season: norm(l.season), articleCode: norm(l.articleCode) };
      const allocId = `${po._id}:${l.rowId}`;
      const sources = l.stockSources.map((s) => ({ stockId: s.stockId, bucket: s.bucket, qty: s.qty }));
      const moved = round3(sources.filter((s) => s.bucket === 'Released').reduce((n, s) => n + s.qty, 0));
      if (!(await BulkMaterialStock.exists({ ...key, 'allocations.allocId': allocId }))) {
        await BulkMaterialStock.updateOne(
          key,
          {
            $inc: { reservedQty: moved, adjustedInQty: moved },
            $push: { allocations: { allocId, rowId: l.rowId, qty: l.stockQty, sources, at: po.createdAt, by: po.registeredBy } },
          },
          { upsert: true }
        );
      }
      console.log(`${po.poNo}: ${l.stockQty} -> ${key.styleNo} / ${key.season} / ${key.articleCode}`);
      l.stockQty = 0;
      l.stockSources = [];
    }
    const stockOnly = po.lines.every((l) => !(l.qty > 0)) && !po.receipts.length && !po.shipments.length;
    if (stockOnly) await po.deleteOne();
    else await po.save();
  }
  await mongoose.disconnect();
  console.log('Done.');
})().catch((e) => { console.error(e); process.exit(1); });