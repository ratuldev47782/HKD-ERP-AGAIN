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
const stockController = require('../controllers/DevelopmentControllers/stockController');
const receivingController = require('../controllers/DevelopmentControllers/receivingController');
const trackingController = require('../controllers/DevelopmentControllers/trackingController');
const salesStyleController = require('../controllers/SalesController/salesStyleController');
const bookingBomController = require('../controllers/SalesController/bookingBomController');
const cadBomController = require('../controllers/CadBulkProduction/cadBomController');
const cadTackpackController = require('../controllers/CadSampleDevelopment/cadTackpackController');
const cadStatusController = require('../controllers/CadSampleDevelopment/cadStatusController');
const requisitionController = require('../controllers/CadSampleDevelopment/requisitionController');
const bulkPo = require('../controllers/McControllers/bulkPoController');
const bulkReceiving = require('../controllers/McControllers/bulkReceivingController');
const bulkStock = require('../controllers/McControllers/bulkStockController');
const bulkTracking = require('../controllers/McControllers/bulkTrackingController');
const cuttingRequisition = require('../controllers/McControllers/cuttingRequisitionController');
const { authMiddleware, adminMiddleware } = require('../middleware/authMiddleware');

const router = express.Router();

// Stock and PO changes run one at a time (single Node process).
let queue = Promise.resolve();
function oneAtATime(req, res, next) {
  queue = queue.then(
    () =>
      new Promise((done) => {
        if (res.closed) return done();
        res.once('close', done);
        next();
      })
  );
}

// ---- Authentication ----
router.post('/auth/register', userController.uploadProfilePicture, userController.registerUser);
router.post('/auth/login', userController.loginUser);

// ---- Admin only ----
router.get('/users', adminMiddleware, adminController.listUsers);
router.patch('/users/:id', adminMiddleware, adminController.updateUser);
router.delete('/users/:id', adminMiddleware, adminController.deleteUser);

// ---- Development: R&D Style List ----
// '/styles/check' must stay above any future '/styles/:id' GET route.
router.get('/styles/check', authMiddleware, styleController.checkStyle);
router.get('/styles', authMiddleware, styleController.listStyles);
router.post('/styles', authMiddleware, styleController.uploadStyleImage, styleController.createStyle);
router.post('/styles/:id/tackpack/init', authMiddleware, tackpackController.initUpload);
router.put(
  '/styles/:id/tackpack/chunk/:uploadId/:index',
  authMiddleware,
  express.raw({ type: () => true, limit: '25mb' }),
  tackpackController.uploadChunk
);
router.post('/styles/:id/tackpack/complete', authMiddleware, tackpackController.completeUpload);
router.delete('/styles/:id/tackpack', authMiddleware, tackpackController.deleteTackpack);
router.post('/styles/:id/send-to-cad', authMiddleware, tackpackController.sendToCad);
router.patch('/styles/:id', authMiddleware, styleController.uploadStyleImage, styleController.updateStyle);
router.delete('/styles/:id', authMiddleware, styleController.deleteStyle);

// ---- Development: BOM Registration ----
router.get('/bom', authMiddleware, bomController.getBom);
router.put('/bom', authMiddleware, bomController.saveBom);
router.delete('/bom', authMiddleware, bomController.deleteBom);

// ---- Development: Material Purchase Orders ----
router.get('/po/customers', authMiddleware, poController.listCustomers);
router.get('/po/suppliers', authMiddleware, poController.listSuppliers);
router.get('/po/seasons', authMiddleware, poController.listSeasons);
router.get('/po/materials', authMiddleware, poController.listMaterials);
router.get('/po', authMiddleware, poController.listPos);
router.post('/po', authMiddleware, oneAtATime, poController.createPo);
router.patch('/po/:id/line', authMiddleware, oneAtATime, poController.updatePoLine);
router.patch('/po/:id/cancel', authMiddleware, oneAtATime, poController.cancelPo);
router.delete('/po/:id', authMiddleware, oneAtATime, poController.deletePo);

// ---- Development: Stock Management ----
router.get('/stock/records', authMiddleware, stockController.listStockRecords);
router.get('/stock/materials', authMiddleware, stockController.listStockMaterials);
router.get('/stock/by-article', authMiddleware, stockController.listStockByArticle);
router.post('/stock/complete-season', authMiddleware, oneAtATime, stockController.completeSeason);

// ---- Development: Material Receiving Store ----
router.get('/receiving/pos', authMiddleware, receivingController.listReceivablePos);
router.get('/receiving', authMiddleware, receivingController.listReceipts);
router.post('/receiving', authMiddleware, oneAtATime, receivingController.createReceipts);
router.patch('/receiving/:poId/:receiptId', authMiddleware, oneAtATime, receivingController.updateReceipt);
router.delete('/receiving/:poId/:receiptId', authMiddleware, oneAtATime, receivingController.voidReceipt);

// ---- Development: Order Tracking ----
router.get('/tracking/options', authMiddleware, trackingController.listTrackingOptions);
router.get('/tracking', authMiddleware, trackingController.getTracking);
router.put('/tracking/row', authMiddleware, trackingController.saveTrackingRow);

// ---- Sales: Style List ----
router.get('/sales/styles', authMiddleware, salesStyleController.listBulkStyles);
router.get('/sales/styles/rd-lookup', authMiddleware, salesStyleController.lookupRdStyle);
router.get('/sales/styles/rd-styles', authMiddleware, salesStyleController.searchRdStyles);
router.get('/sales/styles/check', authMiddleware, salesStyleController.checkBulkStyle);
router.post('/sales/styles', authMiddleware, salesStyleController.uploadStyleImage, salesStyleController.createStyle);
router.patch('/sales/styles/:id', authMiddleware, salesStyleController.uploadStyleImage, salesStyleController.updateStyle);
router.delete('/sales/styles/:id', authMiddleware, salesStyleController.deleteStyle);

// ---- Sales: Booking / BOM Management ----
router.get('/sales/booking', authMiddleware, bookingBomController.listBookingStyles);
router.get('/sales/boms/dev-materials', authMiddleware, bookingBomController.listDevMaterials);
router.post('/sales/boms', authMiddleware, oneAtATime, bookingBomController.createBom);
router.put('/sales/boms/:bomId', authMiddleware, oneAtATime, bookingBomController.saveBom);
router.patch('/sales/boms/:bomId/cad', authMiddleware, oneAtATime, bookingBomController.sendBomToCad);
router.delete('/sales/boms/:bomId', authMiddleware, oneAtATime, bookingBomController.deleteBom);

// ---- CAD Bulk Production (BOMs that Sales sent with CAD Proceed) ----
router.get('/cad/boms', authMiddleware, cadBomController.listCadBoms);
router.put('/cad/boms/:bomId', authMiddleware, oneAtATime, cadBomController.saveConsumption);
router.patch('/cad/boms/:bomId/proceed', authMiddleware, oneAtATime, cadBomController.proceedToSales);

// ---- CAD Sample Development (Tackpack, status form, notifications) ----
router.get('/cad/tackpacks', authMiddleware, cadTackpackController.listCadTackpacks);
router.get('/cad/status', authMiddleware, cadStatusController.listCadStatus);
router.put('/cad/status/:styleId', authMiddleware, cadStatusController.saveCadStatus);

// ---- CAD Sample Development: Material Requisitions (CAD creates, Development Store approves) ----
router.get('/requisitions/options', authMiddleware, requisitionController.listOptions);
router.get('/requisitions/materials', authMiddleware, requisitionController.getMaterials);
router.get('/requisitions', authMiddleware, requisitionController.listRequisitions);
router.post('/requisitions', authMiddleware, requisitionController.createRequisition);
router.get('/requisitions/:id', authMiddleware, requisitionController.getRequisition);
router.post('/requisitions/:id/approve', authMiddleware, oneAtATime, requisitionController.approveRequisition);
router.post('/requisitions/:id/reject', authMiddleware, oneAtATime, requisitionController.rejectRequisition);

// ---- Cutting Department: material requisitions (issued by MC Bulk Stock) ----
router.get('/cutting-requisitions/options', authMiddleware, cuttingRequisition.listOptions);
router.get('/cutting-requisitions', authMiddleware, cuttingRequisition.listRequisitions);
router.post('/cutting-requisitions', authMiddleware, cuttingRequisition.createRequisition);
router.get('/cutting-requisitions/:id', authMiddleware, cuttingRequisition.getRequisition);
router.post('/cutting-requisitions/:id/issue', authMiddleware, oneAtATime, cuttingRequisition.issueRequisition);

// ---- MC: bulk Purchase Orders and Order Tracking ----
router.get('/bulk/po/customers', authMiddleware, bulkPo.listCustomers);
router.get('/bulk/po/suppliers', authMiddleware, oneAtATime, bulkPo.listSuppliers);
router.get('/bulk/po/seasons', authMiddleware, oneAtATime, bulkPo.listSeasons);
router.get('/bulk/po/materials', authMiddleware, oneAtATime, bulkPo.listMaterials);
router.get('/bulk/po', authMiddleware, bulkPo.listPos);
router.post('/bulk/po', authMiddleware, oneAtATime, bulkPo.createPo);
router.patch('/bulk/po/:id/line', authMiddleware, oneAtATime, bulkPo.updatePoLine);
router.patch('/bulk/po/:id/cancel', authMiddleware, oneAtATime, bulkPo.cancelPo);
router.delete('/bulk/po/:id', authMiddleware, oneAtATime, bulkPo.deletePo);

// ---- MC: Bulk Material Receiving Store ----
router.get('/bulk/receiving/pos', authMiddleware, oneAtATime, bulkReceiving.listReceivablePos);
router.get('/bulk/receiving', authMiddleware, oneAtATime, bulkReceiving.listReceipts);
router.post('/bulk/receiving', authMiddleware, oneAtATime, bulkReceiving.createReceipts);
router.patch('/bulk/receiving/:poId/:receiptId', authMiddleware, oneAtATime, bulkReceiving.updateReceipt);
router.delete('/bulk/receiving/:poId/:receiptId', authMiddleware, bulkReceiving.voidReceipt);

// ---- MC: Bulk Stock Management (bulk stock only, separate from Development) ----
router.get('/bulk/stock/records', authMiddleware, oneAtATime, bulkStock.listStockRecords);
router.get('/bulk/stock/materials', authMiddleware, oneAtATime, bulkStock.listStockMaterials);
router.get('/bulk/stock/by-article', authMiddleware, oneAtATime, bulkStock.listStockByArticle);
router.get('/bulk/stock/summary', authMiddleware, oneAtATime, bulkStock.listStockSummary);
router.post('/bulk/stock/complete-season', authMiddleware, oneAtATime, bulkStock.completeSeason);
router.post('/bulk/stock/reopen-season', authMiddleware, oneAtATime, bulkStock.reopenSeason);
router.get('/bulk/tracking/options', authMiddleware, bulkTracking.listTrackingOptions);
router.get('/bulk/tracking/invoice', authMiddleware, bulkTracking.lookupInvoice);
router.get('/bulk/tracking', authMiddleware, oneAtATime, bulkTracking.getTracking);
router.put('/bulk/tracking/row', authMiddleware, oneAtATime, bulkTracking.saveTrackingRow);

router.post('/stock/adjust', authMiddleware, oneAtATime, stockController.adjustStock);
router.post('/stock/reopen-season', authMiddleware, oneAtATime, stockController.reopenSeason);
router.post('/requisitions/:id/reverse', authMiddleware, oneAtATime, requisitionController.reverseRequisition);

module.exports = router;