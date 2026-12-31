/*
IMPORTANT AI DEVELOPER INSTRUCTIONS - DATABASE DESIGN
1. DO NOT create unnecessary MongoDB collections.
2. Keep the total number of collections as LOW as reasonably possible.
3. Do not create separate collections for every small feature or related information.
4. Prefer embedding related fields as subdocuments inside an existing collection when logical.
5. Use nested objects / arrays for grouped data when appropriate.
6. Follow MongoDB-like object-based data structures wherever practical.
7. Before creating a new collection, ALWAYS check whether the data fits an existing document.
8. Never create a new collection without a clear functional requirement.
9. Avoid unnecessary references, $lookup and overcomplicated normalization.
10. Keep the schema simple, centralized, flexible and easy to maintain.
11. When modifying the schema, preserve existing documents and data whenever possible.
12. Do not sacrifice data integrity or efficiency just to reduce collection count.
MongoDB with Mongoose is required. AI MUST READ AND FOLLOW THESE INSTRUCTIONS
BEFORE ADDING, MODIFYING, OR CREATING DATABASE COLLECTIONS.
*/

/**
 * backend/models/model.js: every Mongoose model of the project.
 * Collections: users, DevelopmentStyles, DevelopmentBOM, DevelopmentPurchaseOrders,
 * DevelopmentMaterialStock, CADSampleDevelopment (Development only),
 * BulkStyles, BulkPurchaseOrders, BulkMaterialStock (Bulk only, no link to Development).
 * The only link: a bulk style is registered from an already developed R&D style.
 * A style is identified by styleNo + modelCode + season. Calculated quantities are not stored.
 */
const { Schema, model, models } = require('mongoose');

const str = (max, extra = {}) => ({ type: String, trim: true, default: '', maxlength: max, ...extra });
const req = (max, extra = {}) => ({ type: String, required: true, trim: true, maxlength: max, ...extra });
const num = (extra = {}) => ({ type: Number, default: 0, ...extra });
const date = () => ({ type: Date, default: null });
const sub = (fields) => new Schema(fields, { _id: false });
const options = (collection, updatedAt = false) => ({
  timestamps: { createdAt: 'createdAt', updatedAt: updatedAt ? 'updatedAt' : false },
  collection,
  versionKey: false,
  minimize: false,
});
const UP = { uppercase: true };
const LAB_DIP = ['', 'Validated', 'Not Validated', 'N/A', 'Pending'];
const CATEGORIES = ['Fabric', 'Accessories', 'Print & Embroidery', 'Packing', 'Others'];
const SHIPPING_TERMS = ['EXW', 'FOB', 'CFR', 'CIF', 'CPT', 'C&F'];
const SHIP_TYPES = ['LCL', 'FCL', 'AIR', 'COURIER', 'TRUCK'];
const SHIP_MODES = ['FCL', 'LCL', 'Air Freight', 'Courier', 'Sea-Air', 'Air-Sea', 'By Road', 'By Rail', 'Hand Carry', 'Break Bulk', 'Local Delivery'];
const RECEIPT_SHIP_TYPES = [...new Set([...SHIP_TYPES, ...SHIP_MODES])];
const PAYMENT_TERMS = ['BP', 'FOC', 'Cancel', 'LC 30', 'LC 45', 'LC 60', 'LC 90', 'LC Sight', 'SC 15', 'SC 30', 'SC 45', 'SC 60', 'SC 90', 'TT 120', 'TT 30', 'TT 60', 'TT 90', 'TT AD'];

/* ---------- users ---------- */
const workSchema = sub({ branch: req(80), floor: req(80), department: req(80), role: req(80) });
const userSchema = new Schema(
  {
    username: req(60, { unique: true }),
    email: req(120, { unique: true, lowercase: true }),
    employeeId: req(30, { unique: true, ...UP }),
    phone: req(20),
    password: { type: String, required: true },
    profilePicture: { type: String, default: null },
    work: { type: workSchema, required: true },
  },
  options('users')
);

/* ---------- shared ---------- */
const sizeSchema = sub({ size: req(30), qty: { type: Number, required: true, min: 1 } });
const registeredBySchema = sub({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  username: { type: String, required: true, trim: true },
});

/* ---------- R&D styles ---------- */
const tackpackSchema = sub({
  fileName: req(255),
  path: req(500), // /Tackpack/<file name>
  size: { type: Number, required: true, min: 0 },
  mimeType: str(150),
  uploadedAt: { type: Date, required: true },
  uploadedBy: str(60),
  version: { type: Number, default: 1, min: 1 },
});
const cadSyncSchema = sub({
  status: { type: String, enum: ['Sent', 'Failed'], default: 'Sent' },
  sentAt: { type: Date, required: true },
  sentBy: { type: registeredBySchema, required: true },
});
// CAD status form, notification flags and status history (CAD Tackpack page).
const text = (def = '') => ({ type: String, default: def });
const cadWorkSchema = sub({
  tackpackStatus: text('Uploaded'), tackpackDate: text(),
  patternStatus: text(''), patternDate: text(),
  tackpackDiscrepancy: text(''),
  bomStatus: text('Pending'), bomDate: text(),
  materialDate: text(), devRequestDate: text(), sampleDate: text(), actualDate: text(),
  sampleStatus: text(''),
  remark: text(),
  seenVersion: { type: Number, default: 1 },
  materialReadyAt: date(),
  materialSeen: { type: Boolean, default: false },
  history: [{ _id: false, at: Date, by: String, text: String }],
});

const styleSchema = new Schema(
  {
    customer: req(80),
    brandName: req(80),
    season: req(60, UP),
    seasonType: req(40),
    year: req(4),
    buyerDeveloper: req(80),
    hkdDeveloper: req(80),
    registeredBy: { type: registeredBySchema, required: true },
    styleNo: req(60, UP),
    description: str(500),
    modelCode: req(60, UP),
    colorName: req(80),
    productType: req(60),
    sampleType: req(60),
    orderDate: { type: Date, required: true },
    submissionDate: { type: Date, required: true },
    orderQty: { type: Number, required: true, min: 1 },
    sizes: {
      type: [sizeSchema],
      validate: { validator: (v) => Array.isArray(v) && v.length > 0, message: 'Add at least one size with a quantity.' },
    },
    image: { type: String, default: null },
    tackpack: { type: tackpackSchema, default: null },
    cad: { type: cadSyncSchema, default: null },
    cadWork: { type: cadWorkSchema, default: () => ({}) },
    techpackVersions: [{ _id: false, version: Number, fileName: String, path: String, size: Number, uploadedAt: Date, uploadedBy: String }],
  },
  options('DevelopmentStyles')
);
styleSchema.index({ styleNo: 1, modelCode: 1, season: 1 }, { unique: true });

/* ---------- Development BOM ---------- */
const trackSchema = sub({
  responsible: String, easySampleOrder: String, labDipStatus: String, awb: String,
  parcelWeight: String, dataSheet: String, remarks: String,
  etd: Date, eta: Date, atd: Date, ata: Date, updatedAt: Date, updatedBy: String,
});
// Fields shared by the Development BOM row, PO line and Sales BOM row.
const material = () => ({
  materialName: req(120),
  materialModelCode: str(80),
  materialDescription: str(300),
  articleCode: str(80),
  materialColorName: str(80),
  cuttableWidth: str(40),
  size: str(60),
  unit: req(20),
  supplier: str(120),
  countryOrigin: str(60),
});
const rowId = () => ({ type: String, trim: true, default: '' });
const category = () => ({ type: String, required: true, enum: CATEGORIES });

const bomRowSchema = sub({
  rowId: rowId(),
  category: category(),
  gmtsModel: str(80),
  ...material(),
  consumption: num({ min: 0 }),
  wastage: num({ min: 0, max: 100 }),
  unitPrice: num({ min: 0 }),
  stockQty: num({ min: 0 }),
  track: { type: trackSchema, default: undefined },
});
const developmentBomSchema = new Schema(
  {
    bomNo: str(90, UP),
    styleNo: req(60, UP),
    modelCode: req(60, UP),
    season: req(60, UP),
    registeredBy: { type: registeredBySchema, required: true },
    rows: { type: [bomRowSchema], default: [] },
    seasonCompletedAt: date(),
  },
  options('DevelopmentBOM', true)
);
developmentBomSchema.index({ styleNo: 1, modelCode: 1, season: 1 }, { unique: true });

/* ---------- Development purchase orders ---------- */
const stockSourceSchema = sub({
  stockId: { type: String, required: true, trim: true },
  bucket: { type: String, enum: ['Own', 'Released'], required: true },
  qty: { type: Number, required: true, min: 0 },
  usedQty: num({ min: 0 }), // part of this booking already used in production
});
const poLineSchema = sub({
  bomNo: str(90, UP),
  styleNo: req(60, UP),
  modelCode: req(60, UP),
  season: req(60, UP),
  rowId: { type: String, required: true, trim: true },
  category: req(40),
  ...material(),
  gmtsModel: str(80),
  consumption: num(),
  wastage: num(),
  requiredQty: num(),
  unitPrice: num({ min: 0 }),
  qty: { type: Number, required: true, min: 0 },
  track: { type: trackSchema, default: undefined },
  stockTrack: { type: trackSchema, default: undefined },
  stockQty: num({ min: 0 }),
  stockSources: { type: [stockSourceSchema], default: [] },
});
const shipmentLineSchema = sub({ rowId: { type: String, required: true, trim: true }, qty: { type: Number, required: true, min: 0.001 } });
const shipmentSchema = sub({
  shipmentId: { type: String, required: true, trim: true },
  shipType: { type: String, trim: true, enum: [...SHIP_TYPES, ''], default: '' },
  port: str(120),
  blNo: str(120),
  pkg: str(120),
  atd: date(),
  eta: date(),
  inDate: date(),
  invoiceNo: str(120),
  labDipStatus: { type: String, trim: true, enum: LAB_DIP, default: '' },
  lines: { type: [shipmentLineSchema], default: [] },
  createdAt: { type: Date, default: Date.now },
  updatedAt: date(),
  updatedBy: { type: registeredBySchema, default: null },
});
const receiptHistorySchema = sub({
  at: { type: Date, required: true },
  by: { type: String, default: '' },
  action: { type: String, enum: ['Created', 'Edited', 'Voided'], required: true },
  qty: num(),
  supplierInvoiceNo: { type: String, default: '' },
  inDate: date(),
});
const receiptSchema = sub({
  receiptId: { type: String, required: true, trim: true },
  batchId: { type: String, default: '', trim: true },
  rowId: { type: String, required: true, trim: true },
  styleNo: { type: String, trim: true, uppercase: true, default: '' },
  modelCode: { type: String, trim: true, uppercase: true, default: '' },
  season: { type: String, trim: true, uppercase: true, default: '' },
  articleCode: { type: String, trim: true, default: '' },
  buyer: { type: String, trim: true, default: '' },
  supplierInvoiceNo: str(120),
  shipType: { type: String, trim: true, enum: [...RECEIPT_SHIP_TYPES, ''], default: '' },
  port: str(120),
  pkg: str(120),
  inDate: date(),
  atd: date(),
  etd: date(),
  eta: date(),
  ata: date(),
  awb: str(120),
  labDipStatus: { type: String, trim: true, enum: LAB_DIP, default: '' },
  expectedQty: num({ min: 0 }),
  qty: num({ min: 0 }),
  voided: { type: Boolean, default: false },
  voidedAt: date(),
  voidedBy: { type: registeredBySchema, default: null },
  voidReason: str(200),
  createdAt: { type: Date, default: Date.now },
  createdBy: { type: registeredBySchema, required: true },
  updatedAt: date(),
  updatedBy: { type: registeredBySchema, default: null },
  history: { type: [receiptHistorySchema], default: [] },
});
const S = () => ({ type: String, default: '' });
const stockAdjustmentSchema = sub({
  adjId: { type: String, required: true },
  kind: { type: String, enum: ['Create', 'Update', 'Cancel'], required: true },
  rowId: S(), buyer: S(), articleCode: S(), season: S(), styleNo: S(), modelCode: S(), materialName: S(),
  requiredQty: num(), poolTotal: num(), availableAtCreation: num(), previouslyAdjusted: num(),
  adjustedQty: num(), remainingAvailable: num(), newPoQty: num(),
  at: { type: Date, default: Date.now },
  by: S(),
});
const makePurchaseOrderSchema = (collection, orderType = 'Development') =>
  new Schema(
  {
    orderType: { type: String, enum: ['Development', 'Bulk'], default: orderType },
    poNo: req(30, { unique: true }),
    customer: req(80),
    supplier: req(120),
    status: { type: String, enum: ['Active', 'Cancelled'], default: 'Active' },
    shippingTerm: { type: String, trim: true, enum: [...SHIPPING_TERMS, ''], default: '' },
    paymentTerms: { type: String, trim: true, enum: [...PAYMENT_TERMS, ''], default: '' },
    piNo: str(60),
    orderDate: { type: Date, required: true },
    etd: date(),
    deliveryDate: date(),
    remarks: str(500),
    registeredBy: { type: registeredBySchema, required: true },
    cancelledAt: date(),
    shipments: { type: [shipmentSchema], default: [] },
    receipts: { type: [receiptSchema], default: [] },
    stockAdjustments: { type: [stockAdjustmentSchema], default: [] },
    lines: {
      type: [poLineSchema],
      validate: { validator: (v) => Array.isArray(v) && v.length > 0, message: 'Add at least one material line.' },
    },
  },
  options(collection)
);
const addPoIndexes = (schema) => {
  schema.index({ 'lines.rowId': 1 });
  schema.index({ 'lines.styleNo': 1, 'lines.modelCode': 1, 'lines.season': 1 });
  schema.index({ 'receipts.rowId': 1 });
  return schema;
};
const purchaseOrderSchema = addPoIndexes(makePurchaseOrderSchema('DevelopmentPurchaseOrders'));
const bulkPurchaseOrderSchema = addPoIndexes(makePurchaseOrderSchema('BulkPurchaseOrders', 'Bulk'));

/* ---------- Bulk styles (Sales Style List, Bulk POs, Bulk Stock, Bulk Tracking) ---------- */
const salesBomRowSchema = sub({
  rowId: rowId(),
  category: category(),
  ...material(),
  unitPrice: num({ min: 0 }),
  consumption: num({ min: 0 }),
  wastage: num({ min: 0, max: 100 }),
  track: { type: trackSchema, default: undefined },
});
const salesBomSchema = new Schema(
  {
    bomNo: req(60),
    qty: { type: Number, required: true, min: 1 },
    status: { type: String, enum: ['Sales', 'CAD', 'Sales Review'], default: 'Sales' },
    rows: { type: [salesBomRowSchema], default: [] },
    registeredBy: { type: registeredBySchema, required: true },
    sentToCadAt: date(),
    cadCompletedAt: date(),
    cadBy: { type: registeredBySchema, default: null },
  },
  { minimize: false }
);
const makeBulkStyleSchema = (collection) =>
  new Schema(
  {
    customer: req(80),
    brandName: req(80),
    season: req(60, UP),
    seasonType: req(40),
    year: req(4),
    registeredBy: { type: registeredBySchema, required: true },
    styleNo: req(60, UP),
    description: str(500),
    modelCode: req(60, UP),
    colorName: req(80),
    productType: req(60),
    totalOrderQty: { type: Number, required: true, min: 1 },
    fob: { type: Number, required: true, min: 0 },
    byDate: { type: Date, required: true },
    selectionQty: num({ min: 0 }),
    componentStockQty: { type: Number, min: 0, default: null },
    fgStockQty: { type: Number, min: 0, default: null },
    supplyMethod: { type: String, required: true, enum: ['CPT MAX', 'MTS', 'MTO', 'FULL LEADTIME', 'Other'] },
    supplyMethodOther: str(80),
    sizes: { type: [sizeSchema], default: [] },
    image: { type: String, default: null },
    seasonCompletedAt: date(), // bulk season end for this style + model + season (not per BOM)
    boms: { type: [salesBomSchema], default: [] },
    bulkStock: { type: Map, of: Number, default: {} },
  },
  options(collection)
);
const bulkStyleSchema = makeBulkStyleSchema('BulkStyles');
bulkStyleSchema.index({ styleNo: 1, modelCode: 1, season: 1 }, { unique: true });

/* ---------- Development material stock ---------- */
const stockLedgerSchema = sub({
  entryId: { type: String, required: true },
  type: { type: String, enum: ['Opening', 'Reserve', 'Unreserve', 'Release', 'Receive-in', 'Requisition', 'Issue', 'Adjust'], required: true },
  bucket: { type: String, enum: ['Own', 'Released', ''], default: '' },
  qty: { type: Number, required: true },
  at: { type: Date, default: Date.now },
  by: { type: registeredBySchema, default: null },
  poId: S(), poNo: S(), buyer: S(), rowId: S(), styleNo: S(), modelCode: S(), season: S(),
  requisitionId: S(), requisitionNo: S(),
  note: { type: String, default: '', maxlength: 200 },
});
const materialStockSchema = new Schema(
  {
    styleNo: req(60, UP),
    modelCode: req(60, UP),
    season: req(60, UP),
    articleCode: req(80, UP),
    receivedQty: num({ min: 0 }),
    reservedQty: num({ min: 0 }),
    releasedUsedQty: num({ min: 0 }),
    requisitionUsedQty: num({ min: 0 }),
    adjustQty: num(), // deducted by approved CAD material requisitions
    ledger: { type: [stockLedgerSchema], default: [] },
  },
  options('DevelopmentMaterialStock', true)
);
materialStockSchema.index({ styleNo: 1, modelCode: 1, season: 1, articleCode: 1 }, { unique: true });

/* ---------- MC Bulk material stock (Bulk Material Receiving Store) ---------- */
const bulkMaterialStockSchema = new Schema(
  {
    styleNo: req(60, UP),
    modelCode: req(60, UP),
    season: req(60, UP),
    articleCode: req(80, UP),
    receivedQty: num({ min: 0 }),
    reservedQty: num({ min: 0 }),
    issuedQty: num({ min: 0 }), // used in production, never free again
    bookedUsedQty: num({ min: 0 }), // booked (reserved) stock that was used
    releasedUsedQty: num({ min: 0 }), // reserved by POs of any season after the season is ended (free stock)
    cuttingIssuedQty: num({ min: 0 }), // issued to the Cutting Department (never free again)
    ledger: { type: [stockLedgerSchema], default: [] },
  },
  options('BulkMaterialStock', true)
);
bulkMaterialStockSchema.index({ styleNo: 1, modelCode: 1, season: 1, articleCode: 1 }, { unique: true });

/* ---------- CAD Sample Development: material requisitions ---------- */
const requisitionItemSchema = sub({
  articleCode: req(80),
  category: str(40),
  materialName: str(120),
  materialColorName: str(80),
  unit: str(20),
  pcs: { type: Number, required: true, min: 1 },
  wastage: num({ min: 0, max: 100 }),
  consumption: num({ min: 0 }),
  requestedQty: { type: Number, required: true, min: 0 },
  availableAtRequest: num({ min: 0 }),
});
const requisitionDeductionSchema = sub({
  stockId: req(40),
  articleCode: str(80),
  styleNo: str(60),
  modelCode: str(60),
  season: str(60),
  unit: str(20),
  qty: num({ min: 0 }),
  availableBefore: num({ min: 0 }),
  remainingAfter: num({ min: 0 }),
  sources: { type: [Schema.Types.Mixed], default: [] },
});
const requisitionEventSchema = sub({
  at: { type: Date, default: Date.now },
  by: str(60),
  action: str(40),
  text: str(500),
});
const materialRequisitionSchema = new Schema(
  {
    requisitionNo: req(40, { unique: true }),
    date: { type: Date, required: true },
    buyer: req(80),
    season: req(60, UP),
    styleNo: req(60, UP),
    modelCode: req(60, UP),
    requestedBy: { type: registeredBySchema, required: true },
    status: { type: String, enum: ['Pending', 'Approved', 'Rejected', 'Reversed'], default: 'Pending' },
    items: {
      type: [requisitionItemSchema],
      validate: { validator: (v) => Array.isArray(v) && v.length > 0, message: 'Add at least one article code.' },
    },
    approval: {
      type: sub({
        approvedBy: { type: registeredBySchema, default: null },
        approvedAt: date(),
        deductions: { type: [requisitionDeductionSchema], default: [] },
        mode: str(20), // 'transaction' or 'compensating' (standalone MongoDB)
      }),
      default: null,
    },
    rejection: {
      type: sub({
        rejectedBy: { type: registeredBySchema, default: null },
        rejectedAt: date(),
        reason: str(500),
      }),
      default: null,
    },
    history: { type: [requisitionEventSchema], default: [] },
  },
  options('CADSampleDevelopment', true)
);

/* ---------- Cutting Department: material requisitions (issued by MC Bulk Stock) ---------- */
const cuttingIssueSourceSchema = sub({
  stockId: req(40),
  styleNo: str(60),
  modelCode: str(60),
  season: str(60),
  articleCode: str(80),
  bucket: str(20),
  kind: str(10), // 'Reserved' (stock a PO reserved for this style) or 'Free'
  poId: str(40),
  poNo: str(30),
  rowId: str(60),
  qty: num({ min: 0 }),
});
const cuttingIssueSchema = sub({
  issueId: req(40),
  at: { type: Date, default: Date.now },
  by: str(60),
  qty: { type: Number, required: true, min: 0 },
  sources: { type: [cuttingIssueSourceSchema], default: [] },
  voided: { type: Boolean, default: false },
  voidedAt: date(),
  voidedBy: str(60),
  voidReason: str(200),
});
const cuttingItemSchema = sub({
  itemId: req(40),
  articleCode: req(80, UP),
  requiredQty: { type: Number, required: true, min: 0 },
  unit: { type: String, required: true, enum: ['Yds', 'PCS'] },
  issuedQty: num({ min: 0 }),
  issues: { type: [cuttingIssueSchema], default: [] },
});
const cuttingRequisitionSchema = new Schema(
  {
    requisitionNo: req(40, { unique: true }),
    date: { type: Date, required: true },
    styleNo: req(60, UP),
    modelCode: req(60, UP),
    season: req(60, UP),
    requestedBy: { type: registeredBySchema, required: true },
    status: { type: String, enum: ['Pending', 'Partially Issued', 'Completed', 'Cancelled'], default: 'Pending' },
    items: {
      type: [cuttingItemSchema],
      validate: { validator: (v) => Array.isArray(v) && v.length > 0, message: 'Add at least one material article code.' },
    },
    history: { type: [requisitionEventSchema], default: [] },
  },
  options('CuttingRequisitions', true)
);

module.exports = {
  User: models.User || model('User', userSchema),
  DevelopmentStyle: models.DevelopmentStyle || model('DevelopmentStyle', styleSchema),
  DevelopmentBom: models.DevelopmentBom || model('DevelopmentBom', developmentBomSchema),
  DevelopmentPurchaseOrder: models.DevelopmentPurchaseOrder || model('DevelopmentPurchaseOrder', purchaseOrderSchema),
  BulkPurchaseOrder: models.BulkPurchaseOrder || model('BulkPurchaseOrder', bulkPurchaseOrderSchema),
  BulkStyle: models.BulkStyle || model('BulkStyle', bulkStyleSchema),
  DevelopmentMaterialStock: models.DevelopmentMaterialStock || model('DevelopmentMaterialStock', materialStockSchema),
  BulkMaterialStock: models.BulkMaterialStock || model('BulkMaterialStock', bulkMaterialStockSchema),
  MaterialRequisition: models.MaterialRequisition || model('MaterialRequisition', materialRequisitionSchema),
  CuttingRequisition: models.CuttingRequisition || model('CuttingRequisition', cuttingRequisitionSchema),
  SHIPPING_TERMS,
  PAYMENT_TERMS,
  SHIP_TYPES,
  SHIP_MODES,
  userSchema,
  workSchema,
  styleSchema,
  sizeSchema,
  tackpackSchema,
  cadSyncSchema,
  bomRowSchema,
  developmentBomSchema,
  purchaseOrderSchema,
  bulkPurchaseOrderSchema,
  poLineSchema,
  salesBomRowSchema,
  salesBomSchema,
  bulkStyleSchema,
};