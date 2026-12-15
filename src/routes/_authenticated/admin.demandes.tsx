import { createFileRoute } from "@tanstack/react-router";
import { confirmer } from "@/components/v2/confirmer";
import { infoAnnulationConge } from "@/lib/journee";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useMemo, useState } from "react";
import { CalendarCheck2, Inbox } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { fetchCurrentUser, displayName } from "@/lib/current-user";
import { majuscule, toISODate } from "@/lib/format";
import {
  DemandeCard,
  autresAbsentsSur,
  joursOuvres,
  libelleDemande,
  resumeDemande,
  type DemandeAdmin,
} from "@/components/v2/DemandeCard";
import {
  EmptyState,
  PageHeader,
  Panel,
  RowsSkeleton,
  StatusPill,
  UserAvatar,
} from "@/components/v2/ui";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/admin/demandes")({
  beforeLoad: async () => {
    const u = await fetchCurrentUser();
    if (!u || u.role !== "admin") throw new Error("Accès admin requis");
  },
  component: AdminDemandes,
});

type Onglet = "a_traiter" | "historique";
const TYPES: { key: string; label: string }[] = [
  { key: "tous", label: "Toutes" },
  { key: "conge_annuel", label: "Congés" },
  { key: "sortie_anticipee", label: "Sorties" },
  { key: "correction_pointage", label: "Corrections" },
  { key: "absence_exceptionnelle", label: "Absences" },
  { key: "avance", label: "Avances" },
  { key: "justificatif", label: "Justificatifs" },
];

function AdminDemandes() {
  const [onglet, setOnglet] = useState<Onglet>("a_traiter");
  const [type, setType] = useState("tous");
  const today = toISODate(new Date());

  const { data, isLoading } = useQuery({
    queryKey: ["admin-demandes"],
    queryFn: async () => {
      const [{ data: dem, error }, { data: jus }, { data: profs }, { data: soldes }] =
        await Promise.all([
          supabase.from("demandes").select("*").order("created_at", { ascending: false }),
          supabase
            .from("justificatifs_maladie")
            .select("*")
            .order("created_at", { ascending: false }),
          supabase.from("profiles").select("id,nom,prenom,email,photo_url,poste"),
          supabase.from("solde_conges").select("user_id,solde_actuel"),
        ]);
      if (error) throw error;
      const profils = new Map((profs ?? []).map((p) => [p.id, p]));
      const toutes: DemandeAdmin[] = [
        ...(dem ?? []).map((d) => ({
          ...d,
          kind: "demande" as const,
          profile: profils.get(d.user_id),
        })),
        ...(jus ?? []).map((j) => ({
          ...j,
          kind: "justificatif" as const,
          profile: profils.get(j.user_id),
        })),
      ] as DemandeAdmin[];
      toutes.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
      return {
        toutes,
        noms: new Map((profs ?? []).map((p) => [p.id, displayName(p as any)])),
        soldes: new Map((soldes ?? []).map((s: any) => [s.user_id, Number(s.solde_actuel ?? 0)])),
      };
    },
  });

  const toutes = data?.toutes ?? [];
  const filtreType = (d: DemandeAdmin) =>
    type === "tous" || (type === "justificatif" ? d.kind === "justificatif" : d.type === type);
  const enAttente = toutes
    .filter((d) => d.statut === "en_attente")
    .sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
  const historique = toutes.filter((d) => d.statut !== "en_attente");
  const liste = (onglet === "a_traiter" ? enAttente : historique).filter(filtreType);

  // Absences approuvées à venir (30 jours)
  const aVenir = useMemo(() => {
    const dans30 = toISODate(new Date(Date.now() + 30 * 86400_000));
    return toutes
      .filter(
        (d) =>
          d.kind === "demande" &&
          d.statut === "approuve" &&
          ["conge_annuel", "absence_exceptionnelle"].includes(d.type ?? "") &&
          (d.date_fin ?? "") >= today &&
          (d.date_debut ?? "") <= dans30,
      )
      .sort((a, b) => ((a.date_debut ?? "") < (b.date_debut ?? "") ? -1 : 1));
  }, [toutes, today]);

  const compteType = (k: string) =>
    (onglet === "a_traiter" ? enAttente : historique).filter(
      (d) => k === "tous" || (k === "justificatif" ? d.kind === "justificatif" : d.type === k),
    ).length;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Demandes"
        description="Congés, sorties, absences, avances et justificatifs. Les plus anciennes en premier."
      />

      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-full border bg-card p-1" role="tablist">
          {(
            [
              ["a_traiter", `À traiter`, enAttente.length],
              ["historique", "Historique", historique.length],
            ] as const
          ).map(([k, l, n]) => (
            <button
              key={k}
              role="tab"
              aria-selected={onglet === k}
              onClick={() => setOnglet(k)}
              className={cn(
                "rounded-full px-4 py-1.5 text-sm font-medium transition-colors",
                onglet === k ? "bg-navy text-white" : "text-muted-foreground hover:text-navy",
              )}
            >
              {l}
              <span className={cn("ml-1.5 tabular", onglet === k ? "text-gold" : "")}>{n}</span>
            </button>
          ))}
        </div>
        <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
          {TYPES.map((t) => {
            const n = compteType(t.key);
            if (t.key !== "tous" && n === 0) return null;
            return (
              <button
                key={t.key}
                onClick={() => setType(t.key)}
                className={cn(
                  "shrink-0 rounded-full border px-3 py-1 text-sm transition-colors",
                  type === t.key
                    ? "border-navy bg-navy/5 text-navy font-medium"
                    : "bg-card text-muted-foreground hover:text-navy",
                )}
              >
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start">
        <div className="min-w-0 space-y-3">
          {isLoading ? (
            <RowsSkeleton rows={3} />
          ) : liste.length === 0 ? (
            <Panel>
              <EmptyState
                icon={Inbox}
                title={onglet === "a_traiter" ? "Rien à traiter" : "Aucune demande traitée"}
              >
                {onglet === "a_traiter"
                  ? "Toutes les demandes ont reçu une réponse."
                  : "Les demandes traitées apparaîtront ici."}
              </EmptyState>
            </Panel>
          ) : onglet === "a_traiter" ? (
            liste.map((d) => (
              <DemandeCard
                key={d.id}
                d={d}
                solde={d.type === "conge_annuel" ? (data?.soldes.get(d.user_id) ?? 0) : null}
                autresAbsents={data ? autresAbsentsSur(d, toutes, data.noms) : []}
              />
            ))
          ) : (
            <Panel bodyClassName="p-0 sm:p-0">
              <ul className="divide-y">
                {liste.slice(0, 80).map((d) => (
                  <li key={d.id} className="flex items-start gap-3 px-4 py-3">
                    <UserAvatar user={d.profile} size="sm" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2">
                        <span className="font-medium text-navy">
                          {d.profile ? displayName(d.profile as any) : "Employé"}
                        </span>
                        <span className="text-sm text-muted-foreground">{libelleDemande(d)}</span>
                      </div>
                      <div className="text-sm text-navy/85">{resumeDemande(d)}</div>
                      {d.commentaire_admin && (
                        <div className="mt-0.5 text-xs text-muted-foreground">
                          Réponse : {d.commentaire_admin}
                        </div>
                      )}
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <StatusPill statut={d.statut} />
                      {d.kind === "demande" &&
                        d.statut === "approuve" &&
                        (d.type === "conge_annuel" || d.type === "absence_exceptionnelle") &&
                        !infoAnnulationConge(d as any).termine && (
                          <AnnulerDemande d={d} />
                        )}
                    </div>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>

        <Panel title="Absences à venir" description="Congés approuvés sur les 30 prochains jours.">
          {aVenir.length === 0 ? (
            <EmptyState icon={CalendarCheck2} title="Personne d'absent prévu" />
          ) : (
            <ul className="space-y-3">
              {aVenir.map((d) => {
                const enCours = (d.date_debut ?? "") <= today;
                const n = joursOuvres(d.date_debut, d.date_fin);
                return (
                  <li key={d.id} className="flex items-center gap-3">
                    <div
                      className={cn(
                        "w-12 shrink-0 rounded-lg py-1 text-center",
                        enCours ? "bg-conge text-white" : "bg-conge/10 text-conge",
                      )}
                    >
                      <div className="text-[10px] leading-none">
                        {new Date(`${d.date_debut}T12:00:00`).toLocaleDateString("fr-FR", {
                          month: "short",
                        })}
                      </div>
                      <div className="text-base font-semibold leading-tight tabular">
                        {Number(d.date_debut?.slice(8))}
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-navy">
                        {d.profile ? displayName(d.profile as any) : "Employé"}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {enCours ? "En congé jusqu'au " : "Jusqu'au "}
                        {majuscule(
                          new Date(`${d.date_fin}T12:00:00`).toLocaleDateString("fr-FR", {
                            weekday: "short",
                            day: "numeric",
                            month: "short",
                          }),
                        )}
                        {n ? `, ${n} j` : ""}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}

// Annulation d'un congé / d'une absence déjà approuvé : les jours sont rendus au solde.
function AnnulerDemande({ d }: { d: any }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const annuler = async () => {
    const info = infoAnnulationConge(d);
    const ok = await confirmer({ titre: info.titre, texte: info.texte, ok: info.ok, danger: true });
    if (!ok) return;
    setBusy(true);
    const { error } = await supabase.rpc("annuler_demande" as any, { _demande_id: d.id });
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success(info.enCours ? "Congé arrêté, jours restants rendus" : "Demande annulée");
    qc.invalidateQueries();
  };
  return (
    <Button variant="ghost" size="sm" className="h-7 px-2 text-xs text-muted-foreground" disabled={busy} onClick={annuler}>
      Annuler
    </Button>
  );
}
