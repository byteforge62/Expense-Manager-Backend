const cache = require("../../src/infrastructure/memory-cache");

describe("memory cache", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-03-01T10:00:00.000Z"));
    cache.clear();
  });

  afterEach(() => {
    cache.clear();
    jest.useRealTimers();
  });

  test("serves a stored value until its TTL expires", () => {
    cache.set("greeting", "hello", 1_000);

    expect(cache.get("greeting")).toBe("hello");

    jest.setSystemTime(Date.now() + 1_001);
    expect(cache.get("greeting")).toBeUndefined();
  });

  test("coalesces concurrent getOrSet calls into one load", async () => {
    let release;
    const loader = jest.fn(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );

    const first = cache.getOrSet("overview", 1_000, loader);
    const second = cache.getOrSet("overview", 1_000, loader);

    expect(loader).toHaveBeenCalledTimes(1);

    release("computed");

    await expect(first).resolves.toBe("computed");
    await expect(second).resolves.toBe("computed");
  });

  test("does not cache a failed load", async () => {
    const loader = jest
      .fn()
      .mockRejectedValueOnce(new Error("database unavailable"))
      .mockResolvedValueOnce("recovered");

    await expect(cache.getOrSet("key", 1_000, loader)).rejects.toThrow(
      "database unavailable",
    );

    await expect(cache.getOrSet("key", 1_000, loader)).resolves.toBe(
      "recovered",
    );
  });

  test("delByPrefix removes only matching entries", () => {
    cache.set("user:a:one", 1, 1_000);
    cache.set("user:a:two", 2, 1_000);
    cache.set("user:b:one", 3, 1_000);

    expect(cache.delByPrefix("user:a:")).toBe(2);
    expect(cache.get("user:a:one")).toBeUndefined();
    expect(cache.get("user:b:one")).toBe(3);
  });
});
