// La journée comme une trajectoire : de l'heure de début à l'heure de fin
// (08:00 → 17:00), avec les points d'arrivée, de pause et de sortie, et un
// repère « maintenant » pendant la journée. Version complète (tableau de bord
// employé) et version compacte (calendrier équipe).
import { cn } from "@/lib/utils";

type T = string | null | undefined;

const toMin = (t: T) => {
  if (!t) return null;
  const [h, m] = t.split(":").map(Number);
  return h * 60 + (m || 0);
};
const fmt = (t: T) => (t ? t.slice(0, 5) : "—");

export interface DayTrackProps {
  arrivee?: T;
  debutPause?: T;
  finPause?: T;
  sortie?: T;
  /** Début / fin de journée de référence (horaire du jour) */
  debut?: string;
  fin?: string;
  /** Heure actuelle "HH:MM" si la journée est en cours */
  maintenant?: string | null;
  compact?: boolean;
  className?: string;
}

export function DayTrack({
  arrivee,
  debutPause,
  finPause,
  sortie,
  debut = "08:00",
  fin = "17:00",
  maintenant,
  compact,
  className,
}: DayTrackProps) {
  // Fenêtre affichée : une heure de marge autour de l'horaire, élargie si besoin
  const ref0 = toMin(debut)!;
  const ref1 = toMin(fin)!;
  const pts = [toMin(arrivee), toMin(sortie), toMin(maintenant)].filter(
    (x): x is number => x !== null,
  );
  const lo = Math.min(ref0 - 60, ...pts);
  const hi = Math.max(ref1 + 60, ...pts);
  const pct = (m: number) => ((m - lo) / (hi - lo)) * 100;

  const a = toMin(arrivee);
  const s = toMin(sortie);
  const p0 = toMin(debutPause);
  const p1 = toMin(finPause);
  const now = toMin(maintenant);
  const finTrace = s ?? (now !== null && a !== null ? Math.max(now, a) : null);

  return (
    <div
      className={cn("relative select-none", compact ? "h-3" : "pt-7 pb-8", className)}
      aria-hidden={compact}
    >
      {/* Plage de référence (horaire du jour) */}
      <div
        className={cn("relative rounded-full bg-[#e9edf2]", compact ? "h-1.5 top-[3px]" : "h-2")}
      >
        <div
          className="absolute inset-y-0 rounded-full bg-[#dde3ea]"
          style={{ left: `${pct(ref0)}%`, width: `${pct(ref1) - pct(ref0)}%` }}
        />
        {/* Trajet réel */}
        {a !== null && finTrace !== null && (
          <div
            className="absolute inset-y-0 rounded-full bg-gradient-to-r from-navy to-[#2a4468]"
            style={{ left: `${pct(a)}%`, width: `${Math.max(pct(finTrace) - pct(a), 0.8)}%` }}
          />
        )}
        {/* Pause */}
        {p0 !== null && (
          <div
            className="absolute inset-y-0 bg-gold/70"
            style={{
              left: `${pct(p0)}%`,
              width: `${Math.max(pct(p1 ?? now ?? p0) - pct(p0), 0.6)}%`,
            }}
          />
        )}
        {/* Débordements (heures sup. potentielles) */}
        {a !== null && a < ref0 && (
          <div
            className="absolute inset-y-0 rounded-l-full bg-gold"
            style={{ left: `${pct(a)}%`, width: `${pct(ref0) - pct(a)}%` }}
          />
        )}
        {s !== null && s > ref1 && (
          <div
            className="absolute inset-y-0 rounded-r-full bg-gold"
            style={{ left: `${pct(ref1)}%`, width: `${pct(s) - pct(ref1)}%` }}
          />
        )}
      </div>

      {!compact && (
        <>
          {/* Repères de l'horaire */}
          <Tick at={pct(ref0)} label={debut} position="bottom" muted />
          <Tick at={pct(ref1)} label={fin} position="bottom" muted />
          {/* Points */}
          {a !== null && <Waypoint at={pct(a)} label={`Arrivée ${fmt(arrivee)}`} />}
          {p0 !== null && (
            <Waypoint
              at={pct(p0)}
              label={`Pause ${fmt(debutPause)}${p1 ? `–${fmt(finPause)}` : ""}`}
              gold
              above={false}
            />
          )}
          {s !== null && <Waypoint at={pct(s)} label={`Sortie ${fmt(sortie)}`} />}
          {now !== null && s === null && (
            <div className="absolute top-[22px] -translate-x-1/2" style={{ left: `${pct(now)}%` }}>
              <span className="relative flex h-4 w-4 items-center justify-center">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-gold/40" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-gold ring-2 ring-card" />
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Tick({
  at,
  label,
  position,
  muted,
}: {
  at: number;
  label: string;
  position: "top" | "bottom";
  muted?: boolean;
}) {
  return (
    <div
      className={cn(
        "absolute -translate-x-1/2 text-[11px] tabular",
        muted ? "text-muted-foreground" : "text-navy",
        position === "bottom" ? "top-[44px]" : "top-0",
      )}
      style={{ left: `${at}%` }}
    >
      {label}
    </div>
  );
}

function Waypoint({
  at,
  label,
  gold,
  above = true,
}: {
  at: number;
  label: string;
  gold?: boolean;
  above?: boolean;
}) {
  // Les étiquettes proches des bords restent dans le cadre
  const align = at < 12 ? "translate-x-0" : at > 88 ? "-translate-x-full" : "-translate-x-1/2";
  return (
    <>
      <div className="absolute top-[24px] -translate-x-1/2" style={{ left: `${at}%` }}>
        <span
          className={cn(
            "block h-3 w-3 rounded-full ring-2 ring-card",
            gold ? "bg-gold" : "bg-navy",
          )}
        />
      </div>
      <div
        className={cn(
          "absolute whitespace-nowrap text-[11px] font-medium tabular text-navy",
          align,
          above ? "top-0" : "top-[44px]",
        )}
        style={{ left: `${at}%` }}
      >
        {label}
      </div>
    </>
  );
}
