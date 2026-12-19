import { Building2, ClipboardList, ExternalLink, UserPlus } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { SITE } from "@/config/site";

type Props = {
  onCreateTenant: () => void;
  signupCount?: number;
};

/** First-run checklist when the platform has zero ISP tenants. */
export function OperatorChecklist({ onCreateTenant, signupCount = 0 }: Props) {
  return (
    <div className="rounded-xl border border-border/60 bg-card p-5 md:p-6">
      <div className="flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-surface-sunken text-muted-foreground">
          <ClipboardList className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold">Bootstrap NetPort</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            No ISP workspaces yet. Create the first tenant yourself, or wait for an ISP to finish{" "}
            <Link to={SITE.routes.signup} className="font-medium text-primary underline-offset-2 hover:underline">
              {SITE.routes.signup}
            </Link>
            .
            {signupCount > 0 ? ` ${signupCount} signup(s) this month.` : null}
          </p>
        </div>
      </div>

      <ol className="mt-5 space-y-3">
        <li className="flex flex-col gap-2 rounded-lg border border-border/60 px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2">
            <Building2 className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
            <div>
              <p className="text-sm font-medium">1. Provision the first ISP</p>
              <p className="text-xs text-muted-foreground">Starts a trial and emails the owner an invite.</p>
            </div>
          </div>
          <Button size="sm" onClick={onCreateTenant}>Create tenant</Button>
        </li>
        <li className="flex flex-col gap-2 rounded-lg border border-border/60 px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2">
            <ExternalLink className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
            <div>
              <p className="text-sm font-medium">2. Or share the public signup</p>
              <p className="text-xs text-muted-foreground">ISPs self-serve at {SITE.routes.signup}.</p>
            </div>
          </div>
          <Button size="sm" variant="outline" asChild>
            <Link to={SITE.routes.signup} target="_blank" rel="noreferrer">Open signup</Link>
          </Button>
        </li>
        <li className="flex items-start gap-2 rounded-lg border border-dashed border-border/60 px-3 py-3">
          <UserPlus className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
          <div>
            <p className="text-sm font-medium">3. Invite another platform owner</p>
            <p className="text-xs text-muted-foreground">Use Overview → Platform owners when you are ready.</p>
          </div>
        </li>
      </ol>
    </div>
  );
}
