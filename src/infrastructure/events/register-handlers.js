const summaryHandlers = require("../../modules/summaries/summary.handlers");
const notificationHandlers = require("../../modules/notifications/notification.handlers");
const realtimeService = require("../../modules/realtime/realtime.service");
const analyticsHandlers = require("../../modules/automation/analytics.handlers");
const intelligenceCache = require("../../modules/financial-intelligence/financial-intelligence.cache");
const forecastCache = require("../../modules/financial-forecasting/financial-forecast.cache");
const aiCache = require("../../services/ai.cache");
const reportCache = require("../../services/report.cache");
const logger = require("../logger");

let registered = false;

/**
 * Registers all consumers exactly once per process.
 *
 * Order is not significant: the outbox guarantees delivery, and each consumer
 * is independent and idempotent.
 */
const registerHandlers = () => {
  if (registered) {
    return;
  }

  summaryHandlers.register();
  notificationHandlers.register();
  analyticsHandlers.register();
  intelligenceCache.register();
  forecastCache.register();
  aiCache.register();
  reportCache.register();
  realtimeService.register();

  registered = true;
  logger.info("events.handlers_registered");
};

module.exports = registerHandlers;
