// Tableau de bord admin V2 : « Aujourd'hui ». La barre de présence de l'équipe
// (qui est là, en pause, en retard, pas encore arrivé, en congé) est le point
// central ; les demandes à traiter et le mois en cours l'accompagnent.
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { CalendarRange, FileCheck, Inbox } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { displayName } from "@/lib/current-user";
import { joursOuvresEntre, majuscule, toISODate, type JourFerie } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { DayTrack } from "@/components/v2/DayTrack";
import { DemandeCard, type DemandeAdmin } from "@/components/v2/DemandeCard";
import {
  EmptyState,
  Metric,
  PageHeader,
  Panel,
  RowsSkeleton,
  StatusPill,
  UserAvatar,
  type PresenceDot,
} from "@/components/v2/ui";
import { cn } from "@/lib/utils";
import { fmtRetard } from "@/lib/journee";

type Etat = "present" | "pause" | "retard" | "parti" | "attendu" | "manquant" | "conge";

const ETATS: { key: Etat; label: string; bar: string; dot: PresenceDot | null }[] = [
  { key: "present", label: "Au travail", bar: "bg-success", dot: "present" },
  { key: "retard", label: "Arrivés en retard", bar: "bg-warning", dot: "retard" },
  { key: "pause", label: "En pause", bar: "bg-info", dot: "pause" },
  { key: "parti", label: "Partis", bar: "bg-[#8a97a8]", dot: "parti" },
  { key: "conge", label: "En congé", bar: "bg-conge", dot: "conge" },
  { key: "manquant", label: "Absents (rien à 17:00)", bar: "bg-destructive", dot: "absent" },
  { key: "attendu", label: "Pas encore pointé", bar: "bg-[#d5dbe3]", dot: null },
];

const nowHHMM = () => new Date().toTimeString().slice(0, 5);

export function AdminOverview() {
  const today = toISODate(new Date());
  const debutMois = toISODate(new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [maintenant, setMaintenant] = useState(nowHHMM());
  const [filtre, setFiltre] = useState<Etat | null>(null);
  useEffect(() => {
    const t = setInterval(() => setMaintenant(nowHHMM()), 30_000);
    return () => clearInterval(t);
  }, []);

  const { data: employes = [], isLoading: empLoading } = useQuery({
    queryKey: ["all-profiles"],
    queryFn: async () => {
      const [{ data: profs }, { data: roles }] = await Promise.all([
        supabase
          .from("profiles")
          .select("id,nom,prenom,email,photo_url,poste,actif")
          .eq("actif", true)
          .order("prenom"),
        supabase.from("user_roles").select("user_id,role").eq("role", "admin"),
      ]);
      const adminIds = new Set((roles ?? []).map((r) => r.user_id));
      return (profs ?? []).filter((p) => !adminIds.has(p.id));
    },
  });

  const { data: pointages = [] } = useQuery({
    queryKey: ["pointages-today", today],
    refetchInterval: 30_000,
    queryFn: async () => {
      const { data } = await supabase
        .from("pointages")
        .select(
          "user_id,statut,heure_pointage,heure_debut_pause,heure_fin_pause,heure_sortie,retard_minutes",
        )
        .eq("date", today);
      return data ?? [];
    },
  });

  const { data: demandes = [], isLoading: demLoading } = useQuery({
    queryKey: ["dash-demandes"],
    refetchInterval: 60_000,
    queryFn: async () => {
      const [{ data: dem }, { data: jus }] = await Promise.all([
        supabase
          .from("demandes")
          .select("*")
          .or(`statut.eq.en_attente,and(statut.eq.approuve,date_fin.gte.${today})`)
          .order("created_at"),
        supabase
          .from("justificatifs_maladie")
          .select("*")
          .eq("statut", "en_attente")
          .order("created_at"),
      ]);
      return [
        ...(dem ?? []).map((d) => ({ ...d, kind: "demande" as const })),
        ...(jus ?? []).map((j) => ({ ...j, kind: "justificatif" as const })),
      ] as DemandeAdmin[];
    },
  });

  const { data: mois } = useQuery({
    queryKey: ["month-stats", debutMois],
    queryFn: async () => {
      const [{ data: pts }, { data: feries }] = await Promise.all([
        supabase.from("pointages").select("statut").gte("date", debutMois),
        supabase.from("jours_feries").select("date,recurrent"),
      ]);
      const c = { present: 0, retard: 0, absent: 0, absent_justifie: 0, conge: 0 };
      (pts ?? []).forEach((r) => {
        if (r.statut in c) c[r.statut as keyof typeof c]++;
      });
      return { c, feries: (feries ?? []) as JourFerie[] };
    },
  });

  const profilParId = useMemo(() => new Map(employes.map((e) => [e.id, e])), [employes]);
  const enCongeAujourdhui = useMemo(
    () =>
      new Set(
        demandes
          .filter(
            (d) =>
              d.kind === "demande" &&
              d.statut === "approuve" &&
              d.type === "conge_annuel" &&
              (d.date_debut ?? "") <= today &&
              (d.date_fin ?? "") >= today,
          )
          .map((d) => d.user_id),
      ),
    [demandes, today],
  );

  // État de chaque employé maintenant
  const lignes = useMemo(() => {
    const ptMap = new Map(pointages.map((p) => [p.user_id, p]));
    return employes.map((e) => {
      const p = ptMap.get(e.id);
      let etat: Etat;
      if (enCongeAujourdhui.has(e.id)) etat = "conge";
      // Absent seulement si aucune arrivée pointée à 17:00
      else if (!p?.heure_pointage) etat = maintenant >= "17:00" ? "manquant" : "attendu";
      else if (p.heure_sortie) etat = "parti";
      else if (p.heure_debut_pause && !p.heure_fin_pause) etat = "pause";
      else etat = p.statut === "retard" ? "retard" : "present";
      return { e, p, etat };
    });
  }, [employes, pointages, enCongeAujourdhui, maintenant]);

  const compte = useMemo(() => {
    const c = Object.fromEntries(ETATS.map((s) => [s.key, 0])) as Record<Etat, number>;
    lignes.forEach((l) => c[l.etat]++);
    return c;
  }, [lignes]);
  const surPlace = compte.present + compte.retard + compte.pause;

  const enAttente = demandes.filter((d) => d.statut === "en_attente");
  const demAvecProfil = enAttente.map((d) => ({
    ...d,
    profile: profilParId.get(d.user_id) as DemandeAdmin["profile"],
  }));

  const joursEcoules = mois
    ? joursOuvresEntre(new Date(`${debutMois}T12:00:00`), new Date(), mois.feries)
    : 0;
  const tauxAbs =
    joursEcoules * employes.length > 0
      ? Math.round(((mois?.c.absent ?? 0) / (joursEcoules * employes.length)) * 100)
      : 0;

  const visibles = (filtre ? lignes.filter((l) => l.etat === filtre) : lignes).sort(
    (a, b) => ETATS.findIndex((s) => s.key === a.etat) - ETATS.findIndex((s) => s.key === b.etat),
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Aujourd'hui"
        description={majuscule(
          new Date().toLocaleDateString("fr-FR", {
            weekday: "long",
            day: "numeric",
            month: "long",
          }),
        )}
        actions={
          <Button asChild variant="outline">
            <Link to="/admin/calendrier">
              <CalendarRange className="h-4 w-4" />
              Calendrier de l'équipe
            </Link>
          </Button>
        }
      />

      {/* Présence de l'équipe */}
      <section className="rounded-2xl bg-navy p-5 sm:p-6 text-white">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="text-sm text-white/65">Sur place maintenant</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-[3rem] font-semibold leading-none tabular tracking-[-0.03em]">
                {empLoading ? "–" : surPlace}
              </span>
              <span className="text-white/65 text-lg">sur {employes.length}</span>
            </div>
          </div>
          {compte.manquant > 0 && (
            <button
              type="button"
              onClick={() => setFiltre(filtre === "manquant" ? null : "manquant")}
              className="rounded-full bg-destructive/90 px-3 py-1 text-sm font-medium"
            >
              {compte.manquant} absent{compte.manquant > 1 ? "s" : ""} aujourd'hui
            </button>
          )}
        </div>
        <div
          className="mt-5 flex h-3 overflow-hidden rounded-full bg-white/10"
          role="img"
          aria-label="Répartition de l'équipe"
        >
          {ETATS.map((s) =>
            compte[s.key] > 0 ? (
              <div
                key={s.key}
                className={cn(s.bar, "transition-all")}
                style={{ width: `${(compte[s.key] / Math.max(employes.length, 1)) * 100}%` }}
              />
            ) : null,
          )}
        </div>
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2">
          {ETATS.filter((s) => compte[s.key] > 0).map((s) => (
            <button
              key={s.key}
              type="button"
              onClick={() => setFiltre(filtre === s.key ? null : s.key)}
              className={cn(
                "flex items-center gap-1.5 rounded-full px-2 py-0.5 text-sm text-white/80 hover:text-white",
                filtre === s.key && "bg-white/15 text-white",
              )}
            >
              <span className={cn("h-2 w-2 rounded-full", s.bar)} />
              {s.label} <span className="tabular font-medium text-white">{compte[s.key]}</span>
            </button>
          ))}
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start">
        <Panel
          title={filtre ? ETATS.find((s) => s.key === filtre)!.label : "L'équipe"}
          actions={
            filtre && (
              <Button variant="ghost" size="sm" onClick={() => setFiltre(null)}>
                Tout afficher
              </Button>
            )
          }
          className="min-w-0"
          bodyClassName="px-2 sm:px-3"
        >
          {empLoading ? (
            <RowsSkeleton rows={6} className="px-2" />
          ) : visibles.length === 0 ? (
            <EmptyState title="Personne dans cette catégorie" />
          ) : (
            <ul className="divide-y">
              {visibles.map(({ e, p, etat }) => {
                const s = ETATS.find((x) => x.key === etat)!;
                return (
                  <li key={e.id} className="flex items-center gap-3 px-2 py-2.5">
                    <UserAvatar user={e} size="sm" status={s.dot} />
                    <div className="w-36 sm:w-44 min-w-0">
                      <div className="truncate text-sm font-medium text-navy">
                        {displayName(e as any)}
                      </div>
                      <div className="truncate text-xs text-muted-foreground">{e.poste || "—"}</div>
                    </div>
                    <div className="hidden md:block flex-1 min-w-0 px-2">
                      {p?.heure_pointage && (
                        <DayTrack
                          compact
                          arrivee={p.heure_pointage}
                          debutPause={p.heure_debut_pause}
                          finPause={p.heure_fin_pause}
                          sortie={p.heure_sortie}
                          maintenant={p.heure_sortie ? null : maintenant}
                        />
                      )}
                    </div>
                    <div className="ml-auto flex items-center gap-2 text-right">
                      {p?.heure_pointage && (
                        <span className="text-xs text-muted-foreground tabular">
                          {p.heure_pointage.slice(0, 5)}
                          {p.heure_sortie ? ` – ${p.heure_sortie.slice(0, 5)}` : ""}
                        </span>
                      )}
                      <StatusPill
                        statut={
                          etat === "manquant" ? "absent" : etat === "present" ? "present" : etat
                        }
                        label={
                          etat === "manquant"
                            ? "Absent"
                            : etat === "attendu"
                              ? "Pas encore pointé"
                            : etat === "retard" && p?.retard_minutes
                              ? `Retard ${fmtRetard(p.retard_minutes)}`
                              : undefined
                        }
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>

        <div className="space-y-4 min-w-0">
          <Panel
            title="À traiter"
            description={
              enAttente.length
                ? `${enAttente.length} demande${enAttente.length > 1 ? "s" : ""} en attente`
                : undefined
            }
            actions={
              enAttente.length > 3 && (
                <Button asChild variant="ghost" size="sm">
                  <Link to="/admin/demandes">Tout voir</Link>
                </Button>
              )
            }
          >
            {demLoading ? (
              <RowsSkeleton rows={2} />
            ) : demAvecProfil.length === 0 ? (
              <EmptyState icon={Inbox} title="Aucune demande en attente">
                Les nouvelles demandes apparaîtront ici.
              </EmptyState>
            ) : (
              <div className="space-y-2">
                {demAvecProfil.slice(0, 3).map((d) => (
                  <DemandeCard key={d.id} d={d} compact />
                ))}
              </div>
            )}
          </Panel>

          <div className="grid grid-cols-2 gap-3">
            <Metric
              label="Absences ce mois"
              value={`${tauxAbs} %`}
              tone={tauxAbs > 10 ? "danger" : "neutral"}
              hint={`${mois?.c.absent ?? 0} jour(s)`}
            />
            <Metric label="Retards ce mois" value={mois?.c.retard ?? "—"} tone="warning" />
            <Metric label="En congé aujourd'hui" value={enCongeAujourdhui.size} tone="conge" />
            <Link to="/admin/demandes" className="contents">
              <Metric
                label="Demandes"
                value={enAttente.length}
                tone="gold"
                icon={FileCheck}
                hint="en attente"
              />
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
