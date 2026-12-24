import { ACQUIRED_ALIASES, BASIS_ALIASES, FEE_ALIASES, PROCEEDS_ALIASES, SOLD_ALIASES } from "./broker-dialect-aliases.js";
import {
  CRYPTO_HEADERS,
  DA_FORM_HEADERS,
  DA_SPECIFIC_HEADERS,
  NET_PROCEEDS_HEADERS,
  normalizeHeader,
  WASH_DOLLAR_ALIASES,
} from "./broker-dialect-headers.js";
import type { CapitalColumns } from "./broker-dialect-types.js";

const DESCRIPTION_ALIASES = [
  "description",
  "descriptionofproperty",
  "1adescriptionofproperty",
  "securitydescription",
  "securityname",
  "investmentname",
  "descriptionofsecurity",
  "1bnameofdigitalasset",
  "digitalassetname",
  "assetname",
  "security",
  "asset",
  "cryptocurrency",
  "digitalasset",
  "1acodefordigitalasset",
  "digitalassetcode",
  "symbol",
  "ticker",
  "tickerorcusip",
  "symbolcusip",
  "symbolcusipnumber",
  "cusip",
  "name",
] as const;

export const DESCRIPTION_HEADER_SET = new Set<string>(DESCRIPTION_ALIASES);
export const PROCEEDS_HEADER_SET = new Set<string>(PROCEEDS_ALIASES);
export const BASIS_HEADER_SET = new Set<string>(BASIS_ALIASES);

export function columnsFor(row: string[]): CapitalColumns {
  const headers = row.map(normalizeHeader);
  const col = (...aliases: string[]): number => {
    for (const alias of aliases) {
      const index = headers.indexOf(alias);
      if (index !== -1) return index;
    }
    return -1;
  };
  const washDollar = col(...WASH_DOLLAR_ALIASES);
  const washGeneric = headers.findIndex((h, idx) => h === "washsale" && !/\?\s*$/.test(row[idx] ?? ""));
  const proceeds = col(...PROCEEDS_ALIASES);
  const has1099DaHeaders = headers.some((h) => DA_SPECIFIC_HEADERS.has(h));
  const has1099DaFormHeaders = headers.some((h) => DA_FORM_HEADERS.has(h));
  const currencyAsset =
    headers.includes("currency") && (headers.includes("datereceived") || headers.includes("datedisposed")) ? ["currency"] : [];
  const ibkrRowType = row.length >= 4 && normalizeHeader(row[0] ?? "") !== "" && headers[1] === "header" ? 1 : -1;

  return {
    description: col(...DESCRIPTION_ALIASES, ...currencyAsset),
    symbol: col("symbol", "ticker", "1acodefordigitalasset", "1acode", "digitalassetcode", "asset", "cryptocurrency", ...currencyAsset),
    assetName: col("1bnameofdigitalasset", "1bname", "digitalassetname", "assetname", "securityname", "investmentname"),
    cusip: col("cusip", "cusipnumber"),
    accountId: col("account", "accountid", "accountnumber", "accountno", "accountname", "clientaccountid"),
    accountType: col("accounttype", "registrationtype"),
    quantity: col(
      "quantity",
      "qty",
      "shares",
      "numberofshares",
      "units",
      "numberofunits",
      "1cnumberofunits",
      "quantitysold",
      "sharessold",
      "unitssold",
      "quantitytransacted",
    ),
    acquired: col(...ACQUIRED_ALIASES),
    sold: col(...SOLD_ALIASES),
    proceeds,
    proceedsIsNet: proceeds >= 0 && NET_PROCEEDS_HEADERS.has(headers[proceeds] ?? ""),
    basis: col(...BASIS_ALIASES),
    fee: col(...FEE_ALIASES),
    wash: washDollar >= 0 ? washDollar : washGeneric,
    term: col(
      "term",
      "holdingperiod",
      "gainlossterm",
      "gainlosstype",
      "taxterm",
      "capitalgainsstatus",
      "shortlongterm",
      "shorttermlongterm",
      "shortorlongterm",
      "holdingperiodterm",
      "termtype",
      "termshortlong",
      "gainlossclassification",
      "type",
    ),
    transactionType: col("transactiontype", "transactioncategory", "activitytype", "recordtype", "action", "eventtype", "type"),
    covered: col(
      "covered",
      "coveredstatus",
      "coveragestatus",
      "coveragetype",
      "coverednoncovered",
      "coveredlot",
      "basiscovers",
      "basisreported",
      "basisreportedtoirs",
      "2basisreportedtoirs",
      "basisreportedtoirs2",
      "costbasisreportedtoirs",
      "reportedtoirs",
      "taxreportingstatus",
      "irsreportingstatus",
      "costbasissource",
      "basissource",
    ),
    box: col(
      "box",
      "8949box",
      "form8949box",
      "8949code",
      "form8949code",
      "8949category",
      "form8949category",
      "reportingcategory",
      "reportingbox",
      "form8949reportingbox",
      "1099bbox",
      "1099bcategory",
      "1099breportingcategory",
      "form1099bbox",
      "1099dabox",
      "1099dacategory",
      "form1099dabox",
    ),
    noncovered: col("noncovered", "noncoveredsecurity", "5noncoveredsecurity", "5noncovered", "noncoveredlot", "isnoncovered"),
    codes: col(
      "codes",
      "code",
      "adjustmentcodes",
      "adjustmentcode",
      "adjustmentscode",
      "washsalecode",
      "codesifany",
      "1fcodes",
      "1fcode",
      "fcodes",
      "fcode",
      "fcodesfrominstructions",
      "f",
    ),
    adjustment: col(
      "amountofadjustment",
      "adjustmentamount",
      "amountofadjustments",
      "adjustmentsamount",
      "totaladjustments",
      "form8949adjustment",
      "adjustment",
      "adjustments",
      "1gadjustment",
      "gadjustment",
      "gamountofadjustment",
      "gamountofadjustmenttogainorloss",
      "adjustmenttogainorloss",
      "g",
    ),
    gain: col(
      "gainloss",
      "gainlossusd",
      "gainorloss",
      "gainorlossusd",
      "realizedgainloss",
      "realizedgainlossusd",
      "adjustedgainloss",
      "adjgainloss",
      "netgainloss",
      "netgainlossusd",
      "totalgainloss",
      "totalrealizedgainloss",
      "realizedpl",
      "realizedgl",
      "fifopnlrealized",
      "gainslosses",
      "1hgainorloss",
      "gainlossamount",
      "hgainorloss",
      "gainloss1h",
      "1hgainloss",
    ),
    splitGains: col("shorttermgainloss") >= 0 && col("longtermgainloss") >= 0,
    ibkrRowType,
    has1099DaHeaders,
    has1099DaFormHeaders,
    crypto: has1099DaHeaders || currencyAsset.length > 0 || headers.some((h) => CRYPTO_HEADERS.has(h)),
  };
}
