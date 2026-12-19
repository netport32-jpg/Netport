import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Activity, ChevronDown, MessageCircle, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { UsagePanel } from "@/components/usage/UsagePanel";
import { relativeTime } from "@/lib/format";
import { inboxApi } from "@/lib/s9-api";

/** Usage, statement and support chats on the customer profile (§20, §23). Loads on demand. */
export function CustomerUsageSection({ customerId, accountNumber, canSeeChats }: { customerId: string; accountNumber: string; canSeeChats: boolean }) {
  const [open, setOpen] = useState(false);
  const chats = useQuery({ queryKey: ["inbox-customer", customerId], queryFn: () => inboxApi.forCustomer(customerId), enabled: canSeeChats });

  return (
    <section className="space-y-4">
      {canSeeChats && (chats.data?.length ?? 0) > 0 && (
        <div className="rounded-xl border border-border bg-card p-5 shadow-xs">
          <h2 className="text-lg font-semibold">Support chats</h2>
          <ul className="mt-3 divide-y divide-border">
            {chats.data!.map((c) => (
              <li key={c.id}>
                <Link to={`/admin/inbox/${c.id}`} className="flex items-center gap-3 py-2.5 text-sm hover:underline">
                  {c.channel === "whatsapp" ? <MessageCircle className="h-4 w-4 text-muted-foreground" /> : <Smartphone className="h-4 w-4 text-muted-foreground" />}
                  <span className="flex-1">{c.channel === "whatsapp" ? "WhatsApp" : "App"} · {relativeTime(c.lastMessageAt)}</span>
                  <StatusBadge status={c.status} label={c.status === "agent" ? "Assistant" : c.status === "waiting" ? "Needs a person" : c.status === "human" ? "With staff" : "Closed"} tone={c.status === "waiting" ? "warning" : c.status === "closed" ? "neutral" : "info"} />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="rounded-xl border border-border bg-card shadow-xs">
        <Button variant="ghost" className="flex h-auto w-full items-center justify-between rounded-xl px-5 py-4" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <span className="flex items-center gap-2 text-lg font-semibold"><Activity className="h-5 w-5 text-muted-foreground" />Usage & statement</span>
          <ChevronDown className={`h-5 w-5 transition-transform ${open ? "rotate-180" : ""}`} />
        </Button>
        {open && (
          <div className="border-t border-border p-4">
            <UsagePanel base={`/customers/${customerId}`} fileStem={accountNumber} />
          </div>
        )}
      </div>
    </section>
  );
}
