export type BrokerDialect =
  "fidelity" | "schwab" | "vanguard" | "robinhood" | "robinhood_crypto" | "ibkr" | "etrade" | "coinbase" | "kraken" | "generic";

export type ReportingBoxLetter = "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H" | "I" | "J" | "K" | "L";

export interface CapitalColumns {
  description: number;
  symbol: number;
  assetName: number;
  cusip: number;
  accountId: number;
  accountType: number;
  broker: number;
  quantity: number;
  acquired: number;
  sold: number;
  proceeds: number;
  proceedsIsNet: boolean;
  basis: number;
  fee: number;
  wash: number;
  marketDiscount: number;
  term: number;
  transactionType: number;
  covered: number;
  box: number;
  noncovered: number;
  brokerReported: number;
  nonBroker: number;
  codes: number;
  adjustment: number;
  gain: number;
  box4FedWithheld: number;
  state: number;
  box16StateWithholding: number;
  state2: number;
  box16StateWithholding2: number;
  splitGains: boolean;
  ibkrRowType: number;
  has1099DaHeaders: boolean;
  has1099DaFormHeaders: boolean;
  crypto: boolean;
}
