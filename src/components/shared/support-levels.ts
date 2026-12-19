import type { SupportLevel } from "@/lib/s10-api";

/** What NetPort support may do (backend/src/support-access/support-access.rules.ts). */
export const SUPPORT_LEVELS: Record<SupportLevel, { label: string; short: string }> = {
  view: { label: "Look only", short: "look only" },
  fix: { label: "Look, and repair connections", short: "look and repair" },
};
