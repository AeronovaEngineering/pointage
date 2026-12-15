// Carte de pointage V2 : la journée en trajectoire + UN bouton principal qui
// propose toujours la prochaine étape (arrivée → pause → reprise → sortie).
// Règles inchangées côté serveur (pointer_action : GPS, congé, doublons).
// Changement V2 : la sortie n'est plus bloquée si la pause n'a pas été pointée
// (pause prise sur chantier) ; elle est alors comptée comme prise.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Coffee, Loader2, LogIn, LogOut, MapPin, Palmtree, Play, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { QrScannerButton } from "@/components/QrScannerButton";
import { DayTrack } from "@/components/v2/DayTrack";
import { StatusPill } from "@/components/v2/ui";
import { toISODate } from "@/lib/format";
import { getPosition, pointerArriveeAvecPosition } from "@/lib/pointage-arrivee";

type Action = "arrivee" | "pause_debut" | "pause_fin" | "sortie";

const hhmm = (t?: string | null) => (t ? t.slice(0, 5) : null);
const nowHHMM = () => new Date().toTimeString().slice(0, 5);
const dureeDepuis = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  const d = new Date();
  const mins = d.getHours() * 60 + d.getMinutes() - (h * 60 + m);
  if (mins <= 0) return null;
  return mins >= 60
    ? `${Math.floor(mins / 60)} h ${String(mins % 60).padStart(2, "0")}`
    : `${mins} min`;
};

export function PointageActions({ userId }: { userId: string }) {
  const qc = useQueryClient();
  const today = toISODate(new Date());
  const [taches, setTaches] = useState("");
  const [loading, setLoading] = useState<Action | null>(null);
  const [finOuvert, setFinOuvert] = useState(false);
  const [maintenant, setMaintenant] = useState(nowHHMM());

  useEffect(() => {
    const t = setInterval(() => setMaintenant(nowHHMM()), 30_000);
    return () => clearInterval(t);
  }, []);

  const { data: p, isLoading } = useQuery({
    queryKey: ["pointage-today", userId, today],
    queryFn: async () => {
      const { data } = await supabase
        .from("pointages")
        .select("*")
        .eq("user_id", userId)
        .eq("date", today)
        .maybeSingle();
      return data;
    },
  });

  // Congé aujourd'hui : journée entière (pointage fermé) ou demi-journée (matin / après-midi)
  const { data: congeJour } = useQuery({
    queryKey: ["conge-aujourdhui", userId, today],
    queryFn: async () => {
      const { data } = await supabase
        .from("demandes")
        .select("id,demi_journee")
        .eq("user_id", userId)
        .in("type", ["conge_annuel", "absence_exceptionnelle"])
        .eq("statut", "approuve")
        .lte("date_debut", today)
        .gte("date_fin", today);
      const rows = (data ?? []) as unknown as { id: string; demi_journee: string | null }[];
      if (rows.some((r) => !r.demi_journee)) return { entier: true, demi: null as string | null };
      return { entier: false, demi: rows[0]?.demi_journee ?? null };
    },
  });
  const congeAujourdhui = !!congeJour?.entier;
  const demi = congeJour?.demi ?? null;

  // Horaire du jour (séance unique, Ramadan…) ; 08:00–17:00 par défaut
  const { data: horaire } = useQuery({
    queryKey: ["horaire-du-jour", today],
    staleTime: 60 * 60_000,
    queryFn: async () => {
      const { data } = await (supabase as any)
        .from("horaires_speciaux")
        .select("heure_debut,heure_fin,libelle")
        .lte("date_debut", today)
        .gte("date_fin", today)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      return data as { heure_debut: string; heure_fin: string; libelle: string } | null;
    },
  });
  const debutNormal = hhmm(horaire?.heure_debut) ?? "08:00";
  const finNormal = hhmm(horaire?.heure_fin) ?? "17:00";
  // Demi-journée : on ne travaille que la moitié du dû, sans pause
  //   matin en congé → 13:00–17:00 ; après-midi en congé → 08:00–12:00
  const enMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const versHeure = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  const moitie =
    (enMin(finNormal) - enMin(debutNormal) - Number((horaire as any)?.pause_minutes ?? 60)) / 2;
  const debut = demi === "matin" ? versHeure(enMin(finNormal) - moitie) : debutNormal;
  const fin = demi === "apres_midi" ? versHeure(enMin(debutNormal) + moitie) : finNormal;

  const hasArrivee = !!p?.heure_pointage;
  const hasPauseDebut = !!p?.heure_debut_pause;
  const hasPauseFin = !!p?.heure_fin_pause;
  const hasSortie = !!p?.heure_sortie;
  const enPause = hasPauseDebut && !hasPauseFin;

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["pointage-today", userId] });
    qc.invalidateQueries({ queryKey: ["pointages-month"] });
    qc.invalidateQueries({ queryKey: ["employee-stats", userId] });
    qc.invalidateQueries({ queryKey: ["ma-semaine", userId] });
  };

  const pointerArrivee = async () => {
    setLoading("arrivee");
    const r = await pointerArriveeAvecPosition();
    setLoading(null);
    if (r.status === "success")
      toast.success(`Arrivée pointée${r.heure ? ` à ${hhmm(r.heure)}` : ""}. Bonne journée !`);
    else if (r.status === "already") toast.info("Votre arrivée est déjà pointée.");
    else if (r.status === "location_denied")
      toast.error("Autorisez l'accès à votre position pour pointer depuis le bureau.");
    else toast.error(r.message);
    refresh();
  };

  const doAction = async (action: Exclude<Action, "arrivee">) => {
    if (action === "sortie" && !taches.trim()) {
      toast.error("Indiquez vos tâches du jour pour terminer la journée.");
      return;
    }
    setLoading(action);
    let lat: number | undefined;
    let lng: number | undefined;
    if (action === "pause_fin" || action === "sortie") {
      const { data: bureau } = await supabase
        .from("parametres_bureau")
        .select("latitude, longitude")
        .single();
      if (bureau?.latitude != null && bureau?.longitude != null) {
        const pos = await getPosition();
        if (!pos) {
          toast.error(
            "Impossible d'obtenir votre position. Vérifiez l'autorisation de localisation.",
          );
          setLoading(null);
          return;
        }
        lat = pos.coords.latitude;
        lng = pos.coords.longitude;
      }
    }
    const { error } = await supabase.rpc("pointer_action", {
      _action: action,
      _lat: lat,
      _lng: lng,
      _taches: action === "sortie" ? taches : undefined,
    });
    setLoading(null);
    if (error) return toast.error(error.message);
    toast.success(
      action === "pause_debut"
        ? "Bonne pause."
        : action === "pause_fin"
          ? "Reprise enregistrée."
          : "Journée terminée. Bonne soirée !",
    );
    if (action === "sortie") {
      setTaches("");
      setFinOuvert(false);
    }
    refresh();
  };

  if (congeAujourdhui) {
    return (
      <div className="flex items-center gap-3 rounded-xl bg-conge/8 p-4 text-navy">
        <Palmtree className="h-6 w-6 shrink-0 text-conge" />
        <div>
          <div className="font-medium">Vous êtes en congé aujourd'hui</div>
          <div className="text-sm text-muted-foreground">
            Profitez-en. Le pointage reprend à votre retour.
          </div>
        </div>
      </div>
    );
  }

  // Phrase d'état et action principale
  let etat: string;
  let pill: string;
  if (!hasArrivee) {
    etat =
      maintenant < debut
        ? `Votre journée commence à ${debut}.`
        : "Vous n'avez pas encore pointé votre arrivée.";
    pill = "attendu";
  } else if (hasSortie) {
    etat = `Journée terminée à ${hhmm(p!.heure_sortie)}. À demain.`;
    pill = "parti";
  } else if (enPause) {
    etat = `En pause depuis ${hhmm(p!.heure_debut_pause)}${dureeDepuis(p!.heure_debut_pause!) ? ` (${dureeDepuis(p!.heure_debut_pause!)})` : ""}.`;
    pill = "pause";
  } else {
    const d = dureeDepuis(p!.heure_pointage!);
    etat = `Arrivé à ${hhmm(p!.heure_pointage)}${d ? `, en poste depuis ${d}` : ""}.`;
    pill = p!.statut === "retard" ? "retard" : "present";
  }

  // Pas de pause un jour de demi-journée, ni après 16:00 (elle compte alors comme non prise)
  const HEURE_LIMITE_PAUSE = "16:00";
  const pausePossible = !demi && maintenant < HEURE_LIMITE_PAUSE;
  if (hasArrivee && !hasSortie && !hasPauseDebut && !demi && !pausePossible)
    etat += " Après 16:00, la pause n'est plus possible.";
  const busy = loading !== null;
  const Spin = <Loader2 className="h-5 w-5 animate-spin" />;

  return (
    <div className="space-y-4">
      {demi && (
        <div className="flex items-center gap-3 rounded-xl bg-conge/8 px-4 py-3 text-sm text-navy">
          <Palmtree className="h-5 w-5 shrink-0 text-conge" />
          <span>
            Demi-journée de congé ({demi === "matin" ? "matin" : "après-midi"}) : vous travaillez de{" "}
            <b>{debut}</b> à <b>{fin}</b>, sans pause.
          </span>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill statut={pill} />
        <span className="text-sm text-muted-foreground">{isLoading ? "…" : etat}</span>
        {horaire && (
          <span className="text-xs rounded-full bg-gold-soft px-2 py-0.5 text-gold-deep">
            {horaire.libelle}
          </span>
        )}
      </div>

      <DayTrack
        arrivee={p?.heure_pointage}
        debutPause={p?.heure_debut_pause}
        finPause={p?.heure_fin_pause}
        sortie={p?.heure_sortie}
        debut={debut}
        fin={fin}
        maintenant={hasArrivee && !hasSortie ? maintenant : null}
      />

      {!hasSortie && (
        <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
          {!hasArrivee ? (
            <>
              <Button
                size="lg"
                className="h-14 text-base rounded-xl"
                disabled={busy}
                onClick={pointerArrivee}
              >
                {loading === "arrivee" ? Spin : <MapPin className="h-5 w-5" />}
                Pointer mon arrivée
              </Button>
              <div className="sm:w-56 [&_button]:h-14 [&_button]:rounded-xl">
                <QrScannerButton onArrivee={refresh} />
              </div>
            </>
          ) : enPause ? (
            <Button
              size="lg"
              className="h-14 text-base rounded-xl sm:col-span-2"
              disabled={busy}
              onClick={() => doAction("pause_fin")}
            >
              {loading === "pause_fin" ? Spin : <Play className="h-5 w-5" />}
              Reprendre le travail
            </Button>
          ) : (
            <>
              {!hasPauseDebut && pausePossible ? (
                <Button
                  size="lg"
                  className="h-14 text-base rounded-xl"
                  disabled={busy}
                  onClick={() => doAction("pause_debut")}
                >
                  {loading === "pause_debut" ? Spin : <Coffee className="h-5 w-5" />}
                  Commencer ma pause
                </Button>
              ) : (
                <Button
                  size="lg"
                  className="h-14 text-base rounded-xl sm:col-span-2"
                  disabled={busy}
                  onClick={() => setFinOuvert(true)}
                >
                  <LogOut className="h-5 w-5" />
                  Terminer ma journée
                </Button>
              )}
              {!hasPauseDebut && pausePossible && (
                <Button
                  size="lg"
                  variant="outline"
                  className="h-14 rounded-xl sm:w-56"
                  disabled={busy}
                  onClick={() => setFinOuvert(true)}
                >
                  <LogOut className="h-5 w-5" />
                  Terminer ma journée
                </Button>
              )}
            </>
          )}
        </div>
      )}

      {hasSortie && p?.taches_realisees && (
        <div className="rounded-xl bg-muted/60 p-3 text-sm">
          <div className="mb-1 flex items-center gap-1.5 font-medium text-navy">
            <CheckCircle2 className="h-4 w-4 text-success" />
            Tâches du jour
          </div>
          <p className="whitespace-pre-wrap text-muted-foreground">{p.taches_realisees}</p>
        </div>
      )}

      <Dialog open={finOuvert} onOpenChange={setFinOuvert}>
        <DialogContent className="max-w-md w-[calc(100vw-1.5rem)] rounded-2xl">
          <DialogHeader>
            <DialogTitle>Terminer ma journée</DialogTitle>
            <DialogDescription>
              Qu'avez-vous réalisé aujourd'hui ? C'est obligatoire pour pointer la sortie.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="taches">Tâches réalisées</Label>
            <Textarea
              id="taches"
              autoFocus
              placeholder="Ex. : plans du lot 2 mis à jour, visite de chantier à Raoued, réunion client…"
              value={taches}
              onChange={(e) => setTaches(e.target.value)}
              rows={5}
            />
            {!hasPauseDebut && (
              <p className="text-xs text-muted-foreground">
                Vous n'avez pas pointé de pause : elle sera comptée comme prise. Si vous ne l'avez
                pas prise, signalez-le à l'administration.
              </p>
            )}
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="ghost" onClick={() => setFinOuvert(false)}>
              Annuler
            </Button>
            <Button disabled={busy || !taches.trim()} onClick={() => doAction("sortie")}>
              {loading === "sortie" ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <LogIn className="h-4 w-4 rotate-180" />
              )}
              Pointer ma sortie
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
