import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { CalendarHeart, FileText, Palmtree, Plus } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { fetchCurrentUser } from "@/lib/current-user";
import { majuscule, toISODate } from "@/lib/format";
import { moisLabel } from "@/lib/fiche-paie";
import { EmployeeCalendar } from "@/components/EmployeeCalendar";
import { AdminOverview } from "@/components/AdminOverview";
import { PointageActions } from "@/components/PointageActions";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Metric, PageSkeleton, Panel, StatusPill, UserAvatar } from "@/components/v2/ui";
import { cn } from "@/lib/utils";
import { estAbsentSansPointage, premiersPointages } from "@/lib/journee";

export const Route = createFileRoute("/_authenticated/dashboard")({
  component: DashboardPage,
});

function DashboardPage() {
  const { data: user } = useQuery({
    queryKey: ["current-user"],
    queryFn: fetchCurrentUser,
    staleTime: 5 * 60_000,
  });
  if (!user) return <PageSkeleton />;
  return user.role === "admin" ? <AdminOverview /> : <EmployeeDashboard user={user} />;
}

const salutation = (h: number) => (h < 12 ? "Bonjour" : h < 18 ? "Bon après-midi" : "Bonsoir");
const JOURS = ["Lun", "Mar", "Mer", "Jeu", "Ven"];

function useHorloge() {
  const [d, setD] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setD(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  return d;
}

function EmployeeDashboard({
  user,
}: {
  user: { id: string; prenom: string; nom: string; photo_url?: string; poste?: string };
}) {
  const userId = user.id;
  const maintenant = useHorloge();
  const today = toISODate(maintenant);

  const { data: solde, isLoading: soldeLoading } = useQuery({
    queryKey: ["solde", userId],
    queryFn: async () => {
      const { data } = await supabase
        .from("solde_conges")
        .select("solde_actuel")
        .eq("user_id", userId)
        .maybeSingle();
      return Number(data?.solde_actuel ?? 0);
    },
  });

  const { data: prochainFerie } = useQuery({
    queryKey: ["prochain-ferie", today],
    staleTime: 60 * 60_000,
    queryFn: async () => {
      const { data } = await supabase
        .from("jours_feries")
        .select("date,libelle")
        .gte("date", today)
        .order("date")
        .limit(1);
      return data?.[0] ?? null;
    },
  });

  const { data: derniereFiche } = useQuery({
    queryKey: ["derniere-fiche", userId],
    queryFn: async () => {
      const { data } = await supabase
        .from("fiches_paie")
        .select("id,mois")
        .eq("user_id", userId)
        .eq("statut", "validee")
        .order("mois", { ascending: false })
        .limit(1);
      return data?.[0] ?? null;
    },
  });

  const { data: prochainConge } = useQuery({
    queryKey: ["prochain-conge", userId, today],
    queryFn: async () => {
      const { data } = await supabase
        .from("demandes")
        .select("date_debut,date_fin,statut")
        .eq("user_id", userId)
        .eq("type", "conge_annuel")
        .in("statut", ["approuve", "en_attente"])
        .gte("date_fin", today)
        .order("date_debut")
        .limit(1);
      return data?.[0] ?? null;
    },
  });

  // Semaine en cours (lundi → vendredi)
  const lundi = useMemo(() => {
    const d = new Date(maintenant);
    const dow = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - dow);
    return d;
  }, [today]); // eslint-disable-line react-hooks/exhaustive-deps
  const joursSemaine = useMemo(
    () =>
      Array.from({ length: 5 }, (_, i) => {
        const d = new Date(lundi);
        d.setDate(d.getDate() + i);
        return toISODate(d);
      }),
    [lundi],
  );
  const { data: semaine, isLoading: semaineLoading } = useQuery({
    queryKey: ["ma-semaine", userId, joursSemaine[0]],
    queryFn: async () => {
      const [{ data }, { data: conges }] = await Promise.all([
        supabase
          .from("pointages")
          .select("date,statut,heure_pointage,heure_sortie")
          .eq("user_id", userId)
          .gte("date", joursSemaine[0])
          .lte("date", joursSemaine[4]),
        supabase
          .from("demandes")
          .select("date_debut,date_fin,demi_journee")
          .eq("user_id", userId)
          .eq("statut", "approuve")
          .in("type", ["conge_annuel", "absence_exceptionnelle"])
          .lte("date_debut", joursSemaine[4])
          .gte("date_fin", joursSemaine[0]),
      ]);
      const congeSet = new Set(
        joursSemaine.filter((iso) =>
          ((conges ?? []) as any[]).some(
            (c) => !c.demi_journee && c.date_debut <= iso && iso <= c.date_fin,
          ),
        ),
      );
      return { pts: new Map((data ?? []).map((p: any) => [p.date, p])), congeSet };
    },
  });

  const { data: stats } = useQuery({
    queryKey: ["employee-stats", userId],
    queryFn: () => statsDuMois(userId),
  });

  // Primes : afficher une fois, puis marquer comme lues (comportement existant)
  useEffect(() => {
    (async () => {
      const { data: unread } = await supabase
        .from("notifications")
        .select("id,message")
        .eq("user_id", userId)
        .eq("lue", false)
        .ilike("titre", "%prime%");
      if (unread && unread.length > 0) {
        unread.forEach((n) => toast.success(n.message));
        await supabase
          .from("notifications")
          .update({ lue: true })
          .in(
            "id",
            unread.map((n) => n.id),
          );
      }
    })();
  }, [userId]);

  const dateLongue = maintenant.toLocaleDateString("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const fmtJour = (iso: string) =>
    new Date(`${iso}T12:00:00`).toLocaleDateString("fr-FR", {
      weekday: "long",
      day: "numeric",
      month: "long",
    });

  return (
    <div className="space-y-6">
      {/* Accueil */}
      <div className="flex items-center gap-4">
        <UserAvatar user={user} size="lg" ring className="hidden sm:inline-flex" />
        <div className="min-w-0 flex-1">
          <p className="text-sm text-muted-foreground">{majuscule(dateLongue)}</p>
          <h1 className="text-[1.75rem] md:text-[2.15rem] font-semibold leading-tight tracking-[-0.025em] text-navy">
            {salutation(maintenant.getHours())}, {user.prenom}
          </h1>
        </div>
        <div className="text-right tabular">
          <div className="text-[2rem] md:text-[2.6rem] font-semibold leading-none tracking-[-0.03em] text-navy">
            {maintenant.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">heure de Tunis</div>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start">
        <Panel title="Ma journée" className="min-w-0">
          <PointageActions userId={userId} />
        </Panel>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1 content-start">
          {/* Congés */}
          <section className="rounded-2xl bg-navy text-white p-5 relative overflow-hidden">
            <div
              className="absolute -right-8 -top-10 h-36 w-36 rounded-full border border-gold/25"
              aria-hidden
            />
            <div
              className="absolute -right-2 -top-4 h-24 w-24 rounded-full border border-gold/20"
              aria-hidden
            />
            <div className="relative">
              <div className="text-sm text-white/70">Solde de congés</div>
              {soldeLoading ? (
                <Skeleton className="mt-2 h-10 w-24 bg-white/10" />
              ) : (
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="text-[2.6rem] font-semibold leading-none tabular tracking-tight">
                    {Number(solde ?? 0).toLocaleString("fr-FR", { maximumFractionDigits: 2 })}
                  </span>
                  <span className="text-white/70">jours</span>
                </div>
              )}
              <div className="mt-3 text-sm text-white/75 min-h-5">
                {prochainConge
                  ? `${prochainConge.statut === "approuve" ? "Prochain congé" : "Demande en attente"} : ${new Date(`${prochainConge.date_debut}T12:00:00`).toLocaleDateString("fr-FR", { day: "numeric", month: "long" })}`
                  : "Aucun congé prévu."}
              </div>
              <Button asChild size="sm" className="mt-4 bg-gold text-navy-deep hover:bg-gold/90">
                <Link to="/mes-demandes">
                  <Plus className="h-4 w-4" />
                  Demander un congé
                </Link>
              </Button>
            </div>
          </section>

          <div className="grid gap-4 content-start">
            <section className="flex items-center gap-3 rounded-2xl border bg-card p-4">
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gold-soft text-gold-deep">
                <CalendarHeart className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <div className="text-xs text-muted-foreground">Prochain jour férié</div>
                <div className="truncate font-medium text-navy">
                  {prochainFerie ? prochainFerie.libelle : "Aucun à venir"}
                </div>
                {prochainFerie && (
                  <div className="text-xs text-muted-foreground">
                    {majuscule(fmtJour(prochainFerie.date))}
                  </div>
                )}
              </div>
            </section>
            <Link
              to="/mes-fiches-paie"
              className="flex items-center gap-3 rounded-2xl border bg-card p-4 hover:border-navy/25 transition-colors"
            >
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-secondary text-navy">
                <FileText className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <div className="text-xs text-muted-foreground">Dernière fiche de paie</div>
                <div className="truncate font-medium text-navy">
                  {derniereFiche ? moisLabel(derniereFiche.mois) : "Pas encore disponible"}
                </div>
              </div>
            </Link>
          </div>
        </div>
      </div>

      {/* Ma semaine */}
      <Panel title="Ma semaine">
        <div className="grid grid-cols-5 gap-2">
          {joursSemaine.map((iso, i) => {
            const p = semaine?.pts.get(iso);
            const futur = iso > today;
            const estAujourdhui = iso === today;
            // Un congé approuvé l'emporte sur « absent »
            const enConge = semaine?.congeSet.has(iso) && (!p || p.statut === "absent");
            const statut = enConge
              ? "conge"
              : (p?.statut ??
                (futur || (estAujourdhui && new Date().getHours() < 17) ? null : "absent"));
            return (
              <div
                key={iso}
                className={cn(
                  "rounded-xl border px-2 py-3 text-center",
                  estAujourdhui && "border-gold bg-gold-soft/50",
                  futur && "opacity-60",
                )}
              >
                <div className="text-xs text-muted-foreground">{JOURS[i]}</div>
                <div className="text-lg font-semibold text-navy tabular">
                  {Number(iso.slice(8))}
                </div>
                {semaineLoading ? (
                  <Skeleton className="mx-auto mt-1 h-4 w-12" />
                ) : p?.heure_pointage ? (
                  <div className="mt-1 text-[11px] leading-tight text-muted-foreground tabular">
                    {p.heure_pointage.slice(0, 5)}
                    <br className="sm:hidden" />
                    <span className="hidden sm:inline"> – </span>
                    {p.heure_sortie ? p.heure_sortie.slice(0, 5) : "…"}
                  </div>
                ) : (
                  <div className="mt-1 h-4 text-[11px] text-muted-foreground">
                    {futur ? "" : estAujourdhui ? "—" : ""}
                  </div>
                )}
                {statut && statut !== "present" && (
                  <StatusPill statut={statut} className="mt-1.5 px-1.5 text-[10px]" />
                )}
              </div>
            );
          })}
        </div>
      </Panel>

      {/* Mon mois */}
      <div className="grid gap-3 grid-cols-2 md:grid-cols-4">
        <Metric
          label="Jours présents"
          value={stats?.present ?? "—"}
          tone="success"
          hint="ce mois-ci"
        />
        <Metric label="Retards" value={stats?.retard ?? "—"} tone="warning" hint="ce mois-ci" />
        <Metric
          label="Absences"
          value={stats ? stats.absent + stats.absent_justifie : "—"}
          tone="danger"
          hint={
            "ce mois-ci"
          }
        />
        <Metric
          label="Jours de congé"
          value={stats?.conge ?? "—"}
          tone="conge"
          icon={Palmtree}
          hint="ce mois-ci"
        />
      </div>

      <Panel
        title="Mon calendrier"
        description="Vos journées du mois. Touchez un jour pour le détail."
      >
        <EmployeeCalendar userId={userId} />
      </Panel>
    </div>
  );
}

// Compteurs du mois (même règles que la V1 : jours ouvrés passés, hors fériés)
async function statsDuMois(userId: string) {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const startStr = toISODate(start);
  const endStr = toISODate(end);
  const debutSuivi = (await premiersPointages([userId])).get(userId) ?? null;
  const [pointagesResult, congesResult, feriesResult] = await Promise.all([
    supabase
      .from("pointages")
      .select("date,statut,retard_minutes")
      .eq("user_id", userId)
      .gte("date", startStr)
      .lte("date", endStr),
    supabase
      .from("demandes")
      .select("date_debut,date_fin,demi_journee")
      .eq("user_id", userId)
      .in("type", ["conge_annuel", "absence_exceptionnelle"])
      .eq("statut", "approuve")
      .lte("date_debut", endStr)
      .gte("date_fin", startStr),
    supabase.from("jours_feries").select("date").gte("date", startStr).lte("date", endStr),
  ]);
  const parDate = new Map((pointagesResult.data ?? []).map((p: any) => [p.date, p]));
  const congeDates = new Set<string>();
  const congeJoursEntiers = new Set<string>();
  (congesResult.data ?? []).forEach((c: any) => {
    const cur = new Date(`${c.date_debut}T12:00:00`);
    const fin = new Date(`${c.date_fin}T12:00:00`);
    while (cur <= fin) {
      congeDates.add(toISODate(cur));
      if (!c.demi_journee) congeJoursEntiers.add(toISODate(cur));
      cur.setDate(cur.getDate() + 1);
    }
  });
  const feries = new Set((feriesResult.data ?? []).map((f: any) => f.date));
  const counts = { present: 0, retard: 0, absent: 0, absent_justifie: 0, conge: 0 };
  const cur = new Date(start);
  while (cur <= end) {
    const iso = toISODate(cur);
    const dow = cur.getDay();
    if (dow !== 0 && dow !== 6 && !feries.has(iso) && cur <= now) {
      const p = parDate.get(iso);
      if (p?.statut === "absent" && congeJoursEntiers.has(iso)) counts.conge += 1;
      else if (p)
        counts[p.statut as keyof typeof counts] =
          (counts[p.statut as keyof typeof counts] ?? 0) + 1;
      else if (congeDates.has(iso)) counts.conge += 1;
      else if (estAbsentSansPointage(iso, toISODate(now), debutSuivi)) counts.absent += 1;
    }
    cur.setDate(cur.getDate() + 1);
  }
  return counts;
}
