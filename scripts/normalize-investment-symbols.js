/**
 * One-off maintenance: holdings whose stored symbol is outside the Indian
 * listing contract.
 *
 * A holding is only priced when its symbol is an NSE/BSE ticker (.NS/.BO) or a
 * numeric MFAPI scheme code, so a row saved before that contract existed shows
 * as "price unavailable" with no way to tell a bad symbol from an answered
 * quote. This script finds those rows and, optionally, rewrites the symbol in
 * canonical form.
 *
 * It writes the `symbol` field only. Units, average cost, kind and the trade
 * ledger are never modified, so no rupee total or holding position can change.
 *
 * Usage:
 *   node scripts/normalize-investment-symbols.js                  # report only
 *   node scripts/normalize-investment-symbols.js --apply          # trim + uppercase
 *   node scripts/normalize-investment-symbols.js --apply --suffix # also add .NS/.BO
 *   node scripts/normalize-investment-symbols.js --suffix=BO      # probe BSE only
 *
 * --suffix only proposes a suffix for a candidate the market data layer prices
 * in rupees (NSE first, then BSE), so a missing suffix is never guessed. A
 * symbol that no probe answers is reported as unresolved and left for the user
 * to fix in the app, where the holding itself shows the reason.
 */
require("dotenv").config({ quiet: true });

const mongoose = require("mongoose");

const InvestmentModel = require("../src/modules/investments/models/InvestmentModel");
const market = require("../src/modules/investments/market-data.service");
const {
  isIndianListing,
} = require("../src/modules/investments/investment.validation");

const args = process.argv.slice(2);
const apply = args.includes("--apply");

const suffixArg = args.find(
  (arg) => arg === "--suffix" || arg.startsWith("--suffix="),
);
const suffixMode = suffixArg
  ? (suffixArg.split("=")[1] || "ANY").toUpperCase()
  : null;

const suffixChoices =
  !suffixMode || suffixMode === "ANY" ? ["NS", "BO"] : [suffixMode];

if (suffixMode && !["ANY", "NS", "BO"].includes(suffixMode)) {
  console.error("Use --suffix alone, --suffix=NS or --suffix=BO.");
  process.exit(1);
}

/** Same rupee-only rule the portfolio uses: a quote in any other currency is no price. */
const isRupeeQuote = (quote) =>
  String(quote?.currency ?? "")
    .trim()
    .toUpperCase() === "INR";

/**
 * Try the candidate listings in order and keep the first one the provider
 * prices in rupees. A failed request just moves on to the next suffix.
 */
const probeSuffix = async (kind, base) => {
  for (const suffix of suffixChoices) {
    const candidate = `${base}.${suffix}`;

    try {
      const quote = await market.quote({ kind, symbol: candidate });
      if (isRupeeQuote(quote)) return candidate;
    } catch {
      // Unreachable or unknown listing: try the next one.
    }
  }

  return null;
};

/**
 * Decide what to do with one holding. `proposed` is only filled when the
 * rewrite is safe; an empty proposal is a report for a human.
 */
const planFor = async (holding) => {
  const raw = String(holding.symbol ?? "");
  const trimmed = raw.trim();

  if (isIndianListing(holding.kind, trimmed)) {
    // A lower-case .ns suffix is still priced, but one canonical form keeps
    // stored rows comparable with what the API writes on update.
    const canonical =
      holding.kind === "FUND" ? trimmed : trimmed.toUpperCase();

    return canonical === raw
      ? { status: "ok" }
      : {
          status: "case",
          proposed: canonical,
          note: "case or surrounding whitespace differs",
        };
  }

  if (holding.kind === "FUND") {
    return {
      status: "unresolved",
      note: "not a numeric MFAPI scheme code; correct it in the app",
    };
  }

  const base = trimmed.toUpperCase();

  if (!suffixMode) {
    return {
      status: "unresolved",
      note: "missing or foreign suffix; rerun with --suffix to look up an Indian listing",
    };
  }

  // A foreign ticker can already carry its own market suffix (.L, .DE): drop it
  // before probing an Indian one.
  const bare = base.replace(/\.[A-Z]{1,3}$/, "");
  const probed = await probeSuffix(holding.kind, bare);

  if (probed) {
    return { status: "suffix", proposed: probed, note: "rupee quote verified" };
  }

  return {
    status: "unresolved",
    note: `no rupee quote for ${suffixChoices
      .map((suffix) => `${bare}.${suffix}`)
      .join(" or ")}`,
  };
};

const formatRow = ({ holding, plan }) =>
  [
    String(holding._id),
    String(holding.userID),
    holding.kind.padEnd(5),
    `"${holding.symbol}"`,
    plan.proposed ? `-> "${plan.proposed}"` : "",
    `[${plan.status}]`,
    plan.note || "",
  ]
    .filter(Boolean)
    .join("  ");

const main = async () => {
  const uri =
    process.env.MONGO_URI_E2E ||
    process.env.MONGO_URI_TEST ||
    process.env.MONGO_URI;

  if (!uri) {
    console.error("No Mongo connection string configured (MONGO_URI).");
    process.exit(1);
  }

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });

  const holdings = await InvestmentModel.find()
    .sort({ userID: 1, createdAt: 1 })
    .lean();

  const rows = [];

  for (const holding of holdings) {
    rows.push({ holding, plan: await planFor(holding) });
  }

  const needingWork = rows.filter((row) => row.plan.status !== "ok");

  console.log(
    `Scanned ${holdings.length} holding(s); ${needingWork.length} outside the canonical Indian-listing form.`,
  );

  for (const row of needingWork) console.log(`- ${formatRow(row)}`);

  const byStatus = needingWork.reduce((counts, row) => {
    counts[row.plan.status] = (counts[row.plan.status] || 0) + 1;
    return counts;
  }, {});

  if (needingWork.length > 0) {
    console.log(
      `Summary: ${Object.entries(byStatus)
        .map(([status, count]) => `${count} ${status}`)
        .join(", ")}.`,
    );
  }

  if (!apply) {
    if (needingWork.some((row) => row.plan.proposed)) {
      console.log("Nothing written. Rerun with --apply to save these symbols.");
    }

    await mongoose.disconnect();
    return;
  }

  let updated = 0;
  let conflicts = 0;
  let failed = 0;

  for (const row of needingWork) {
    const { proposed } = row.plan;

    if (!proposed || proposed === row.holding.symbol) continue;

    try {
      // Only `symbol` is written: units, average cost and the ledger stay put.
      await InvestmentModel.updateOne(
        { _id: row.holding._id },
        { $set: { symbol: proposed } },
      );
      updated += 1;
      console.log(`Updated ${row.holding._id}: "${row.holding.symbol}" -> "${proposed}"`);
    } catch (error) {
      if (error?.code === 11000) {
        conflicts += 1;
        console.log(
          `Skipped ${row.holding._id}: another holding already uses "${proposed}"`,
        );
      } else {
        failed += 1;
        console.log(`Failed ${row.holding._id}: ${error.message}`);
      }
    }
  }

  console.log(
    `Applied: ${updated} updated, ${conflicts} conflict(s), ${failed} failure(s), ${
      needingWork.length - updated - conflicts - failed
    } left for manual correction.`,
  );

  await mongoose.disconnect();
};

main().catch(async (error) => {
  console.error(error);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
