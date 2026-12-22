import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Skeleton } from "@/components/ui/skeleton";
import { LegalText } from "@/components/shared/LegalText";
import { BrandLogo } from "@/components/shared/BrandLogo";
import { useBranding } from "@/hooks/use-branding";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { legalApi } from "@/lib/legal-api";

/** /terms and /privacy on an ISP's portal: the documents the ISP wrote in Settings. */
export default function IspLegalPage({ doc }: { doc: "terms" | "privacy" }) {
  const { branding, tenant } = useBranding();
  const q = useQuery({ queryKey: ["public", "legal"], queryFn: legalApi.publicGet, retry: false, staleTime: 5 * 60_000 });
  const title = doc === "terms" ? "Terms of service" : "Privacy policy";
  const name = q.data?.ispName || branding?.appName || tenant?.name || "";
  const text = q.data ? (doc === "terms" ? q.data.terms : q.data.privacy) : "";
  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-4">
          <Link to="/" aria-label="Home"><BrandLogo tenantName={name || " "} logoUrl={branding?.logoUrl} /></Link>
          <nav className="flex gap-4 text-sm">
            <Link to={doc === "terms" ? "/privacy" : "/terms"} className="text-primary">{doc === "terms" ? "Privacy policy" : "Terms of service"}</Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {name && <p className="text-sm text-muted-foreground">{name}{q.data?.publishedAt && ` · last updated ${formatDate(q.data.publishedAt)}`}</p>}
        <div className="mt-6">
          {q.isLoading ? (
            <Skeleton className="h-64 w-full" />
          ) : q.error ? (
            <p className="text-sm text-danger">{errorMessage(q.error)}</p>
          ) : text ? (
            <LegalText text={text} />
          ) : (
            <p className="text-sm text-muted-foreground">{name || "This provider"} hasn't published its {title.toLowerCase()} yet. Contact them for a copy.</p>
          )}
        </div>
      </main>
    </div>
  );
}
