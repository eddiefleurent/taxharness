import type { StateCode } from "../core/schemas.js";
import type { StateModuleResolver } from "../core/state-types.js";
import type { FilingStateCode, StateModule } from "./types.js";

const STATE_LOADERS: Partial<Record<FilingStateCode, () => Promise<StateModule>>> = {
  AL: () => import("./jurisdictions/al.js").then((m) => m.AL_STATE_MODULE),
  AR: () => import("./jurisdictions/ar.js").then((m) => m.AR_STATE_MODULE),
  AZ: () => import("./jurisdictions/az.js").then((m) => m.AZ_STATE_MODULE),
  CA: () => import("./jurisdictions/ca.js").then((m) => m.CA_STATE_MODULE),
  CO: () => import("./jurisdictions/co.js").then((m) => m.CO_STATE_MODULE),
  CT: () => import("./jurisdictions/ct.js").then((m) => m.CT_STATE_MODULE),
  DC: () => import("./jurisdictions/dc.js").then((m) => m.DC_STATE_MODULE),
  DE: () => import("./jurisdictions/de.js").then((m) => m.DE_STATE_MODULE),
  GA: () => import("./jurisdictions/ga.js").then((m) => m.GA_STATE_MODULE),
  HI: () => import("./jurisdictions/hi.js").then((m) => m.HI_STATE_MODULE),
  IA: () => import("./jurisdictions/ia.js").then((m) => m.IA_STATE_MODULE),
  ID: () => import("./jurisdictions/id.js").then((m) => m.ID_STATE_MODULE),
  IL: () => import("./jurisdictions/il.js").then((m) => m.IL_STATE_MODULE),
  IN: () => import("./jurisdictions/in.js").then((m) => m.IN_STATE_MODULE),
  KS: () => import("./jurisdictions/ks.js").then((m) => m.KS_STATE_MODULE),
  KY: () => import("./jurisdictions/ky.js").then((m) => m.KY_STATE_MODULE),
  LA: () => import("./jurisdictions/la.js").then((m) => m.LA_STATE_MODULE),
  MA: () => import("./jurisdictions/ma.js").then((m) => m.MA_STATE_MODULE),
  MD: () => import("./jurisdictions/md.js").then((m) => m.MD_STATE_MODULE),
  ME: () => import("./jurisdictions/me.js").then((m) => m.ME_STATE_MODULE),
  MI: () => import("./jurisdictions/mi.js").then((m) => m.MI_STATE_MODULE),
  MN: () => import("./jurisdictions/mn.js").then((m) => m.MN_STATE_MODULE),
  MO: () => import("./jurisdictions/mo.js").then((m) => m.MO_STATE_MODULE),
  MS: () => import("./jurisdictions/ms.js").then((m) => m.MS_STATE_MODULE),
  MT: () => import("./jurisdictions/mt.js").then((m) => m.MT_STATE_MODULE),
  NC: () => import("./jurisdictions/nc.js").then((m) => m.NC_STATE_MODULE),
  ND: () => import("./jurisdictions/nd.js").then((m) => m.ND_STATE_MODULE),
  NE: () => import("./jurisdictions/ne.js").then((m) => m.NE_STATE_MODULE),
  NH: () => import("./jurisdictions/nh-interest-dividends.js").then((m) => m.NH_STATE_MODULE),
  NJ: () => import("./jurisdictions/nj.js").then((m) => m.NJ_STATE_MODULE),
  NM: () => import("./jurisdictions/nm.js").then((m) => m.NM_STATE_MODULE),
  NY: () => import("./jurisdictions/ny.js").then((m) => m.NY_STATE_MODULE),
  OH: () => import("./jurisdictions/oh.js").then((m) => m.OH_STATE_MODULE),
  OK: () => import("./jurisdictions/ok.js").then((m) => m.OK_STATE_MODULE),
  OR: () => import("./jurisdictions/or.js").then((m) => m.OR_STATE_MODULE),
  PA: () => import("./jurisdictions/pa.js").then((m) => m.PA_STATE_MODULE),
  RI: () => import("./jurisdictions/ri.js").then((m) => m.RI_STATE_MODULE),
  SC: () => import("./jurisdictions/sc.js").then((m) => m.SC_STATE_MODULE),
  UT: () => import("./jurisdictions/ut.js").then((m) => m.UT_STATE_MODULE),
  VA: () => import("./jurisdictions/va.js").then((m) => m.VA_STATE_MODULE),
  VT: () => import("./jurisdictions/vt.js").then((m) => m.VT_STATE_MODULE),
  WA: () => import("./jurisdictions/wa-capgains.js").then((m) => m.WA_STATE_MODULE),
  WI: () => import("./jurisdictions/wi.js").then((m) => m.WI_STATE_MODULE),
  WV: () => import("./jurisdictions/wv.js").then((m) => m.WV_STATE_MODULE),
};

const loadedModules = new Map<FilingStateCode, StateModule>();
let syncStateModuleResolver: StateModuleResolver | undefined;

export function registerSyncStateModuleResolver(resolver: StateModuleResolver): void {
  syncStateModuleResolver = resolver;
}

export function resolveRegisteredStateModule(code: FilingStateCode): StateModule | undefined {
  return loadedModules.get(code) ?? syncStateModuleResolver?.(code);
}

export function hasStateModuleLoader(code: StateCode): boolean {
  return code !== "none" && STATE_LOADERS[code] !== undefined;
}

export function getLoadedStateModule(code: StateCode): StateModule | undefined {
  return code === "none" ? undefined : loadedModules.get(code);
}

export async function loadStateModule(code: StateCode): Promise<StateModule | undefined> {
  if (code === "none") return undefined;
  const cached = loadedModules.get(code);
  if (cached) return cached;
  const loader = STATE_LOADERS[code];
  if (!loader) return undefined;
  const mod = await loader();
  loadedModules.set(code, mod);
  return mod;
}
