import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { RotateCw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { errorMessage } from "@/lib/api";
import { infraApi, type CustomerDevice } from "@/lib/infra-api";
import { cn } from "@/lib/utils";

const STATUS: Record<CustomerDevice["status"], { label: string; dot: string }> = {
  online: { label: "Online", dot: "bg-success" },
  offline: { label: "Offline", dot: "bg-danger" },
  unknown: { label: "Not reporting", dot: "bg-muted-foreground" },
};

const HOW: Record<string, string> = {
  none: "Not managed",
  mikrotik_rest: "MikroTik API",
  tr069_genieacs: "TR-069 (GenieACS)",
};

/**
 * Network → Customer devices: the router or ONU at each customer's home. Devices managed over
 * TR-069 (GenieACS) or the MikroTik API can be restarted and have their Wi-Fi changed remotely.
 */
export default function AdminDevicesPage() {
  const { can } = useAdminPermissions();
  const canManage = can("network.manage");
  const [status, setStatus] = useState<CustomerDevice["status"] | "">("");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const { data, isLoading, error } = useQuery({
    queryKey: ["devices", status, q],
    queryFn: () => infraApi.devices({ status: status || undefined, search: q || undefined }),
    placeholderData: (p) => p,
  });
  const reboot = useMutation({
    mutationFn: infraApi.reboot,
    onSuccess: () => toast.success("Restart sent. The device should be back in about two minutes."),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const s = data?.summary ?? {};

  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Customer devices</h1>
        <p className="text-sm text-muted-foreground">
          Routers and ONUs at customers' homes. Managed devices (TR-069 or MikroTik API) can be restarted and have their Wi-Fi password changed from here or by the customer in the app.
        </p>
      </header>

      <div className="flex flex-wrap items-center gap-2">
        {(["", "online", "offline", "unknown"] as const).map((k) => (
          <button
            key={k || "all"}
            type="button"
            aria-pressed={status === k}
            onClick={() => setStatus(k)}
            className={cn("rounded-full border px-3 py-1.5 text-sm font-medium", status === k ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card hover:bg-muted")}
          >
            {k ? `${STATUS[k].label} · ${s[k] ?? 0}` : `All · ${(s.online ?? 0) + (s.offline ?? 0) + (s.unknown ?? 0)}`}
          </button>
        ))}
        <form className="ml-auto flex gap-2" onSubmit={(e) => (e.preventDefault(), setQ(search.trim()))}>
          <Input aria-label="Search devices" placeholder="Name, account, serial or model" value={search} onChange={(e) => setSearch(e.target.value)} className="w-64" />
          <Button type="submit" variant="outline"><Search className="h-4 w-4" aria-hidden /><span className="sr-only">Search</span></Button>
        </form>
      </div>

      {error && <p className="rounded-lg border border-danger/40 bg-danger-soft p-3 text-sm text-danger">{errorMessage(error)}</p>}
      {isLoading ? (
        <Skeleton className="h-80 w-full rounded-xl" />
      ) : !data?.data.length ? (
        <EmptyState
          title={q || status ? "No devices match" : "No customer devices yet"}
          description={q || status ? "Try another search." : "Add a customer's router from their profile (Customers → open a customer → Router). With TR-069, devices appear once GenieACS sees them."}
        />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5 font-medium">Customer</th>
                <th className="px-4 py-2.5 font-medium">Device</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium">Managed by</th>
                <th className="px-4 py-2.5 font-medium">Wi-Fi name</th>
                <th className="px-4 py-2.5"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {data.data.map((d) => (
                <tr key={d.id} className="border-b border-border/60 last:border-0">
                  <td className="px-4 py-3">
                    <Link to={`/admin/customers/${d.customerId}`} className="font-medium hover:underline">{d.customerName}</Link>
                    <div className="text-xs text-muted-foreground">{d.accountNumber}</div>
                  </td>
                  <td className="px-4 py-3">
                    {d.model || d.vendor}
                    <div className="text-xs text-muted-foreground">{d.serial || "No serial"}{d.firmware ? ` · fw ${d.firmware}` : ""}</div>
                  </td>
                  <td className="px-4 py-3">
                    <span className="inline-flex items-center gap-1.5">
                      <span className={cn("h-2 w-2 rounded-full", STATUS[d.status].dot)} aria-hidden />
                      {STATUS[d.status].label}
                    </span>
                    {d.lastSeenAt && <div className="text-xs text-muted-foreground">seen {new Date(d.lastSeenAt).toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" })}</div>}
                  </td>
                  <td className="px-4 py-3">{HOW[d.adapter] ?? d.adapter}</td>
                  <td className="px-4 py-3">{d.ssid || "—"}</td>
                  <td className="px-4 py-3 text-right">
                    {canManage && d.selfServiceSupported && (
                      <Button variant="outline" size="sm" disabled={reboot.isPending} onClick={() => window.confirm(`Restart ${d.customerName}'s device? Their internet drops for about two minutes.`) && reboot.mutate(d.customerId)}>
                        <RotateCw className="mr-1.5 h-4 w-4" aria-hidden />Restart
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        TR-069 needs a GenieACS server (see the go-live guide). Without it, devices are still listed for reference, but can't be controlled remotely.
      </p>
    </div>
  );
}
