/**
 * backend/routes/route.js
 *
 * Every API route of the project, defined in this single file.
 * Mounted at /api by server.js, so the paths below are relative to /api.
 */

const express = require('express');

const userController = require('../controllers/userControllers/userController');
const adminController = require('../controllers/userControllers/adminController');
const styleController = require('../controllers/DevelopmentControllers/styleController');
const tackpackController = require('../controllers/DevelopmentControllers/tackpackController');
const bomController = require('../controllers/DevelopmentControllers/bomController');
const poController = require('../controllers/DevelopmentControllers/poController');
const trackingController = require('../controllers/DevelopmentControllers/trackingController');
const salesStyleController = require('../controllers/SalesController/salesStyleController');
const bookingBomController = require('../controllers/SalesController/bookingBomController');
const cadController = require('../controllers/CadController/cadController');
const { authMiddleware, adminMiddleware } = require('../middleware/authMiddleware');

const router = express.Router();

// ---- Authentication (login returns the user; the browser keeps it in localStorage) ----
router.post('/auth/register', userController.uploadProfilePicture, userController.registerUser);
router.post('/auth/login', userController.loginUser);

// ---- Admin only (designation = Admin), guarded by the x-user-id header ----
router.get('/users', adminMiddleware, adminController.listUsers);
router.patch('/users/:id', adminMiddleware, adminController.updateUser);
router.delete('/users/:id', adminMiddleware, adminController.deleteUser);

// ---- Development: R&D Style List (any signed-in user) ----
// '/styles/check' must stay above any future '/styles/:id' GET route.
router.get('/styles/check', authMiddleware, styleController.checkStyle);
router.get('/styles', authMiddleware, styleController.listStyles);
router.post('/styles', authMiddleware, styleController.uploadStyleImage, styleController.createStyle);
// Tackpack: chunked upload (large files), replace, delete, and Send to CAD.
router.post('/styles/:id/tackpack/init', authMiddleware, tackpackController.initUpload);
// The raw bytes of one chunk arrive as application/octet-stream.
router.put(
  '/styles/:id/tackpack/chunk/:uploadId/:index',
  authMiddleware,
  express.raw({ type: () => true, limit: '25mb' }),
  tackpackController.uploadChunk
);
router.post('/styles/:id/tackpack/complete', authMiddleware, tackpackController.completeUpload);
router.delete('/styles/:id/tackpack', authMiddleware, tackpackController.deleteTackpack);
// Send to CAD: sends the style information and the Tackpack information to CAD.
router.post('/styles/:id/send-to-cad', authMiddleware, tackpackController.sendToCad);
router.patch('/styles/:id', authMiddleware, styleController.uploadStyleImage, styleController.updateStyle);
// Delete: only when the style has no PO and no BOM (creator or admin).
router.delete('/styles/:id', authMiddleware, styleController.deleteStyle);

// ---- Development: BOM Registration (keyed by style no + model code + season; needs express.json()) ----
router.get('/bom', authMiddleware, bomController.getBom);
router.put('/bom', authMiddleware, bomController.saveBom);
// Delete: only when no PO uses the style (creator or admin). Query: styleNo, modelCode, season.
router.delete('/bom', authMiddleware, bomController.deleteBom);

// ---- Development: Material Purchase Orders (created from the BOMs; needs express.json()) ----
// The fixed paths below ('/po/customers' etc.) must stay above any future '/po/:id' GET route.
router.get('/po/customers', authMiddleware, poController.listCustomers);
router.get('/po/suppliers', authMiddleware, poController.listSuppliers);
router.get('/po/seasons', authMiddleware, poController.listSeasons);
router.get('/po/materials', authMiddleware, poController.listMaterials);
router.get('/po', authMiddleware, poController.listPos);
router.post('/po', authMiddleware, poController.createPo);
// Edit the ordered qty (and unit price) of one line of an active PO.
router.patch('/po/:id/line', authMiddleware, poController.updatePoLine);
router.patch('/po/:id/cancel', authMiddleware, poController.cancelPo);
// Delete: removes the whole PO with all its lines (creator or admin).
router.delete('/po/:id', authMiddleware, poController.deletePo);

// ---- Development: Stock Management (received material of a style + model + season) ----
const stockController = require('../controllers/DevelopmentControllers/stockController');
router.get('/stock/records', authMiddleware, stockController.listStockRecords);
router.get('/stock/materials', authMiddleware, stockController.listStockMaterials);
router.get('/stock/by-article', authMiddleware, stockController.listStockByArticle);
router.post('/stock/complete-season', authMiddleware, stockController.completeSeason);

// ---- Development: Material Receiving Store (receipts against Development POs) ----
const receivingController = require('../controllers/DevelopmentControllers/receivingController');
router.get('/receiving/pos', authMiddleware, receivingController.listReceivablePos);
router.get('/receiving', authMiddleware, receivingController.listReceipts);
router.post('/receiving', authMiddleware, receivingController.createReceipts);
router.patch('/receiving/:poId/:receiptId', authMiddleware, receivingController.updateReceipt);
router.delete('/receiving/:poId/:receiptId', authMiddleware, receivingController.voidReceipt);

// ---- Development: Order Tracking (BOM + POs + unified receiving entries) ----
router.get('/tracking/options', authMiddleware, trackingController.listTrackingOptions);
router.get('/tracking', authMiddleware, trackingController.getTracking);
router.put('/tracking/row', authMiddleware, trackingController.saveTrackingRow);

// ---- Sales: Style List (any signed-in user) ----
// '/sales/styles/...' must stay above any future '/sales/styles/:id' GET route.
router.get('/sales/styles', authMiddleware, salesStyleController.listSalesStyles);
// Common info of an R&D style, to fill the Sales form from style no + model + season.
router.get('/sales/styles/rd-lookup', authMiddleware, salesStyleController.lookupRdStyle);
// Pick a style from the R&D Style List (no new style can be typed here).
router.get('/sales/styles/rd-styles', authMiddleware, salesStyleController.searchRdStyles);
// Same style no + model + season may not be registered twice here.
router.get('/sales/styles/check', authMiddleware, salesStyleController.checkSalesStyle);
router.post('/sales/styles', authMiddleware, salesStyleController.uploadStyleImage, salesStyleController.createStyle);
router.patch('/sales/styles/:id', authMiddleware, salesStyleController.uploadStyleImage, salesStyleController.updateStyle);
router.delete('/sales/styles/:id', authMiddleware, salesStyleController.deleteStyle);

// ---- Sales: Booking / BOM Management (several BOMs per style; needs express.json()) ----
router.get('/sales/booking', authMiddleware, bookingBomController.listBookingStyles);
// Development BOM materials of a style, to import into a Booking BOM.
router.get('/sales/boms/dev-materials', authMiddleware, bookingBomController.listDevMaterials);
router.post('/sales/boms', authMiddleware, bookingBomController.createBom);
router.put('/sales/boms/:bomId', authMiddleware, bookingBomController.saveBom);
// CAD Proceed: sends the selected BOM to the CAD page.
router.patch('/sales/boms/:bomId/cad', authMiddleware, bookingBomController.sendBomToCad);
router.delete('/sales/boms/:bomId', authMiddleware, bookingBomController.deleteBom);

// ---- CAD: consumption entry and hand-over to Sales ----
router.get('/cad/boms', authMiddleware, cadController.listCadBoms);
// Tackpack List: the styles that R&D sent to CAD together with their Tackpacks.
router.get('/cad/tackpacks', authMiddleware, cadController.listCadTackpacks);
router.put('/cad/boms/:bomId', authMiddleware, cadController.saveConsumption);
// Proceed to Sales: status 'CAD' -> 'Sales Review'.
router.patch('/cad/boms/:bomId/proceed', authMiddleware, cadController.proceedToSales);

const bulkPo = require('../controllers/McControllers/bulkPoController');
const bulkTracking = require('../controllers/McControllers/bulkTrackingController');
// ---- MC: bulk Purchase Orders and Order Tracking ----
router.get('/bulk/po/customers', authMiddleware, bulkPo.listCustomers);
router.get('/bulk/po/suppliers', authMiddleware, bulkPo.listSuppliers);
router.get('/bulk/po/seasons', authMiddleware, bulkPo.listSeasons);
router.get('/bulk/po/materials', authMiddleware, bulkPo.listMaterials);
router.get('/bulk/po', authMiddleware, bulkPo.listPos);
router.post('/bulk/po', authMiddleware, bulkPo.createPo);
router.post('/bulk/po/stock', authMiddleware, bulkPo.saveStock);
router.patch('/bulk/po/:id/line', authMiddleware, bulkPo.updatePoLine);
router.patch('/bulk/po/:id/cancel', authMiddleware, bulkPo.cancelPo);
router.delete('/bulk/po/:id', authMiddleware, bulkPo.deletePo);
router.get('/bulk/tracking/boms', authMiddleware, bulkTracking.listTrackingBoms);
router.get('/bulk/tracking', authMiddleware, bulkTracking.getTracking);
router.put('/bulk/tracking/shipment', authMiddleware, bulkTracking.saveShipment);
router.delete('/bulk/tracking/shipment/:poId/:shipmentId', authMiddleware, bulkTracking.deleteShipment);

module.exports = router;