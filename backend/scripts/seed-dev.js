// Save as backend/scripts/seed-dev.js
//   node backend/scripts/seed-dev.js           create the 4 development test styles + BOMs (no PO)
//   node backend/scripts/seed-dev.js --clean   only remove this data
// Data: 2 styles with the same style no + model code (different seasons),
//       2 other styles. Every BOM has all 5 categories and the same suppliers.
// Use a development database only.

const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

for (const file of [path.join(__dirname, '../.env'), path.join(__dirname, '../../.env')]) {
  if (!fs.existsSync(file)) continue;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const M = require('../models/model');
const bom = require('../controllers/DevelopmentControllers/bomController');

const CUSTOMER = 'DECATHLON (WOVEN)';
const BRAND = 'SEED BRAND';
const PREFIX = /^SEED-/;
const FABRIC_SUPPLIER = 'SEED Textile Mills';
const TRIM_SUPPLIER = 'SEED Trims Ltd';
const PACK_SUPPLIER = 'SEED Packaging';
let user;

// [styleNo, modelCode, season, orderQty, productType, color]
const STYLES = [
  ['SEED-7001', '7001', 'SS 2027', 120, 'Jacket', 'BLACK'],   // same style + model as SEED-7001 FW 2027
  ['SEED-7001', '7001', 'FW 2027', 80, 'Jacket', 'NAVY'],     // same style + model, other season
  ['SEED-7002', '7002', 'SS 2027', 150, 'Pants', 'KHAKI'],
  ['SEED-7003', '7003', 'FW 2027', 90, 'Shirt', 'WHITE'],
];

// [category, materialName, articleCode, consumption, wastage, unit, supplier]
// The same materials and suppliers are used on every BOM.
const MATERIALS = [
  ['Fabric', 'Cotton Twill', 'SEED-FAB-01', 1.5, 5, 'Yard', FABRIC_SUPPLIER],
  ['Fabric', 'Polyester Lining', 'SEED-FAB-02', 0.8, 5, 'Yard', FABRIC_SUPPLIER],
  ['Fabric', 'Pocketing', 'SEED-FAB-03', 0.3, 3, 'Meter', FABRIC_SUPPLIER],
  ['Accessories', 'Main Label', 'SEED-ACC-01', 1, 0, 'Pcs', TRIM_SUPPLIER],
  ['Accessories', 'Sewing Thread', 'SEED-ACC-02', 0.05, 10, 'Cone', TRIM_SUPPLIER],
  ['Accessories', 'Zipper', 'SEED-ACC-03', 1, 5, 'Pcs', TRIM_SUPPLIER],
  ['Accessories', 'Elastic', 'SEED-ACC-04', 0.6, 5, 'Meter', TRIM_SUPPLIER],
  ['Print & Embroidery', 'Heat Transfer Logo', 'SEED-PRT-01', 1, 2, 'Pcs', TRIM_SUPPLIER],
  ['Print & Embroidery', 'Embroidery Badge', 'SEED-PRT-02', 1, 2, 'Pcs', TRIM_SUPPLIER],
  ['Packing', 'Poly Bag', 'SEED-PKG-01', 1, 2, 'Pcs', PACK_SUPPLIER],
  ['Packing', 'Carton', 'SEED-PKG-02', 0.05, 0, 'Pcs', PACK_SUPPLIER],
  ['Packing', 'Barcode Sticker', 'SEED-PKG-03', 2, 0, 'Pcs', PACK_SUPPLIER],
  ['Others', 'Silica Gel', 'SEED-OTH-01', 1, 0, 'Pcs', PACK_SUPPLIER],
  ['Others', 'Hang Tag String', 'SEED-OTH-02', 1, 0, 'Pcs', PACK_SUPPLIER],
];

const run = (handler, req) =>
  new Promise((resolve, reject) => {
    const res = { status() { return this; }, json: resolve };
    handler({ query: {}, params: {}, body: {}, currentUser: user, ...req }, res, reject);
  });

async function clean() {
  await M.DevelopmentPurchaseOrder.deleteMany({ 'lines.styleNo': PREFIX }); // none are created, kept for safety
  await M.DevelopmentMaterialStock.deleteMany({ styleNo: PREFIX });
  await M.DevelopmentBom.deleteMany({ styleNo: PREFIX });
  await M.DevelopmentStyle.deleteMany({ styleNo: PREFIX });
}

async function seed() {
  const orderDate = new Date();
  const submissionDate = new Date(Date.now() + 30 * 86400000);

  for (const [styleNo, modelCode, season, orderQty, productType, colorName] of STYLES) {
    const [seasonType, year] = season.split(' ');
    const key = { styleNo, modelCode, season };

    await M.DevelopmentStyle.create({
      ...key, seasonType, year, orderQty,
      customer: CUSTOMER, brandName: BRAND, buyerDeveloper: 'Seed Buyer', hkdDeveloper: 'Developer - 1',
      colorName, productType, sampleType: 'Proto', description: `Seed ${productType.toLowerCase()}`,
      orderDate, submissionDate,
      sizes: [{ size: 'S', qty: Math.ceil(orderQty / 4) }, { size: 'M', qty: Math.floor(orderQty / 2) }, { size: 'L', qty: orderQty - Math.ceil(orderQty / 4) - Math.floor(orderQty / 2) }],
      registeredBy: { userId: user._id, username: user.username },
    });

    const rows = MATERIALS.map(([category, materialName, articleCode, consumption, wastage, unit, supplier]) => ({
      category, materialName, materialModelCode: `SM-${articleCode}`, materialDescription: `${materialName} - seed material`,
      articleCode, materialColorName: colorName, cuttableWidth: category === 'Fabric' ? '58"' : 'N/A',
      consumption, wastage, size: 'All Size', unit, supplier, countryOrigin: 'CHINA',
    }));

    const saved = await run(bom.saveBom, { body: { ...key, rows } });
    console.log(`Style + BOM created: ${styleNo} / model ${modelCode} / ${season} (${saved.bom.rows.length} rows, order qty ${orderQty})`);
  }
}

(async () => {
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI || Object.values(process.env).find((v) => /^mongodb(\+srv)?:/.test(v));
  if (!uri) throw new Error('No MongoDB connection string found in .env');
  await mongoose.connect(uri, { dbName: process.env.DB_NAME || undefined });
  console.log('Database:', mongoose.connection.name);
  user = await M.User.findOne(process.env.SEED_USER ? { username: process.env.SEED_USER } : {});
  if (!user) throw new Error('No user found. Register a user first, or check that this is the right database.');
  await clean();
  if (process.argv.includes('--clean')) return console.log('Seed data removed.');
  await seed();
  console.log(`Seed data created for user ${user.username}. No purchase orders were created.`);
})()
  .catch((error) => {
    console.error('Failed:', error.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
