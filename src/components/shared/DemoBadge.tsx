import { StatusBadge } from "@/components/ui/status-badge";
import { useBranding } from "@/hooks/use-branding";

export const DemoBadge = () => <StatusBadge status="demo" label="Demo" tone="info" />;

/** On every page of a demo ISP, so nobody takes it for a real business. */
export function DemoBanner() {
  const { tenant } = useBranding();
  if (!tenant?.demo) return null;
  return (
    <p role="note" className="flex flex-wrap items-center justify-center gap-2 border-b border-info/30 bg-info-soft px-4 py-1.5 text-center text-sm">
      <DemoBadge /> This is a demo. Please don&apos;t pay real money here.
    </p>
  );
}
