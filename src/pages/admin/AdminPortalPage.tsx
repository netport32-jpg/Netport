import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Pencil, Plus, Star, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PortalPreview } from "@/components/admin/portal/PortalPreview";
import { ThemeEditor, themeProblems } from "@/components/admin/portal/ThemeEditor";
import { adminApi } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";
import { portalThemesApi, type PortalTemplate, type PortalTheme, type SavedTheme } from "@/lib/hotspot-api";
import { validityOf } from "@/lib/packages";
import { toast } from "@/hooks/use-toast";
import type { PortalConfig } from "@/portal/types";

const INHERIT = "inherit";
/** Shown in previews until the ISP has hotspot packages of their own. */
const SAMPLE_PACKAGES: PortalConfig["packages"] = [
  { id: "s1", name: "1 Hour", price: 10, speedMbps: 5, validity: { unit: "hours", value: 1 } },
  { id: "s2", name: "Day pass", price: 50, speedMbps: 5, validity: { unit: "days", value: 1 }, isPopular: true },
  { id: "s3", name: "Week", price: 250, speedMbps: 10, validity: { unit: "days", value: 7 }, deviceLimit: 2 },
];

type Draft = { id: string | null; name: string; theme: PortalTheme };

/** Captive portal designs (MASTER_PLAN §30.1): templates, the editor, and where each is used. */
export default function AdminPortalPage() {
  const qc = useQueryClient();
  const overview = useQuery({ queryKey: ["admin", "portal-themes"], queryFn: portalThemesApi.overview });
  const settings = useQuery({ queryKey: ["admin", "settings"], queryFn: adminApi.getSettings });
  const plans = useQuery({ queryKey: ["admin", "plans"], queryFn: adminApi.listPlans });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [deleting, setDeleting] = useState<SavedTheme | null>(null);

  const isp: PortalConfig["isp"] = useMemo(() => {
    const s = settings.data;
    return { name: s?.appName || s?.ispName || "Your Wi-Fi", logoUrl: s?.logoUrl || null, supportPhone: s?.supportPhone || null, whatsappNumber: s?.whatsappNumber || null };
  }, [settings.data]);
  const packages: PortalConfig["packages"] = useMemo(() => {
    const real = (plans.data ?? [])
      .filter((p) => p.kind === "hotspot" && p.isActive !== false)
      .map((p) => ({ id: p.id, name: p.name, price: p.price, speedMbps: p.speedMbps, uploadMbps: p.uploadMbps, validity: validityOf(p), deviceLimit: p.deviceLimit, badge: p.badge, isPopular: p.isPopular }));
    return real.length ? real : SAMPLE_PACKAGES;
  }, [plans.data]);

  const refresh = () => qc.invalidateQueries({ queryKey: ["admin", "portal-themes"] });
  const fail = (title: string) => (e: unknown) => toast({ title, description: errorMessage(e), variant: "destructive" });

  const save = useMutation({
    mutationFn: (d: Draft) => (d.id ? portalThemesApi.update(d.id, { name: d.name.trim(), theme: d.theme }) : portalThemesApi.create({ name: d.name.trim(), theme: d.theme })),
    onSuccess: (t) => {
      toast({ title: draft?.id ? "Design saved" : t.isDefault ? "Design saved and live on all hotspots" : "Design saved" });
      setDraft(null);
      refresh();
    },
    onError: fail("Couldn't save design"),
  });
  const makeDefault = useMutation({ mutationFn: portalThemesApi.makeDefault, onSuccess: () => { toast({ title: "Default design changed" }); refresh(); }, onError: fail("Couldn't change default") });
  const remove = useMutation({ mutationFn: portalThemesApi.remove, onSuccess: () => { toast({ title: "Design deleted" }); setDeleting(null); refresh(); }, onError: fail("Couldn't delete") });
  const assign = useMutation({
    mutationFn: (a: { scope: "site" | "nas"; targetId: string; themeId: string | null }) => portalThemesApi.assign(a.scope, a.targetId, a.themeId),
    onSuccess: refresh,
    onError: fail("Couldn't change the design"),
  });

  const data = overview.data;
  const themes = data?.themes ?? [];
  const defaultTheme = themes.find((t) => t.isDefault);
  const assigned = (scope: "site" | "nas", id: string) => data?.assignments.find((a) => a.scope === scope && a.targetId === id)?.themeId ?? INHERIT;
  const siteName = (id: string | null) => data?.sites.find((s) => s.id === id)?.name;
  const startFrom = (tpl: PortalTemplate) => setDraft({ id: null, name: themes.length ? `${tpl.label} design` : "Main design", theme: structuredClone(tpl.theme) });
  const problems = draft ? themeProblems(draft.theme) : [];

  if (overview.isLoading) return <div className="space-y-4"><Skeleton className="h-8 w-64" /><Skeleton className="h-72 w-full" /></div>;
  if (overview.isError) return <p className="text-destructive">Couldn't load portal designs: {errorMessage(overview.error)}</p>;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Wi-Fi portal</h1>
          <p className="text-sm text-muted-foreground max-w-2xl">
            The page people see when they join your hotspot: they pick a package, pay with M-Pesa and connect automatically. Design it once; use different designs per site or router.
          </p>
        </div>
      </div>

      {themes.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Your designs</h2>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {themes.map((t) => (
              <article key={t.id} className="rounded-lg border bg-card p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-medium truncate">{t.name}</h3>
                  {t.isDefault && <Badge variant="secondary"><Star className="mr-1 h-3 w-3" /> Default</Badge>}
                </div>
                <PortalPreview theme={t.theme} isp={isp} packages={packages} className="mx-auto" title={`${t.name} preview`} />
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => setDraft({ id: t.id, name: t.name, theme: structuredClone(t.theme) })}><Pencil className="mr-1 h-4 w-4" /> Edit</Button>
                  {!t.isDefault && <Button size="sm" variant="outline" disabled={makeDefault.isPending} onClick={() => makeDefault.mutate(t.id)}>Make default</Button>}
                  <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setDeleting(t)} aria-label={`Delete ${t.name}`}><Trash2 className="h-4 w-4" /></Button>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{themes.length ? "Start a new design" : "Pick a starting point"}</h2>
        {!themes.length && <p className="text-sm text-muted-foreground">Until you save a design, your hotspots use Clean with your Branding name and logo.</p>}
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {data!.templates.map((tpl) => (
            <article key={tpl.id} className="rounded-lg border bg-card p-4 space-y-3">
              <div>
                <h3 className="font-medium">{tpl.label}</h3>
                <p className="text-sm text-muted-foreground">{tpl.description}</p>
              </div>
              <PortalPreview theme={tpl.theme} isp={isp} packages={packages} className="mx-auto" title={`${tpl.label} template preview`} />
              <Button size="sm" onClick={() => startFrom(tpl)}><Plus className="mr-1 h-4 w-4" /> Use {tpl.label}</Button>
            </article>
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <div>
          <h2 className="text-lg font-semibold">Where each design is used</h2>
          <p className="text-sm text-muted-foreground">
            A router uses its own design, else its site's, else the default{defaultTheme ? ` (${defaultTheme.name})` : " (Clean)"}.
          </p>
        </div>
        {data!.sites.length === 0 && data!.routers.length === 0 ? (
          <p className="text-sm text-muted-foreground">Add a hotspot router under Routers to choose its design here.</p>
        ) : (
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow><TableHead>Site or router</TableHead><TableHead className="w-64">Design</TableHead><TableHead className="w-24" /></TableRow>
              </TableHeader>
              <TableBody>
                {[...data!.sites.map((s) => ({ scope: "site" as const, id: s.id, name: s.name, sub: "Site" })), ...data!.routers.map((r) => ({ scope: "nas" as const, id: r.id, name: r.name, sub: siteName(r.siteId) ? `Router · ${siteName(r.siteId)}` : "Router" }))].map((row) => (
                  <TableRow key={`${row.scope}:${row.id}`}>
                    <TableCell><span className="font-medium">{row.name}</span><span className="block text-xs text-muted-foreground">{row.sub}</span></TableCell>
                    <TableCell>
                      <Select value={assigned(row.scope, row.id)} onValueChange={(v) => assign.mutate({ scope: row.scope, targetId: row.id, themeId: v === INHERIT ? null : v })} disabled={assign.isPending}>
                        <SelectTrigger aria-label={`Design for ${row.name}`}><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value={INHERIT}>{row.scope === "nas" ? "Same as site / default" : "Default"}</SelectItem>
                          {themes.map((t) => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell>
                      {row.scope === "nas" && (
                        <Button asChild size="sm" variant="ghost"><a href={`/hotspot/${row.id}`} target="_blank" rel="noopener"><ExternalLink className="mr-1 h-4 w-4" /> Open</a></Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      <Dialog open={!!draft} onOpenChange={(o) => !o && setDraft(null)}>
        <DialogContent className="max-w-6xl max-h-[92vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{draft?.id ? "Edit design" : "New design"}</DialogTitle>
            <DialogDescription>Changes show in the preview as you go. Saved designs go live on the next page load.</DialogDescription>
          </DialogHeader>
          {draft && (
            <ThemeEditor
              name={draft.name}
              theme={draft.theme}
              templates={data!.templates}
              isp={isp}
              packages={packages}
              onChange={(theme) => setDraft({ ...draft, theme })}
              onNameChange={(name) => setDraft({ ...draft, name })}
            />
          )}
          <DialogFooter className="items-center gap-3 sm:justify-between">
            <p className="text-sm text-destructive" role="status">{problems[0] ?? (draft && draft.name.trim().length < 2 ? "Give the design a name." : "")}</p>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setDraft(null)}>Cancel</Button>
              <Button disabled={!draft || problems.length > 0 || draft.name.trim().length < 2 || save.isPending} onClick={() => draft && save.mutate(draft)}>
                {save.isPending ? "Saving…" : "Save design"}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{deleting?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              Sites and routers using it fall back to {deleting?.isDefault ? "the built-in Clean design" : "the default design"}. This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={() => deleting && remove.mutate(deleting.id)}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
