// Onglet « Heures sup. » de la fiche employé (admin) : solde de l'année (à la
// minute, positif ou négatif), détail mois par mois et jour par jour, semaine
// par semaine. L'admin peut déclarer une pause prise quand elle n'a pas été pointée.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useState,
} from "react";
import { Link } from "@tanstack/react-router";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { toast } from "sonner";
import {
  ArrowRight,
  CalendarDays,
  Timer,
  Wallet,
} from "lucide-react";
import {
  calculerHeuresSup,
  definirTauxHeureSup,
  fmtDT,
  fmtDuree,
} from "@/lib/heures-sup";
import { moisLabel } from "@/lib/fiche-paie";

const ANNEE = new Date().getFullYear();
const ANNEES = Array.from({ length: Math.max(ANNEE - 2026 + 1, 1) }, (_, i) => ANNEE - i);

const jourFR = (iso: string) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString("fr-FR", {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
  });
const couleur = (m: number | null | undefined) =>
  m === null || m === undefined || m === 0 ? "" : m > 0 ? "text-emerald-700" : "text-red-700";

/** Semaines du mois numérotées 1, 2, 3… (du lundi au dimanche). */
export function semainesDuMois<T extends { jour: string; semaine?: string }>(jours: T[]) {
  const groupes = new Map<string, T[]>();
  for (const j of jours) {
    const d = new Date(`${j.jour}T12:00:00`);
    const lundi = new Date(d);
    lundi.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    const cle = lundi.toISOString().slice(0, 10);
    if (!groupes.has(cle)) groupes.set(cle, []);
    groupes.get(cle)!.push(j);
  }
  return [...groupes.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([lundi, js], i) => {
      const fin = new Date(`${lundi}T12:00:00`);
      fin.setDate(fin.getDate() + 6);
      return { numero: i + 1, lundi, dimanche: fin.toISOString().slice(0, 10), jours: js };
    });
}

export function HeuresSupEmploye({ userId }: { userId: string }) {
  const [annee, setAnnee] = useState(ANNEE);

  const { data: calc, isLoading } = useQuery({
    queryKey: ["hs-employe", userId, annee],
    queryFn: () => calculerHeuresSup(userId, annee),
  });


  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Solde payé en fin d'année ·{" "}
          {calc
            ? `du ${calc.periode_debut.split("-").reverse().join("/")} au ${calc.periode_fin.split("-").reverse().join("/")}`
            : "…"}
        </p>
        <div className="flex items-center gap-2">
          <Select
            value={String(annee)}
            onValueChange={(v) => {
              setAnnee(Number(v));
            }}
          >
            <SelectTrigger className="w-28 h-9">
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
          <Button asChild variant="outline" size="sm">
            <Link to="/admin/heures-sup">
              Bilans <ArrowRight className="w-4 h-4 ml-1" />
            </Link>
          </Button>
        </div>
      </div>

      {isLoading || !calc ? (
        <p className="text-sm text-muted-foreground">Calcul…</p>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Kpi
              icon={Timer}
              label="Solde heures sup."
              value={fmtDuree(calc.minutes_total, true)}
              valueClass={couleur(calc.minutes_total)}
              sub={
                calc.report_minutes
                  ? `dont ${fmtDuree(calc.report_minutes, true)} reporté de ${annee - 1}`
                  : `${calc.jours_comptes} jours comptés${calc.minutes_total < 0 ? " · reporté sur " + (annee + 1) : ""}`
              }
            />
            <Kpi
              icon={CalendarDays}
              label="Samedis / repos (journée × 2)"
              value={`${calc.jours_repos_travailles} j`}
              sub={fmtDT(calc.montant_repos)}
            />
            <TauxKpi userId={userId} calc={calc} />
            <Kpi
              icon={Wallet}
              label="Estimé à ce jour"
              value={fmtDT(calc.montant_calcule)}
              sub={`dont heures sup. ${fmtDT(calc.montant_heures_sup)}`}
              strong
            />
          </div>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Par mois</CardTitle>
            </CardHeader>
            <CardContent className="px-2 sm:px-6">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Mois</TableHead>
                    <TableHead className="text-right">Solde du mois</TableHead>
                    <TableHead className="text-right">Cumul</TableHead>
                    <TableHead className="text-right hidden sm:table-cell">Samedis</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {calc.par_mois.map((m) => (
                    <TableRow key={m.mois}>
                      <TableCell className="font-medium whitespace-nowrap">{moisLabel(m.mois)}</TableCell>
                      <TableCell className={`text-right font-medium tabular ${couleur(m.minutes_net)}`}>
                        {fmtDuree(m.minutes_net, true)}
                      </TableCell>
                      <TableCell className={`text-right tabular ${couleur(m.cumul_minutes)}`}>
                        {fmtDuree(m.cumul_minutes, true)}
                      </TableCell>
                      <TableCell className="text-right hidden sm:table-cell tabular">
                        {m.jours_repos ? `${m.jours_repos} j` : "—"}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

        </>
      )}
    </div>
  );
}

function Kpi({
  icon: Icon,
  label,
  value,
  sub,
  strong,
  valueClass = "",
}: {
  icon: typeof Timer;
  label: string;
  value: string;
  sub?: string;
  strong?: boolean;
  valueClass?: string;
}) {
  return (
    <Card className={strong ? "border-primary/40 bg-primary/5" : ""}>
      <CardContent className="p-4">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Icon className="w-3.5 h-3.5" />
          {label}
        </div>
        <div className={`text-xl sm:text-2xl font-semibold mt-1 tabular ${valueClass}`}>{value}</div>
        {sub && <div className="text-xs text-muted-foreground mt-0.5">{sub}</div>}
      </CardContent>
    </Card>
  );
}

// Taux d'une heure sup. : automatique (salaire ÷ 22 ÷ 8 × majoration de l'année) ou fixé à la main
function TauxKpi({ userId, calc }: { userId: string; calc: { taux_heure_sup: number; taux_personnalise: boolean } }) {
  const qc = useQueryClient();
  const [edition, setEdition] = useState(false);
  const [valeur, setValeur] = useState("");
  const enregistrer = async (v: number | null) => {
    try {
      await definirTauxHeureSup(userId, v);
      toast.success(v === null ? "Taux automatique rétabli" : `Taux fixé à ${v.toFixed(3)} DT/h`);
      setEdition(false);
      qc.invalidateQueries({ queryKey: ["hs-employe", userId] });
    } catch (e: any) {
      toast.error(e.message ?? "Erreur");
    }
  };
  return (
    <Card>
      <CardContent className="p-4">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Wallet className="w-3.5 h-3.5" />
          Heure sup.
        </div>
        {edition ? (
          <div className="mt-1 flex items-center gap-1.5">
            <Input
              autoFocus
              type="number"
              step="0.001"
              min="0"
              value={valeur}
              onChange={(e) => setValeur(e.target.value)}
              className="h-8 w-24"
              aria-label="Taux heure sup. en DT"
            />
            <Button size="sm" className="h-8" disabled={!valeur} onClick={() => enregistrer(Number(valeur))}>
              OK
            </Button>
          </div>
        ) : (
          <div className="text-xl sm:text-2xl font-semibold mt-1">{fmtDT(calc.taux_heure_sup)}</div>
        )}
        <div className="text-xs text-muted-foreground mt-0.5 flex flex-wrap gap-x-2">
          <span>
            {calc.taux_personnalise
              ? "taux fixé"
              : `salaire ÷ 22 ÷ 8 × ${Number((calc as any).majoration ?? 1.25).toLocaleString("fr-FR")}`}
          </span>
          {!edition && (
            <button type="button" className="underline hover:text-navy" onClick={() => { setValeur(String(calc.taux_heure_sup)); setEdition(true); }}>
              modifier
            </button>
          )}
          {calc.taux_personnalise && !edition && (
            <button type="button" className="underline hover:text-navy" onClick={() => enregistrer(null)}>
              automatique
            </button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
