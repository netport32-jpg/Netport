import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, currentTenantSlug, getPublicTenant, rememberTenantSlug } from "@/lib/api";
import { applyBranding, clearBranding } from "@/lib/branding";
import { applyBrandFonts, clearBrandFonts } from "@/lib/brand-fonts";
import { detectHostContext, isTenantSurface } from "@/lib/tenant-host";
import { useAuth } from "@/stores/auth";
import type { PublicTenant, TenantAuthSettings, TenantFeatures, TenantFlag } from "@/lib/types";

const DEFAULT_AUTH: TenantAuthSettings = {
  passwordLogin: true,
  otpLogin: false,
  identifiers: { phone: true, email: true, accountNumber: true },
  allowSmsPasswordReset: true,
};

/**
 * Loads the active tenant's branding and applies it (CSS vars, document title).
 * Signed-in staff/subscribers read their own tenant; anonymous visitors resolve via
 * subdomain / custom domain (X-Tenant-Host) / localhost ?tenant. Platform owners and
 * the NetPort marketing apex have no tenant, so nothing is applied.
 */
export function useBranding() {
  const session = useAuth((s) => s.session);
  const signedInTenant = session && session.role !== "platform_owner" ? session.tenant?.slug : null;
  const hostCtx = detectHostContext();
  const onTenantSurface = isTenantSurface(hostCtx);
  const slug = signedInTenant ?? (session?.role === "platform_owner" ? null : currentTenantSlug());
  const needsPublicFetch =
    !signedInTenant && session?.role !== "platform_owner" && (!!slug || hostCtx.kind === "custom_domain");

  const { data, isLoading, isError, error } = useQuery<PublicTenant>({
    queryKey: [
      "tenant",
      "branding",
      signedInTenant ? "session" : "public",
      slug ?? (hostCtx.kind === "custom_domain" ? hostCtx.hostname : null),
    ],
    queryFn: async () => {
      if (signedInTenant) return api.get<PublicTenant>("/tenant/branding");
      const profile = await getPublicTenant();
      if (profile.tenant?.slug) rememberTenantSlug(profile.tenant.slug);
      return profile;
    },
    enabled: !!signedInTenant || needsPublicFetch,
    // Coming back to the app picks up what the ISP changed (speed test link, switches) after a minute.
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    retry: false,
  });

  const noTenant = !signedInTenant && !needsPublicFetch;
  useEffect(() => {
    if (noTenant) {
      clearBrandFonts();
      return clearBranding();
    }
    if (!data) return;
    applyBranding({
      primaryColor: data.branding.primaryColor,
      appName: data.branding.appName,
      logoUrl: data.branding.logoUrl,
    });
    void applyBrandFonts({ body: data.branding.fontBody, heading: data.branding.fontHeading });
  }, [data, noTenant]);

  return {
    isLoading: onTenantSurface && isLoading,
    isError,
    error,
    tenantKnown: !!slug || !!data?.tenant?.slug,
    onTenantSurface,
    hostContext: hostCtx,
    tenant: data?.tenant ?? null,
    branding: data?.branding,
    features: data?.features,
    legal: data?.legal,
    auth: data?.auth
      ? {
          ...DEFAULT_AUTH,
          ...data.auth,
          identifiers: { ...DEFAULT_AUTH.identifiers, ...data.auth.identifiers },
        }
      : DEFAULT_AUTH,
    flag: (key: TenantFlag) => data?.features?.[key] ?? false,
  };
}
