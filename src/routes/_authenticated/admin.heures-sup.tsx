import { createFileRoute } from "@tanstack/react-router";
import { confirmer } from "@/components/v2/confirmer";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { displayName } from "@/lib/current-user";
import {
  BilanHeuresSup,
  Gravite,
  ajouterHoraireSpecial,
  LigneManuelle,
  definirLignesBilan,
  fmtDuree,
  devaliderBilan,
  fetchBilans,
  fetchHorairesSpeciaux,
  fmtDT,
  genererBilan,
  genererBilansAnnee,
  supprimerHoraireSpecial,
  updateBilan,
  validerBilan,
} from "@/lib/heures-sup";
import { downloadBilanHeuresSupPDF } from "@/lib/heures-sup-pdf";
import { moisLabel } from "@/lib/fiche-paie";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import {
  AlertTriangle,
  CalendarClock,
  ChevronRight,
  Download,
  Info,
  Lock,
  LockOpen,
  RefreshCw,
  Timer,
  Trash2,
  XCircle,
} from "lucide-react";

export const Route = createFileRoute("/_authenticated/admin/heures-sup")({
  component: AdminHeuresSup,
});

const ANNEE_COURANTE = new Date().getFullYear();
const ANNEES = Array.from(
  { length: Math.max(ANNEE_COURANTE - 2026 + 1, 1) },
  (_, i) => ANNEE_COURANTE - i,
);

const GRAVITE_STYLE: Record<Gravite, { label: string; cls: string; Icon: typeof XCircle }> = {
  erreur: { label: "Erreur", cls: "bg-red-100 text-red-800 border-red-200", Icon: XCircle },
  avertissement: {
    label: "À vérifier",
    cls: "bg-amber-100 text-amber-800 border-amber-200",
    Icon: AlertTriangle,
  },
  info: { label: "Info", cls: "bg-slate-100 text-slate-700 border-slate-200", Icon: Info },
};

function fmtDateFR(iso: string) {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

function AdminHeuresSup() {
  const [annee, setAnnee] = useState(ANNEE_COURANTE);

  return (
    <div className="space-y-5 max-w-6xl">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[1.65rem] leading-tight md:text-[2rem] font-semibold tracking-[-0.02em] text-navy">Bilan annuel</h1>
          <p className="text-sm text-muted-foreground">
            Solde d'heures sup. (à la minute) et samedis / repos travaillés (journée payée double), réglés en fin d'année.
          </p>
        </div>
        <Select value={String(annee)} onValueChange={(v) => setAnnee(Number(v))}>
          <SelectTrigger className="w-28">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ANNEES.map((a) => (
              <SelectItem key={a} value={String(a)}>
                {a}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <Tabs defaultValue="bilans">
        <TabsList className="w-full sm:w-auto grid grid-cols-2 sm:inline-flex">
          <TabsTrigger value="bilans">
            <Timer className="w-4 h-4 mr-1" />
            Bilans
          </TabsTrigger>
          <TabsTrigger value="horaires">
            <CalendarClock className="w-4 h-4 mr-1" />
            Règles
          </TabsTrigger>
        </TabsList>
        <TabsContent value="bilans" className="mt-4">
          <BilansTab annee={annee} />
        </TabsContent>
        <TabsContent value="horaires" className="mt-4">
          <HorairesTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ------------------------------------------------------------------
// Employés (l'admin ne pointe pas : exclu)
// ------------------------------------------------------------------
function useEmployes() {
  return useQuery({
    queryKey: ["employees-list-hs"],
    queryFn: async () => {
      const [{ data: profiles }, { data: roles }] = await Promise.all([
        supabase
          .from("profiles")
          .select("id,nom,prenom,poste,departement,cni,num_secu,date_embauche,actif")
          .order("nom"),
        supabase.from("user_roles").select("user_id,role"),
      ]);
      const adminIds = new Set(
        (roles ?? []).filter((r) => r.role === "admin").map((r) => r.user_id),
      );
      return (profiles ?? []).filter((p) => !adminIds.has(p.id));
    },
  });
}

// ------------------------------------------------------------------
// Onglet Bilans
// ------------------------------------------------------------------
function BilansTab({ annee }: { annee: number }) {
  const qc = useQueryClient();
  const { data: employes = [] } = useEmployes();
  const { data: bilans = [], isLoading } = useQuery({
    queryKey: ["bilans-hs", annee],
    queryFn: () => fetchBilans(annee),
  });
  const [busy, setBusy] = useState(false);
  const [ouvert, setOuvert] = useState<BilanHeuresSup | null>(null);

  const refresh = () => qc.invalidateQueries({ queryKey: ["bilans-hs", annee] });

  const lignes = useMemo(() => {
    const parUser = new Map(bilans.map((b) => [b.user_id, b]));
    return employes
      .map((e) => ({ emp: e, bilan: parUser.get(e.id) }))
      .filter((l) => l.bilan || l.emp.actif)
      .sort((a, b) => (b.bilan?.montant_total ?? -1) - (a.bilan?.montant_total ?? -1));
  }, [employes, bilans]);

  const t = useMemo(
    () =>
      bilans.reduce(
        (acc, b) => ({
          h: acc.h + Math.round((b.heures ?? 0) * 60),
          hs: acc.hs + b.montant_heures_sup,
          rep: acc.rep + b.montant_repos,
          pr: acc.pr + b.montant_lignes,
          tot: acc.tot + b.montant_total,
          v: acc.v + (b.statut === "validee" ? 1 : 0),
        }),
        { h: 0, hs: 0, rep: 0, pr: 0, tot: 0, v: 0 },
      ),
    [bilans],
  );

  const calculerTout = async () => {
    setBusy(true);
    try {
      const res = await genererBilansAnnee(annee);
      toast.success(
        `${res.length} bilan(s) recalculé(s). Les bilans validés n'ont pas été modifiés.`,
      );
      refresh();
    } catch (e: any) {
      toast.error(e.message ?? "Erreur de calcul");
    } finally {
      setBusy(false);
    }
  };

  const recalculerUn = async (userId: string) => {
    try {
      await genererBilan(userId, annee);
      refresh();
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  const Statut = ({ b }: { b?: BilanHeuresSup }) =>
    !b ? (
      <span className="text-xs text-muted-foreground">Non calculé</span>
    ) : b.statut === "validee" ? (
      <Badge className="bg-green-600 hover:bg-green-600">Validé</Badge>
    ) : (
      <Badge variant="secondary">Brouillon</Badge>
    );

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Total à payer" value={fmtDT(t.tot)} strong />
        <Stat label="Heures sup." value={fmtDT(t.hs)} sub={`solde ${fmtDuree(t.h, true)}`} />
        <Stat label="Samedis / repos " value={fmtDT(t.rep + t.pr)} />
        <Stat label="Bilans validés" value={`${t.v} / ${bilans.length}`} />
      </div>

      <Card>
        <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 space-y-0">
          <div>
            <CardTitle className="text-base">Bilans {annee}</CardTitle>
            <p className="text-sm text-muted-foreground mt-1">
              Recalculés chaque nuit à partir des pointages.
            </p>
          </div>
          <Button onClick={calculerTout} disabled={busy} className="w-full sm:w-auto">
            <RefreshCw className={`w-4 h-4 mr-2 ${busy ? "animate-spin" : ""}`} />
            Recalculer maintenant
          </Button>
        </CardHeader>
        <CardContent className="px-3 sm:px-6">
          {isLoading && <p className="text-center text-muted-foreground py-6">Chargement…</p>}
          {!isLoading && lignes.length === 0 && (
            <p className="text-center text-muted-foreground py-8">
              Aucun bilan pour {annee}. Cliquez sur « Recalculer maintenant ».
            </p>
          )}

          {/* Mobile : cartes */}
          <div className="md:hidden space-y-2">
            {lignes.map(({ emp, bilan }) => (
              <button
                key={emp.id}
                type="button"
                onClick={() => (bilan ? setOuvert(bilan) : recalculerUn(emp.id))}
                className="w-full text-left rounded-lg border p-3 active:bg-muted"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium truncate">{displayName(emp)}</div>
                    <div className="text-xs text-muted-foreground">
                      {bilan
                        ? `solde ${fmtDuree(Math.round(bilan.heures * 60), true)} · ${bilan.jours_repos_travailles} samedi(s)`
                        : "Toucher pour calculer"}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-semibold">{bilan ? fmtDT(bilan.montant_total) : "—"}</div>
                    <div className="flex items-center gap-1 justify-end mt-1">
                      <Statut b={bilan} />
                      <ChevronRight className="w-4 h-4 text-muted-foreground" />
                    </div>
                  </div>
                </div>
              </button>
            ))}
          </div>

          {/* Bureau : tableau */}
          <div className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Employé</TableHead>
                  <TableHead className="text-right">Solde</TableHead>
                  <TableHead className="text-right">Heures sup.</TableHead>
                  <TableHead className="text-right">Samedis</TableHead>
                  <TableHead className="text-right">Lignes ajoutées</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead>Statut</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {lignes.map(({ emp, bilan }) => (
                  <TableRow key={emp.id}>
                    <TableCell>
                      <div className="font-medium">{displayName(emp)}</div>
                      <div className="text-xs text-muted-foreground">{emp.poste ?? ""}</div>
                    </TableCell>
                    <TableCell className={`text-right tabular ${bilan && bilan.heures < 0 ? "text-red-700" : ""}`}>
                      {bilan ? fmtDuree(Math.round(bilan.heures * 60), true) : "—"}
                    </TableCell>
                    <TableCell className="text-right">
                      {bilan ? fmtDT(bilan.montant_heures_sup) : "—"}
                    </TableCell>
                    <TableCell className="text-right tabular">
                      {bilan && bilan.jours_repos_travailles ? `${bilan.jours_repos_travailles} j` : "—"}
                    </TableCell>
                    <TableCell className="text-right">
                      {bilan && bilan.montant_lignes ? fmtDT(bilan.montant_lignes) : "—"}
                    </TableCell>
                    <TableCell className="text-right font-semibold">
                      {bilan ? fmtDT(bilan.montant_total) : "—"}
                    </TableCell>
                    <TableCell>
                      <Statut b={bilan} />
                    </TableCell>
                    <TableCell className="text-right">
                      {bilan ? (
                        <Button size="sm" variant="outline" onClick={() => setOuvert(bilan)}>
                          Ouvrir
                        </Button>
                      ) : (
                        <Button size="sm" variant="ghost" onClick={() => recalculerUn(emp.id)}>
                          Calculer
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
              {bilans.length > 0 && (
                <TableFooter>
                  <TableRow>
                    <TableCell>Total</TableCell>
                    <TableCell className="text-right tabular">{fmtDuree(t.h, true)}</TableCell>
                    <TableCell className="text-right">{fmtDT(t.hs)}</TableCell>
                    <TableCell />
                    <TableCell className="text-right">{fmtDT(t.pr)}</TableCell>
                    <TableCell className="text-right">{fmtDT(t.tot)}</TableCell>
                    <TableCell colSpan={3} />
                  </TableRow>
                </TableFooter>
              )}
            </Table>
          </div>
        </CardContent>
      </Card>

      <BilanDialog
        bilan={ouvert}
        employe={employes.find((e) => e.id === ouvert?.user_id)}
        onClose={() => setOuvert(null)}
        onChange={(b) => {
          setOuvert(b);
          refresh();
        }}
      />
    </div>
  );
}

function Stat({
  label,
  value,
  sub,
  strong,
}: {
  label: string;
  value: string;
  sub?: string;
  strong?: boolean;
}) {
  return (
    <Card className={strong ? "border-primary/40 bg-primary/5" : ""}>
      <CardContent className="p-4">
        <div className="text-xs sm:text-sm text-muted-foreground">{label}</div>
        <div className="text-lg sm:text-2xl font-semibold mt-1">{value}</div>
        {sub && <div className="text-xs text-muted-foreground">{sub}</div>}
      </CardContent>
    </Card>
  );
}

function BilanDialog({
  bilan,
  employe,
  onClose,
  onChange,
}: {
  bilan: BilanHeuresSup | null;
  employe: any;
  onClose: () => void;
  onChange: (b: BilanHeuresSup) => void;
}) {
  const [commentaire, setCommentaire] = useState("");
  const [datePaiement, setDatePaiement] = useState("");
  const [busy, setBusy] = useState(false);
  const [lastId, setLastId] = useState<string | null>(null);

  if (bilan && bilan.id !== lastId) {
    setLastId(bilan.id);
    setCommentaire(bilan.commentaire_admin ?? "");
    setDatePaiement(bilan.date_paiement ?? "");
  }
  if (!bilan) return null;

  const valide = bilan.statut === "validee";
  const dejaPaye = Number(bilan.details?.montant_deja_paye_fiches ?? 0);

  const run = async (fn: () => Promise<BilanHeuresSup>, msg: string) => {
    setBusy(true);
    try {
      const b = await fn();
      toast.success(msg);
      onChange(b);
    } catch (e: any) {
      toast.error(e.message ?? "Erreur");
    } finally {
      setBusy(false);
    }
  };

  const enregistrer = () =>
    run(async () => {
      await updateBilan(bilan.id, {
        commentaire_admin: commentaire || null,
        date_paiement: datePaiement || null,
      });
      return {
        ...bilan,
        commentaire_admin: commentaire || null,
        date_paiement: datePaiement || null,
      };
    }, "Enregistré");

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl w-[calc(100vw-1rem)] max-h-[92vh] overflow-y-auto p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle className="text-left">
            {employe ? displayName(employe) : "Employé"} — {bilan.annee}
          </DialogTitle>
        </DialogHeader>

        <div className="text-xs sm:text-sm text-muted-foreground">
          Du {fmtDateFR(bilan.periode_debut)} au {fmtDateFR(bilan.periode_fin)} · heure sup.{" "}
          {bilan.taux_heure_sup.toFixed(3)} DT
          {bilan.details?.taux_personnalise ? " (taux fixé)" : ` (${Math.round(Number((bilan.details as any)?.majoration ?? 1.25) * 100)} %)`} · heure normale{" "}
          {(bilan.details?.taux_horaire ?? bilan.taux_journalier / 8).toFixed(3)} DT
        </div>

        {dejaPaye > 0 && (
          <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-900">
            Attention : {fmtDT(dejaPaye)} d'heures sup. ou de repos figurent déjà sur des
            fiches de paie validées de la période. Vérifiez-les pour éviter un double paiement.
          </div>
        )}

        <div className="rounded-lg border divide-y text-sm">
          {bilan.report_minutes < 0 && (
            <Ligne label={`Solde négatif reporté de ${bilan.annee - 1}`} value={fmtDuree(bilan.report_minutes, true)} />
          )}
          <Ligne
            label={`Heures sup. (${Math.round(Number((bilan.details as any)?.majoration ?? 1.25) * 100)} %) · solde ${fmtDuree(Math.round(bilan.heures * 60), true)}${bilan.heures < 0 ? ` → rien à payer, reporté sur ${bilan.annee + 1}` : ""}`}
            value={fmtDT(bilan.montant_heures_sup)}
          />
          <Ligne
            label={`Samedis / repos travaillés · ${bilan.jours_repos_travailles} j × 2 journées`}
            value={fmtDT(bilan.montant_repos)}
          />
          {bilan.lignes_manuelles.map((l, i) => (
            <Ligne key={i} label={l.libelle} value={fmtDT(Number(l.montant))} />
          ))}
          <Ligne label="Total à payer" value={fmtDT(bilan.montant_total)} strong />
        </div>
        <p className="text-xs text-muted-foreground">
          Solde de {fmtDuree(Math.round(bilan.heures * 60), true)} sur {bilan.jours_comptes} jours (retards déduits). Les
          primes déjà versées ne sont pas reprises ici.
        </p>

        {!valide && (
          <LignesEditor
            bilan={bilan}
            busy={busy}
            onSave={(lignes) => run(() => definirLignesBilan(bilan.id, lignes), "Lignes enregistrées")}
          />
        )}

        <div className="overflow-x-auto -mx-1">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Mois</TableHead>
                <TableHead className="text-right">Solde</TableHead>
                <TableHead className="text-right">Cumul</TableHead>
                <TableHead className="text-right">Samedis</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(bilan.details?.par_mois ?? []).map((m) => (
                <TableRow key={m.mois}>
                  <TableCell className="whitespace-nowrap">{moisLabel(m.mois)}</TableCell>
                  <TableCell className="text-right font-medium tabular">
                    {fmtDuree(m.minutes_net ?? Math.round(Number(m.heures) * 60), true)}
                  </TableCell>
                  <TableCell className="text-right text-muted-foreground tabular">
                    {fmtDuree(m.cumul_minutes ?? Math.round(Number(m.cumul) * 60), true)}
                  </TableCell>
                  <TableCell className="text-right tabular">
                    {m.jours_repos ? `${m.jours_repos} j` : "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2 space-y-1">
            <Label>Commentaire</Label>
            <Textarea
              value={commentaire}
              onChange={(e) => setCommentaire(e.target.value)}
              rows={2}
            />
          </div>
          <div className="space-y-1">
            <Label>Date de paiement</Label>
            <Input
              type="date"
              value={datePaiement}
              onChange={(e) => setDatePaiement(e.target.value)}
            />
          </div>
        </div>

        <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2 sm:justify-end">
          <Button variant="outline" onClick={enregistrer} disabled={busy}>
            Enregistrer
          </Button>
          <Button variant="outline" onClick={() => downloadBilanHeuresSupPDF(bilan, employe ?? {})}>
            <Download className="w-4 h-4 mr-2" />
            PDF
          </Button>
          {!valide && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => run(() => genererBilan(bilan.user_id, bilan.annee), "Bilan recalculé")}
            >
              <RefreshCw className="w-4 h-4 mr-2" />
              Recalculer
            </Button>
          )}
          {valide ? (
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => run(() => devaliderBilan(bilan.id), "Bilan rouvert en brouillon")}
            >
              <LockOpen className="w-4 h-4 mr-2" />
              Dévalider
            </Button>
          ) : (
            <Button
              disabled={busy}
              onClick={() => run(() => validerBilan(bilan.id), "Bilan validé")}
            >
              <Lock className="w-4 h-4 mr-2" />
              Valider
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Ligne({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div
      className={`flex justify-between gap-3 px-3 py-2 ${strong ? "bg-muted font-semibold" : ""}`}
    >
      <span>{label}</span>
      <span className="whitespace-nowrap">{value}</span>
    </div>
  );
}

// ------------------------------------------------------------------
function HorairesTab() {
  const qc = useQueryClient();
  const { data: horaires = [] } = useQuery({
    queryKey: ["horaires-speciaux"],
    queryFn: fetchHorairesSpeciaux,
  });
  const { data: params } = useQuery({
    queryKey: ["parametres-bureau-hs"],
    queryFn: async () =>
      (await (supabase as any).from("parametres_bureau").select("*").eq("id", 1).maybeSingle())
        .data,
  });
  const [form, setForm] = useState({
    libelle: "",
    date_debut: "",
    date_fin: "",
    heure_debut: "08:00",
    heure_fin: "14:00",
    pause_minutes: 0,
  });

  const ajouter = async () => {
    if (!form.libelle || !form.date_debut || !form.date_fin)
      return toast.error("Libellé et dates requis");
    try {
      await ajouterHoraireSpecial(form);
      toast.success(
        "Horaire ajouté. Les bilans seront recalculés cette nuit (ou « Recalculer maintenant »).",
      );
      setForm({ ...form, libelle: "", date_debut: "", date_fin: "" });
      qc.invalidateQueries({ queryKey: ["horaires-speciaux"] });
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  const supprimer = async (id: string) => {
    if (!(await confirmer({ titre: "Supprimer cet horaire spécial ?", ok: "Supprimer", danger: true }))) return;
    try {
      await supprimerHoraireSpecial(id);
      qc.invalidateQueries({ queryKey: ["horaires-speciaux"] });
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  const hhmm = (t?: string) => (t ?? "").slice(0, 5);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Règles de calcul</CardTitle>
        </CardHeader>
        <CardContent className="text-sm">
          <ul className="space-y-2 list-disc pl-4">
            <li>
              Comptage depuis le{" "}
              <b>
                {params?.date_debut_heures_sup
                  ? fmtDateFR(params.date_debut_heures_sup)
                  : "01/08/2026"}
              </b>
              .
            </li>
            <li>
              Horaire normal{" "}
              <b>
                {hhmm(params?.heure_debut_journee) || "08:00"}–
                {hhmm(params?.heure_fin_journee) || "17:00"}
              </b>
              , pause <b>{params?.pause_minutes ?? 60} min</b> (8 h dues). Séance unique : voir les horaires
              spéciaux ci-dessous.
            </li>
            <li>
              Comptage à la minute : chaque minute en plus s'ajoute au solde, chaque minute en moins
              (retard, départ anticipé, pause plus longue) est retirée. Le solde peut baisser.
            </li>
            <li>Retard dès 08:01, compté à partir de 08:00.</li>
            <li>
              Pause non pointée : comptée comme <b>non prise</b>. Pause pointée de moins de 60 min :
              durée réelle.
            </li>
            <li>
              Aucune sortie pointée avant 22:00 : sortie comptée à 17:00 (14:00 en séance unique). Une sortie
              réellement pointée, même tard, compte en heures sup.
            </li>
            <li>Samedi, dimanche, férié travaillé : hors solde ; la journée est payée double (2 × salaire ÷ 22).</li>
            <li>
              Paiement : solde positif × (salaire ÷ 22 ÷ 8), sans majoration (× 1), ou le taux fixé pour la
              personne. Un solde
              négatif en fin d'année est reporté sur l'année suivante. Primes déjà versées non reprises ;
              ajoutez une ligne (ex. prime de fin d'année) dans le bilan.
            </li>
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Horaires spéciaux (séance unique, Ramadan…)</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            {horaires.length === 0 && (
              <p className="text-sm text-muted-foreground">Aucun horaire spécial.</p>
            )}
            {horaires.map((h) => (
              <div
                key={h.id}
                className="flex items-center justify-between rounded-lg border p-3 gap-2"
              >
                <div className="min-w-0">
                  <div className="font-medium truncate">{h.libelle}</div>
                  <div className="text-xs text-muted-foreground">
                    {fmtDateFR(h.date_debut)} → {fmtDateFR(h.date_fin)} · {hhmm(h.heure_debut)}–
                    {hhmm(h.heure_fin)} · pause {h.pause_minutes} min
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => supprimer(h.id)}
                  aria-label="Supprimer"
                >
                  <Trash2 className="w-4 h-4" />
                </Button>
              </div>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2 border-t pt-4">
            <div className="col-span-2 space-y-1">
              <Label>Libellé</Label>
              <Input
                placeholder="Ramadan 2027"
                value={form.libelle}
                onChange={(e) => setForm({ ...form, libelle: e.target.value })}
              />
            </div>
            <div className="space-y-1">
              <Label>Du</Label>
              <Input
                type="date"
                value={form.date_debut}
                onChange={(e) => setForm({ ...form, date_debut: e.target.value })}
              />
            </div>
            <div className="space-y-1">
              <Label>Au</Label>
              <Input
                type="date"
                value={form.date_fin}
                onChange={(e) => setForm({ ...form, date_fin: e.target.value })}
              />
            </div>
            <div className="space-y-1">
              <Label>Début</Label>
              <Input
                type="time"
                value={form.heure_debut}
                onChange={(e) => setForm({ ...form, heure_debut: e.target.value })}
              />
            </div>
            <div className="space-y-1">
              <Label>Fin</Label>
              <Input
                type="time"
                value={form.heure_fin}
                onChange={(e) => setForm({ ...form, heure_fin: e.target.value })}
              />
            </div>
            <div className="space-y-1">
              <Label>Pause (min)</Label>
              <Input
                type="number"
                min={0}
                value={form.pause_minutes}
                onChange={(e) => setForm({ ...form, pause_minutes: Number(e.target.value) })}
              />
            </div>
            <div className="flex items-end">
              <Button className="w-full" onClick={ajouter}>
                Ajouter
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

// Lignes ajoutées à la main (ex. « Prime de fin d'année »), comprises dans le total
function LignesEditor({
  bilan,
  busy,
  onSave,
}: {
  bilan: BilanHeuresSup;
  busy: boolean;
  onSave: (lignes: LigneManuelle[]) => void;
}) {
  const [lignes, setLignes] = useState<{ libelle: string; montant: string }[]>(() =>
    bilan.lignes_manuelles.map((l) => ({ libelle: l.libelle, montant: String(l.montant) })),
  );
  const valides = lignes.filter((l) => l.libelle.trim() && l.montant !== "" && !isNaN(Number(l.montant)));
  const maj = (i: number, k: "libelle" | "montant", v: string) =>
    setLignes((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  return (
    <div className="rounded-lg border p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="text-sm font-medium">Lignes ajoutées</div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => setLignes((ls) => [...ls, { libelle: lignes.length ? "" : "Prime de fin d'année", montant: "" }])}
        >
          Ajouter une ligne
        </Button>
      </div>
      {lignes.length === 0 && (
        <p className="text-xs text-muted-foreground">Aucune. Exemple : prime de fin d'année.</p>
      )}
      {lignes.map((l, i) => (
        <div key={i} className="flex items-center gap-2">
          <Input
            value={l.libelle}
            onChange={(e) => maj(i, "libelle", e.target.value)}
            placeholder="Libellé"
            className="h-9 min-w-0 flex-1"
            aria-label="Libellé"
          />
          <Input
            type="number"
            step="0.001"
            value={l.montant}
            onChange={(e) => maj(i, "montant", e.target.value)}
            placeholder="DT"
            className="h-9 w-24 sm:w-32"
            aria-label="Montant en DT"
          />
          <Button
            size="sm"
            variant="ghost"
            className="h-9 px-2 text-muted-foreground"
            onClick={() => setLignes((ls) => ls.filter((_, j) => j !== i))}
            aria-label="Retirer la ligne"
          >
            Retirer
          </Button>
        </div>
      ))}
      {(lignes.length > 0 || bilan.lignes_manuelles.length > 0) && (
        <div className="flex justify-end">
          <Button
            size="sm"
            disabled={busy || valides.length !== lignes.length}
            onClick={() => onSave(valides.map((l) => ({ libelle: l.libelle.trim(), montant: Number(l.montant) })))}
          >
            Enregistrer les lignes
          </Button>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------
// Onglet Avant / après : ancien calcul (sauvegardé) et nouveau, par mois
// ------------------------------------------------------------------
