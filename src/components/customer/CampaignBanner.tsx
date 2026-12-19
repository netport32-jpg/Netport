import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ArrowRight, X, Megaphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/stores/auth";
import { useBranding } from "@/hooks/use-branding";
import { listMyCampaigns, trackCampaign } from "@/lib/portal-api";

function tint(color: string, alpha = 1): string {
  if (color.startsWith("#")) {
    if (alpha >= 1) return color;
    return `${color}${Math.round(alpha * 255).toString(16).padStart(2, "0")}`;
  }
  return alpha >= 1 ? `hsl(${color})` : `hsl(${color} / ${alpha})`;
}

/** Active campaign banner — impression / click / dismiss tracked when the feature flag is on. */
export function CampaignBanner() {
  const qc = useQueryClient();
  const session = useAuth((s) => s.session);
  const { flag } = useBranding();
  const enabled = !!session && flag("campaigns");
  const [hidden, setHidden] = useState<Set<string>>(new Set());

  const { data: campaigns } = useQuery({
    queryKey: ["my-campaigns"],
    queryFn: listMyCampaigns,
    enabled,
  });

  const impressionTracked = useRef<Set<string>>(new Set());
  const top = useMemo(() => (campaigns ?? []).find((c) => !hidden.has(c.id)), [campaigns, hidden]);

  useEffect(() => {
    if (!top || impressionTracked.current.has(top.id)) return;
    impressionTracked.current.add(top.id);
    trackCampaign(top.id, "impression").catch(() => undefined);
  }, [top]);

  if (!enabled || !top) return null;

  const handleClick = () => {
    trackCampaign(top.id, "click").catch(() => undefined);
  };

  const handleDismiss = (e: React.MouseEvent) => {
    e.preventDefault();
    setHidden((h) => new Set(h).add(top.id));
    trackCampaign(top.id, "dismiss")
      .then(() => qc.invalidateQueries({ queryKey: ["my-campaigns"] }))
      .catch(() => undefined);
  };

  const href = top.ctaHref?.trim() || null;
  const external = !!href && /^https:\/\//i.test(href);

  return (
    <section
      className="relative overflow-hidden rounded-xl border border-border p-5"
      style={{
        background: `linear-gradient(135deg, ${tint(top.accentColor, 0.14)}, transparent)`,
      }}
      aria-label="Offer"
    >
      <button
        type="button"
        onClick={handleDismiss}
        aria-label="Dismiss"
        className="absolute right-2 top-2 grid h-11 w-11 place-items-center rounded-lg text-muted-foreground hover:text-foreground"
      >
        <X className="h-4 w-4" />
      </button>
      <div className="flex items-start gap-3 pr-8">
        <span
          className="grid h-11 w-11 shrink-0 place-items-center rounded-lg"
          style={{ background: tint(top.accentColor, 0.22), color: tint(top.accentColor) }}
        >
          <Megaphone className="h-5 w-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="eyebrow" style={{ color: tint(top.accentColor) }}>
            Offer
          </p>
          <h3 className="mt-0.5 text-base font-semibold">{top.title}</h3>
          <p className="mt-1 text-sm text-muted-foreground">{top.description}</p>
        </div>
      </div>
      {href && (
        <div className="mt-4">
          <Button asChild size="lg" onClick={handleClick}>
            {external ? (
              <a href={href} target="_blank" rel="noreferrer">
                {top.ctaLabel} <ArrowRight className="ml-1 h-4 w-4" />
              </a>
            ) : (
              <Link to={href}>
                {top.ctaLabel} <ArrowRight className="ml-1 h-4 w-4" />
              </Link>
            )}
          </Button>
        </div>
      )}
    </section>
  );
}
