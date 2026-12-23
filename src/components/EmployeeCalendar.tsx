// Calendrier mensuel d'un employé (V2) : cellules compactes, couleur douce par
// statut, heure d'arrivée ; un jour sélectionné montre sa trajectoire et ses
// tâches. Utilisé par l'employé (tableau de bord) et l'admin (calendrier).
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { DayTrack } from "@/components/v2/DayTrack";
import { StatusPill } from "@/components/v2/ui";
import { majuscule, monthDays, toISODate } from "@/lib/format";
import {
  COULEUR_RETARD,
  COULEUR_TOLERE,
  STYLE_JOUR,
  categorieJour,
  estRetard,
  fmtSolde,
  minutesRetard,
  estAbsentSansPointage,
  fmtRetard,
  estJourRepos,
  premiersPointages,
  soldeJour,
  demisDepuis,
  fondDemi,
} from "@/lib/journee";
import { cn } from "@/lib/utils";

const JOURS = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"];

export type JourStatut =
  "present" | "retard" | "absent" | "absent_justifie" | "conge" | "ferie" | "weekend" | "futur";

export const CELL: Record<JourStatut, string> = {
  present: "bg-success/[0.09] text-navy",
  retard: "bg-warning/[0.16] text-navy",
  absent: "bg-destructive/[0.10] text-destructive",
  absent_justifie: "bg-info/[0.10] text-info",
  conge: "bg-conge/[0.12] text-conge",
  ferie: "bg-ferie/[0.12] text-ferie",
  weekend: "bg-transparent text-muted-foreground/60",
  futur: "bg-card text-muted-foreground",
};

const LEGENDE: { k: JourStatut; label: string; dot: string }[] = [
  { k: "present", label: "Présent", dot: "bg-success" },
  { k: "retard", label: "Retard (après 08:30)", dot: "bg-warning" },
  { k: "absent", label: "Absent", dot: "bg-destructive" },
  { k: "conge", label: "Congé", dot: "bg-conge" },
  { k: "ferie", label: "Férié", dot: "bg-ferie" },
];

// admin = vue administrateur : couleur selon le temps travaillé + heures sup. du jour.
// Vue employé : couleur selon le statut (le retard ne compte qu'après 08:30).
export function EmployeeCalendar({
  userId,
  admin = false,
  onMoisChange,
}: {
  userId: string;
  admin?: boolean;
  /** Appelé avec le 1er du mois affiché, à chaque changement de mois. */
  onMoisChange?: (premierDuMois: Date) => void;
}) {
  const [cursor, setCursor] = useState(() => new Date());
  const [choisi, setChoisi] = useState<string | null>(null);
  const year = cursor.getFullYear();
  const monthIdx = cursor.getMonth();
  const start = toISODate(new Date(year, monthIdx, 1));
  const end = toISODate(new Date(year, monthIdx + 1, 0));
  const days = monthDays(year, monthIdx);
  const firstDayOfWeek = (new Date(year, monthIdx, 1).getDay() + 6) % 7;
  const todayISO = toISODate(new Date());

  useEffect(() => {
    onMoisChange?.(new Date(year, monthIdx, 1));
  }, [year, monthIdx]); // eslint-disable-line react-hooks/exhaustive-deps

  const { data: debutSuivi } = useQuery({
    queryKey: ["premier-pointage", userId],
    queryFn: async () => (await premiersPointages([userId])).get(userId) ?? null,
    staleTime: 10 * 60 * 1000,
  });

  const { data, isLoading } = useQuery({
    queryKey: ["pointages-month", userId, year, monthIdx],
    queryFn: async () => {
      const [{ data: pts }, { data: conges }, { data: feries }] = await Promise.all([
        supabase
          .from("pointages")
          .select(
            "date,statut,heure_pointage,heure_debut_pause,heure_fin_pause,heure_sortie,retard_minutes,taches_realisees,bilan_jour_minutes",
          )
          .eq("user_id", userId)
          .gte("date", start)
          .lte("date", end),
        supabase
          .from("demandes")
          .select("date_debut,date_fin,demi_journee")
          .eq("user_id", userId)
          .eq("statut", "approuve")
          .in("type", ["conge_annuel", "absence_exceptionnelle"])
          .lte("date_debut", end)
          .gte("date_fin", start),
        supabase.from("jours_feries").select("date,libelle").gte("date", start).lte("date", end),
      ]);
      const congeSet = new Set<string>();
      const demis = demisDepuis((conges ?? []) as any);
      ((conges ?? []) as any[]).filter((c) => !c.demi_journee).forEach((c) => {
        const d = new Date(`${c.date_debut}T12:00:00`);
        const f = new Date(`${c.date_fin}T12:00:00`);
        while (d <= f) {
          congeSet.add(toISODate(d));
          d.setDate(d.getDate() + 1);
        }
      });
      return {
        pts: new Map((pts ?? []).map((p: any) => [p.date, p])),
        congeSet,
        demis,
        feries: new Map((feries ?? []).map((f) => [f.date, f.libelle])),
      };
    },
  });

  const statutDu = (d: Date): JourStatut => {
    const iso = toISODate(d);
    const p = data?.pts.get(iso);
    if (p?.statut === "present" || p?.statut === "retard")
      return estRetard(p, data?.feries, data?.demis.get(iso)) ? "retard" : "present";
    if (p?.statut === "absent" && data?.congeSet.has(iso)) return "conge";
    if (p?.statut && p.statut in CELL) return p.statut as JourStatut;
    if (data?.congeSet.has(iso)) return "conge";
    if (data?.feries.has(iso)) return "ferie";
    if (d.getDay() === 0 || d.getDay() === 6) return "weekend";
    return estAbsentSansPointage(iso, todayISO, debutSuivi) ? "absent" : "futur";
  };

  const selection = choisi ?? (data?.pts.has(todayISO) ? todayISO : null);
  const pSel = selection ? data?.pts.get(selection) : null;
  const libelleMois = useMemo(
    () =>
      majuscule(
        new Date(year, monthIdx, 1).toLocaleDateString("fr-FR", { month: "long", year: "numeric" }),
      ),
    [year, monthIdx],
  );

  return (
    <div>
      <div className="mb-3 flex items-center justify-between">
        <div className="font-semibold text-navy">{libelleMois}</div>
        <div className="flex gap-1">
          <Button
            variant="outline"
            size="icon"
            className="h-8 w-8 rounded-full"
            aria-label="Mois précédent"
            onClick={() => {
              setCursor(new Date(year, monthIdx - 1, 1));
              setChoisi(null);
            }}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="h-8 w-8 rounded-full"
            aria-label="Mois suivant"
            onClick={() => {
              setCursor(new Date(year, monthIdx + 1, 1));
              setChoisi(null);
            }}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <div className="mb-1 grid grid-cols-7 gap-1 text-center text-[11px] text-muted-foreground">
        {JOURS.map((j) => (
          <div key={j}>{j}</div>
        ))}
      </div>

      {isLoading ? (
        <Skeleton className="h-64 w-full rounded-xl" />
      ) : (
        <div className="grid grid-cols-7 gap-1">
          {Array.from({ length: firstDayOfWeek }).map((_, i) => (
            <div key={"e" + i} />
          ))}
          {days.map((d) => {
            const iso = toISODate(d);
            const s = statutDu(d);
            const p = data?.pts.get(iso);
            const ferie = data?.feries.get(iso);
            const cliquable = !!p || s === "conge" || s === "ferie";
            const cat = admin ? categorieJour(p, todayISO, data?.feries) : null;
            const solde = admin && cat && cat !== "repos" ? soldeJour(p, todayISO) : null;
            return (
              <button
                key={iso}
                type="button"
                disabled={!cliquable}
                onClick={() => setChoisi(iso)}
                title={ferie ?? (data?.demis.get(iso) ? `Demi-journée de congé (${data.demis.get(iso) === "matin" ? "matin" : "après-midi"})` : undefined)}
                style={fondDemi(data?.demis.get(iso))}
                className={cn(
                  "flex h-12 sm:h-16 flex-col items-start justify-between rounded-lg p-1.5 text-left transition-colors",
                  cat ? STYLE_JOUR[cat].cell : CELL[s],
                  cliquable && "hover:ring-1 hover:ring-navy/20",
                  iso === todayISO && "ring-1 ring-gold",
                  selection === iso && "ring-2 ring-navy",
                )}
              >
                <span className="flex w-full items-center justify-between">
                  <span className="text-xs font-semibold tabular">{d.getDate()}</span>
                  {p && estRetard(p, data?.feries, data?.demis.get(iso)) && (
                    <span className="h-1.5 w-1.5 rounded-full bg-[#c2410c]" aria-label="retard" />
                  )}
                </span>
                <span className="hidden sm:block text-[10px] leading-none tabular opacity-80">
                  {p?.heure_pointage
                    ? solde != null
                      ? `${p.heure_pointage.slice(0, 5)} · ${fmtSolde(solde)}`
                      : p.heure_pointage.slice(0, 5)
                    : s === "conge"
                      ? "Congé"
                      : s === "ferie"
                        ? "Férié"
                        : ""}
                </span>
                <span className="sm:hidden h-1 w-1" />
              </button>
            );
          })}
        </div>
      )}

      <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {(admin
          ? [
              ...(["court", "complet", "sup", "repos"] as const).map((k) => ({
                k,
                label: STYLE_JOUR[k].label,
                dot: STYLE_JOUR[k].dot,
              })),
              ...LEGENDE.filter((l) => ["absent", "conge", "ferie"].includes(l.k)),
            ]
          : LEGENDE
        ).map((l) => (
          <span key={l.k} className="inline-flex items-center gap-1.5">
            <span className={cn("h-2 w-2 rounded-full", l.dot)} />
            {l.label}
          </span>
        ))}
        {admin && (
          <span className="inline-flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-[#c2410c]" />
            Retard (après 08:30)
          </span>
        )}
      </div>

      {selection && (
        <div className="mt-4 rounded-xl border bg-background/60 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-navy">
              {majuscule(
                new Date(`${selection}T12:00:00`).toLocaleDateString("fr-FR", {
                  weekday: "long",
                  day: "numeric",
                  month: "long",
                }),
              )}
            </span>
            {pSel ? (
              <>
                <StatusPill
                  statut={
                    pSel.statut === "present" || pSel.statut === "retard"
                      ? estRetard(pSel, data?.feries, data?.demis.get(pSel.date)) ? "retard" : "present"
                      : pSel.statut === "absent" && data?.congeSet.has(pSel.date)
                        ? "conge"
                        : pSel.statut
                  }
                />
                {minutesRetard(pSel) > 0 && !estJourRepos(pSel.date) && (
                  <span
                    className={cn(
                      "text-sm font-medium tabular",
                      estRetard(pSel, data?.feries, data?.demis.get(pSel.date)) ? COULEUR_RETARD : COULEUR_TOLERE,
                    )}
                  >
                    +{fmtRetard(minutesRetard(pSel))} de retard
                  </span>
                )}
                {admin && soldeJour(pSel, todayISO) != null && !estJourRepos(pSel.date, data?.feries) && (
                  <span
                    className={cn(
                      "text-sm font-medium tabular",
                      (soldeJour(pSel, todayISO) ?? 0) > 60
                        ? "text-[#1d4ed8]"
                        : (soldeJour(pSel, todayISO) ?? 0) < 0
                          ? "text-[#b45309]"
                          : "text-success",
                    )}
                  >
                    {fmtSolde(soldeJour(pSel, todayISO)!)} heures sup. du jour
                  </span>
                )}
                {data?.demis.get(pSel.date) && (
                  <span className="rounded-full bg-conge/10 px-2 py-0.5 text-xs font-medium text-conge">
                    Demi-journée de congé ({data.demis.get(pSel.date) === "matin" ? "matin" : "après-midi"})
                  </span>
                )}
                {admin && estJourRepos(pSel.date, data?.feries) && (
                  <span className="text-sm font-medium text-gold-deep">journée payée double</span>
                )}
              </>
            ) : data?.feries.get(selection) ? (
              <StatusPill statut="ferie" label={data.feries.get(selection)} />
            ) : data?.congeSet.has(selection) ? (
              <StatusPill statut="conge" />
            ) : null}
          </div>
          {pSel?.heure_pointage && (
            <DayTrack
              className="mt-1"
              arrivee={pSel.heure_pointage}
              debutPause={pSel.heure_debut_pause}
              finPause={pSel.heure_fin_pause}
              sortie={pSel.heure_sortie}
            />
          )}
          {pSel?.taches_realisees && (
            <p className="whitespace-pre-wrap text-sm text-muted-foreground">
              {pSel.taches_realisees}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
