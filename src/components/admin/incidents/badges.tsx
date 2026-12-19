import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { STATUS_LABEL, type IncidentSeverity, type IncidentStatus } from "@/lib/incidents-api";

const STATUS_TONE: Record<IncidentStatus, StatusTone> = {
  suspected: "warning",
  confirmed: "danger",
  mitigating: "info",
  resolved: "success",
};
const SEVERITY_TONE: Record<IncidentSeverity, StatusTone> = { minor: "neutral", major: "warning", critical: "danger" };
const SEVERITY_LABEL: Record<IncidentSeverity, string> = { minor: "Minor", major: "Major", critical: "Critical" };

export function IncidentStatusBadge({ status }: { status: IncidentStatus }) {
  return <StatusBadge status={status} label={STATUS_LABEL[status]} tone={STATUS_TONE[status]} />;
}

export function SeverityBadge({ severity }: { severity: IncidentSeverity }) {
  return <StatusBadge status={severity} label={SEVERITY_LABEL[severity]} tone={SEVERITY_TONE[severity]} />;
}
