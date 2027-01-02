import { useState } from "react";
import { Copy, ExternalLink, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SectionHeader } from "@/components/admin/settings/SectionHeader";
import { toast } from "@/hooks/use-toast";
import { EMBED_PLATFORMS, developerMessage, type EmbedKind } from "@/lib/embed-snippets";
import { embedScriptUrl, installPageUrl, portalShareUrl, staffSignInUrl } from "@/lib/public-urls";
import { cn } from "@/lib/utils";

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast({ title: `${what} copied` });
  } catch {
    toast({ title: "Couldn't copy", description: "Select the text and copy it yourself.", variant: "destructive" });
  }
}

function LinkRow({ label, hint, url }: { label: string; hint: string; url: string }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
      <div className="min-w-0">
        <p className="text-sm font-medium">{label}</p>
        <p className="break-all font-mono text-xs text-muted-foreground">{url}</p>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      <div className="flex gap-2">
        <Button type="button" size="sm" variant="outline" aria-label={`Copy ${label}`} onClick={() => void copy(url, label)}>
          <Copy className="mr-1 h-3.5 w-3.5" /> Copy
        </Button>
        <Button asChild size="sm" variant="ghost">
          <a href={url} target="_blank" rel="noopener" aria-label={`Open ${label}`}>
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </Button>
      </div>
    </li>
  );
}

const KINDS: { id: EmbedKind; title: string; text: string }[] = [
  { id: "banner", title: "Banner", text: "A strip at the bottom of every page. Visitors can close it." },
  { id: "button", title: "Button", text: "A button exactly where you put it." },
];

/** Links to share, and code that puts the app on the ISP's own website. */
export function WebsiteInstallSection({ slug, ispName }: { slug?: string | null; ispName: string }) {
  const [platformId, setPlatformId] = useState("html");
  const [kind, setKind] = useState<EmbedKind>("banner");
  const [label, setLabel] = useState("");
  if (!slug) return null;

  const platform = EMBED_PLATFORMS.find((p) => p.id === platformId)!;
  const target = { scriptUrl: embedScriptUrl(slug), installUrl: installPageUrl(slug), kind, label };

  return (
    <article id="website" className="scroll-mt-24 rounded-xl border border-border bg-card p-6 shadow-xs">
      <SectionHeader icon={Smartphone} guide="website" title="Your app and your website" subtitle="Links to share, and code that adds an install button to your own website" />
      <ul className="mt-2 divide-y divide-border">
        <LinkRow label="Customer portal" hint="Customers sign in, pay and get help here." url={portalShareUrl(slug)} />
        <LinkRow label="Install page" hint="Installs your app on the customer's phone. Good for SMS and posters." url={target.installUrl} />
        <LinkRow label="Staff sign-in" hint="For your team, after they accept your invitation." url={staffSignInUrl(slug)} />
      </ul>

      <h3 className="mt-6 text-base font-semibold">Add it to your website</h3>
      <fieldset className="mt-3 grid gap-2 sm:grid-cols-2">
        <legend className="sr-only">What to add</legend>
        {KINDS.map((k) => (
          <label
            key={k.id}
            className={cn("flex cursor-pointer gap-3 rounded-lg border p-3", kind === k.id ? "border-primary bg-primary-soft" : "border-border")}
          >
            <input type="radio" name="embed-kind" className="mt-1" checked={kind === k.id} onChange={() => setKind(k.id)} />
            <span>
              <span className="block text-sm font-medium">{k.title}</span>
              <span className="block text-xs text-muted-foreground">{k.text}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {kind === "button" && (
        <div className="mt-3 max-w-xs">
          <Label htmlFor="embed-label">Words on the button</Label>
          <Input id="embed-label" maxLength={40} placeholder="Get the app" value={label} onChange={(e) => setLabel(e.target.value)} />
        </div>
      )}

      <p id="embed-built" className="mt-5 text-sm font-medium">
        What is your website built with?
      </p>
      <div role="group" aria-labelledby="embed-built" className="mt-2 flex flex-wrap gap-1.5">
        {EMBED_PLATFORMS.map((p) => (
          <button
            key={p.id}
            type="button"
            aria-pressed={p.id === platformId}
            onClick={() => setPlatformId(p.id)}
            className={cn(
              "rounded-md border px-2.5 py-1.5 text-sm",
              p.id === platformId ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-accent",
            )}
          >
            {p.name}
          </button>
        ))}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Not sure? Choose HTML and send it to whoever looks after your website.</p>

      <ol className="mt-4 list-decimal space-y-1 pl-5 text-sm">
        {platform.steps(kind).map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
      {platform.files(target).map((f) => (
        <div key={f.name} className="mt-4 overflow-hidden rounded-lg border border-border">
          <div className="flex items-center justify-between gap-2 border-b border-border bg-muted px-3 py-1.5">
            <span className="truncate font-mono text-xs">{f.name}</span>
            <Button type="button" size="sm" variant="ghost" aria-label={`Copy ${f.name}`} onClick={() => void copy(f.code, "Code")}>
              <Copy className="mr-1 h-3.5 w-3.5" /> Copy
            </Button>
          </div>
          <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed">{f.code}</pre>
        </div>
      ))}
      <Button type="button" variant="outline" className="mt-4" onClick={() => void copy(developerMessage(platform, target, ispName), "Message")}>
        <Copy className="mr-1.5 h-4 w-4" /> Copy as a message for my web developer
      </Button>
      <p className="mt-3 text-xs text-muted-foreground">
        Your name, logo and colour come from Branding. Change them there and your website follows within minutes; the code stays the same.
      </p>
    </article>
  );
}
