import type { CustomerRouter, RouterAdapter, RouterAdapterResult } from "@/lib/router-types";

/** TP-Link Omada / EasyMesh adapter (mock). */
export const tplinkAdapter: RouterAdapter = {
  vendor: "tplink",
  async changeWifiPassword(router: CustomerRouter, newPassword: string): Promise<RouterAdapterResult> {
    await new Promise((r) => setTimeout(r, 700));
    if (newPassword.length < 8) return { ok: false, message: "TP-Link minimum is 8 characters." };
    return { ok: true, message: `SSID '${router.ssid}' password updated.` };
  },
  async rebootRouter(_router: CustomerRouter): Promise<RouterAdapterResult> {
    await new Promise((r) => setTimeout(r, 500));
    return { ok: true, message: "Reboot scheduled via Omada controller." };
  },
};
