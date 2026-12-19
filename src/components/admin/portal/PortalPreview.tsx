import { useMemo } from "react";
import portalCss from "@/portal/portal.css?inline";
import { renderPortal } from "@/portal/render";
import type { Lang, PortalConfig, PortalTheme } from "@/portal/types";
import { cn } from "@/lib/utils";

export type PreviewDevice = "phone" | "tablet" | "laptop";

/** Real viewport sizes, scaled to fit: the portal's own CSS decides the layout, as on a device. */
const FRAMES: Record<PreviewDevice, { w: number; h: number; scale: number; label: string }> = {
  phone: { w: 375, h: 720, scale: 0.62, label: "Phone" },
  tablet: { w: 768, h: 1024, scale: 0.42, label: "Tablet" },
  laptop: { w: 1280, h: 800, scale: 0.36, label: "Laptop" },
};
export const PREVIEW_DEVICES = Object.entries(FRAMES).map(([id, f]) => ({ id: id as PreviewDevice, label: f.label }));

/**
 * The captive portal exactly as visitors will see it: the same renderer and stylesheet as the
 * portal bundle, in a sandboxed iframe (no scripts run; nothing can reach this page).
 */
export function PortalPreview({ theme, isp, packages, lang, device = "phone", className, title = "Portal preview" }: {
  theme: PortalTheme;
  isp: PortalConfig["isp"];
  packages: PortalConfig["packages"];
  lang?: Lang;
  device?: PreviewDevice;
  className?: string;
  title?: string;
}) {
  const f = FRAMES[device];
  const doc = useMemo(() => {
    const html = renderPortal({ lang: lang ?? theme.defaultLanguage, config: { isp, theme, packages, device: null, payments: { stk: true } }, screen: { name: "home" }, promo: "", routerError: null });
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${portalCss}</style></head><body>${html}</body></html>`;
  }, [theme, isp, packages, lang]);
  return (
    <div
      className={cn("overflow-hidden rounded-[18px] border-[6px] border-foreground/85 bg-background shadow-md", device === "laptop" && "rounded-md border-[5px]", className)}
      style={{ width: f.w * f.scale + 12, height: f.h * f.scale + 12 }}
    >
      <iframe
        title={title}
        sandbox=""
        srcDoc={doc}
        style={{ width: f.w, height: f.h, transform: `scale(${f.scale})`, transformOrigin: "0 0", border: 0, display: "block" }}
        tabIndex={-1}
      />
    </div>
  );
}
