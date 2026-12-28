/**
 * Creates 5 demo development styles, a BOM for each, then the purchase orders.
 * Uses the running backend API, so all server validations apply.
 * Safe to run again: existing rows are kept, missing materials are added, only remaining qty is ordered.
 *
 * Usage (Node 18+):  node seed-demo.js <userId> [apiUrl]
 */

const USER_ID = process.argv[2];
const API = `${(process.argv[3] || 'http://localhost:5000').replace(/\/$/, '')}/api`;

const WOVEN = 'DECATHLON (WOVEN)';
const KNIT = 'DECATHLON (KNIT)';
const FABRIC_SUPPLIER = 'DEMO Textile Mills';
const TRIM_SUPPLIER = 'DEMO Trims Ltd';
const PACK_SUPPLIER = 'DEMO Packaging';

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

// [styleNo, modelCode, customer, brand, productType, color, sizes, fabric, consumption]
const STYLES = [
  ['DEMO-1001', '8573801', WOVEN, 'WEDZE', 'Jacket', 'BLACK', { S: 3, M: 4, L: 3 }, 'Polyester Ripstop', 2.2],
  ['DEMO-1002', '8573802', WOVEN, 'QUECHUA', 'Pants', 'NAVY', { M: 4, L: 4 }, 'Nylon Taslan', 1.5],
  ['DEMO-1003', '8573803', WOVEN, 'QUECHUA', 'Shorts', 'KHAKI', { S: 2, M: 2, L: 2 }, 'Cotton Twill', 0.9],
  ['DEMO-1004', '8573804', KNIT, 'DOMYOS', 'Shirt', 'WHITE', { M: 5, L: 5 }, 'Single Jersey', 1.2],
  ['DEMO-1005', '8573805', KNIT, 'KIPSTA', 'Base layer', 'RED', { S: 3, M: 3, L: 3, XL: 3 }, 'Interlock', 1.3],
];

const SEASON = { seasonType: 'FW', year: '2027', season: 'FW 2027' };

async function call(url, options = {}) {
  const res = await fetch(`${API}${url}`, { ...options, headers: { 'x-user-id': USER_ID, ...options.headers } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(`${options.method || 'GET'} ${url} -> ${res.status}: ${data.error || data.message || 'failed'}`);
    error.status = res.status;
    throw error;
  }
  return data;
}

const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// Fills every editable BOM column. Style and Model come from the style itself.
const row = (category, materialName, supplier, consumption, unit, extra = {}) => {
  const code = materialName.replace(/[^a-z]/gi, '').slice(0, 8).toUpperCase();
  return {
    category,
    materialName,
    materialModelCode: `MM-${code}`,
    materialDescription: `${materialName} - demo ${category.toLowerCase()} material`,
    articleCode: `ART-${code}`,
    materialColorName: 'WHITE',
    cuttableWidth: 'N/A',
    consumption,
    wastage: 5,
    size: 'All Size',
    unit,
    supplier,
    countryOrigin: 'Bangladesh',
    ...extra,
  };
};

async function createStyle([styleNo, modelCode, customer, brandName, productType, colorName, sizes]) {
  const list = Object.entries(sizes).map(([size, qty]) => ({ size, qty }));
  const body = new FormData();
  body.append(
    'data',
    JSON.stringify({
      ...SEASON,
      customer,
      brandName,
      buyerDeveloper: 'Demo Buyer Developer',
      hkdDeveloper: 'Developer - 1',
      styleNo,
      description: `Demo ${productType.toLowerCase()}`,
      modelCode,
      colorName,
      productType,
      sampleType: 'Proto',
      orderDate: day(0),
      submissionDate: day(21),
      orderQty: list.reduce((n, s) => n + s.qty, 0),
      sizes: list,
    })
  );
  try {
    await call('/styles', { method: 'POST', body });
    console.log(`Style created: ${styleNo}`);
  } catch (error) {
    if (error.status !== 409) throw error;
    console.log(`Style already exists: ${styleNo}`);
  }
}

async function createBom([styleNo, modelCode, , , , colorName, , fabric, consumption]) {
  const key = { styleNo, modelCode, season: SEASON.season };
  const { bom } = await call(`/bom?${new URLSearchParams(key)}`);

  const rows = [
    row('Fabric', fabric, FABRIC_SUPPLIER, consumption, 'Yard', { materialColorName: colorName, cuttableWidth: '58"' }),
    row('Fabric', 'Pocketing', FABRIC_SUPPLIER, 0.25, 'Yard', { cuttableWidth: '58"' }),
    row('Fabric', 'Interlining', FABRIC_SUPPLIER, 0.15, 'Meter', { cuttableWidth: '40"' }),
    row('Accessories', 'Main Label', TRIM_SUPPLIER, 1, 'Pcs'),
    row('Accessories', 'Size Label', TRIM_SUPPLIER, 1, 'Pcs'),
    row('Accessories', 'Care Label', TRIM_SUPPLIER, 1, 'Pcs'),
    row('Accessories', 'Hang Tag', TRIM_SUPPLIER, 1, 'Pcs'),
    row('Accessories', 'Sewing Thread', TRIM_SUPPLIER, 0.05, 'Cone', { materialColorName: colorName }),
    row('Accessories', 'Elastic', TRIM_SUPPLIER, 0.8, 'Meter'),
    row('Accessories', 'Zipper', TRIM_SUPPLIER, 1, 'Pcs', { materialColorName: colorName }),
    row('Print & Embroidery', 'Heat Transfer Logo', TRIM_SUPPLIER, 1, 'Pcs'),
    row('Print & Embroidery', 'Embroidery Badge', TRIM_SUPPLIER, 1, 'Pcs'),
    row('Packing', 'Poly Bag', PACK_SUPPLIER, 1, 'Pcs'),
    row('Packing', 'Carton', PACK_SUPPLIER, 0.05, 'Pcs'),
    row('Packing', 'Barcode Sticker', PACK_SUPPLIER, 2, 'Pcs'),
    row('Packing', 'Tissue Paper', PACK_SUPPLIER, 1, 'Sheet'),
    row('Others', 'Silica Gel', PACK_SUPPLIER, 1, 'Pcs'),
  ];

  // Keep the existing rows (with their rowId) and add only the missing materials.
  const old = bom?.rows || [];
  const names = new Set(old.map((r) => r.materialName.toLowerCase()));
  const added = rows.filter((r) => !names.has(r.materialName.toLowerCase()));
  if (!added.length) return console.log(`BOM already up to date: ${styleNo}`);

  await call('/bom', json('PUT', { ...key, rows: [...old, ...added] }));
  console.log(`BOM saved: ${styleNo} (${added.length} rows added, ${old.length + added.length} total)`);
}

async function createPos() {
  const demo = new Set(STYLES.map((s) => `${s[0]}|${s[1]}|${SEASON.season}`));

  for (const customer of [WOVEN, KNIT]) {
    for (const supplier of [FABRIC_SUPPLIER, TRIM_SUPPLIER, PACK_SUPPLIER]) {
      const { groups } = await call(`/po/materials?${new URLSearchParams({ customer, supplier })}`);
      // Only the demo styles: never order materials of your other styles.
      const lines = groups
        .filter((g) => demo.has(`${g.styleNo}|${g.modelCode}|${g.season}`))
        .flatMap((g) => g.items)
        .filter((it) => it.remainingQty >= 0.001)
        .map((it) => ({ rowId: it.rowId, qty: it.remainingQty }));
      if (!lines.length) {
        console.log(`Nothing to order: ${customer} / ${supplier}`);
        continue;
      }
      const { po } = await call(
        '/po',
        json('POST', { customer, supplier, orderDate: day(0), deliveryDate: day(14), remarks: 'Demo PO', lines })
      );
      console.log(`PO created: ${po.poNo} - ${customer} / ${supplier} (${po.lines.length} lines)`);
    }
  }
}

async function main() {
  if (!USER_ID) throw new Error('Usage: node seed-demo.js <userId> [apiUrl]');
  for (const style of STYLES) {
    await createStyle(style);
    await createBom(style);
  }
  await createPos();
  console.log('Done.');
}

main().catch((error) => {
  console.error(error.cause ? `${error.message} (${error.cause.code || error.cause.message})` : error.message);
  process.exit(1);
});