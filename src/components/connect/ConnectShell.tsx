import type { ReactNode } from "react";
import { Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { BrandLogo } from "@/components/shared/BrandLogo";
import { PoweredByNetPort } from "@/components/shared/PoweredByNetPort";
import { telHref } from "@/components/customer/helpers";
import { useIsp } from "@/components/connect/use-isp";
import { tenantQuery } from "@/lib/connect-api";

/** The ISP's own page: their logo, name and colour on top, their terms at the bottom. */
export function ConnectShell({ children }: { children: ReactNode }) {
  const { name, logoUrl } = useIsp();
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <div className="h-1.5 bg-primary" aria-hidden />
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex min-h-14 max-w-lg items-center px-4 py-2">
          {name && <BrandLogo tenantName={name} logoUrl={logoUrl} />}
        </div>
      </header>
      <main className="mx-auto w-full max-w-lg flex-1 space-y-6 px-4 py-6">{children}</main>
      <footer className="mx-auto w-full max-w-lg space-y-3 px-4 pb-8 pt-2 text-center text-sm text-muted-foreground">
        <LegalLinks className="flex justify-center gap-6" />
        <PoweredByNetPort />
      </footer>
    </div>
  );
}

/** Only the documents the ISP has published. New tab, so a half-filled form is kept. */
export function LegalLinks({ className }: { className?: string }) {
  const { legal } = useIsp();
  if (!legal?.hasPrivacy && !legal?.hasTerms) return null;
  const cls = "inline-flex min-h-11 items-center underline underline-offset-2 hover:text-foreground";
  return (
    <p className={className}>
      {legal.hasPrivacy && <a className={cls} href={`/privacy${tenantQuery()}`} target="_blank" rel="noreferrer">Privacy</a>}
      {legal.hasTerms && <a className={cls} href={`/terms${tenantQuery()}`} target="_blank" rel="noreferrer">Terms</a>}
    </p>
  );
}

/** "254712000111" the way people here write it: "0712 000 111". Anything else stays as the ISP typed it. */
const localPhone = (phone: string) => {
  const m = /^\+?254([17]\d{2})(\d{3})(\d{3})$/.exec(phone.replace(/[\s-]/g, ""));
  return m ? `0${m[1]} ${m[2]} ${m[3]}` : phone;
};

export function CallButton({ phone, name }: { phone: string | null; name: string }) {
  const href = telHref(phone);
  if (!href) return null;
  return (
    <Button asChild size="lg" variant="outline" className="h-auto min-h-11 w-full whitespace-normal py-2">
      <a href={href}>
        <Phone aria-hidden /> Call {name || "us"} on {localPhone(phone)}
      </a>
    </Button>
  );
}

/** A page that only has something to say: closed, expired, not found. */
export function Notice({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <section className="space-y-4 pt-4">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <div className="space-y-4 text-base text-muted-foreground">{children}</div>
    </section>
  );
}

export function LoadingBlocks() {
  return (
    <div className="space-y-4" role="status" aria-label="Loading">
      <Skeleton className="h-8 w-3/4" />
      <Skeleton className="h-5 w-full" />
      <Skeleton className="h-40 w-full rounded-xl" />
      <Skeleton className="h-40 w-full rounded-xl" />
    </div>
  );
}
