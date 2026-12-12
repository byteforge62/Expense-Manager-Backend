const routes = require("express").Router();

const { requireAuth } = require("../../middleware/auth.middleware");
const validate = require("../../middleware/validate.middleware");
const controller = require("./mailImport.controller");
const {
  messagesQuerySchema,
  importSchema,
  markImportedSchema,
  callbackQuerySchema,
} = require("./mailImport.validation");

// Mail import: link a Gmail mailbox and parse statement attachments.
//
// The callback is registered before requireAuth on purpose: Google redirects
// the browser with no Authorization header, and the signed `state` value is
// the only identity that request can carry.

routes.get(
  "/gmail/callback",
  validate({ query: callbackQuerySchema }),
  controller.gmailCallback,
);

routes.use(requireAuth);

routes.get("/gmail/status", controller.getStatus);
routes.get("/gmail/auth-url", controller.getAuthUrl);
routes.post("/gmail/disconnect", controller.disconnect);
routes.get(
  "/gmail/messages",
  validate({ query: messagesQuerySchema }),
  controller.getMessages,
);
routes.post(
  "/gmail/import",
  validate({ body: importSchema }),
  controller.importMail,
);
routes.post(
  "/gmail/mark-imported",
  validate({ body: markImportedSchema }),
  controller.markImported,
);

module.exports = routes;
