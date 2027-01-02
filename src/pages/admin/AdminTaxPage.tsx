import { TaxConsole } from "@/components/tax/TaxConsole";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { ispTax } from "@/lib/tax-api";
import NotFound from "@/pages/NotFound";

/** Finance → Tax invoices. Until NetPort opens it for this ISP it is a page that does not exist. */
export default function AdminTaxPage() {
  const { can } = useAdminPermissions();
  if (!can("tax.view")) return <NotFound />;
  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Tax invoices (eTIMS)</h1>
        <p className="text-sm text-muted-foreground">A KRA tax invoice for each payment your customers make.</p>
      </header>
      <TaxConsole client={ispTax} canManage={can("tax.manage")} />
    </div>
  );
}
