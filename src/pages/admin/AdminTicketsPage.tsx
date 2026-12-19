/**
 * Legacy plain ticket queue — unused.
 * Routing in App.tsx mounts AdminSmartTicketsPage at /admin/tickets.
 * Kept so imports do not break if something still references this module.
 */
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { LifeBuoy } from "lucide-react";

export default function AdminTicketsPage() {
  return (
    <EmptyState
      variant="page"
      icon={LifeBuoy}
      title="Use Smart tickets"
      description="This legacy queue is unused. Categories, SLA, assign and bulk outage resolve live on the Smart tickets page."
      action={
        <Button asChild>
          <Link to="/admin/tickets">Open Smart tickets</Link>
        </Button>
      }
    />
  );
}
