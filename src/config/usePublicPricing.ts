import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { DEFAULT_PRICING, type PublicPricing } from "@/config/pricing";

/** NetPort's prices as the owner set them; the usual prices until they load or if they can't. */
export function usePublicPricing(): PublicPricing {
  const { data } = useQuery({
    queryKey: ["public-pricing"],
    queryFn: () => api.get<Partial<PublicPricing>>("/public/pricing"),
    staleTime: 5 * 60_000,
    retry: 1,
  });
  return {
    pppoeRateKes: data?.pppoeRateKes ?? DEFAULT_PRICING.pppoeRateKes,
    hotspotPercentBps: data?.hotspotPercentBps ?? DEFAULT_PRICING.hotspotPercentBps,
    minimumKes: data?.minimumKes ?? DEFAULT_PRICING.minimumKes,
  };
}
