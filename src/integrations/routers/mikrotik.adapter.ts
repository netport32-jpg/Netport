import type { CustomerRouter, RouterAdapter, RouterAdapterResult } from "@/lib/router-types";

/**
 * MikroTik RouterOS adapter (mock).
 * Real impl: POST /rest/interface/wireless/security-profiles/set
 *  with HTTPS basic auth on managementIp.
 */
export const mikrotikAdapter: RouterAdapter = {
  vendor: "mikrotik",
  async changeWifiPassword(router: CustomerRouter, newPassword: string): Promise<RouterAdapterResult> {
    await new Promise((r) => setTimeout(r, 750));
    if (newPassword.length < 8) return { ok: false, message: "MikroTik requires at least 8 characters." };
    return { ok: true, message: `Wi-Fi password updated on ${router.model}.` };
  },
  async rebootRouter(_router: CustomerRouter): Promise<RouterAdapterResult> {
    await new Promise((r) => setTimeout(r, 500));
    return { ok: true, message: "Reboot command sent (/system/reboot)." };
  },
};
