// Briques visuelles de la V2 (Aeronova) : en-tête de page, indicateurs,
// avatar, pastille de statut, états vides et squelettes de chargement.
import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";

// ------------------------------------------------------------------
// En-tête de page
// ------------------------------------------------------------------
export function PageHeader({
  title,
  description,
  actions,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn("flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between", className)}
    >
      <div className="min-w-0">
        <h1 className="text-[1.65rem] leading-tight md:text-[2rem] font-semibold tracking-[-0.02em] text-navy">
          {title}
        </h1>
        {description && (
          <p className="mt-1 text-sm md:text-[0.95rem] text-muted-foreground max-w-prose">
            {description}
          </p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}

// ------------------------------------------------------------------
// Indicateur chiffré. `tone` colore le filet gauche, pas toute la carte.
// ------------------------------------------------------------------
const TONES = {
  neutral: "before:bg-border",
  gold: "before:bg-gold",
  success: "before:bg-success",
  warning: "before:bg-warning",
  danger: "before:bg-destructive",
  conge: "before:bg-conge",
  info: "before:bg-info",
} as const;
export type Tone = keyof typeof TONES;

export function Metric({
  label,
  value,
  hint,
  tone = "neutral",
  icon: Icon,
  onClick,
  active,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  tone?: Tone;
  icon?: LucideIcon;
  onClick?: () => void;
  active?: boolean;
  className?: string;
}) {
  const Comp = onClick ? "button" : "div";
  return (
    <Comp
      type={onClick ? "button" : undefined}
      onClick={onClick}
      className={cn(
        "relative overflow-hidden rounded-xl border bg-card px-4 py-3.5 text-left",
        "before:absolute before:left-0 before:top-3 before:bottom-3 before:w-[3px] before:rounded-r",
        TONES[tone],
        onClick && "transition-colors hover:border-navy/25",
        active && "border-navy/40 ring-1 ring-navy/20",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2 text-[0.8rem] text-muted-foreground">
        <span className="truncate">{label}</span>
        {Icon && <Icon className="w-4 h-4 shrink-0 opacity-70" />}
      </div>
      <div className="mt-1 text-2xl font-semibold tabular tracking-tight text-navy">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
    </Comp>
  );
}

// ------------------------------------------------------------------
// Carte de section (titre + contenu), plus sobre que Card
// ------------------------------------------------------------------
export function Panel({
  title,
  description,
  actions,
  children,
  className,
  bodyClassName,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={cn("rounded-2xl border bg-card", className)}>
      {(title || actions) && (
        <header className="flex flex-wrap items-start justify-between gap-3 px-4 pt-4 sm:px-5 sm:pt-5">
          <div className="min-w-0">
            {title && <h2 className="text-[1.02rem] font-semibold text-navy">{title}</h2>}
            {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
          </div>
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={cn("p-4 sm:p-5", (title || actions) && "pt-3 sm:pt-4", bodyClassName)}>
        {children}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------
// Avatar : photo ou initiales sur marine, anneau doré optionnel, point de statut
// ------------------------------------------------------------------
const AV_SIZES = {
  xs: "w-7 h-7 text-[10px]",
  sm: "w-9 h-9 text-xs",
  md: "w-11 h-11 text-sm",
  lg: "w-16 h-16 text-lg",
  xl: "w-20 h-20 text-xl",
};
const DOT = {
  present: "bg-success",
  retard: "bg-warning",
  absent: "bg-destructive",
  conge: "bg-conge",
  pause: "bg-info",
  parti: "bg-muted-foreground",
} as const;
export type PresenceDot = keyof typeof DOT;

export function UserAvatar({
  user,
  size = "sm",
  ring,
  status,
  className,
}: {
  user:
    | {
        nom?: string | null;
        prenom?: string | null;
        photo_url?: string | null;
        email?: string | null;
      }
    | null
    | undefined;
  size?: keyof typeof AV_SIZES;
  ring?: boolean;
  status?: PresenceDot | null;
  className?: string;
}) {
  const ini =
    `${(user?.prenom ?? "").trim()[0] ?? ""}${(user?.nom ?? "").trim()[0] ?? ""}`.toUpperCase() ||
    (user?.email ?? "?")[0]?.toUpperCase();
  return (
    <span className={cn("relative inline-flex shrink-0", className)}>
      <span
        className={cn(
          "inline-flex items-center justify-center overflow-hidden rounded-full font-semibold",
          "bg-gradient-to-br from-[#22395a] to-[#13233a] text-[#efe3c6]",
          ring && "ring-2 ring-gold ring-offset-2 ring-offset-card",
          AV_SIZES[size],
        )}
      >
        {user?.photo_url ? (
          <img src={user.photo_url} alt="" className="h-full w-full object-cover" loading="lazy" />
        ) : (
          ini
        )}
      </span>
      {status && (
        <span
          className={cn(
            "absolute -bottom-0.5 -right-0.5 rounded-full border-2 border-card",
            size === "lg" || size === "xl" ? "w-4 h-4" : "w-3 h-3",
            DOT[status],
          )}
        />
      )}
    </span>
  );
}

// ------------------------------------------------------------------
// Pastille de statut de journée
// ------------------------------------------------------------------
const PILL: Record<string, { label: string; cls: string }> = {
  present: { label: "Présent", cls: "bg-success/10 text-success" },
  retard: { label: "En retard", cls: "bg-warning/15 text-[#8a5f0f]" },
  absent: { label: "Absent", cls: "bg-destructive/10 text-destructive" },
  absent_justifie: { label: "Absent", cls: "bg-info/10 text-info" },
  conge: { label: "Congé", cls: "bg-conge/10 text-conge" },
  ferie: { label: "Férié", cls: "bg-ferie/10 text-ferie" },
  pause: { label: "En pause", cls: "bg-info/10 text-info" },
  parti: { label: "Parti", cls: "bg-muted text-muted-foreground" },
  attendu: { label: "Pas encore arrivé", cls: "bg-muted text-muted-foreground" },
  en_attente: { label: "En attente", cls: "bg-gold-soft text-gold-deep" },
  approuve: { label: "Approuvée", cls: "bg-success/10 text-success" },
  refuse: { label: "Refusée", cls: "bg-destructive/10 text-destructive" },
  annule: { label: "Annulée", cls: "bg-muted text-muted-foreground" },
};
export function StatusPill({
  statut,
  label,
  className,
}: {
  statut: string;
  label?: string;
  className?: string;
}) {
  const p = PILL[statut] ?? { label: statut, cls: "bg-muted text-muted-foreground" };
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium whitespace-nowrap",
        p.cls,
        className,
      )}
    >
      {label ?? p.label}
    </span>
  );
}

// ------------------------------------------------------------------
// État vide : dit quoi faire ensuite
// ------------------------------------------------------------------
export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
}: {
  icon?: LucideIcon;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
      {Icon && (
        <span className="mb-1 inline-flex h-11 w-11 items-center justify-center rounded-full bg-gold-soft text-gold-deep">
          <Icon className="h-5 w-5" />
        </span>
      )}
      <div className="font-medium text-navy">{title}</div>
      {children && <div className="max-w-sm text-sm text-muted-foreground">{children}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

// ------------------------------------------------------------------
// Squelettes
// ------------------------------------------------------------------
export function PageSkeleton({ metrics = 4, rows = 5 }: { metrics?: number; rows?: number }) {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Chargement">
      <div className="space-y-2">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      {metrics > 0 && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {Array.from({ length: metrics }).map((_, i) => (
            <Skeleton key={i} className="h-[86px] rounded-xl" />
          ))}
        </div>
      )}
      <div className="rounded-2xl border bg-card p-5 space-y-3">
        {Array.from({ length: rows }).map((_, i) => (
          <Skeleton key={i} className="h-12 rounded-lg" />
        ))}
      </div>
    </div>
  );
}

export function RowsSkeleton({ rows = 4, className }: { rows?: number; className?: string }) {
  return (
    <div className={cn("space-y-2", className)} aria-busy="true">
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-14 rounded-lg" />
      ))}
    </div>
  );
}
