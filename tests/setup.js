require("dotenv").config({
  path: ".env.e2e",
  quiet: true,
});

const mongoose = require("mongoose");

/**
 * Every suite needs both credentials and a database. Checking them here turns
 * a missing CI secret into one explicit failure instead of a cascade of
 * 401/500 assertions from tests running without a usable environment.
 */
const REQUIRED_VARIABLES = ["MONGO_URI_E2E", "JWT_SECRET", "REFRESH_SECRET"];

const requireTestEnvironment = () => {
  const missing = REQUIRED_VARIABLES.filter(
    (name) => !String(process.env[name] || "").trim(),
  );

  if (missing.length > 0) {
    throw new Error(
      `Missing test environment variable(s): ${missing.join(", ")}. ` +
        "Locally they belong in .env.e2e. In GitHub Actions the workflow maps " +
        "the repository secrets MONGO_URI_TEST -> MONGO_URI_E2E, JWT_SECRET " +
        "and REFRESH_SECRET into the test step's environment.",
    );
  }
};

const databaseName = () => mongoose.connection.db?.databaseName || "";

/**
 * Cleanup deletes documents, so it must never point at an application
 * database. The name check runs before the first write and before teardown.
 */
const assertDedicatedTestDatabase = () => {
  const name = databaseName();

  if (!/test|e2e|ci/i.test(name)) {
    throw new Error(
      `Refusing to run tests against database "${name || "(unknown)"}": the ` +
        "name does not look like a dedicated test database. Point " +
        "MONGO_URI_E2E at a database whose name contains test, e2e or ci.",
    );
  }
};

/**
 * Deletes the documents the suites create while keeping the collections and
 * their indexes. Dropping the whole database also dropped the unique indexes,
 * which let duplicate inserts through before Mongoose rebuilt them.
 */
const clearTestData = async () => {
  const { db } = mongoose.connection;

  if (!db) {
    return;
  }

  const collections = await db
    .listCollections({}, { nameOnly: true })
    .toArray();

  await Promise.all(
    collections
      .filter(({ name }) => !name.startsWith("system."))
      .map(({ name }) => db.collection(name).deleteMany({})),
  );
};

const ensureIndexes = async () => {
  await Promise.all(
    mongoose
      .modelNames()
      .map((name) =>
        mongoose
          .model(name)
          .createIndexes()
          .catch((error) => {
            // A failed index build must not be silent: uniqueness is part of
            // the API contract these suites check.
            throw new Error(
              `Could not build indexes for model ${name}: ${error.message}`,
            );
          }),
      ),
  );
};

beforeAll(async () => {
  requireTestEnvironment();

  await mongoose.connect(process.env.MONGO_URI_E2E, {
    serverSelectionTimeoutMS:
      Number(process.env.MONGO_SERVER_SELECTION_MS) || 20_000,
  });

  assertDedicatedTestDatabase();

  // Start from a clean slate and make sure the indexes exist before any test
  // inserts, so a unique-constraint case cannot race the index build.
  await clearTestData();
  await ensureIndexes();
}, 60_000);

afterAll(async () => {
  if (mongoose.connection.readyState === 1) {
    assertDedicatedTestDatabase();
    await clearTestData();
  }

  await mongoose.disconnect();
}, 60_000);
