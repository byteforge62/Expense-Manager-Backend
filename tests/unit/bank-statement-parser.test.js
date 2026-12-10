const fs = require("fs");
const path = require("path");

const {
  parsePdfStatement,
  parsePdfLines,
} = require("../../src/modules/bank-statements/services/pdfStatementParser.service");
const {
  parseCsvStatement,
} = require("../../src/modules/bank-statements/services/csvStatementParser.service");
const normalizer = require("../../src/modules/bank-statements/services/transactionNormalizer.service");
const {
  detectStatementKind,
} = require("../../src/modules/bank-statements/services/statementParser.service");

// Bank of Baroda statement parsing: CSV, PDF, encryption and narration
// normalisation.

const FIXTURE_DIR = path.join(__dirname, "..", "fixtures");
const readFixture = (name) => fs.readFileSync(path.join(FIXTURE_DIR, name));

const BOB_CSV = [
  "\uFEFFTxn Date,Value Date,Description,Chq/Ref No,Withdrawal Amt (Dr),Deposit Amt (Cr),Closing Balance",
  "01/04/2025,01/04/2025,UPI/DR/123456789/ZOMATO/HDFC/4231,UPI123,450.00,,12500.00",
  "03/04/2025,03/04/2025,NEFT CR-HDFC0000123-SALARY APRIL,N12345,,55000.00,67500.00",
  '05/04/2025,05/04/2025,ATM WDL CASH BOB ATM MUMBAI,ATM99,"2,000.00",,65500.00',
  ",,,,,,",
].join("\n");

describe("Bank of Baroda CSV parsing", () => {
  test("reads CSV rows with flexible BoB headers", async () => {
    const { rows } = await parseCsvStatement(Buffer.from(BOB_CSV));

    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      isoDate: "2025-04-01",
      debit: 450,
      credit: 0,
      balance: 12500,
    });
    expect(rows[1]).toMatchObject({ debit: 0, credit: 55000, balance: 67500 });
    expect(rows[2]).toMatchObject({ debit: 2000, balance: 65500 });
  });

  test("accepts plain Date, Description, Debit, Credit, Balance headers", async () => {
    const csv = [
      "Date,Description,Debit,Credit,Balance",
      "07-04-2025,IMPS/P2A/987654321/RENT PAYMENT,15000.00,,50500.00",
    ].join("\n");

    const { rows } = await parseCsvStatement(Buffer.from(csv));

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ isoDate: "2025-04-07", debit: 15000 });
  });

  test("skips rows with no movement and no readable date", async () => {
    const csv = [
      "Date,Description,Debit,Credit,Balance",
      "Statement of Account,,,,",
      "01/04/2025,Opening Balance,,,12500.00",
    ].join("\n");

    const { rows } = await parseCsvStatement(Buffer.from(csv));

    expect(rows).toEqual([]);
  });

  test("reads an ICICI export with INR column names", async () => {
    const csv = [
      "S No.,Value Date,Transaction Date,Cheque Number,Transaction Remarks,Withdrawal Amount (INR ),Deposit Amount (INR ),Balance (INR)",
      "1,01/04/2025,01/04/2025,,UPI/DR/123456789/ZOMATO/HDFC/4231,450.00,,12500.00",
    ].join("\n");

    const { rows } = await parseCsvStatement(Buffer.from(csv));

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ isoDate: "2025-04-01", debit: 450, balance: 12500 });
  });

  test("reads an Axis export with DR, CR and BAL headers", async () => {
    const csv = [
      "Tran Date,CHQNO,PARTICULARS,DR,CR,BAL",
      "05-04-2025,,UPI/P2M/998877/SWIGGY,450.00,,12500.00",
    ].join("\n");

    const { rows } = await parseCsvStatement(Buffer.from(csv));

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ isoDate: "2025-04-05", debit: 450 });
  });

  test("reads a Kotak export with one Amount column and a Dr/Cr flag", async () => {
    const csv = [
      "Sl. No.,Transaction Date,Description,Chq/Ref. No.,Amount,Dr / Cr,Closing Balance",
      "1,05/12/2026,UPI/P2M/123456789/SWIGGY,123456,450.00,DR,12500.00",
      '2,06/12/2026,NEFT CR-HDFC0000123-SALARY,789012,"55,000.00",CR,67500.00',
    ].join("\n");

    const { rows } = await parseCsvStatement(Buffer.from(csv));

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ isoDate: "2026-12-05", debit: 450, credit: 0 });
    expect(rows[1]).toMatchObject({ isoDate: "2026-12-06", debit: 0, credit: 55000 });
  });

  test("reads a Dr suffix inside a single amount cell", async () => {
    const csv = [
      "Date,Description,Amount,Balance",
      "05/12/2026,POS 4321XXXX5678 AMAZON,1200.00 Dr,12500.00",
    ].join("\n");

    const { rows } = await parseCsvStatement(Buffer.from(csv));

    expect(rows[0]).toMatchObject({ debit: 1200, credit: 0 });
  });

  test("appends a wrapped narration line to the row above", async () => {
    const csv = [
      "Date,Description,Debit,Credit,Balance",
      "01/04/2025,UPI/DR/123456789/ZOMATO,450.00,,12500.00",
      ",Order 1122 food,,,",
    ].join("\n");

    const { rows } = await parseCsvStatement(Buffer.from(csv));

    expect(rows).toHaveLength(1);
    expect(rows[0].narration).toMatch(/Order 1122 food/);
  });
});

describe("Bank of Baroda PDF parsing", () => {
  test("extracts dated rows, amounts and wrapped narrations", async () => {
    const { rows, pageCount } = await parsePdfStatement(
      readFixture("bob-statement.pdf"),
    );

    expect(pageCount).toBe(1);
    expect(rows).toHaveLength(3);

    expect(rows[0]).toMatchObject({
      isoDate: "2025-04-01",
      debit: 450,
      credit: 0,
      balance: 12500,
    });
    // The continuation line belongs to the row above it.
    expect(rows[0].narration).toMatch(/Order 1122 food/);

    expect(rows[1]).toMatchObject({ isoDate: "2025-04-03", credit: 55000 });
    expect(rows[2]).toMatchObject({ isoDate: "2025-04-05", debit: 2000 });
  });

  test("asks for the password of a locked PDF", async () => {
    await expect(
      parsePdfStatement(readFixture("bob-statement-locked.pdf")),
    ).rejects.toMatchObject({
      statusCode: 422,
      code: "PDF_PASSWORD_REQUIRED",
    });
  });

  test("rejects a wrong password with a stable code", async () => {
    await expect(
      parsePdfStatement(readFixture("bob-statement-locked.pdf"), {
        password: "not-the-password",
      }),
    ).rejects.toMatchObject({
      statusCode: 422,
      code: "INVALID_PDF_PASSWORD",
    });
  });

  test("unlocks a locked PDF with the correct password", async () => {
    const { rows } = await parsePdfStatement(
      readFixture("bob-statement-locked.pdf"),
      { password: "bobtest123" },
    );

    expect(rows).toHaveLength(3);
    expect(rows[0].debit).toBe(450);
  });

  test("reads a Dr line and a Cr line without a running balance", () => {
    const rows = parsePdfLines([
      "Date Particulars Chq/Ref No Withdrawal Deposit Balance",
      "02/05/2025 UPI/DR/555666777/SWIGGY/ICICI/9911 1,250.00",
      "04/05/2025 IMPS/CR/555666778/PAYMENT FROM RAHUL 3,000.00",
    ]);

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ debit: 1250, credit: 0 });
    expect(rows[1]).toMatchObject({ debit: 0, credit: 3000 });
  });

  test("reads an SBI style date with a Dr suffix", () => {
    const rows = parsePdfLines([
      "05 Dec 2026 UPI/DR/123456789/ZOMATO/HDFC/4231 450.00 Dr 12,500.00",
    ]);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      isoDate: "2026-12-05",
      debit: 450,
      credit: 0,
      balance: 12500,
    });
  });

  test("reads an Axis style Cr suffix", () => {
    const rows = parsePdfLines([
      "05/12/2026 IMPS/P2A/998877/RENT PAYMENT 1,200.00 Cr 45,000.00",
    ]);

    expect(rows[0]).toMatchObject({ debit: 0, credit: 1200, balance: 45000 });
  });

  test("drops a second value-date column from the narration", () => {
    const rows = parsePdfLines([
      "01/04/2025 01/04/2025 UPI/P2M/123456789/SWIGGY 450.00 12,500.00",
    ]);

    expect(rows[0].narration).toMatch(/^UPI/);
    expect(rows[0].narration).not.toMatch(/^01\/04\/2025/);
  });

  test("reads a Kotak style hyphenated UPI narration", () => {
    const rows = parsePdfLines([
      "05/12/2026 UPI-MERCHANT-123456789-ZOMATO 450.00 Dr 12,500.00",
    ]);

    expect(rows[0]).toMatchObject({ debit: 450 });
    expect(normalizer.extractMerchant(rows[0].narration)).toBe("Zomato");
  });
});

describe("Statement format detection", () => {
  test("uses the magic bytes, not only the MIME type", () => {
    expect(
      detectStatementKind({
        buffer: readFixture("bob-statement.pdf"),
        mimetype: "application/octet-stream",
        fileName: "statement.bin",
      }),
    ).toBe("pdf");

    expect(
      detectStatementKind({
        buffer: Buffer.from(BOB_CSV),
        mimetype: "text/plain",
        fileName: "statement.txt",
      }),
    ).toBe("csv");
  });

  test("rejects a binary file that is neither PDF nor text", () => {
    expect(
      detectStatementKind({
        buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        mimetype: "image/png",
        fileName: "screenshot.png",
      }),
    ).toBeNull();
  });
});

describe("Indian narration normaliser", () => {
  test.each([
    ["UPI/DR/123456789/ZOMATO/HDFC/4231", "UPI"],
    ["UPI/P2M/123456789/SWIGGY", "UPI"],
    ["UPI-MERCHANT-123456789-ZOMATO", "UPI"],
    ["UPI/GPay/998877/CAFE COFFEE DAY", "GPay"],
    ["PHONEPE/DR/112233/SWIGGY", "PhonePe"],
    ["PAYTM/DR/445566/BIGBASKET", "Paytm"],
    ["CRED/UPI/998877/CRED PAYMENT", "CRED"],
    ["IMPS/P2A/778899/RENT PAYMENT", "IMPS"],
    ["NEFT CR-HDFC0000123-SALARY APRIL", "NEFT"],
    ["RTGS/DR/998877/TATA MOTORS", "RTGS"],
    ["NACH DR-ICICI-1234567890-SIP MUTUAL FUND", "NACH/ECS"],
    ["ECS DR-HDFC0000123-LIC PREMIUM", "NACH/ECS"],
    ["ATM WDL CASH BOB ATM MUMBAI", "ATM Cash"],
    ["POS 4321XXXXXX1234 AMAZON PAY", "POS/Debit Card"],
    ["CHQ CLEARING 112233 SELF", "Cheque"],
    ["BY TRANSFER SELF", "Bank Transfer"],
  ])("detects %s as %s", (narration, expected) => {
    expect(normalizer.detectPaymentMode(narration)).toBe(expected);
  });

  test.each([
    ["UPI/DR/123456789/ZOMATO/HDFC/4231", "Zomato"],
    ["UPI/DR/1234567891/SWIGGY/UTIB/7788", "Swiggy"],
    ["UPI/P2M/123456789/SWIGGY", "Swiggy"],
    ["UPI-MERCHANT-123456789-ZOMATO", "Zomato"],
    ["UPI/P2A/998877/RAHUL SHARMA", "Rahul Sharma"],
    ["ATM WDL CASH BOB ATM MUMBAI", "Cash Withdrawal"],
    ["NEFT CR-HDFC0000123-SALARY APRIL", "Salary April"],
    ["NEFT*HDFC0000123*AMAZON PAY", "Amazon"],
  ])("extracts %s as %s", (narration, expected) => {
    expect(normalizer.extractMerchant(narration)).toBe(expected);
  });

  test("never returns a bank code or a reference number as the payee", () => {
    expect(normalizer.extractMerchant("UPI/DR/987654321/HDFC/4231")).toBe("");
    expect(normalizer.extractMerchant("IMPS/P2A/123456789")).toBe("IMPS");
  });

  test.each([
    ["UPI/DR/123456789/ZOMATO/HDFC/4231", "DEBIT", "Food & Dining"],
    ["POS 4321XXXXXX1234 AMAZON PAY", "DEBIT", "Shopping"],
    ["UPI/DR/998877/BESCOM ELECTRICITY", "DEBIT", "Bills & Utilities"],
    ["NEFT CR-HDFC0000123-SALARY APRIL", "CREDIT", "Salary/Income"],
    ["IMPS/P2A/778899/RENT PAYMENT", "DEBIT", "Transfers"],
    ["UPI/DR/998877/UNKNOWN VENDOR", "DEBIT", "Uncategorized"],
  ])("suggests a category for %s", (narration, type, expected) => {
    expect(
      normalizer.suggestCategory(
        narration,
        normalizer.extractMerchant(narration),
        type,
      ),
    ).toBe(expected);
  });

  test("builds a stable SHA-256 import hash", () => {
    const parts = {
      userId: "user-1",
      isoDate: "2025-04-01",
      type: "DEBIT",
      amount: 450,
      ref: "123456789",
      narration: "UPI/DR/123456789/ZOMATO/HDFC/4231",
    };

    const first = normalizer.buildImportHash(parts);
    const second = normalizer.buildImportHash({
      ...parts,
      narration: "UPI / DR / 123456789 / ZOMATO / HDFC / 4231",
    });

    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(first).toBe(second);
  });

  test("changes the hash when the amount, date, type or user changes", () => {
    const base = {
      userId: "user-1",
      isoDate: "2025-04-01",
      type: "DEBIT",
      amount: 450,
      ref: "123456789",
      narration: "UPI/DR/123456789/ZOMATO/HDFC/4231",
    };

    const hashes = new Set([
      normalizer.buildImportHash(base),
      normalizer.buildImportHash({ ...base, amount: 451 }),
      normalizer.buildImportHash({ ...base, isoDate: "2025-04-02" }),
      normalizer.buildImportHash({ ...base, type: "CREDIT" }),
      normalizer.buildImportHash({ ...base, userId: "user-2" }),
    ]);

    expect(hashes.size).toBe(5);
    expect(
      normalizer.buildImportHash({ ...base, amount: 450.0 }),
    ).toBe(normalizer.buildImportHash(base));
  });

  test("parses DD/MM/YYYY, DD-MM-YY, ISO and month-name dates", () => {
    expect(normalizer.toIsoDate(normalizer.parseStatementDate("01/04/2025"))).toBe(
      "2025-04-01",
    );
    expect(normalizer.toIsoDate(normalizer.parseStatementDate("15-12-24"))).toBe(
      "2024-12-15",
    );
    expect(normalizer.toIsoDate(normalizer.parseStatementDate("2025-07-09"))).toBe(
      "2025-07-09",
    );
    expect(normalizer.toIsoDate(normalizer.parseStatementDate("03-Apr-2025"))).toBe(
      "2025-04-03",
    );
    expect(normalizer.parseStatementDate("not a date")).toBeNull();
  });

  test("reads Indian money formats", () => {
    expect(normalizer.parseAmount("1,23,456.78")).toBe(123456.78);
    expect(normalizer.parseAmount("₹ 2,500.00 Dr")).toBe(-2500);
    expect(normalizer.parseAmount("(500.00)")).toBe(-500);
    expect(normalizer.parseAmount("")).toBe(0);
  });
});
