// Save as backend/scripts/seed-same.js
//   node backend/scripts/seed-same.js           one material used by many style BOMs
//   node backend/scripts/seed-same.js --clean   remove only this data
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
const C = '../controllers/DevelopmentControllers';
const bom = require(`${C}/bomController`);
const po = require(`${C}/poController`);
const receiving = require(`${C}/receivingController`);
const stock = require(`${C}/stockController`);

const CUSTOMER = 'DECATHLON (WOVEN)';
const SUPPLIER = 'TEST-SUPPLIER-SAME';
const OLD = 'FW 2029';
const NEW = 'SS 2030';
let user;

const run = (handler, req) =>
  new Promise((resolve, reject) => {
    const res = { status() { return this; }, json: resolve };
    handler({ query: {}, params: {}, body: {}, currentUser: user, ...req }, res, reject);
  });

async function clean() {
  const same = /^TEST-S-/;
  await M.DevelopmentPurchaseOrder.deleteMany({ supplier: /^TEST-/, 'lines.styleNo': same });
  await M.DevelopmentMaterialStock.deleteMany({ styleNo: same });
  await M.DevelopmentBom.deleteMany({ styleNo: same });
  await M.DevelopmentStyle.deleteMany({ styleNo: same });
}

// materials: [name, articleCode, consumption]
async function makeStyle(styleNo, season, orderQty, materials) {
  const [seasonType, year] = season.split(' ');
  const key = { styleNo, modelCode: `${styleNo}-M1`, season };
  await M.DevelopmentStyle.create({
    ...key, seasonType, year, orderQty,
    customer: CUSTOMER, brandName: 'TEST BRAND', buyerDeveloper: 'Test Buyer', hkdDeveloper: 'Developer - 1',
    colorName: 'TEST BLUE', productType: 'Jacket', sampleType: 'Proto',
    orderDate: new Date(), submissionDate: new Date(Date.now() + 30 * 86400000),
    sizes: [{ size: 'M', qty: orderQty }],
    registeredBy: { userId: user._id, username: user.username },
  });
  const rows = materials.map(([materialName, articleCode, consumption]) => ({
    category: 'Fabric', materialName, articleCode, consumption, wastage: 0, unit: 'Yard', supplier: SUPPLIER, countryOrigin: 'CHINA',
  }));
  const saved = await run(bom.saveBom, { body: { ...key, rows } });
  return { key, id: Object.fromEntries(saved.bom.rows.map((r) => [r.materialName, r.rowId])) };
}

// lines: [rowId, buyQty, stockQty]
const makePo = async (season, lines) =>
  (await run(po.createPo, {
    body: {
      customer: CUSTOMER, supplier: SUPPLIER, season, shippingTerm: 'FOB', paymentTerms: 'TT 30',
      lines: lines.map(([rowId, qty, stockQty = 0]) => ({ rowId, qty, stockQty, unitPrice: 2 })),
    },
  })).po;

const receive = (poId, invoice, lines) =>
  run(receiving.createReceipts, {
    body: { poId, supplierInvoiceNo: invoice, inDate: new Date().toISOString().slice(0, 10), lines: lines.map(([rowId, qty]) => ({ rowId, qty })) },
  });

async function seed() {
  // Completed old season: 300 of the shared material is free
  const src = await makeStyle('TEST-S-SRC', OLD, 100, [['Shared fabric', 'TS-MAIN', 3]]);
  const srcPo = await makePo(OLD, [[src.id['Shared fabric'], 300]]);
  await receive(srcPo.id, 'TEST-S-INV', [[src.id['Shared fabric'], 300]]);
  await run(stock.completeSeason, { body: src.key });

  // Five styles use the same two materials (no PO yet)
  for (let n = 1; n <= 5; n += 1) {
    await makeStyle(`TEST-S-${n}`, NEW, 100, [['Shared fabric', 'TS-MAIN', 1], ['Shared zipper', 'TS-BUY', 2]]);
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
  if (process.argv.includes('--clean')) return console.log('TEST data removed.');
  await seed();
  console.log(`Test data created for user ${user.username}. Seasons: ${OLD}, ${NEW}`);
})()
  .catch((error) => {
    console.error('Failed:', error.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());