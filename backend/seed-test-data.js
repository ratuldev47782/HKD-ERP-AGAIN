
/**
 * HKD ERP - BULK TEST DATA SEEDER
 *
 * DATABASE: HKD_ERP_DB
 *
 * Creates:
 *   - 1 Admin User (if missing)
 *   - 30 Development Styles
 *   - 30 Sales Styles
 *   - 90 BOMs
 *   - 720 BOM Material Rows
 *
 * Does NOT create:
 *   - Purchase Orders
 *   - Shipment
 *   - Receiving
 *   - Stock transactions
 *
 * RUN:
 * node seed-test-data.js "mongodb://127.0.0.1:27017/HKD_ERP_DB"
 *
 * REMOVE:
 * node seed-test-data.js "mongodb://127.0.0.1:27017/HKD_ERP_DB" --remove
 */

const crypto = require('crypto');
const mongoose = require('mongoose');

const {
  User,
  DevelopmentStyle,
  SalesStyle,
  DevelopmentPurchaseOrder,
} = require('./models/model');

// ========================================
// CONFIGURATION
// ========================================

const CONFIG = {
  databaseName: 'HKD_ERP_DB',
  styleCount: 30,
  bomsPerStyle: 3,

  customers: [
    'DECATHLON (WOVEN)',
    'DECATHLON (KNIT)',
    'H&M',
    'C&A',
  ],

  brands: [
    'WEDZE',
    'QUECHUA',
    'KIPSTA',
    'DOMYOS',
  ],

  suppliers: [
    'TEST SUPPLIER A',
    'TEST SUPPLIER B',
    'TEST SUPPLIER C',
    'TEST SUPPLIER D',
  ],
};

// ========================================
// MATERIAL MASTER DATA
// Shared article codes intentionally.
// ========================================

const MATERIALS = [
  {
    category: 'Fabric',
    materialName: 'Main Fabric - Polyester',
    articleCode: 'TEST-FAB-001',
    unit: 'Yard',
    consumption: 1.5,
    unitPrice: 4,
  },
  {
    category: 'Fabric',
    materialName: 'Lining Fabric',
    articleCode: 'TEST-FAB-002',
    unit: 'Yard',
    consumption: 0.8,
    unitPrice: 2.5,
  },
  {
    category: 'Fabric',
    materialName: 'Pocket Fabric',
    articleCode: 'TEST-FAB-003',
    unit: 'Yard',
    consumption: 0.3,
    unitPrice: 1.8,
  },
  {
    category: 'Accessories',
    materialName: 'Front Zipper',
    articleCode: 'TEST-ACC-001',
    unit: 'Pcs',
    consumption: 1,
    unitPrice: 0.5,
  },
  {
    category: 'Accessories',
    materialName: 'Button',
    articleCode: 'TEST-ACC-002',
    unit: 'Pcs',
    consumption: 5,
    unitPrice: 0.08,
  },
  {
    category: 'Print & Embroidery',
    materialName: 'Chest Logo',
    articleCode: 'TEST-PRT-001',
    unit: 'Pcs',
    consumption: 1,
    unitPrice: 0.25,
  },
  {
    category: 'Packing',
    materialName: 'Poly Bag',
    articleCode: 'TEST-PKG-001',
    unit: 'Pcs',
    consumption: 1,
    unitPrice: 0.1,
  },
  {
    category: 'Packing',
    materialName: 'Carton',
    articleCode: 'TEST-PKG-002',
    unit: 'Pcs',
    consumption: 0.04,
    unitPrice: 1.5,
  },
];

// ========================================
// STYLE GENERATION
// ========================================

const SEASONS = [
  { seasonType: 'SS', year: '2027' },
  { seasonType: 'FW', year: '2027' },
  { seasonType: 'SS', year: '2028' },
  { seasonType: 'FW', year: '2028' },
];

const COLORS = [
  'BLACK',
  'NAVY',
  'RED',
  'ROYAL BLUE',
  'GREY',
  'WHITE',
  'OLIVE',
  'BEIGE',
  'DARK GREEN',
  'CHARCOAL',
];

const PRODUCTS = [
  'Jacket',
  'Trouser',
  'Hoodie',
  'T-Shirt',
  'Shorts',
  'Vest',
];

const STYLES = Array.from(
  { length: CONFIG.styleCount },
  (_, index) => {
    const season = SEASONS[index % SEASONS.length];

    return {
      styleNo: `TEST-${String(index + 1).padStart(3, '0')}`,
      modelCode: `MODEL-${String(index + 1).padStart(3, '0')}`,
      seasonType: season.seasonType,
      year: season.year,
      colorName: COLORS[index % COLORS.length],
      productType: PRODUCTS[index % PRODUCTS.length],
      customer: CONFIG.customers[index % CONFIG.customers.length],
      brandName: CONFIG.brands[index % CONFIG.brands.length],
    };
  }
);

// ========================================
// GENERATE BOM ROWS
// ========================================

function generateRows(styleIndex, bomIndex) {
  return MATERIALS.map((material, materialIndex) => {
    const variation =
      ((styleIndex + bomIndex + materialIndex) % 5) * 0.05;

    return {
      ...material,

      rowId: crypto.randomUUID(),

      supplier:
        CONFIG.suppliers[
          (styleIndex + materialIndex + bomIndex) %
          CONFIG.suppliers.length
        ],

      consumption: Number(
        (material.consumption + variation).toFixed(2)
      ),

      wastage: [0, 2, 3, 5][
        (styleIndex + bomIndex) % 4
      ],

      countryOrigin: 'Bangladesh',
    };
  });
}

// ========================================
// CREATE TEST ADMIN
// ========================================

async function createTestAdmin() {
  let user = await User.findOne({
    username: 'admin',
  });

  if (user) {
    console.log('Admin user already exists.');
    return user;
  }

  user = await User.create({
    username: 'admin',
    email: 'test-admin@hkdbd.com',
    employeeId: 'TEST-ADMIN',
    phone: '+8801000000000',

    password:
      process.env.TEST_ADMIN_PASSWORD || 'ChangeMe123!',

    profilePicture: '/uploads/admin.jpg',

    work: {
      branch: 'K-2',
      floor: 'A-2',
      department: 'MIS',
      role: 'Admin',
    },
  });

  console.log('Test admin created.');

  return user;
}

// ========================================
// CREATE DEVELOPMENT STYLE
// ========================================

async function createDevelopmentStyle(
  style,
  registeredBy,
  index,
  now
) {
  const season = `${style.seasonType} ${style.year}`;

  await DevelopmentStyle.create({
    ...style,
    season,

    description: `Bulk test development style ${index + 1}`,

    registeredBy,

    buyerDeveloper: `Buyer Developer ${(index % 5) + 1}`,

    hkdDeveloper: `HKD Developer ${(index % 4) + 1}`,

    sampleType: 'Proto',

    orderDate: new Date(
      now.getTime() - index * 86400000
    ),

    submissionDate: new Date(
      now.getTime() + (index % 10) * 86400000
    ),

    orderQty: 10 + (index % 5) * 10,

    sizes: [
      { size: 'S', qty: 10 },
      { size: 'M', qty: 20 },
      { size: 'L', qty: 20 },
      { size: 'XL', qty: 10 },
    ],
  });
}

// ========================================
// CREATE SALES STYLE + BOMs
// ========================================

async function createSalesStyle(
  style,
  registeredBy,
  index,
  now
) {
  const season = `${style.seasonType} ${style.year}`;

  const bomQuantities = [
    500 + index * 50,
    1000 + index * 100,
    1500 + index * 150,
  ];

  const boms = bomQuantities
    .slice(0, CONFIG.bomsPerStyle)
    .map((qty, bomIndex) => ({
      bomNo:
        `BOM-${style.styleNo}-${style.seasonType}-${style.year}-0${bomIndex + 1}`,

      qty,

      status: 'Sales Review',

      rows: generateRows(index, bomIndex),

      registeredBy,

      sentToCadAt: now,

      cadCompletedAt: now,

      cadBy: registeredBy,
    }));

  const totalOrderQty = bomQuantities
    .slice(0, CONFIG.bomsPerStyle)
    .reduce((sum, qty) => sum + qty, 0);

  await SalesStyle.create({
    ...style,
    season,

    description: `Bulk test sales style ${index + 1}`,

    registeredBy,

    totalOrderQty,

    fob: Number(
      (12 + (index % 15) * 0.5).toFixed(2)
    ),

    byDate: new Date(
      now.getTime() + (index % 30) * 86400000
    ),

    supplyMethod: 'MTO',

    boms,
  });
}

// ========================================
// REMOVE GENERATED TEST DATA
// ========================================

async function removeTestData() {
  const styleNos = STYLES.map(
    (style) => style.styleNo
  );

  console.log('Checking Purchase Orders...');

  const existingPO = await DevelopmentPurchaseOrder.exists({
    'lines.styleNo': { $in: styleNos },
  });

  if (existingPO) {
    throw new Error(
      'Cannot remove: Purchase Orders reference these test styles.'
    );
  }

  await SalesStyle.deleteMany({
    styleNo: { $in: styleNos },
  });

  await DevelopmentStyle.deleteMany({
    styleNo: { $in: styleNos },
  });

  console.log('Test Sales Styles removed.');
  console.log('Test Development Styles removed.');
  console.log('Admin user preserved.');
}

// ========================================
// CREATE ALL DATA
// ========================================

async function createTestData() {
  const styleNos = STYLES.map(
    (style) => style.styleNo
  );

  console.log('Checking duplicate styles...');

  const existingSales = await SalesStyle.exists({
    styleNo: { $in: styleNos },
  });

  const existingDevelopment = await DevelopmentStyle.exists({
    styleNo: { $in: styleNos },
  });

  if (existingSales || existingDevelopment) {
    throw new Error(
      'Test styles already exist. Run with --remove first.'
    );
  }

  const user = await createTestAdmin();

  const registeredBy = {
    userId: user._id,
    username: user.username,
  };

  const now = new Date();

  console.log('\nGenerating test data...\n');

  for (let i = 0; i < STYLES.length; i++) {
    const style = STYLES[i];

    await createDevelopmentStyle(
      style,
      registeredBy,
      i,
      now
    );

    await createSalesStyle(
      style,
      registeredBy,
      i,
      now
    );

    console.log(
      `[${i + 1}/${STYLES.length}] ${style.styleNo} | ${style.modelCode} | ${style.seasonType} ${style.year}`
    );
  }

  console.log('\n================================');
  console.log('TEST DATA CREATED SUCCESSFULLY');
  console.log('================================');

  console.log('Database:', CONFIG.databaseName);
  console.log('Development Styles:', CONFIG.styleCount);
  console.log('Sales Styles:', CONFIG.styleCount);
  console.log(
    'Total BOMs:',
    CONFIG.styleCount * CONFIG.bomsPerStyle
  );
  console.log(
    'Total BOM Rows:',
    CONFIG.styleCount *
      CONFIG.bomsPerStyle *
      MATERIALS.length
  );
  console.log('Unique Article Codes:', MATERIALS.length);

  console.log('\nNo PO or Receiving records created.');
}

// ========================================
// MAIN
// ========================================

async function main() {
  const uri = process.argv[2];

  if (!uri || !uri.startsWith('mongodb')) {
    throw new Error(
      'Provide MongoDB URI: node seed-test-data.js "mongodb://127.0.0.1:27017/HKD_ERP_DB"'
    );
  }

  const parsedUrl = new URL(uri);

  const databaseName = decodeURIComponent(
    parsedUrl.pathname.replace(/^\/+/, '')
  );

  if (databaseName !== CONFIG.databaseName) {
    throw new Error(
      `Safety Error: Only ${CONFIG.databaseName} is allowed. Received: ${databaseName}`
    );
  }

  await mongoose.connect(uri);

  console.log(
    'Connected to:',
    mongoose.connection.name
  );

  if (mongoose.connection.name !== CONFIG.databaseName) {
    throw new Error('Database verification failed.');
  }

  if (process.argv.includes('--remove')) {
    await removeTestData();
  } else {
    await createTestData();
  }
}

main()
  .catch((error) => {
    console.error('\nSeeder Error:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  });
