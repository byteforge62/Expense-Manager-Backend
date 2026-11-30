const swaggerJsdoc = require("swagger-jsdoc");
const platformSchemas = require("./schemas/platform.schema");
const financialSchemas = require("./schemas/financial.schema");

const options = {
  definition: {
    openapi: "3.0.3",

    info: {
      title: "Expense Manager API",
      version: "1.0.0",
      description:
        "REST API for Expense Manager with AI-powered financial insights.",
    },

    servers: [
      {
        // Deployments set API_PUBLIC_URL; local development keeps the default.
        url: (
          process.env.API_PUBLIC_URL ||
          `http://localhost:${process.env.PORT || 3001}`
        ).replace(/\/+$/, ""),
        description: "API Server",
      },
    ],

    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
        },
      },
      schemas: {
        ...platformSchemas,
        ...financialSchemas,
      },
    },
  },

  apis: ["./src/docs/paths/*.js"],
};

module.exports = swaggerJsdoc(options);
