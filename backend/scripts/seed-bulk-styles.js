/**
 * backend/scripts/seed-bulk-styles.js
 *
 * Adds 2 test styles with their Development BOM in the R&D Style List, then
 * uses them in the Sales Style List (BulkStyles) with 2 Bulk BOMs each.
 * No purchase orders, receipts or stock are created.
 *
 * Usage:
 *   node backend/scripts/seed-bulk-styles.js           add / replace these 2 styles
 *   node backend/scripts/seed-bulk-styles.js --clean   only remove these 2 styles
 *
 * Re-running replaces the same style no + model code + season records.
 * Use a development database only.
 */
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');

const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) dotenv.config({ path: envPath });

const mongoose = require('mongoose');
const {
  User,
  DevelopmentStyle,
  DevelopmentBom,
  DevelopmentPurchaseOrder,
  BulkStyle,
  BulkPurchaseOrder,
  DevelopmentMaterialStock,
  BulkMaterialStock,
} = require('../models/model');

const MATERIALS = [
  { category: 'Fabric', materialName: 'Main Fabric - Polyester', materialModelCode: 'BULK-FM-001', materialDescription: 'Test main fabric', articleCode: 'BULK-FAB-001', cuttableWidth: '58"', unit: 'Yard', unitPrice: 4, consumption: 1.5, wastage: 3, supplier: 'TEST SUPPLIER A' },
  { category: 'Fabric', materialName: 'Lining Fabric', materialModelCode: 'BULK-FM-002', materialDescription: 'Test lining fabric', articleCode: 'BULK-FAB-002', cuttableWidth: '44"', unit: 'Yard', unitPrice: 2.5, consumption: 0.8, wastage: 2, supplier: 'TEST SUPPLIER A' },
  { category: 'Fabric', materialName: 'Pocket Fabric', materialModelCode: 'BULK-FM-003', materialDescription: 'Test pocket fabric', articleCode: 'BULK-FAB-003', cuttableWidth: '58"', unit: 'Yard', unitPrice: 1.8, consumption: 0.3, wastage: 2, supplier: 'TEST SUPPLIER B' },
  { category: 'Accessories', materialName: 'Front Zipper', materialModelCode: 'BULK-AM-001', materialDescription: 'Test zipper', articleCode: 'BULK-ACC-001', cuttableWidth: 'N/A', unit: 'Pcs', unitPrice: 0.5, consumption: 1, wastage: 0, supplier: 'TEST SUPPLIER C' },
  { category: 'Accessories', materialName: 'Button', materialModelCode: 'BULK-AM-002', materialDescription: 'Test button', articleCode: 'BULK-ACC-002', cuttableWidth: 'N/A', unit: 'Pcs', unitPrice: 0.08, consumption: 5, wastage: 0, supplier: 'TEST SUPPLIER C' },
  { category: 'Print & Embroidery', materialName: 'Chest Logo', materialModelCode: 'BULK-PM-001', materialDescription: 'Test chest logo print', articleCode: 'BULK-PRT-001', cuttableWidth: 'N/A', unit: 'Pcs', unitPrice: 0.25, consumption: 1, wastage: 0, supplier: 'TEST SUPPLIER C' },
  { category: 'Packing', materialName: 'Poly Bag', materialModelCode: 'BULK-KM-001', materialDescription: 'Test poly bag', articleCode: 'BULK-PKG-001', cuttableWidth: 'N/A', unit: 'Pcs', unitPrice: 0.1, consumption: 1, wastage: 0, supplier: 'TEST SUPPLIER D' },
  { category: 'Packing', materialName: 'Carton', materialModelCode: 'BULK-KM-002', materialDescription: 'Test carton', articleCode: 'BULK-PKG-002', cuttableWidth: 'N/A', unit: 'Pcs', unitPrice: 1.5, consumption: 0.04, wastage: 0, supplier: 'TEST SUPPLIER D' },
  { category: 'Others', materialName: 'Silica Gel', materialModelCode: 'BULK-OM-001', materialDescription: 'Test silica gel', articleCode: 'BULK-OTH-001', cuttableWidth: 'N/A', unit: 'Pcs', unitPrice: 0.02, consumption: 1, wastage: 0, supplier: 'TEST SUPPLIER D' },
  { category: 'Others', materialName: 'Hang Tag String', materialModelCode: 'BULK-OM-002', materialDescription: 'Test hang tag string', articleCode: 'BULK-OTH-002', cuttableWidth: 'N/A', unit: 'Pcs', unitPrice: 0.03, consumption: 1, wastage: 0, supplier: 'TEST SUPPLIER D' },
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
    orderQty: 100,
    totalOrderQty: 1000,
    bomQty: [400, 600],
    fob: 15,
    supplyMethod: 'MTO',
    sizes: [{ size: 'S', qty: 200 }, { size: 'M', qty: 400 }, { size: 'L', qty: 400 }],
    devSizes: [{ size: 'S', qty: 20 }, { size: 'M', qty: 40 }, { size: 'L', qty: 40 }],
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
    orderQty: 80,
    totalOrderQty: 800,
    bomQty: [300, 500],
    fob: 9,
    supplyMethod: 'MTO',
    sizes: [{ size: 'M', qty: 400 }, { size: 'L', qty: 400 }],
    devSizes: [{ size: 'M', qty: 40 }, { size: 'L', qty: 40 }],
  },
];

const seasonOf = (s) => `${s.seasonType} ${s.year}`;
const keyOf = (s) => ({ styleNo: s.styleNo, modelCode: s.modelCode, season: seasonOf(s) });
const devBomNoOf = (s) => `BOM-${s.styleNo}-${s.modelCode}-${seasonOf(s).replace(/\s+/g, '-')}`;

function makeDevRows(style) {
  return MATERIALS.map((m) => ({
    ...m,
    rowId: crypto.randomUUID(),
    gmtsModel: style.modelCode,
    materialColorName: style.colorName,
    countryOrigin: 'Bangladesh',
  }));
}

function makeBulkRows(style) {
  return MATERIALS.map((m) => ({
    ...m,
    rowId: crypto.randomUUID(),
    materialColorName: style.colorName,
    countryOrigin: 'Bangladesh',
  }));
}

function makeBulkBoms(style, registeredBy) {
  return style.bomQty.map((qty, i) => ({
    bomNo: `BOM-${style.styleNo}-${style.seasonType}-${style.year}-${String(i + 1).padStart(2, '0')}`,
    qty,
    status: 'Sales',
    rows: makeBulkRows(style),
    registeredBy,
    sentToCadAt: null,
    cadCompletedAt: null,
    cadBy: null,
  }));
}

async function clean() {
  const styleNos = STYLES.map((s) => s.styleNo);
  const [devPo, bulkPo] = await Promise.all([
    DevelopmentPurchaseOrder.exists({ 'lines.styleNo': { $in: styleNos } }),
    BulkPurchaseOrder.exists({ 'lines.styleNo': { $in: styleNos } }),
  ]);
  if (devPo || bulkPo) {
    throw new Error('Purchase orders reference these test styles. Delete those POs before re-running or cleaning.');
  }

  for (const s of STYLES) {
    const key = keyOf(s);
    await DevelopmentBom.deleteMany(key);
    await DevelopmentStyle.deleteMany(key);
    await BulkStyle.deleteMany(key);
    await DevelopmentMaterialStock.deleteMany(key);
    await BulkMaterialStock.deleteMany(key);
  }
}

async function seed(admin) {
  const registeredBy = { userId: admin._id, username: admin.username };
  const now = new Date();
  const submissionDate = new Date(now.getTime() + 30 * 86400000);
  const byDate = new Date(now.getTime() + 45 * 86400000);

  for (const s of STYLES) {
    const key = keyOf(s);
    const season = key.season;

    await DevelopmentStyle.create({
      ...key,
      seasonType: s.seasonType,
      year: s.year,
      customer: s.customer,
      brandName: s.brandName,
      buyerDeveloper: 'Test Buyer',
      hkdDeveloper: 'Developer - 1',
      registeredBy,
      description: s.description,
      colorName: s.colorName,
      productType: s.productType,
      sampleType: 'Proto',
      orderDate: now,
      submissionDate,
      orderQty: s.orderQty,
      sizes: s.devSizes,
    });

    await DevelopmentBom.create({
      ...key,
      bomNo: devBomNoOf(s),
      registeredBy,
      rows: makeDevRows(s),
      seasonCompletedAt: null,
    });

    await BulkStyle.create({
      ...key,
      seasonType: s.seasonType,
      year: s.year,
      customer: s.customer,
      brandName: s.brandName,
      registeredBy,
      description: s.description,
      colorName: s.colorName,
      productType: s.productType,
      totalOrderQty: s.totalOrderQty,
      fob: s.fob,
      byDate,
      supplyMethod: s.supplyMethod,
      sizes: s.sizes,
      boms: makeBulkBoms(s, registeredBy),
    });

    console.log(
      `Added ${s.styleNo} (${season}): Development style + BOM (${MATERIALS.length} rows), ` +
        `Sales style + ${s.bomQty.length} BOMs (${s.bomQty.join(', ')} pcs)`
    );
  }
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

  await clean();
  if (process.argv.includes('--clean')) {
    await mongoose.disconnect();
    console.log('Bulk test styles removed.');
    return;
  }

  await seed(admin);
  await mongoose.disconnect();
  console.log('Done.');
})().catch(async (e) => {
  console.error(e);
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  process.exit(1);
});