const {
  BANK_NAMES,
  AUTO_DETECT,
  detectBankFromText,
  passwordHintFor,
  normalizeBankName,
} = require("../../src/modules/bank-statements/bankProfiles");
const {
  buildPasswordCandidates,
  buildProfilePatterns,
  readDob,
} = require("../../src/modules/bank-statements/services/passwordCandidates.service");

// Multi-bank profiles and the candidate password cascade.

describe("Indian bank profiles", () => {
  test("lists the ten supported banks plus auto-detect", () => {
    expect(BANK_NAMES).toHaveLength(11);
    expect(BANK_NAMES).toEqual(
      expect.arrayContaining([
        "Bank of Baroda",
        "State Bank of India",
        "HDFC Bank",
        "ICICI Bank",
        "Axis Bank",
        "Kotak Mahindra Bank",
        "Punjab National Bank",
        "Union Bank of India",
        "Canara Bank",
        "Yes Bank",
        AUTO_DETECT,
      ]),
    );
  });

  test("gives every bank a password pattern hint", () => {
    for (const bank of BANK_NAMES) {
      expect(passwordHintFor(bank)).toMatch(/password|uses|format|digits|DOB|Customer ID|CRN|name/i);
    }
  });

  test("normalises a bank name and falls back to auto-detect", () => {
    expect(normalizeBankName("hdfc bank")).toBe("HDFC Bank");
    expect(normalizeBankName("")).toBe(AUTO_DETECT);
    expect(normalizeBankName("Some Co-op Bank")).toBe("Some Co-op Bank");
  });

  test.each([
    ["STATE BANK OF INDIA\nStatement of account", "State Bank of India"],
    ["HDFC BANK LIMITED\nAccount statement", "HDFC Bank"],
    ["ICICI Bank Statement", "ICICI Bank"],
    ["AXIS BANK\nStatement", "Axis Bank"],
    ["Kotak Mahindra Bank", "Kotak Mahindra Bank"],
    ["BANK OF BARODA\nStatement of Account", "Bank of Baroda"],
    ["Punjab National Bank", "Punjab National Bank"],
    ["Union Bank of India", "Union Bank of India"],
    ["Canara Bank", "Canara Bank"],
    ["Yes Bank Ltd", "Yes Bank"],
    ["Some Co-operative Bank", null],
  ])("detects the bank in %s", (text, expected) => {
    expect(detectBankFromText(text)).toBe(expected);
  });
});

describe("Password pattern candidates", () => {
  test("reads a date of birth in several formats", () => {
    expect(readDob("01/04/1990")).toEqual({ day: "01", month: "04", year: "1990" });
    expect(readDob("1990-04-01")).toEqual({ day: "01", month: "04", year: "1990" });
    expect(readDob("01041990")).toEqual({ day: "01", month: "04", year: "1990" });
    expect(readDob("not a date")).toBeNull();
  });

  test("builds name, DOB and last-4 patterns", () => {
    const patterns = buildProfilePatterns({
      firstName: "Rahul",
      dob: "01/04/1990",
      last4AccountOrMobile: "9876",
    });

    expect(patterns).toEqual(
      expect.arrayContaining([
        "RAHU0104",
        "rahu0104",
        "RAHU1990",
        "RAHU01041990",
        "01041990",
        "010490",
        "98760104",
        "9876",
      ]),
    );
  });

  test("orders the cascade: typed, selected vault, other vaults, patterns", () => {
    const candidates = buildPasswordCandidates({
      explicitPassword: "typedPass",
      vaultPasswords: ["bobVault", "hdfcVault"],
      profile: { firstName: "Rahul", dob: "01/04/1990" },
    });

    expect(candidates.slice(0, 3)).toEqual(["typedPass", "bobVault", "hdfcVault"]);
    expect(candidates).toContain("RAHU0104");
  });

  test("de-duplicates and caps the candidate list", () => {
    const candidates = buildPasswordCandidates({
      explicitPassword: "same",
      vaultPasswords: ["same", "same", "other"],
      profile: { firstName: "Rahul", dob: "01/04/1990", last4AccountOrMobile: "9876" },
    });

    expect(candidates.filter((value) => value === "same")).toHaveLength(1);
    expect(candidates.length).toBeLessThanOrEqual(12);
  });

  test("ignores empty and oversized candidates", () => {
    const candidates = buildPasswordCandidates({
      explicitPassword: "   ",
      vaultPasswords: ["", "x".repeat(200), "valid"],
    });

    expect(candidates).toEqual(["valid"]);
  });
});
