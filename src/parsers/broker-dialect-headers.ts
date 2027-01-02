export const normalizeHeader = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, "");

export const ACCOUNT_ID_HEADERS = ["accountnumber", "accountno", "clientaccountid", "accountid"] as const;

export const NET_PROCEEDS_1D_HEADERS = ["1dnetproceeds", "netproceeds1d", "netproceedsbox1d"] as const;

export const NET_PROCEEDS_1F_HEADERS = ["1fnetproceeds", "netproceeds1f", "netproceedsbox1f"] as const;

export const NET_PROCEEDS_GENERIC_HEADERS = [
  "netproceeds",
  "netproceedsusd",
  "netproceedscurrency",
  "netsaleproceeds",
  "netsalesproceeds",
  "netproceedsfromsale",
  "proceedsnet",
  "proceedsnetoffees",
  "proceedsnetofcommissions",
  "proceedsnetofcommission",
  "proceedsafterfees",
  "proceedsaftercommissions",
  "proceedsaftercommission",
  "proceedsnetoffeesandcommissions",
  "proceedsnetofcommissionsandfees",
  "netproceedsafterfees",
  "netproceedsaftercommissions",
  "netproceedsaftercommission",
  "netproceedsafterfeesandcommissions",
  "netproceedsnetoffees",
  "netproceedsnetofcommissions",
  "netamount",
  "netamountusd",
  "netproceedsreceived",
] as const;

export const NET_PROCEEDS_TOTAL_HEADERS = ["totalnetproceeds"] as const;

const NET_PROCEEDS_HEADER_LIST = [
  ...NET_PROCEEDS_1D_HEADERS,
  ...NET_PROCEEDS_1F_HEADERS,
  ...NET_PROCEEDS_GENERIC_HEADERS,
  ...NET_PROCEEDS_TOTAL_HEADERS,
] as const;

export const NET_PROCEEDS_HEADERS = new Set<string>(NET_PROCEEDS_HEADER_LIST);

export const DA_FORM_HEADERS = new Set([
  "1acodefordigitalasset",
  "1bnameofdigitalasset",
  "1cnumberofunits",
  "1ddateacquired",
  "1edatesoldordisposed",
  "1edatesoldordisposedof",
  "1edatesold",
  "1fproceeds",
  "1fproceedsusd",
  "proceedsusd1f",
  "1gcostorotherbasis",
  "1gcostbasis",
  "1gcostorotherbasisusd",
  "costbasisusd1g",
  "1iwashsalelossdisallowed",
  "2basisreportedtoirs",
  "basisreportedtoirs2",
  "box2basisreportedtoirs",
  "2checkifbasisreportedtoirs",
  "6gainorloss",
  "box6gainorloss",
  "9noncoveredsecurity",
  "9noncovered",
  "box9noncoveredsecurity",
  "9checkifdigitalassetisanoncoveredsecurity",
  "1099dabox",
  "1099dacategory",
  "form1099dabox",
]);

export const DA_SPECIFIC_HEADERS = new Set([...DA_FORM_HEADERS, "digitalasset", "digitalassetcode", "digitalassetname", "costbasissource"]);

export const CRYPTO_HEADERS = new Set([
  "asset",
  "assetname",
  "cryptocurrency",
  "digitalasset",
  "digitalassetcode",
  "digitalassetname",
  "wallet",
  "txhash",
  "txid",
  "networkfee",
  "networkfeeusd",
]);

export const WASH_DOLLAR_ALIASES = [
  "washsaledisallowed",
  "washsaledisallowedusd",
  "washsaledisallowedloss",
  "washsalelossdisallowed",
  "washsalelossdisallowedusd",
  "1gwashsalelossdisallowed",
  "1gwashsaledisallowed",
  "washsaledisallowed1g",
  "1gwashsaleloss",
  "1gwashsale",
  "gwashsalelossdisallowed",
  "1iwashsalelossdisallowed",
  "1iwashsaledisallowed",
  "washsaledisallowed1i",
  "1iwashsaleloss",
  "1iwashsale",
  "disallowedloss",
  "deferredloss",
  "washsaleadjustment",
  "washsaleloss",
  "washsaleamount",
  "washsaleusd",
  "washsales",
] as const;
