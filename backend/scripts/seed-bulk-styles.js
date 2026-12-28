/**
 * backend/scripts/seed-bulk-styles.js
 *
 * Pushes 2 bulk styles into BulkStyles. Each style has 2 BOMs.
 * No development data, no PO, no stock.
 * Re-running replaces these 2 styles (same styleNo + season).
 *
 * Usage: node backend/scripts/seed-bulk-styles.js
 */
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');

const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) dotenv.config({ path: envPath });

const mongoose = require('mongoose');
const { User, BulkStyle } = require('../models/model');

const MATERIALS = [
  { category: 'Fabric', materialName: 'Main Fabric - Polyester', materialDescription: 'Test main fabric', articleCode: 'BULK-FAB-001', materialColorName: 'BLACK', unit: 'Yard', unitPrice: 4, consumption: 1.5, wastage: 3, supplier: 'TEST SUPPLIER A' },
  { category: 'Fabric', materialName: 'Lining Fabric', materialDescription: 'Test lining', articleCode: 'BULK-FAB-002', materialColorName: 'WHITE', unit: 'Yard', unitPrice: 2.5, consumption: 0.8, wastage: 2, supplier: 'TEST SUPPLIER B' },
  { category: 'Accessories', materialName: 'Front Zipper', materialDescription: 'Test zipper', articleCode: 'BULK-ACC-001', materialColorName: 'BLACK', unit: 'Pcs', unitPrice: 0.5, consumption: 1, wastage: 0, supplier: 'TEST SUPPLIER C' },
  { category: 'Packing', materialName: 'Poly Bag', materialDescription: 'Test poly bag', articleCode: 'BULK-PKG-001', materialColorName: '', unit: 'Pcs', unitPrice: 0.1, consumption: 1, wastage: 0, supplier: 'TEST SUPPLIER D' },
];

const STYLES = [
  {
    customer: 'DECATHLON (WOVEN)',
    brandName: 'WEDZE',
    seasonType: 'FW',
    year: '2027',
    styleNo: 'BULK-001',
    modelCode: 'BULK-MODEL-001',
    colorName: 'BLACK',
    productType: 'Jacket',
    description: 'Bulk test style 1',
    totalOrderQty: 1000,
    fob: 15,
    supplyMethod: 'MTO',
    sizes: [{ size: 'S', qty: 200 }, { size: 'M', qty: 400 }, { size: 'L', qty: 400 }],
  },
  {
    customer: 'DECATHLON (KNIT)',
    brandName: 'QUECHUA',
    seasonType: 'SS',
    year: '2027',
    styleNo: 'BULK-002',
    modelCode: 'BULK-MODEL-002',
    colorName: 'NAVY',
    productType: 'T-Shirt',
    description: 'Bulk test style 2',
    totalOrderQty: 800,
    fob: 9,
    supplyMethod: 'MTO',
    sizes: [{ size: 'M', qty: 400 }, { size: 'L', qty: 400 }],
  },
];

function makeRows() {
  return MATERIALS.map((m) => ({ ...m, rowId: crypto.randomUUID(), countryOrigin: 'Bangladesh' }));
}

function makeBoms(style, registeredBy, now) {
  return [500, 800].map((qty, i) => ({
    bomNo: `BOM-${style.styleNo}-${style.seasonType}-${style.year}-0${i + 1}`,
    qty,
    status: 'Sales',
    rows: makeRows(),
    registeredBy,
    sentToCadAt: null,
    cadCompletedAt: null,
    cadBy: null,
    createdAt: now,
  }));
}

(async () => {
  const uri =
    process.env.MONGO_URI ||
    process.env.MONGODB_URI ||
    Object.values(process.env).find((v) => /^mongodb(\+srv)?:/.test(v));
  if (!uri) throw new Error('No MongoDB URI in backend/.env.');

  await mongoose.connect(uri, { dbName: process.env.DB_NAME || undefined });
  console.log('Database:', mongoose.connection.name);

  const admin = await User.findOne({}).sort({ createdAt: 1 }).lean();
  if (!admin) throw new Error('No user found. Create a user first.');
  const registeredBy = { userId: admin._id, username: admin.username };

  const now = new Date();
  for (const s of STYLES) {
    const season = `${s.seasonType} ${s.year}`;
    const doc = {
      ...s,
      season,
      registeredBy,
      byDate: new Date(now.getTime() + 30 * 86400000),
      boms: makeBoms(s, registeredBy, now),
    };
    await BulkStyle.deleteOne({ styleNo: s.styleNo, modelCode: s.modelCode, season });
    await BulkStyle.create(doc);
    console.log(`Added ${s.styleNo} (${season}) with ${doc.boms.length} BOMs`);
  }

  await mongoose.disconnect();
  console.log('Done.');
})().catch(async (e) => {
  console.error(e);
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  process.exit(1);
});
