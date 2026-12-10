const routes = require("express").Router();

const { requireAuth } = require("../../middleware/auth.middleware");
const validate = require("../../middleware/validate.middleware");
const controller = require("./splitGroup.controller");
const {
  createGroupSchema,
  inviteCodeParamSchema,
  groupIdParamSchema,
  expenseIdParamSchema,
  addExpenseSchema,
  settleSchema,
} = require("./splitGroup.validation");

// Shared group expenses. Mounted on its own path and isolated from the
// personal ledger modules; the only shared write is the optional mirror of a
// member's own share into their personal expenses.

routes.use(requireAuth);

routes.post("/", validate({ body: createGroupSchema }), controller.createGroup);
routes.post(
  "/join/:inviteCode",
  validate({ params: inviteCodeParamSchema }),
  controller.joinGroup,
);

routes.get("/", controller.listGroups);
routes.get(
  "/:groupId",
  validate({ params: groupIdParamSchema }),
  controller.getGroupDetail,
);

routes.post(
  "/:groupId/expenses",
  validate({ params: groupIdParamSchema, body: addExpenseSchema }),
  controller.addExpense,
);
routes.delete(
  "/:groupId/expenses/:expenseId",
  validate({ params: expenseIdParamSchema }),
  controller.deleteExpense,
);
routes.post(
  "/:groupId/settle",
  validate({ params: groupIdParamSchema, body: settleSchema }),
  controller.settle,
);

module.exports = routes;
