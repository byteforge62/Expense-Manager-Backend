const routes = require("express").Router();

const { requireAuth } = require("../../middleware/auth.middleware");
const validate = require("../../middleware/validate.middleware");
const controller = require("./goal.controller");
const {
  createGoalSchema,
  updateGoalSchema,
  goalIdParamSchema,
} = require("./goal.validation");

// Saved savings goals, measured against the amount the user records.

routes.use(requireAuth);

routes.get("/", controller.listGoals);
routes.post("/", validate({ body: createGoalSchema }), controller.createGoal);
routes.put(
  "/:id",
  validate({ params: goalIdParamSchema, body: updateGoalSchema }),
  controller.updateGoal,
);
routes.delete(
  "/:id",
  validate({ params: goalIdParamSchema }),
  controller.deleteGoal,
);

module.exports = routes;
