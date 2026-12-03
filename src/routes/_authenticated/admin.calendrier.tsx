import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight, Gift, UserRound } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { fetchCurrentUser, displayName } from "@/lib/current-user";
import { majuscule, monthDays, toISODate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { PrimeModal } from "@/components/PrimeModal";
import { CELL, EmployeeCalendar, type JourStatut } from "@/components/EmployeeCalendar";
import {
  STYLE_JOUR,
  categorieJour,
  estRetard,
  fmtSolde,
  estAbsentSansPointage,
  fmtRetard,
  minutesRetard,
  premiersPointages,
  sortieNonPointee,
  soldeJour,
  demisDepuis,
  fondDemi,
} from "@/lib/journee";
import { Metric, PageHeader, Panel, UserAvatar } from "@/components/v2/ui";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/admin/calendrier")({
  beforeLoad: async () => {
    const u = await fetchCurrentUser();
    if (!u || u.role !== "admin") throw new Error("Accès admin requis");
  },
  component: CalendrierPage,
});

type Emp = {
  id: string;
  nom: string;
  prenom: string;
  email: string;
  photo_url: string | null;
  poste: string | null;
  departement: string | null;
};

function useEmployes() {
  return useQuery({
    queryKey: ["all-profiles-list"],
    queryFn: async () => {
      const [{ data: profs }, { data: roles }] = await Promise.all([
        supabase
          .from("profiles")
          .select("id,nom,prenom,email,photo_url,poste,departement,actif")
          .eq("actif", true)
          .order("prenom"),
        supabase.from("user_roles").select("user_id,role").eq("role", "admin"),
      ]);
      const adminIds = new Set((roles ?? []).map((r) => r.user_id));
      return ((profs ?? []) as any[]).filter((p) => !adminIds.has(p.id)) as Emp[];
    },
  });
}

function CalendrierPage() {
  const [cursor, setCursor] = useState(() => new Date());
  const [employeId, setEmployeId] = useState<string | null>(null);
  const { data: employes = [] } = useEmployes();
  const year = cursor.getFullYear();
  const monthIdx = cursor.getMonth();
  const libelle = majuscule(cursor.toLocaleDateString("fr-FR", { month: "long", year: "numeric" }));
  const emp = employes.find((e) => e.id === employeId);

  const nav = (
    <div className="flex items-center gap-1 rounded-full border bg-card p-1">
      <Button
        variant="ghost"
        size="icon"
        className="h-8 w-8 rounded-full"
        aria-label="Mois précédent"
        onClick={() => setCursor(new Date(year, monthIdx - 1, 1))}
      >
        <ChevronLeft className="h-4 w-4" />
      </Button>
      <span className="min-w-32 text-center text-sm font-medium text-navy">{libelle}</span>
      <Button
        variant="ghost"
        size="icon"
        className="h-8 w-8 rounded-full"
        aria-label="Mois suivant"
        onClick={() => setCursor(new Date(year, monthIdx + 1, 1))}
      >
        <ChevronRight className="h-4 w-4" />
      </Button>
    </div>
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="Calendrier"
        description={
          emp
            ? `Le mois de ${displayName(emp)}`
            : "Toute l'équipe sur le mois. Choisissez une personne pour le détail de ses journées."
        }
        actions={
          <>
            <Select
              value={employeId ?? "equipe"}
              onValueChange={(v) => setEmployeId(v === "equipe" ? null : v)}
            >
              <SelectTrigger className="w-52 rounded-full bg-card">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="equipe">Toute l'équipe</SelectItem>
                {employes.map((e) => (
                  <SelectItem key={e.id} value={e.id}>
                    {displayName(e as any)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {!emp && nav}
          </>
        }
      />
      {emp ? (
        <VueEmploye emp={emp} onRetour={() => setEmployeId(null)} />
      ) : (
        <GrilleEquipe
          employes={employes}
          year={year}
          monthIdx={monthIdx}
          onChoisir={setEmployeId}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------------
// Grille équipe : une ligne par personne, une colonne par jour
// ------------------------------------------------------------------
function GrilleEquipe({
  employes,
  year,
  monthIdx,
  onChoisir,
}: {
  employes: Emp[];
  year: number;
  monthIdx: number;
  onChoisir: (id: string) => void;
}) {
  const start = toISODate(new Date(year, monthIdx, 1));
  const end = toISODate(new Date(year, monthIdx + 1, 0));
  const days = monthDays(year, monthIdx);
  const todayISO = toISODate(new Date());

  const { data, isLoading } = useQuery({
    queryKey: ["calendrier-equipe", start],
    queryFn: async () => {
      const [{ data: pts }, { data: conges }, { data: feries }] = await Promise.all([
        supabase
          .from("pointages")
          .select("user_id,date,statut,heure_pointage,heure_debut_pause,heure_fin_pause,heure_sortie,retard_minutes,bilan_jour_minutes")
          .gte("date", start)
          .lte("date", end),
        supabase
          .from("demandes")
          .select("user_id,date_debut,date_fin,demi_journee")
          .eq("statut", "approuve")
          .in("type", ["conge_annuel", "absence_exceptionnelle"])
          .lte("date_debut", end)
          .gte("date_fin", start),
        supabase.from("jours_feries").select("date,libelle").gte("date", start).lte("date", end),
      ]);
      const pts2 = new Map<string, any>();
      (pts ?? []).forEach((p: any) => pts2.set(`${p.user_id}|${p.date}`, p));
      const conge = new Set<string>();
      const demis = demisDepuis((conges ?? []) as any, true);
      ((conges ?? []) as any[]).filter((c) => !c.demi_journee).forEach((c: any) => {
        const d = new Date(`${c.date_debut}T12:00:00`);
        const f = new Date(`${c.date_fin}T12:00:00`);
        while (d <= f) {
          conge.add(`${c.user_id}|${toISODate(d)}`);
          d.setDate(d.getDate() + 1);
        }
      });
      return { pts: pts2, conge, demis, feries: new Map((feries ?? []).map((f) => [f.date, f.libelle])) };
    },
  });

  const { data: debuts } = useQuery({
    queryKey: ["premiers-pointages", employes.map((e) => e.id).join(",")],
    enabled: employes.length > 0,
    queryFn: () => premiersPointages(employes.map((e) => e.id)),
    staleTime: 10 * 60 * 1000,
  });

  const statut = (uid: string, d: Date): JourStatut => {
    const iso = toISODate(d);
    const p = data?.pts.get(`${uid}|${iso}`);
    if (p?.statut === "present" || p?.statut === "retard")
      return estRetard(p, data?.feries, data?.demis.get(`${uid}|${iso}`)) ? "retard" : "present";
    if (p?.statut && p.statut in CELL) return p.statut;
    if (data?.conge.has(`${uid}|${iso}`)) return "conge";
    if (data?.feries.has(iso)) return "ferie";
    if (d.getDay() === 0 || d.getDay() === 6) return "weekend";
    return estAbsentSansPointage(iso, todayISO, debuts?.get(uid)) ? "absent" : "futur";
  };

  const totaux = useMemo(() => {
    const t = new Map<string, Record<"present" | "retard" | "absent" | "conge", number>>();
    if (!data) return t;
    employes.forEach((e) => {
      const c = { present: 0, retard: 0, absent: 0, conge: 0 };
      days.forEach((d) => {
        const s = statut(e.id, d);
        if (s === "present") c.present++;
        else if (s === "retard") {
          c.present++;
          c.retard++;
        } else if (s === "absent") c.absent++;
        else if (s === "conge") c.conge++;
      });
      t.set(e.id, c);
    });
    return t;
  }, [data, employes, start, debuts]); // eslint-disable-line react-hooks/exhaustive-deps

  const DOT: Partial<Record<JourStatut, string>> = {
    present: "bg-success",
    retard: "bg-warning",
    absent: "bg-destructive",
    absent_justifie: "bg-info",
    conge: "bg-conge",
    ferie: "bg-ferie",
  };

  return (
    <Panel bodyClassName="p-0 sm:p-0">
      {isLoading ? (
        <div className="p-5 space-y-2">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-9 rounded-lg" />
          ))}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-separate border-spacing-0 text-sm">
            <thead>
              <tr>
                <th className="sticky left-0 z-10 bg-card px-4 py-3 text-left font-medium text-muted-foreground min-w-44">
                  Employé
                </th>
                {days.map((d) => {
                  const iso = toISODate(d);
                  const we = d.getDay() === 0 || d.getDay() === 6;
                  return (
                    <th
                      key={iso}
                      className={cn(
                        "px-0 py-2 text-center font-normal w-7 min-w-7",
                        we ? "text-muted-foreground/50" : "text-muted-foreground",
                        iso === todayISO && "text-navy font-semibold",
                      )}
                    >
                      <div className="text-[10px] leading-none">{"DLMMJVS"[d.getDay()]}</div>
                      <div
                        className={cn(
                          "mx-auto mt-1 flex h-6 w-6 items-center justify-center rounded-full text-xs tabular",
                          iso === todayISO && "bg-navy text-white",
                        )}
                      >
                        {d.getDate()}
                      </div>
                    </th>
                  );
                })}
                <th className="w-3" />
              </tr>
            </thead>
            <tbody>
              {employes.map((e) => {
                const t = totaux.get(e.id);
                return (
                  <tr key={e.id} className="group">
                    <td className="sticky left-0 z-10 border-t bg-card px-4 py-2 group-hover:bg-muted/40">
                      <button
                        type="button"
                        onClick={() => onChoisir(e.id)}
                        className="flex items-center gap-2.5 text-left"
                      >
                        <UserAvatar user={e} size="sm" />
                        <span className="min-w-0">
                          <span className="block truncate font-medium text-navy hover:underline">
                            {displayName(e as any)}
                          </span>
                          <span className="block text-xs text-muted-foreground tabular whitespace-nowrap">
                            {t?.present ?? 0} j
                            {t?.retard ? (
                              <span className="text-[#8a5f0f]">
                                , {t.retard} retard{t.retard > 1 ? "s" : ""}
                              </span>
                            ) : null}
                            {t?.absent ? (
                              <span className="text-destructive">, {t.absent} abs.</span>
                            ) : null}
                            {t?.conge ? (
                              <span className="text-conge">, {t.conge} congé</span>
                            ) : null}
                          </span>
                        </span>
                      </button>
                    </td>
                    {days.map((d) => {
                      const iso = toISODate(d);
                      const s = statut(e.id, d);
                      const p = data?.pts.get(`${e.id}|${iso}`);
                      const titre = [
                        majuscule(
                          d.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric" }),
                        ),
                        p?.heure_pointage
                          ? `${p.heure_pointage.slice(0, 5)} → ${p.heure_sortie ? p.heure_sortie.slice(0, 5) : "sortie non pointée"}`
                          : null,
                        p && minutesRetard(p) > 0 && (s === "present" || s === "retard")
                          ? `${fmtRetard(minutesRetard(p))} de retard${s === "retard" ? " (compté)" : " (toléré)"}`
                          : null,
                        p && soldeJour(p, todayISO) != null && categorieJour(p, todayISO, data?.feries) !== "repos"
                          ? `${fmtSolde(soldeJour(p, todayISO)!)} heures sup.`
                          : p && categorieJour(p, todayISO, data?.feries) === "repos"
                            ? "samedi / repos travaillé (payé double)"
                            : null,
                        s === "ferie"
                          ? data?.feries.get(iso)
                          : s === "conge"
                            ? "congé"
                            : s === "absent"
                              ? "absent"
                              : null,
                      ]
                        .filter(Boolean)
                        .join(" · ");
                      const cat = categorieJour(p, todayISO, data?.feries);
                      const demi = data?.demis.get(`${e.id}|${iso}`);
                      return (
                        <td
                          key={iso}
                          className={cn(
                            "border-t px-0 py-2 text-center group-hover:bg-muted/40",
                            iso === todayISO && "bg-gold-soft/40",
                          )}
                        >
                          <button
                            type="button"
                            title={demi ? `${titre} · demi-journée de congé (${demi === "matin" ? "matin" : "après-midi"})` : titre}
                            aria-label={titre}
                            style={fondDemi(demi)}
                            onClick={() => onChoisir(e.id)}
                            className={cn(
                              "relative mx-auto block h-[22px] w-[22px] rounded-md",
                              cat
                                ? STYLE_JOUR[cat].cell
                                : s === "weekend" || s === "futur"
                                  ? "bg-transparent"
                                  : CELL[s],
                              sortieNonPointee(p, todayISO) && "ring-1 ring-inset ring-destructive/50",
                            )}
                          >
                            {(cat || DOT[s]) && (
                              <span
                                className={cn(
                                  "mx-auto block h-1.5 w-1.5 rounded-full",
                                  cat ? STYLE_JOUR[cat].dot : DOT[s],
                                )}
                              />
                            )}
                            {s === "retard" && (
                              <span
                                className="absolute -right-0.5 -top-0.5 h-[7px] w-[7px] rounded-full border border-card bg-[#c2410c]"
                                aria-hidden
                              />
                            )}
                          </button>
                        </td>
                      );
                    })}
                    <td className="border-t group-hover:bg-muted/40" />
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-1 border-t px-4 py-3 text-xs text-muted-foreground">
        {(
          [
            [STYLE_JOUR.court.label, STYLE_JOUR.court.dot],
            [STYLE_JOUR.complet.label, STYLE_JOUR.complet.dot],
            [STYLE_JOUR.sup.label, STYLE_JOUR.sup.dot],
            [STYLE_JOUR.repos.label, STYLE_JOUR.repos.dot],
            ["Absent", "bg-destructive"],
            ["Congé", "bg-conge"],
            ["Férié", "bg-ferie"],
          ] as const
        ).map(([l, c]) => (
          <span key={l} className="inline-flex items-center gap-1.5">
            <span className={cn("h-2 w-2 rounded-full", c)} />
            {l}
          </span>
        ))}
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-[#c2410c]" />
          Retard (après 08:30)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded ring-1 ring-inset ring-destructive/50" />
          Sortie non pointée
        </span>
      </div>
    </Panel>
  );
}

// ------------------------------------------------------------------
// Vue d'un employé : en-tête, chiffres du mois, calendrier détaillé
// ------------------------------------------------------------------
function VueEmploye({ emp, onRetour }: { emp: Emp; onRetour: () => void }) {
  const [prime, setPrime] = useState(false);
  const [mois, setMois] = useState(() => {
    const n = new Date();
    return new Date(n.getFullYear(), n.getMonth(), 1);
  });
  const start = toISODate(mois);
  const end = toISODate(new Date(mois.getFullYear(), mois.getMonth() + 1, 0));
  const todayISO = toISODate(new Date());
  const estMoisCourant = start === toISODate(new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const libelleMois = estMoisCourant
    ? "ce mois-ci"
    : mois.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });

  const { data: stats } = useQuery({
    queryKey: ["cal-emp-stats", emp.id, start],
    queryFn: async () => {
      const { data } = await supabase
        .from("pointages")
        .select("date,statut,retard_minutes,heure_pointage,heure_sortie")
        .eq("user_id", emp.id)
        .gte("date", start)
        .lte("date", end);
      const c = { present: 0, retard: 0, retardMin: 0, sansSortie: 0, justifie: 0 };
      (data ?? []).forEach((p: any) => {
        if (p.statut === "present" || p.statut === "retard") c.present++;
        if ((p.statut === "present" || p.statut === "retard") && estRetard(p)) {
          c.retard++;
          c.retardMin += p.retard_minutes ?? 0;
        }
        if (p.statut === "absent_justifie") c.justifie++;
        if ((p.statut === "present" || p.statut === "retard") && sortieNonPointee(p, todayISO)) c.sansSortie++;
      });
      return c;
    },
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-4 rounded-2xl border bg-card p-4 sm:p-5">
        <Button
          variant="ghost"
          size="icon"
          className="rounded-full"
          onClick={onRetour}
          aria-label="Retour à l'équipe"
        >
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <UserAvatar user={emp} size="lg" ring />
        <div className="min-w-0 flex-1">
          <div className="text-lg font-semibold text-navy">{displayName(emp as any)}</div>
          <div className="text-sm text-muted-foreground">
            {[emp.poste, emp.departement].filter(Boolean).join(", ") || "—"}
          </div>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setPrime(true)}>
            <Gift className="h-4 w-4" />
            Donner une prime
          </Button>
          <Button asChild variant="outline">
            <a href={`/admin/employes?id=${emp.id}`}>
              <UserRound className="h-4 w-4" />
              Fiche employé
            </a>
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Metric
          label="Jours travaillés"
          value={stats?.present ?? "—"}
          tone="success"
          hint={libelleMois}
        />
        <Metric
          label="Retards"
          value={stats?.retard ?? "—"}
          tone="warning"
          hint={stats?.retardMin ? `${fmtRetard(stats.retardMin)} au total` : libelleMois}
        />
        <Metric
          label="Sorties non pointées"
          value={stats?.sansSortie ?? "—"}
          tone="danger"
          hint="à vérifier"
        />
      </div>

      <Panel title="Journées" description="Choisissez un jour pour voir ses heures et ses tâches.">
        <EmployeeCalendar userId={emp.id} admin onMoisChange={setMois} />
      </Panel>

      {prime && (
        <PrimeModal
          employee={emp}
          onClose={() => setPrime(false)}
          onSuccess={() => setPrime(false)}
        />
      )}
    </div>
  );
}
