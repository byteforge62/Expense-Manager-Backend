const { buildJobDefinitions } = require("../../src/infrastructure/jobs/job-definitions");

// The statement mail check runs once a day and is keyed to the UTC date, so a
// restart cannot run it twice in the same day.

test("schedules the daily statement mail check", () => {
  const job = buildJobDefinitions().find(
    (definition) => definition.name === "mail.statements.daily",
  );

  expect(job).toBeTruthy();
  expect(job.intervalMs).toBe(24 * 60 * 60 * 1000);
  expect(typeof job.handler).toBe("function");
  expect(job.idempotencyKeyFactory(new Date("2026-12-11T10:00:00.000Z"))).toBe(
    "mail.statements.daily:2026-12-11",
  );
});
