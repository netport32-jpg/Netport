import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, TabletSmartphone } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/api";
import { androidAppApi } from "@/lib/s9-api";
import { toast } from "@/hooks/use-toast";
import { SectionHeader } from "./SectionHeader";

const KEY = ["admin", "android-app"];

/** The ISP's own Android app (§9.1, TWA). NetPort builds it; these details tie it to the portal. */
export function AndroidAppSection() {
  const qc = useQueryClient();
  const { data, error, isLoading } = useQuery({ queryKey: KEY, queryFn: androidAppApi.get });
  const [packageName, setPackageName] = useState("");
  const [fingerprints, setFingerprints] = useState("");
  const [apkUrl, setApkUrl] = useState("");

  useEffect(() => {
    if (!data) return;
    setPackageName(data.packageName ?? data.suggestedPackageName);
    setFingerprints(data.certFingerprints.join("\n"));
    setApkUrl(data.apkUrl ?? "");
  }, [data]);

  const save = useMutation({
    mutationFn: () =>
      androidAppApi.save({
        packageName: packageName.trim(),
        certFingerprints: fingerprints.split(/[\s,]+/).filter(Boolean),
        apkUrl: apkUrl.trim() || null,
      }),
    onSuccess: (d) => {
      qc.setQueryData(KEY, d);
      toast({ title: "Android app details saved" });
    },
    onError: (e) => toast({ title: "Couldn't save the app details", description: errorMessage(e), variant: "destructive" }),
  });

  return (
    <article className="rounded-xl border border-border bg-card p-6 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <SectionHeader icon={TabletSmartphone} guide="android" title="Android app" subtitle="Your portal as an app with your name, colour and logo" />
        {data?.configured && (
          <Badge variant={data.assetLinksReady ? "default" : "secondary"}>
            {data.assetLinksReady ? <><CheckCircle2 className="mr-1 h-3 w-3" />Linked to your portal</> : "Signing key needed"}
          </Badge>
        )}
      </div>

      {isLoading ? (
        <Skeleton className="mt-4 h-40 w-full" />
      ) : error || !data ? (
        <p className="mt-4 text-sm text-danger">{errorMessage(error, "Couldn't load the app details.")}</p>
      ) : (
        <form
          className="mt-4 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <p className="text-sm text-muted-foreground">
            Save a package name, then ask NetPort support to build the app. They give you the signing fingerprint and the download link to paste here.
            {data.versionCode ? ` Current version: 1.${data.versionCode}. Changing your name, colour or logo calls for a new build.` : ""}
          </p>
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="android-package">Package name</Label>
              <Input id="android-package" value={packageName} onChange={(e) => setPackageName(e.target.value)} placeholder={data.suggestedPackageName} disabled={!!data.apkUrl} />
              <p className="text-xs text-muted-foreground">{data.apkUrl ? "Fixed, because the app has been published." : "It can't change once the app is published."}</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="android-apk">Download link (optional)</Label>
              <Input id="android-apk" type="url" value={apkUrl} onChange={(e) => setApkUrl(e.target.value)} placeholder="https://…" />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="android-fingerprints">Signing fingerprints (SHA-256, one per line)</Label>
            <Textarea id="android-fingerprints" rows={2} className="font-mono text-xs" value={fingerprints} onChange={(e) => setFingerprints(e.target.value)} placeholder="AA:BB:CC:…" />
            <p className="text-xs text-muted-foreground">Without it the app still works, but shows a browser address bar. On Google Play, also add Play's own app signing key.</p>
          </div>
          {!data.host && <p className="text-sm text-warning">The app can be built only once your portal is on a public address.</p>}
          <div className="flex justify-end">
            <Button type="submit" disabled={save.isPending || !packageName.trim()}>
              {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save
            </Button>
          </div>
        </form>
      )}
    </article>
  );
}
