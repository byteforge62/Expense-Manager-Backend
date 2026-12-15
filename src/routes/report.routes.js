const express = require("express");
const router = express.Router();
const ReportController = require("../controllers/report.controller");
const {requireAuth} = require("../middleware/auth.middleware");

router.get("/reports/me/preview", requireAuth, ReportController.getReportPreview);
router.get("/reports/me",requireAuth, ReportController.generateReport);

module.exports = router;
