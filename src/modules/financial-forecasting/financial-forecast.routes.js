const routes = require("express").Router();

const { requireAuth } = require("../../middleware/auth.middleware");
const validate = require("../../middleware/validate.middleware");
const { asyncHandler, sendSuccess } = require("../../utiles/response");

const service = require("./services/financial-forecast.service");
const forecastCache = require("./financial-forecast.cache");
const { createForecastSchema } = require("./financial-forecast.validation");

// Financial forecasting endpoints

const generateForecast = asyncHandler(async (req, res) => {
  const input = {
    userId: req.user.id,
    openingCash: req.body.openingCash,
    horizonMonths: req.body.horizonMonths,
  };

  const result = await forecastCache.getOrCompute(
    req.user.id,
    input,
    () => service.generateFinancialForecast(input),
  );

  return sendSuccess(
    res,
    200,
    "Financial forecast generated successfully",
    result,
  );
});

routes.use(requireAuth);

routes.post(
  "/",
  validate({ body: createForecastSchema }),
  generateForecast,
);

module.exports = routes;
