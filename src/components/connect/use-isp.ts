import { useBranding } from "@/hooks/use-branding";

/** The ISP these pages belong to. `name` is empty until it is known; it is never NetPort's own. */
export function useIsp() {
  const { branding, tenant, legal, isLoading } = useBranding();
  const appName = branding?.appName && branding.appName !== "NetPort" ? branding.appName : "";
  return {
    isLoading,
    found: !!tenant,
    name: appName || tenant?.name || "",
    logoUrl: branding?.logoUrl || null,
    supportPhone: branding?.supportPhone || null,
    legal,
  };
}
