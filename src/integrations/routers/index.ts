/**
 * Router integration registry.
 * Pick the adapter to use based on the linked router vendor.
 *
 * To add a new vendor: implement the `RouterAdapter` contract and register
 * it in `ADAPTERS` below. No call-site changes required.
 */

import type { RouterAdapter, RouterVendor } from "@/lib/router-types";
import { mikrotikAdapter } from "./mikrotik.adapter";
import { tplinkAdapter } from "./tplink.adapter";
import { genericAdapter } from "./generic.adapter";

const ADAPTERS: Record<RouterVendor, RouterAdapter> = {
  mikrotik: mikrotikAdapter,
  tplink: tplinkAdapter,
  generic: genericAdapter,
  huawei: genericAdapter, // TODO: implement huawei.adapter.ts
  zte: genericAdapter,    // TODO: implement zte.adapter.ts
};

export function getRouterAdapter(vendor: RouterVendor): RouterAdapter {
  return ADAPTERS[vendor] ?? genericAdapter;
}
