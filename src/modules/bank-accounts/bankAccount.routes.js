const routes = require("express").Router();

const { requireAuth } = require("../../middleware/auth.middleware");
const validate = require("../../middleware/validate.middleware");
const { idParamSchema } = require("../../validations/common.validation");
const controller = require("./bankAccount.controller");
const { createAccountSchema } = require("./bankAccount.validation");

// Saved bank accounts for statement import. One mailbox can hold statements
// for several accounts, so each import names the account it belongs to.

routes.use(requireAuth);

routes.get("/", controller.listAccounts);
routes.post("/", validate({ body: createAccountSchema }), controller.addAccount);
routes.delete(
  "/:id",
  validate({ params: idParamSchema }),
  controller.removeAccount,
);

module.exports = routes;
