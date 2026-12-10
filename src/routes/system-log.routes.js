const routes = require("express").Router();

const { getLogs } = require("../controllers/system-log.controller");
const { requireAuth, requireRole } = require("../middleware/auth.middleware");

routes.get("/logs", requireAuth, requireRole("Admin"), getLogs);

module.exports = routes;
