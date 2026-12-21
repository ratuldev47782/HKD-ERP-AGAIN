// Save as backend/scripts/seed-test.js
//   node backend/scripts/seed-test.js           remove old TEST data, then create it again
//   node backend/scripts/seed-test.js --clean   only remove TEST data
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
const tracking = require(`${C}/trackingController`);

const CUSTOMER = 'DECATHLON (WOVEN)';
const SUPPLIER = 'TEST-SUPPLIER';
const OLD = 'FW 2029';
const NEW = 'SS 2030';
let user;

const run = (handler, req) =>
  new Promise((resolve, reject) => {
    const res = { status() { return this; }, json: resolve };
    handler({ query: {}, params: {}, body: {}, currentUser: user, ...req }, res, reject);
  });

async function clean() {
  const test = /^TEST-/;
  await M.DevelopmentPurchaseOrder.deleteMany({ supplier: test });
  await M.DevelopmentMaterialStock.deleteMany({ styleNo: test });
  await M.DevelopmentBom.deleteMany({ styleNo: test });
  await M.DevelopmentStyle.deleteMany({ styleNo: test });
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
  // Old season: becomes the free stock
  const a = await makeStyle('TEST-100', OLD, 100, [['Over delivery fabric', 'TA-01', 1.5], ['Stock zipper', 'TA-02', 1]]);
  const poA = await makePo(OLD, [[a.id['Over delivery fabric'], 150], [a.id['Stock zipper'], 100]]);
  await receive(poA.id, 'TEST-INV-1', [[a.id['Over delivery fabric'], 170], [a.id['Stock zipper'], 100]]);
  await run(stock.completeSeason, { body: a.key });

  // New season: one material per situation
  const b = await makeStyle('TEST-200', NEW, 50, [
    ['A full stock', 'TA-01', 1],
    ['B stock plus PO', 'TA-02', 3],
    ['C partial received', 'TA-03', 2],
    ['D in transit', 'TA-04', 1],
    ['E received in two invoices', 'TA-05', 1],
    ['F PO pending', 'TA-06', 1],
    ['G no consumption', 'TA-07', 0],
    ['H no article code', '', 1],
    ['I cancelled PO', 'TA-08', 1],
  ]);
  const id = b.id;
  await makePo(NEW, [[id['A full stock'], 0, 50]]);
  await makePo(NEW, [[id['B stock plus PO'], 50, 100]]);
  const main = await makePo(NEW, [[id['C partial received'], 100], [id['D in transit'], 50], [id['E received in two invoices'], 50]]);
  await receive(main.id, 'TEST-INV-2', [[id['C partial received'], 40], [id['E received in two invoices'], 30]]);
  await receive(main.id, 'TEST-INV-3', [[id['E received in two invoices'], 20]]);
  await receive(main.id, 'TEST-INV-VOID', [[id['E received in two invoices'], 5]]);
  const doc = await M.DevelopmentPurchaseOrder.findById(main.id);
  const wrong = doc.receipts.find((r) => r.supplierInvoiceNo === 'TEST-INV-VOID');
  await run(receiving.voidReceipt, { params: { poId: main.id, receiptId: wrong.receiptId }, body: { reason: 'test' } });
  await run(tracking.saveTrackingRow, {
    body: {
      kind: 'po', poId: main.id, rowId: id['D in transit'],
      changes: { etd: '2030-01-10', eta: '2030-01-25', atd: '2030-01-11', awb: 'TEST-AWB-1', remarks: 'On the way' },
    },
  });
  const cancelled = await makePo(NEW, [[id['I cancelled PO'], 50]]);
  await run(po.cancelPo, { params: { id: cancelled.id } });

  // Left untouched so you can try the buttons yourself
  await makeStyle('TEST-300', NEW, 10, [['Try book from stock', 'TA-01', 1], ['Try new PO', 'TA-09', 2]]);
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