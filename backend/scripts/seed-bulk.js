// Save as backend/scripts/seed-bulk.js
//   node backend/scripts/seed-bulk.js            1000 styles
//   node backend/scripts/seed-bulk.js 3000       any number of styles
//   node backend/scripts/seed-bulk.js --clean    only remove this bulk data
// Use a development database only.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');

for (const file of [path.join(__dirname, '../.env'), path.join(__dirname, '../../.env')]) {
  if (!fs.existsSync(file)) continue;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const M = require('../models/model');
const { syncStockFromReceipts } = require('../controllers/DevelopmentControllers/stockController');

const COUNT = Number(process.argv[2]) || 1000;
const CUSTOMER = 'DECATHLON (WOVEN)';
const SEASONS = ['FW 2029', 'SS 2030', 'FW 2030', 'SS 2031'];
const ORDER_QTY = 100; // consumption 1, so every material needs 100
const NAMES = ['PO pending', 'PO placed', 'Partial received', 'Fully received', 'Full stock', 'Stock plus PO', 'Over delivery', 'In transit'];
const now = new Date();
const later = (days) => new Date(Date.now() + days * 86400000);

async function clean() {
  const bulk = /^TEST-B/;
  await M.DevelopmentPurchaseOrder.deleteMany({ supplier: /^TEST-/, 'lines.styleNo': bulk });
  await M.DevelopmentMaterialStock.deleteMany({ styleNo: bulk });
  await M.DevelopmentBom.deleteMany({ styleNo: bulk });
  await M.DevelopmentStyle.deleteMany({ styleNo: bulk });
}

async function insert(Model, docs) {
  for (let i = 0; i < docs.length; i += 500) await Model.insertMany(docs.slice(i, i + 500));
}

async function seed(user) {
  const by = { userId: user._id, username: user.username };
  const styles = [];
  const boms = [];
  const pos = [];
  const sourceId = new mongoose.Types.ObjectId(); // stock record of the completed season
  let booked = 0;

  const addStyle = (styleNo, season) => {
    const [seasonType, year] = season.split(' ');
    const key = { styleNo, modelCode: `${styleNo}-M1`, season };
    styles.push({
      ...key, seasonType, year, orderQty: ORDER_QTY, registeredBy: by,
      customer: CUSTOMER, brandName: 'TEST BRAND', buyerDeveloper: 'Test Buyer', hkdDeveloper: 'Developer - 1',
      colorName: 'TEST BLUE', productType: 'Jacket', sampleType: 'Proto',
      orderDate: now, submissionDate: later(30), sizes: [{ size: 'M', qty: ORDER_QTY }],
    });
    return key;
  };
  const material = (name, articleCode, supplier) => ({
    rowId: crypto.randomUUID(), category: 'Fabric', materialName: name, articleCode, supplier,
    consumption: 1, wastage: 0, unit: 'Yard', countryOrigin: 'CHINA',
  });
  const lineOf = (key, row, qty, stockQty = 0) => ({
    ...key, ...row, qty, stockQty, requiredQty: ORDER_QTY, unitPrice: 2,
    stockSources: stockQty ? [{ stockId: String(sourceId), bucket: 'Released', qty: stockQty }] : [],
  });
  const receiptOf = (line, qty, invoice) => ({
    receiptId: crypto.randomUUID(), rowId: line.rowId, styleNo: line.styleNo, modelCode: line.modelCode, season: line.season,
    articleCode: line.articleCode, buyer: CUSTOMER, supplierInvoiceNo: invoice, inDate: now, ata: now, qty, expectedQty: line.qty,
    createdBy: by, history: [{ at: now, by: by.username, action: 'Created', qty, supplierInvoiceNo: invoice, inDate: now }],
  });
  const poOf = (n, supplier, lines, receipts, status = 'Active') => ({
    poNo: `TPO-${String(n).padStart(6, '0')}`, customer: CUSTOMER, supplier, status, shippingTerm: 'FOB', paymentTerms: 'TT 30',
    orderDate: now, etd: later(10), deliveryDate: later(25), registeredBy: by, lines, receipts,
    cancelledAt: status === 'Cancelled' ? now : null,
  });

  for (let i = 1; i <= COUNT; i += 1) {
    const key = addStyle(`TEST-B${String(i).padStart(5, '0')}`, SEASONS[i % SEASONS.length]);
    const supplier = `TEST-SUPPLIER-${(i % 10) + 1}`;
    const rows = NAMES.map((name, j) => material(name, j === 4 || j === 5 ? 'TB-FREE' : `TB-0${j + 1}`, supplier));
    boms.push({ ...key, bomNo: `BOM-${key.styleNo}`, registeredBy: by, rows });

    const cancelled = i % 21 === 0;
    const [, placed, partial, full, fromStock, split, over, transit] = rows;
    const lines = [
      lineOf(key, placed, 100), lineOf(key, partial, 100), lineOf(key, full, 100), lineOf(key, fromStock, 0, 100),
      lineOf(key, split, 40, 60), lineOf(key, over, 100), lineOf(key, transit, 100),
    ];
    const invoice = `TEST-INV-${i}`;
    const receipts = cancelled ? [] : [receiptOf(lines[1], 40, invoice), receiptOf(lines[2], 100, invoice), receiptOf(lines[5], 120, invoice)];
    if (!cancelled) {
      booked += 160;
      Object.assign(lines[6], { track: { etd: later(5), eta: later(20), atd: later(6), awb: `TEST-AWB-${i}` } });
    } else {
      lines.forEach((l) => { l.stockSources = []; });
    }
    pos.push(poOf(i, supplier, lines, receipts, cancelled ? 'Cancelled' : 'Active'));
  }

  // Completed old season that supplies the free stock
  const src = addStyle('TEST-B-SRC', 'FW 2028');
  const row = material('Free stock fabric', 'TB-FREE', 'TEST-SUPPLIER-1');
  boms.push({ ...src, bomNo: 'BOM-TEST-B-SRC', registeredBy: by, rows: [row], seasonCompletedAt: now });
  const line = lineOf(src, row, 100);
  pos.push(poOf(0, row.supplier, [line], [receiptOf(line, booked + 5000, 'TEST-INV-SRC')]));

  await insert(M.DevelopmentStyle, styles);
  await insert(M.DevelopmentBom, boms);
  await insert(M.DevelopmentPurchaseOrder, pos);
  await M.DevelopmentMaterialStock.create({ _id: sourceId, ...src, articleCode: 'TB-FREE', releasedUsedQty: booked });
  await syncStockFromReceipts();
  console.log(`Created ${styles.length} styles, ${boms.reduce((n, b) => n + b.rows.length, 0)} BOM materials, ${pos.length} POs.`);
}

(async () => {
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI || Object.values(process.env).find((v) => /^mongodb(\+srv)?:/.test(v));
  if (!uri) throw new Error('No MongoDB connection string found in .env');
  await mongoose.connect(uri, { dbName: process.env.DB_NAME || undefined });
  console.log('Database:', mongoose.connection.name);
  const user = await M.User.findOne(process.env.SEED_USER ? { username: process.env.SEED_USER } : {});
  if (!user) throw new Error('No user found. Register a user first, or check that this is the right database.');
  await clean();
  if (process.argv.includes('--clean')) return console.log('Bulk test data removed.');
  await seed(user);
})()
  .catch((error) => {
    console.error('Failed:', error.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());