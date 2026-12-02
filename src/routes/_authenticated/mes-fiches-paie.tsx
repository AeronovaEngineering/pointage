import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { fetchCurrentUser } from "@/lib/current-user";
import { fetchFichesPaie, moisLabel } from "@/lib/fiche-paie";
import { downloadFichePaiePDF } from "@/lib/fiche-paie-pdf";
import { EmptyState, PageHeader, PageSkeleton, Panel, RowsSkeleton } from "@/components/v2/ui";
import { Button } from "@/components/ui/button";
import { Download, FileText, Wallet } from "lucide-react";

export const Route = createFileRoute("/_authenticated/mes-fiches-paie")({
  component: MesFichesPaie,
});

function MesFichesPaie() {
  const { data: user } = useQuery({ queryKey: ["current-user"], queryFn: fetchCurrentUser });

  const { data: fiches = [], isLoading } = useQuery({
    queryKey: ["mes-fiches-paie", user?.id],
    enabled: !!user,
    queryFn: () => fetchFichesPaie(user!.id),
  });

  if (!user) return <PageSkeleton metrics={0} rows={3} />;

  const infos = (f: any) => ({
    nom: user.nom,
    prenom: user.prenom,
    poste: user.poste,
    departement: user.departement,
    cni: user.cni,
    num_secu: user.num_secu,
    date_embauche: user.date_embauche,
    type_contrat: user.type_contrat,
    situation_familiale: (user as any).situation_familiale,
    nombre_enfants: (user as any).nombre_enfants,
    mode_paiement: f.mode_paiement,
  });
  const [derniere, ...anciennes] = fiches;
  const fmtNet = (n: number) => `${Number(n).toLocaleString("fr-FR", { minimumFractionDigits: 3, maximumFractionDigits: 3 })} DT`;

  return (
    <div className="space-y-6 max-w-3xl">
      <PageHeader title="Mes fiches de paie" description="Vos bulletins validés, à télécharger en PDF." />

      {isLoading ? (
        <RowsSkeleton rows={3} />
      ) : !derniere ? (
        <Panel>
          <EmptyState icon={FileText} title="Aucune fiche pour l'instant">
            Votre fiche apparaîtra ici dès qu'elle aura été validée par l'administration.
          </EmptyState>
        </Panel>
      ) : (
        <>
          <section className="relative overflow-hidden rounded-2xl bg-navy p-5 sm:p-6 text-white">
            <div className="pointer-events-none absolute -right-10 -top-12 h-40 w-40 rounded-full border border-gold/25" aria-hidden />
            <div className="relative flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <div className="text-sm text-white/65">Dernière fiche, {moisLabel(derniere.mois).toLowerCase()}</div>
                <div className="mt-1 text-[2.2rem] font-semibold leading-none tabular tracking-tight">{fmtNet(derniere.net_a_payer)}</div>
                <div className="mt-1 text-sm text-white/65">net à payer</div>
                {Number(derniere.prime_repas ?? 0) > 0 && (
                  <div className="mt-2 text-sm text-white/80">
                    + {fmtNet(Number(derniere.prime_repas))} sur la carte Pluxee (repas)
                  </div>
                )}
              </div>
              <Button className="bg-gold text-navy-deep hover:bg-gold/90" onClick={() => downloadFichePaiePDF(derniere, infos(derniere))}>
                <Download className="h-4 w-4" />
                Télécharger le PDF
              </Button>
            </div>
          </section>

          {anciennes.length > 0 && (
            <Panel title="Fiches précédentes" bodyClassName="p-0 sm:p-0">
              <ul className="divide-y">
                {anciennes.map((f) => (
                  <li key={f.id} className="flex items-center gap-3 px-4 py-3 sm:px-5">
                    <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-secondary text-navy">
                      <Wallet className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-navy">{moisLabel(f.mois)}</div>
                      <div className="text-sm text-muted-foreground tabular">
                        {fmtNet(f.net_a_payer)}
                        {Number(f.prime_repas ?? 0) > 0 && ` · + ${fmtNet(Number(f.prime_repas))} Pluxee`}
                      </div>
                    </div>
                    <Button variant="ghost" size="sm" onClick={() => downloadFichePaiePDF(f, infos(f))}>
                      <Download className="h-4 w-4" />
                      PDF
                    </Button>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </>
      )}
    </div>
  );
}