import { Link } from "react-router-dom";
import { BookOpen, type LucideIcon } from "lucide-react";
import { SETTING_GUIDES, type SettingGuideKey } from "@/lib/setting-guides";
import { cn } from "@/lib/utils";

/** Opens the guide for one settings section. New tab: nothing half-filled is lost. */
export function GuideLink({ guide, about, className }: { guide: SettingGuideKey; about: string; className?: string }) {
  return (
    <Link
      to={`/admin/docs/${SETTING_GUIDES[guide]}`}
      target="_blank"
      aria-label={`How this works: ${about} (opens in a new tab)`}
      className={cn("inline-flex min-h-6 items-center gap-1 text-xs font-medium text-primary hover:underline", className)}
    >
      <BookOpen className="h-3.5 w-3.5" aria-hidden /> How this works
    </Link>
  );
}

/** Icon + title + one-line explanation at the top of a settings card. */
export function SectionHeader({
  icon: Icon,
  title,
  subtitle,
  guide,
}: {
  icon: LucideIcon;
  title: string;
  subtitle: string;
  guide: SettingGuideKey;
}) {
  return (
    <div className="mb-1 flex items-start gap-3">
      <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary">
        <Icon className="h-4 w-4" />
      </div>
      <div>
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="text-xs text-muted-foreground">{subtitle}</p>
        <GuideLink guide={guide} about={title} className="mt-1" />
      </div>
    </div>
  );
}
