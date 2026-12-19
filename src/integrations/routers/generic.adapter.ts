import type { CustomerRouter, RouterAdapter, RouterAdapterResult } from "@/lib/router-types";

/**
 * Generic fall-back adapter. Used when an ISP hasn't wired a vendor-specific
 * API. Performs the change inside our portal (CPE config staged in DB and
 * pushed via TR-069 ACS / SNMP later).
 *
 * NOTE: In production this would call the configured ACS / orchestrator.
 * Here we simulate with a delay + always-success.
 */
export const genericAdapter: RouterAdapter = {
  vendor: "generic",
  async changeWifiPassword(_router: CustomerRouter, _newPassword: string): Promise<RouterAdapterResult> {
    await new Promise((r) => setTimeout(r, 600));
    return { ok: true, message: "Password queued for next router check-in." };
  },
  async rebootRouter(_router: CustomerRouter): Promise<RouterAdapterResult> {
    await new Promise((r) => setTimeout(r, 400));
    return { ok: true, message: "Reboot command queued." };
  },
};
