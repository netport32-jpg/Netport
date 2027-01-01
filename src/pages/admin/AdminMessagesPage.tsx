import { useSearchParams } from "react-router-dom";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { MessageList } from "@/components/admin/messages/MessageList";
import { MessageSettings } from "@/components/admin/messages/MessageSettings";
import { WalletBar } from "@/components/admin/messages/Wallet";
import { WalletEntries } from "@/components/admin/messages/WalletEntries";
import { useCheckoutReturn } from "@/components/admin/billing/useCheckoutReturn";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";

/** Messages: what was sent, what did not arrive, what it cost, and how it is sent. */
export default function AdminMessagesPage() {
  const { can } = useAdminPermissions();
  useCheckoutReturn();
  const [params, setParams] = useSearchParams();
  const money = can("messages.wallet");
  const setup = money || can("messages.gateways");
  const tabs = [
    { id: "sent", label: "Sent messages" },
    { id: "problems", label: "Not delivered" },
    ...(money ? [{ id: "money", label: "Top-ups and charges" }] : []),
    ...(setup ? [{ id: "settings", label: "Settings" }] : []),
  ];
  const tab = tabs.find((t) => t.id === params.get("tab"))?.id ?? "sent";
  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Messages</h1>
        <p className="text-sm text-muted-foreground">Every SMS and email sent to your customers, whether it arrived, and what it cost.</p>
      </header>
      {money && <WalletBar />}
      <Tabs value={tab} onValueChange={(t) => setParams((p) => { p.set("tab", t); return p; }, { replace: true })}>
        <div className="overflow-x-auto">
          <TabsList>{tabs.map((t) => <TabsTrigger key={t.id} value={t.id}>{t.label}</TabsTrigger>)}</TabsList>
        </div>
        <TabsContent value="sent" className="mt-4"><MessageList /></TabsContent>
        <TabsContent value="problems" className="mt-4"><MessageList problems /></TabsContent>
        {money && <TabsContent value="money" className="mt-4"><WalletEntries /></TabsContent>}
        {setup && <TabsContent value="settings" className="mt-4"><MessageSettings /></TabsContent>}
      </Tabs>
    </div>
  );
}
