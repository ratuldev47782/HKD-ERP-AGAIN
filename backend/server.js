// backend/server.js

/**
 * backend/server.js
 *
 * Express entry point: middleware, static uploads, all API routes, the
 * central error handler, and the MongoDB connection.
 */

const path = require('path');

// Load backend/.env regardless of which folder the process was started from.
require('dotenv').config({ path: path.join(__dirname, '.env') });

const fs = require('fs');
const express = require('express');
const cors = require('cors');

const mongoose = require('mongoose');
const { connectDB, disconnectDB } = require('./config/db');
const routes = require('./routes/route');
const { HttpError } = require('./controllers/userControllers/userController');

const app = express();
// `|| 5000` also covers an inherited PORT=0 / non-numeric value.
const PORT = Number(process.env.PORT) || 5000;
const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:3000';

// The Next.js app calls this API from another origin, so allow exactly that origin.
app.use(cors({ origin: FRONTEND_URL }));
app.use(express.json());

// Uploaded profile pictures (public URLs like /uploads/<uuid>.jpg)
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Tackpack files live in frontend/public/Tackpack and are served like /Tackpack/HKD123-M01-SS2026.pdf.
// The folder is created at start, so the files also survive on the production server.
const TACKPACK_DIR = path.join(__dirname, '../frontend/public/Tackpack');
fs.mkdirSync(TACKPACK_DIR, { recursive: true });
app.use(
  '/Tackpack',
  express.static(TACKPACK_DIR, {
    // A click downloads the file with its original name.
    setHeaders: (res, filePath) => {
      res.setHeader('Content-Disposition', `attachment; filename="${path.basename(filePath)}"`);
    },
  })
);

// All API routes live in routes/route.js
app.use('/api', routes);

app.get('/', (req, res) => {
  res.json({ ok: true, service: 'ERP Auth API' });
});

// Unknown route
app.use((req, res) => {
  res.status(404).json({ error: `No route for ${req.method} ${req.originalUrl}` });
});

// Central error handler: every controller reports failures through next(error).
app.use((error, req, res, next) => {
  if (error instanceof HttpError) {
    return res.status(error.status).json({ error: error.message });
  }

  if (error && error.name === 'MulterError') {
    return res.status(400).json({
      error:
        error.code === 'LIMIT_FILE_SIZE'
          ? 'Profile picture must be 2 MB or smaller.'
          : 'Could not read the uploaded picture.',
    });
  }

  if (error instanceof SyntaxError && 'body' in error) {
    return res.status(400).json({ error: 'Invalid JSON body.' });
  }

  console.error('[api]', error);
  return res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

/** Connect to MongoDB first, then start accepting requests. */
async function start() {
  await connectDB();

  // One-time rename: Development collections now start with "Development".
  // Existing documents are kept: the old collection is renamed when the new one is empty/missing.
  try {
    const db = mongoose.connection.db;
    const names = (await db.listCollections().toArray()).map((c) => c.name);
    const renames = [
      ['r&d-Styles', 'DevelopmentStyles'],
      ['PurchaseOrders', 'DevelopmentPurchaseOrders'],
      ['MaterialStock', 'DevelopmentMaterialStock'],
      ['DevelopmentMaterialRequisitions', 'CADSampleDevelopment'],
    ];
    for (const [from, to] of renames) {
      if (!names.includes(from)) continue;
      if (names.includes(to)) {
        const count = await db.collection(to).countDocuments();
        if (count > 0) continue; // new collection already has data: do not overwrite
        await db.collection(to).drop();
      }
      await db.collection(from).renameCollection(to);
      console.log(`[migrate] collection ${from} -> ${to}`);
    }
  } catch (e) {
    console.error('[migrate] collection rename failed:', e.message);
  }

  // Shipments are replaced by the unified receiving entries on Development POs.
  // Old development shipments (expected qty + logistics fields) are moved into receipts
  // (one entry per PO + Supplier Invoice No.), then removed from the PO.
  try {
    const crypto = require('crypto');
    const { DevelopmentPurchaseOrder } = require('./models/model');
    const pos = await DevelopmentPurchaseOrder.find({ orderType: { $ne: 'Bulk' }, 'shipments.0': { $exists: true } });
    let moved = 0;
    for (const po of pos) {
      const receipts = (po.receipts || []).map((r) => (r.toObject ? r.toObject() : r));
      const now = new Date();
      for (const s of po.shipments || []) {
        const inv = String(s.invoiceNo || '').trim();
        const invKey = inv.toUpperCase();
        const group = receipts.filter((r) => !r.voided && String(r.supplierInvoiceNo || '').trim().toUpperCase() === invKey);
        const batchId = crypto.randomUUID();
        for (const l of s.lines || []) {
          const poLine = (po.lines || []).find((x) => x.rowId === l.rowId);
          if (!poLine) continue;
          const hit = group.find((r) => r.rowId === l.rowId);
          if (hit) {
            if (!(Number(hit.expectedQty) > 0)) hit.expectedQty = Number(l.qty) || 0;
            if (!hit.shipType && s.shipType) hit.shipType = s.shipType;
            if (!hit.port && s.port) hit.port = s.port;
            if (!hit.pkg && s.pkg) hit.pkg = s.pkg;
            if (!hit.atd && s.atd) hit.atd = s.atd;
            if (!hit.eta && s.eta) hit.eta = s.eta;
            if (!hit.inDate && s.inDate) hit.inDate = s.inDate;
            if (!hit.awb && s.blNo) hit.awb = s.blNo;
            if (!hit.labDipStatus && s.labDipStatus) hit.labDipStatus = s.labDipStatus;
            continue;
          }
          receipts.push({
            receiptId: crypto.randomUUID(),
            batchId,
            rowId: poLine.rowId,
            styleNo: poLine.styleNo,
            modelCode: poLine.modelCode,
            season: poLine.season,
            articleCode: poLine.articleCode,
            buyer: po.customer,
            supplierInvoiceNo: inv,
            shipType: s.shipType || '',
            port: s.port || '',
            pkg: s.pkg || '',
            atd: s.atd || null,
            etd: null,
            eta: s.eta || null,
            ata: null,
            awb: s.blNo || '',
            labDipStatus: s.labDipStatus || '',
            inDate: s.inDate || null,
            expectedQty: Number(l.qty) || 0,
            qty: 0,
            createdAt: s.createdAt || now,
            createdBy: po.registeredBy,
            history: [{ at: now, by: 'system', action: 'Created', qty: 0, supplierInvoiceNo: inv, inDate: s.inDate || null }],
          });
        }
      }
      po.set('receipts', receipts);
      po.set('shipments', []);
      await po.save();
      moved += 1;
    }
    if (moved) console.log(`[migrate] ${moved} development PO(s): shipments -> receiving entries`);
  } catch (e) {
    console.error('[migrate] shipment to receiving failed:', e.message);
  }

  // Older BOMs could share the same rowId (for example ROW-001), which made a PO of one
  // style record appear on the BOM of another season of the same style. Make them unique.
  try {
    const { fixDuplicateRowIds } = require('./controllers/DevelopmentControllers/requirements');
    const fixed = await fixDuplicateRowIds();
    if (fixed) console.log(`[migrate] ${fixed} BOM row(s) got a new unique rowId`);
  } catch (e) {
    console.error('[migrate] duplicate rowId fix failed:', e.message);
  }

  // Stock is now per style + model + season + article code (received material).
  // Remove the old articleCode + season unique index and sync received quantities once at start.
  try {
    const { DevelopmentMaterialStock } = require('./models/model');
    const stockController = require('./controllers/DevelopmentControllers/stockController');
    await DevelopmentMaterialStock.collection.dropIndex('articleCode_1_season_1').catch(() => {});
    await stockController.syncStockFromReceipts().catch((e) => console.error('[stock] sync failed:', e.message));
  } catch (e) {
    console.error('[stock] start sync failed:', e.message);
  }

  // Bulk stock is synced from valid bulk receiving entries (Bulk purchase orders).
  try {
    const bulkStockController = require('./controllers/McControllers/bulkStockController');
    await bulkStockController.syncStockFromReceipts().catch((e) => console.error('[bulk stock] sync failed:', e.message));
  } catch (e) {
    console.error('[bulk stock] start sync failed:', e.message);
  }

  const server = app.listen(PORT, () => {
    console.log(`API running on http://localhost:${PORT}`);
    console.log(`Allowing frontend origin ${FRONTEND_URL}`);
  });

  // Close the HTTP server and the Mongo connection on Ctrl+C / container stop.
  const shutdown = (signal) => {
    console.log(`\n${signal} received, shutting down…`);
    server.close(async () => {
      await disconnectDB().catch(() => {});
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

start().catch((error) => {
  console.error('[db] Could not connect to MongoDB:', error.message);
  console.error('Check MONGODB_URI in backend/.env and that mongod is running.');
  process.exit(1);
});
