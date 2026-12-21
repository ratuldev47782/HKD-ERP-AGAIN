/*
=========================================================
IMPORTANT AI DEVELOPER INSTRUCTIONS - DATABASE DESIGN
=========================================================

1. DO NOT create unnecessary MongoDB collections.

2. Always try to keep the total number of collections
   as LOW as reasonably possible.

3. Do not create separate collections for every small
   feature or related information.

4. Prefer embedding related fields as subdocuments inside
   an existing collection whenever it is logically
   appropriate.

5. Use nested objects / arrays for grouped data when
   appropriate.

6. Follow MongoDB-like object-based data structures
   wherever practical.

7. Before creating a new collection, ALWAYS check whether
   the required information can be added to an existing
   document or stored as a nested object.

8. Never create a new collection without a clear functional
   requirement.

9. Avoid unnecessary references, $lookup operations and
   overcomplicated normalization.

10. Keep the database schema simple, centralized,
    flexible, and easy to maintain.

11. When modifying the schema in the future, preserve
    existing documents and data whenever possible.

12. Do not sacrifice data integrity or create an
    inefficient structure just to reduce collection count.

IMPORTANT:
MongoDB with Mongoose is the required database.

Fewer collections, simpler architecture, and maintainability
are my primary database design preferences.

AI MUST READ AND FOLLOW THESE INSTRUCTIONS BEFORE
ADDING, MODIFYING, OR CREATING DATABASE COLLECTIONS.
=========================================================
*/

/**
 * backend/models/model.js
 *
 * Every Mongoose model of the project is defined in this single file.
 *
 * Current schema: FIVE collections.
 *
 * 1) users
 * --------
 * _id             ObjectId (sent to the browser as `id`)
 * username        unique login name (3-30 chars, validated in the controller)
 * email           unique, stored lower-case
 * employeeId      unique, stored upper-case
 * phone           phone number
 * password        plain text for now (temporary local development only)
 * profilePicture  public path of the uploaded image, e.g. /uploads/<uuid>.png
 * work            embedded object holding the organisation details:
 *                 { branch, floor, department, role }
 * createdAt       registration timestamp (Mongoose timestamps)
 *
 * 2) DevelopmentStyles  (R&D Style List)
 * -------------------------------
 * _id             ObjectId (sent to the browser as `id`)
 * customer, brandName, buyerDeveloper, hkdDeveloper
 * season          combined label, e.g. "FW 2027" (stored upper-case)
 * seasonType      e.g. "FW"
 * year            e.g. "2027"
 * registeredBy    embedded { userId, username }, set by the server
 * styleNo         development style no, stored upper-case
 * description     style / product description
 * modelCode       stored upper-case
 * colorName       free text, NOT unique (123 / 345 = red, 123 / 456 = green)
 * productType, sampleType
 * orderDate, submissionDate
 * orderQty        sample order quantity
 * sizes           embedded array of { size, qty } (size breakdown)
 * image           public path of the uploaded image
 * tackpack        embedded Tackpack file info, or null when none is uploaded:
 *                 { fileName, path, size, mimeType, uploadedAt, uploadedBy, version }
 *                 path points to frontend/public/Tackpack/<file name> and is
 *                 served by the API at /Tackpack/<file name>.
 * cad             embedded Send to CAD status, or null when never sent:
 *                 { status: 'Sent', sentAt, sentBy: { userId, username } }
 *                 The CAD module reads all style and Tackpack information from
 *                 this document, so no CAD copy is created and a second send
 *                 updates the same record instead of making a duplicate.
 * createdAt       creation timestamp
 *
 * Mongo collection name: 'DevelopmentStyles' (model name: DevelopmentStyle).
 * A style is identified by styleNo + modelCode + season. The same style no and
 * model code can be registered again in a different season.
 * Delete rule: a style can only be deleted when it has no PO and no BOM
 * (delete the PO first, then the BOM, then the style).
 *
 * 3) DevelopmentBOM  (Development BOM Registration)
 * -------------------------------------------------
 * _id             ObjectId (sent to the browser as `id`)
 * styleNo         development style no, stored upper-case
 * modelCode       model code, stored upper-case
 * season          season label, stored upper-case
 * registeredBy    embedded { userId, username } of the person who created the BOM
 * rows            embedded array of BOM rows (rowId, category, gmtsModel,
 *                 materialName, materialModelCode, materialDescription,
 *                 articleCode, materialColorName, cuttableWidth, consumption,
 *                 wastage, size, unit, supplier, countryOrigin, stockQty).
 *                 SL is the array position. rowId is a stable id that purchase
 *                 orders point to. Required / Ordered / Remaining qty are NOT
 *                 stored, they are calculated (see requirements.js).
 * createdAt, updatedAt
 *
 * Mongo collection name: 'DevelopmentBOM' (model name: DevelopmentBom).
 * One BOM per style record: key = styleNo + modelCode + season.
 * Rows are embedded: no $lookup needed.
 *
 * 4) DevelopmentPurchaseOrders  (Material Purchase Orders)
 * ---------------------------------------------
 * _id             ObjectId (sent to the browser as `id`)
 * poNo            unique, e.g. PO-2611-0001
 * customer        buyer, supplier
 * status          'Active' | 'Cancelled' (cancelled POs do not count as ordered)
 * orderDate, deliveryDate, remarks, cancelledAt
 * registeredBy    embedded { userId, username }, set by the server
 * lines           embedded array: { styleNo, modelCode, season, rowId, category,
 *                 materialName, materialModelCode, materialDescription,
 *                 articleCode, materialColorName, gmtsModel, cuttableWidth,
 *                 consumption, wastage, supplier, countryOrigin, size, unit,
 *                 requiredQty (snapshot), qty }
 * createdAt
 *
 * Mongo collection name: 'DevelopmentPurchaseOrders' (model name: DevelopmentPurchaseOrder).
 * One PO spans many styles / models, so it cannot live inside one BOM or style
 * document. Lines are embedded: no $lookup needed.
 * "Ordered qty" is never stored; it is summed from the lines of Active POs.
 * Cancelled POs still block deleting a style / BOM until the PO is deleted.
 *
 * 5) sales-Styles  (Style List + Booking / BOM Management + CAD)
 * ---------------------------------------------------------------
 * _id             ObjectId (sent to the browser as `id`)
 * customer, brandName, seasonType, year
 * season          combined label, e.g. "SS 2026" (stored upper-case)
 * registeredBy    embedded { userId, username }, set by the server
 * styleNo         stored upper-case
 * description     style / product description
 * modelCode       stored upper-case
 * colorName, productType
 * totalOrderQty   Total Order Quantity / CPT Booked Quantity
 * fob             FOB per piece (USD)
 * byDate          By date / release date
 * selectionQty, componentStockQty, fgStockQty (the last two are optional)
 * supplyMethod    'CPT MAX' | 'MTS' | 'MTO' | 'FULL LEADTIME' | 'Other'
 * supplyMethodOther  manual name, only when supplyMethod = 'Other'
 * sizes           optional embedded array of { size, qty }
 * image           public path of the uploaded image
 * boms            embedded array, several BOMs per style, each one:
 *                 { _id (sent as bomId), bomNo (e.g. BOM-123-SS-2026-01),
 *                   qty, status ('Sales' | 'CAD' | 'Sales Review'),
 *                   rows (material rows + unitPrice + consumption),
 *                   registeredBy, sentToCadAt, cadCompletedAt, cadBy }
 * createdAt
 *
 * Mongo collection name: 'sales-Styles' (model name: SalesStyle).
 * A style is identified by styleNo + modelCode + season.
 * BOMs are embedded because they always belong to one style; several BOMs of
 * the same style are allowed, each with its own bomNo and quantity.
 * Total FOB and Total Price are never stored; they are calculated when read.
 */

const { Schema, model, models } = require('mongoose');

/* ------------------------------------------------------------------ */
/* users                                                              */
/* ------------------------------------------------------------------ */

const workSchema = new Schema(
  {
    branch: { type: String, required: true, trim: true, maxlength: 80 },
    floor: { type: String, required: true, trim: true, maxlength: 80 },
    department: { type: String, required: true, trim: true, maxlength: 80 },
    role: { type: String, required: true, trim: true, maxlength: 80 },
  },
  { _id: false }
);

const userSchema = new Schema(
  {
    username: { type: String, required: true, unique: true, trim: true, maxlength: 60 },
    email: { type: String, required: true, unique: true, trim: true, lowercase: true, maxlength: 120 },
    employeeId: { type: String, required: true, unique: true, trim: true, uppercase: true, maxlength: 30 },
    phone: { type: String, required: true, trim: true, maxlength: 20 },
    password: { type: String, required: true },
    profilePicture: { type: String, default: null },
    work: { type: workSchema, required: true },
  },
  {
    timestamps: { createdAt: 'createdAt', updatedAt: false },
    collection: 'users',
    versionKey: false,
    minimize: false,
  }
);

// The `unique: true` options above create the only indexes this collection needs.

/* ------------------------------------------------------------------ */
/* styles                                                             */
/* ------------------------------------------------------------------ */

const sizeSchema = new Schema(
  {
    size: { type: String, required: true, trim: true, maxlength: 30 },
    qty: { type: Number, required: true, min: 1 },
  },
  { _id: false }
);

const registeredBySchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    username: { type: String, required: true, trim: true },
  },
  { _id: false }
);
const stockSourceSchema = new Schema(
  {
    stockId: { type: String, required: true, trim: true },
    bucket: { type: String, enum: ['Own', 'Released'], required: true },
    qty: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);
const tackpackSchema = new Schema(
  {
    fileName: { type: String, required: true, trim: true, maxlength: 255 },
    path: { type: String, required: true, trim: true, maxlength: 500 }, // /Tackpack/<file name>
    size: { type: Number, required: true, min: 0 },
    mimeType: { type: String, trim: true, default: '', maxlength: 150 },
    uploadedAt: { type: Date, required: true },
    uploadedBy: { type: String, trim: true, default: '', maxlength: 60 },
    // 1 for the first upload, +1 for every replacement. The CAD list uses it to
    // show "Tackpack changed" when the file is newer than the Send to CAD.
    version: { type: Number, default: 1, min: 1 },
  },
  { _id: false }
);

const cadSyncSchema = new Schema(
  {
    status: { type: String, enum: ['Sent', 'Failed'], default: 'Sent' },
    sentAt: { type: Date, required: true },
    sentBy: { type: registeredBySchema, required: true },
  },
  { _id: false }
);

const styleSchema = new Schema(
  {
    customer: { type: String, required: true, trim: true, maxlength: 80 },
    brandName: { type: String, required: true, trim: true, maxlength: 80 },
    season: { type: String, required: true, trim: true, uppercase: true, maxlength: 60 },
    seasonType: { type: String, required: true, trim: true, maxlength: 40 },
    year: { type: String, required: true, trim: true, maxlength: 4 },
    buyerDeveloper: { type: String, required: true, trim: true, maxlength: 80 },
    hkdDeveloper: { type: String, required: true, trim: true, maxlength: 80 },
    registeredBy: { type: registeredBySchema, required: true },
    styleNo: { type: String, required: true, trim: true, uppercase: true, maxlength: 60 },
    description: { type: String, trim: true, default: '', maxlength: 500 },
    modelCode: { type: String, required: true, trim: true, uppercase: true, maxlength: 60 },
    colorName: { type: String, required: true, trim: true, maxlength: 80 },
    productType: { type: String, required: true, trim: true, maxlength: 60 },
    sampleType: { type: String, required: true, trim: true, maxlength: 60 },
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
  },
  {
    timestamps: { createdAt: 'createdAt', updatedAt: false },
    collection: 'DevelopmentStyles',
    versionKey: false,
    minimize: false,
  }
);

// Color is NOT part of the key. Same style no + model code is allowed again in another season.
styleSchema.index({ styleNo: 1, modelCode: 1, season: 1 }, { unique: true });

/* ------------------------------------------------------------------ */
/* DevelopmentBOM                                                     */
/* ------------------------------------------------------------------ */

// Order Tracking sheet cells, typed by users.
const trackSchema = new Schema(
  {
    responsible: String,
    easySampleOrder: String,
    labDipStatus: String,
    awb: String,
    parcelWeight: String,
    dataSheet: String,
    remarks: String,
    etd: Date,
    eta: Date,
    atd: Date,
    ata: Date,
    updatedAt: Date,
    updatedBy: String,
  },
  { _id: false }
);

const bomRowSchema = new Schema(
  {
    // Stable id of the row. Purchase orders point to it. Assigned by the server.
    rowId: { type: String, trim: true, default: '' },
    category: { type: String, required: true, enum: ['Fabric', 'Accessories', 'Print & Embroidery', 'Packing', 'Others'] },
    gmtsModel: { type: String, trim: true, default: '', maxlength: 80 },
    materialName: { type: String, required: true, trim: true, maxlength: 120 },
    materialModelCode: { type: String, trim: true, default: '', maxlength: 80 },
    materialDescription: { type: String, trim: true, default: '', maxlength: 300 },
    articleCode: { type: String, trim: true, default: '', maxlength: 80 },
    materialColorName: { type: String, trim: true, default: '', maxlength: 80 },
    cuttableWidth: { type: String, trim: true, default: '', maxlength: 40 },
    consumption: { type: Number, min: 0, default: 0 }, // per piece
    wastage: { type: Number, min: 0, max: 100, default: 0 },
    size: { type: String, trim: true, default: '', maxlength: 60 },
    unit: { type: String, required: true, trim: true, maxlength: 20 },
    supplier: { type: String, trim: true, default: '', maxlength: 120 },
    countryOrigin: { type: String, trim: true, default: '', maxlength: 60 },
    stockQty: { type: Number, min: 0, default: 0 }, // stock in the store, edited on Material Purchase Orders
    track: { type: trackSchema, default: undefined },
  },
  { _id: false }
);

const developmentBomSchema = new Schema(
  {
    bomNo: { type: String, trim: true, uppercase: true, default: '', maxlength: 90 },
    styleNo: { type: String, required: true, trim: true, uppercase: true, maxlength: 60 },
    modelCode: { type: String, required: true, trim: true, uppercase: true, maxlength: 60 },
    season: { type: String, required: true, trim: true, uppercase: true, maxlength: 60 },
    registeredBy: { type: registeredBySchema, required: true },
    rows: { type: [bomRowSchema], default: [] },
    // Set when the season of this style + model is completed: all its material becomes
    // free to use in any season (Stock Management).
    seasonCompletedAt: { type: Date, default: null },
  },
  {
    timestamps: { createdAt: 'createdAt', updatedAt: 'updatedAt' },
    collection: 'DevelopmentBOM',
    versionKey: false,
    minimize: false,
  }
);

// One BOM per style record: style no + model code + season.
developmentBomSchema.index({ styleNo: 1, modelCode: 1, season: 1 }, { unique: true });

/* ------------------------------------------------------------------ */
/* DevelopmentPurchaseOrders                                          */
/* ------------------------------------------------------------------ */

const SHIPPING_TERMS = ['EXW', 'FOB', 'CFR', 'CIF', 'CPT', 'C&F'];
const SHIP_TYPES = ['LCL', 'FCL', 'AIR', 'COURIER', 'TRUCK'];
const PAYMENT_TERMS = ['BP', 'FOC', 'Cancel', 'LC 30', 'LC 45', 'LC 60', 'LC 90', 'LC Sight', 'SC 15', 'SC 30', 'SC 45', 'SC 60', 'SC 90', 'TT 120', 'TT 30', 'TT 60', 'TT 90', 'TT AD'];

const poLineSchema = new Schema(
  {
    bomNo: { type: String, trim: true, uppercase: true, default: '', maxlength: 90 },
    styleNo: { type: String, required: true, trim: true, uppercase: true, maxlength: 60 },
    modelCode: { type: String, required: true, trim: true, uppercase: true, maxlength: 60 },
    season: { type: String, required: true, trim: true, uppercase: true, maxlength: 60 },
    rowId: { type: String, required: true, trim: true },
    category: { type: String, required: true, trim: true, maxlength: 40 },
    materialName: { type: String, required: true, trim: true, maxlength: 120 },
    materialModelCode: { type: String, trim: true, default: '', maxlength: 80 },
    materialDescription: { type: String, trim: true, default: '', maxlength: 300 },
    articleCode: { type: String, trim: true, default: '', maxlength: 80 },
    materialColorName: { type: String, trim: true, default: '', maxlength: 80 },
    gmtsModel: { type: String, trim: true, default: '', maxlength: 80 },
    cuttableWidth: { type: String, trim: true, default: '', maxlength: 40 },
    consumption: { type: Number, default: 0 }, // snapshot, per piece
    wastage: { type: Number, default: 0 }, // snapshot, %
    supplier: { type: String, trim: true, default: '', maxlength: 120 },
    countryOrigin: { type: String, trim: true, default: '', maxlength: 60 },
    size: { type: String, trim: true, default: '', maxlength: 60 },
    unit: { type: String, required: true, trim: true, maxlength: 20 },
    requiredQty: { type: Number, default: 0 }, // snapshot of the BOM requirement when the PO was made
    unitPrice: { type: Number, min: 0, default: 0 },
    qty: { type: Number, required: true, min: 0 }, // 0 = fully covered by stock
    track: { type: trackSchema, default: undefined },
    stockTrack: { type: trackSchema, default: undefined },
    stockQty: { type: Number, min: 0, default: 0 }, // stock taken from the shared pool for this line
    stockSources: { type: [stockSourceSchema], default: [] }, // where it came from (used to give it back)
  },
  { _id: false }
);

const shipmentLineSchema = new Schema(
  {
    rowId: { type: String, required: true, trim: true },
    qty: { type: Number, required: true, min: 0.001 },
  },
  { _id: false }
);

const shipmentSchema = new Schema(
  {
    shipmentId: { type: String, required: true, trim: true },
    shipType: { type: String, trim: true, enum: [...SHIP_TYPES, ''], default: '' },
    port: { type: String, trim: true, default: '', maxlength: 120 },
    blNo: { type: String, trim: true, default: '', maxlength: 120 },
    pkg: { type: String, trim: true, default: '', maxlength: 120 },
    atd: { type: Date, default: null },
    eta: { type: Date, default: null },
    inDate: { type: Date, default: null },
    invoiceNo: { type: String, trim: true, default: '', maxlength: 120 },
    labDipStatus: { type: String, trim: true, enum: ['', 'Validated', 'Not Validated', 'N/A', 'Pending'], default: '' },
    lines: { type: [shipmentLineSchema], default: [] },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: null },
    updatedBy: { type: registeredBySchema, default: null },
  },
  { _id: false }
);
const receiptHistorySchema = new Schema(
  {
    at: { type: Date, required: true },
    by: { type: String, default: '' },
    action: { type: String, enum: ['Created', 'Edited', 'Voided'], required: true },
    qty: { type: Number, default: 0 },
    supplierInvoiceNo: { type: String, default: '' },
    inDate: { type: Date, default: null },
  },
  { _id: false }
);

const receiptSchema = new Schema(
  {
    receiptId: { type: String, required: true, trim: true },
    batchId: { type: String, default: '', trim: true },
    rowId: { type: String, required: true, trim: true },
    styleNo: { type: String, trim: true, uppercase: true, default: '' },
    modelCode: { type: String, trim: true, uppercase: true, default: '' },
    season: { type: String, trim: true, uppercase: true, default: '' },
    articleCode: { type: String, trim: true, default: '' },
    buyer: { type: String, trim: true, default: '' },
    // One receiving entry = one PO + one Supplier Invoice No. (Development Order Tracking).
    supplierInvoiceNo: { type: String, trim: true, default: '', maxlength: 120 },
    shipType: { type: String, trim: true, enum: [...SHIP_TYPES, ''], default: '' },
    port: { type: String, trim: true, default: '', maxlength: 120 },
    pkg: { type: String, trim: true, default: '', maxlength: 120 },
    inDate: { type: Date, default: null }, // actual date the material arrives at the store
    atd: { type: Date, default: null },
    etd: { type: Date, default: null },
    eta: { type: Date, default: null },
    ata: { type: Date, default: null },
    awb: { type: String, trim: true, default: '', maxlength: 120 }, // BL / AWB no
    labDipStatus: { type: String, trim: true, enum: ['', 'Validated', 'Not Validated', 'N/A', 'Pending'], default: '' },
    expectedQty: { type: Number, min: 0, default: 0 }, // expected qty before receiving
    qty: { type: Number, min: 0, default: 0 }, // actual receiving qty; NOT limited by the PO qty (over-delivery is allowed)
    voided: { type: Boolean, default: false },
    voidedAt: { type: Date, default: null },
    voidedBy: { type: registeredBySchema, default: null },
    voidReason: { type: String, trim: true, default: '', maxlength: 200 },
    createdAt: { type: Date, default: Date.now },
    createdBy: { type: registeredBySchema, required: true },
    updatedAt: { type: Date, default: null },
    updatedBy: { type: registeredBySchema, default: null },
    history: { type: [receiptHistorySchema], default: [] },
  },
  { _id: false }
);

const stockAdjustmentSchema = new Schema(
  {
    adjId: { type: String, required: true },
    kind: { type: String, enum: ['Create', 'Update', 'Cancel'], required: true },
    rowId: { type: String, default: '' },
    buyer: { type: String, default: '' },
    articleCode: { type: String, default: '' },
    season: { type: String, default: '' },
    styleNo: { type: String, default: '' },
    modelCode: { type: String, default: '' },
    materialName: { type: String, default: '' },
    requiredQty: { type: Number, default: 0 },
    poolTotal: { type: Number, default: 0 },
    availableAtCreation: { type: Number, default: 0 },
    previouslyAdjusted: { type: Number, default: 0 },
    adjustedQty: { type: Number, default: 0 }, // + reserved, - returned
    remainingAvailable: { type: Number, default: 0 },
    newPoQty: { type: Number, default: 0 },
    at: { type: Date, default: Date.now },
    by: { type: String, default: '' },
  },
  { _id: false }
);

const purchaseOrderSchema = new Schema(
  {
    orderType: { type: String, enum: ['Development', 'Bulk'], default: 'Development' },
    poNo: { type: String, required: true, unique: true, trim: true, maxlength: 30 },
    customer: { type: String, required: true, trim: true, maxlength: 80 },
    supplier: { type: String, required: true, trim: true, maxlength: 120 },
    status: { type: String, enum: ['Active', 'Cancelled'], default: 'Active' },
    shippingTerm: { type: String, trim: true, enum: [...SHIPPING_TERMS, ''], default: '' },
    paymentTerms: { type: String, trim: true, enum: [...PAYMENT_TERMS, ''], default: '' },
    piNo: { type: String, trim: true, default: '', maxlength: 60 },
    orderDate: { type: Date, required: true },
    etd: { type: Date, default: null },
    deliveryDate: { type: Date, default: null },
    remarks: { type: String, trim: true, default: '', maxlength: 500 },
    registeredBy: { type: registeredBySchema, required: true },
    cancelledAt: { type: Date, default: null },
    shipments: { type: [shipmentSchema], default: [] },
        receipts: { type: [receiptSchema], default: [] },
    stockAdjustments: { type: [stockAdjustmentSchema], default: [] },
    lines: {
      type: [poLineSchema],
      validate: { validator: (v) => Array.isArray(v) && v.length > 0, message: 'Add at least one material line.' },
    },
  },
  {
    timestamps: { createdAt: 'createdAt', updatedAt: false },
    collection: 'DevelopmentPurchaseOrders',
    versionKey: false,
    minimize: false,
  }
);

// Makes "ordered qty per BOM row" and "which POs use this style" fast.
purchaseOrderSchema.index({ 'lines.rowId': 1 });
purchaseOrderSchema.index({ 'lines.styleNo': 1, 'lines.modelCode': 1, 'lines.season': 1 });
purchaseOrderSchema.index({ 'receipts.rowId': 1 });
/* ------------------------------------------------------------------ */
/* sales-Styles (Style List, Booking / BOM, CAD)                       */
/* ------------------------------------------------------------------ */

const salesBomRowSchema = new Schema(
  {
    rowId: { type: String, trim: true, default: '' },
    category: { type: String, required: true, enum: ['Fabric', 'Accessories', 'Print & Embroidery', 'Packing', 'Others'] },
    materialName: { type: String, required: true, trim: true, maxlength: 120 },
    materialModelCode: { type: String, trim: true, default: '', maxlength: 80 },
    materialDescription: { type: String, trim: true, default: '', maxlength: 300 },
    articleCode: { type: String, trim: true, default: '', maxlength: 80 },
    materialColorName: { type: String, trim: true, default: '', maxlength: 80 },
    cuttableWidth: { type: String, trim: true, default: '', maxlength: 40 },
    size: { type: String, trim: true, default: '', maxlength: 60 },
    unit: { type: String, required: true, trim: true, maxlength: 20 },
    supplier: { type: String, trim: true, default: '', maxlength: 120 },
    countryOrigin: { type: String, trim: true, default: '', maxlength: 60 },
    unitPrice: { type: Number, min: 0, default: 0 }, // entered by Sales
    consumption: { type: Number, min: 0, default: 0 }, // entered by CAD, per piece
    wastage: { type: Number, min: 0, max: 100, default: 0 }, // %
  },
  { _id: false }
);

const salesBomSchema = new Schema(
  {
    bomNo: { type: String, required: true, trim: true, maxlength: 60 },
    qty: { type: Number, required: true, min: 1 },
    status: { type: String, enum: ['Sales', 'CAD', 'Sales Review'], default: 'Sales' },
    rows: { type: [salesBomRowSchema], default: [] },
    registeredBy: { type: registeredBySchema, required: true },
    sentToCadAt: { type: Date, default: null },
    cadCompletedAt: { type: Date, default: null },
    cadBy: { type: registeredBySchema, default: null },
  },
  { minimize: false }
);

const salesStyleSchema = new Schema(
  {
    customer: { type: String, required: true, trim: true, maxlength: 80 },
    brandName: { type: String, required: true, trim: true, maxlength: 80 },
    season: { type: String, required: true, trim: true, uppercase: true, maxlength: 60 },
    seasonType: { type: String, required: true, trim: true, maxlength: 40 },
    year: { type: String, required: true, trim: true, maxlength: 4 },
    registeredBy: { type: registeredBySchema, required: true },
    styleNo: { type: String, required: true, trim: true, uppercase: true, maxlength: 60 },
    description: { type: String, trim: true, default: '', maxlength: 500 },
    modelCode: { type: String, required: true, trim: true, uppercase: true, maxlength: 60 },
    colorName: { type: String, required: true, trim: true, maxlength: 80 },
    productType: { type: String, required: true, trim: true, maxlength: 60 },
    totalOrderQty: { type: Number, required: true, min: 1 },
    fob: { type: Number, required: true, min: 0 },
    byDate: { type: Date, required: true },
    selectionQty: { type: Number, min: 0, default: 0 },
    componentStockQty: { type: Number, min: 0, default: null },
    fgStockQty: { type: Number, min: 0, default: null },
    supplyMethod: {
      type: String,
      required: true,
      enum: ['CPT MAX', 'MTS', 'MTO', 'FULL LEADTIME', 'Other'],
    },
    supplyMethodOther: { type: String, trim: true, default: '', maxlength: 80 },
    sizes: { type: [sizeSchema], default: [] },
    image: { type: String, default: null },
    boms: { type: [salesBomSchema], default: [] },
    bulkStock: { type: Map, of: Number, default: {} }, // rowId -> stock qty for bulk POs
  },
  {
    timestamps: { createdAt: 'createdAt', updatedAt: false },
    collection: 'sales-Styles',
    versionKey: false,
    minimize: false,
  }
);

// Same rule as the R&D styles: color is not part of the key.
salesStyleSchema.index({ styleNo: 1, modelCode: 1, season: 1 }, { unique: true });
/* ------------------------------------------------------------------ */
/* DevelopmentMaterialStock (shared stock pool: Article Code + Season, no buyer) */
/* ------------------------------------------------------------------ */

const stockLedgerSchema = new Schema(
  {
    entryId: { type: String, required: true },
    type: { type: String, enum: ['Opening', 'Reserve', 'Unreserve', 'Release', 'Receive-in'], required: true },
    bucket: { type: String, enum: ['Own', 'Released', ''], default: '' },
    qty: { type: Number, required: true },
    at: { type: Date, default: Date.now },
    by: { type: registeredBySchema, default: null },
    poId: { type: String, default: '' },
    poNo: { type: String, default: '' },
    buyer: { type: String, default: '' }, // history only; never restricts usage
    rowId: { type: String, default: '' },
    styleNo: { type: String, default: '' },
    modelCode: { type: String, default: '' },
    season: { type: String, default: '' },
    note: { type: String, default: '', maxlength: 200 },
  },
  { _id: false }
);

const materialStockSchema = new Schema(
  {
    styleNo: { type: String, required: true, trim: true, uppercase: true, maxlength: 60 },
    modelCode: { type: String, required: true, trim: true, uppercase: true, maxlength: 60 },
    season: { type: String, required: true, trim: true, uppercase: true, maxlength: 60 },
    articleCode: { type: String, required: true, trim: true, uppercase: true, maxlength: 80 },
    receivedQty: { type: Number, min: 0, default: 0 }, // synced from valid Material Receiving Store entries
    reservedQty: { type: Number, min: 0, default: 0 }, // reserved by POs of this style + model + season (own stock)
    releasedUsedQty: { type: Number, min: 0, default: 0 }, // reserved by POs of any season after this season was completed (free stock)
    ledger: { type: [stockLedgerSchema], default: [] },
  },
  {
    timestamps: { createdAt: 'createdAt', updatedAt: 'updatedAt' },
    collection: 'DevelopmentMaterialStock',
    versionKey: false,
    minimize: false,
  }
);

// One pool record per style + model + season + article code. Buyer is NOT part of the key.
materialStockSchema.index({ styleNo: 1, modelCode: 1, season: 1, articleCode: 1 }, { unique: true });
module.exports = {
  User: models.User || model('User', userSchema),
  DevelopmentStyle: models.DevelopmentStyle || model('DevelopmentStyle', styleSchema),
  DevelopmentBom: models.DevelopmentBom || model('DevelopmentBom', developmentBomSchema),
  DevelopmentPurchaseOrder: models.DevelopmentPurchaseOrder || model('DevelopmentPurchaseOrder', purchaseOrderSchema),
    DevelopmentMaterialStock: models.DevelopmentMaterialStock || model('DevelopmentMaterialStock', materialStockSchema),
  SHIPPING_TERMS,
  PAYMENT_TERMS,
  SHIP_TYPES,
  SalesStyle: models.SalesStyle || model('SalesStyle', salesStyleSchema),
  userSchema,
  workSchema,
  styleSchema,
  sizeSchema,
  tackpackSchema,
  cadSyncSchema,
  bomRowSchema,
  developmentBomSchema,
  purchaseOrderSchema,
  poLineSchema,
  salesBomRowSchema,
  salesBomSchema,
  salesStyleSchema,
};