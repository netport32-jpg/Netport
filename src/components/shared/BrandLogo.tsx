import { cn } from "@/lib/utils";

interface BrandLogoProps {
  className?: string;
  variant?: "light" | "dark";
  showWordmark?: boolean;
  /** When set (tenant portal), show ISP name / logo instead of NetPort. */
  tenantName?: string | null;
  logoUrl?: string | null;
  /** For places whose background doesn't follow the theme. */
  wordmarkClassName?: string;
}

/** The NetPort mark: a "P" port with a yellow link light. Sized by font-size via `className`. */
export function BrandMark({ className, inverted = false }: { className?: string; inverted?: boolean }) {
  return (
    <svg viewBox="0 0 32 32" fill="none" aria-hidden="true" className={cn("h-8 w-8 shrink-0", className)}>
      <rect width="32" height="32" rx="6" fill={inverted ? "#FFFFFF" : "#14171A"} />
      <path
        d="M11 23.5V8.5h5.5a5.25 5.25 0 0 1 0 10.5H11"
        stroke={inverted ? "#14171A" : "#FFFFFF"}
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="22" cy="23.25" r="2.25" fill="#FFD500" />
    </svg>
  );
}

export function BrandLogo({
  className,
  variant = "dark",
  showWordmark = true,
  tenantName,
  logoUrl,
  wordmarkClassName,
}: BrandLogoProps) {
  if (logoUrl) {
    return (
      <span className={cn("inline-flex items-center gap-2.5", className)}>
        <img src={logoUrl} alt="" className="h-8 w-auto max-w-[160px] object-contain" />
        {showWordmark && tenantName && (
          <span
            className={cn(
              "text-[1.0625rem] font-semibold tracking-[-0.02em]",
              variant === "light" ? "text-background" : "text-foreground",
            )}
          >
            {tenantName}
          </span>
        )}
      </span>
    );
  }

  if (tenantName) {
    return (
      <span className={cn("inline-flex items-center gap-2.5", className)}>
        <span
          className={cn(
            "grid h-8 w-8 place-items-center rounded-lg text-sm font-bold",
            variant === "light" ? "bg-background text-foreground" : "bg-primary text-primary-foreground",
          )}
        >
          {tenantName.slice(0, 1).toUpperCase()}
        </span>
        {showWordmark && (
          <span
            className={cn(
              "text-[1.0625rem] font-semibold tracking-[-0.02em]",
              variant === "light" ? "text-background" : "text-foreground",
            )}
          >
            {tenantName}
          </span>
        )}
      </span>
    );
  }

  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <BrandMark inverted={variant === "light"} />
      {showWordmark && (
        <span
          className={cn(
            "text-[1.0625rem] font-semibold tracking-[-0.02em]",
            variant === "light" ? "text-background" : "text-foreground",
            wordmarkClassName,
          )}
        >
          NetPort
        </span>
      )}
    </span>
  );
}
