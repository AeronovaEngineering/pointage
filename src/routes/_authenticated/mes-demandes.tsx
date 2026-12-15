import { createFileRoute } from "@tanstack/react-router";
import { confirmer } from "@/components/v2/confirmer";
import { infoAnnulationConge, libelleSortie } from "@/lib/journee";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { fetchCurrentUser } from "@/lib/current-user";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { DEMANDE_TYPE_LABELS, formatDateFR, majuscule } from "@/lib/format";
import { EmptyState, Metric, PageHeader, PageSkeleton, Panel, RowsSkeleton, StatusPill } from "@/components/v2/ui";
import { cn } from "@/lib/utils";
import { Plus, Upload, FileCheck, Palmtree, DoorOpen, CalendarX2, Banknote, Stethoscope, ClockAlert } from "lucide-react";

export const Route = createFileRoute("/_authenticated/mes-demandes")({
  component: MesDemandes,
});

const TYPE_ICON: Record<string, typeof Palmtree> = {
  conge_annuel: Palmtree,
  sortie_anticipee: DoorOpen,
  correction_pointage: ClockAlert,
  absence_exceptionnelle: CalendarX2,
  avance: Banknote,
};

const jourCourt = (iso: string) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });

function depuis(iso: string) {
  const j = Math.floor((Date.now() - new Date(iso).getTime()) / 86400_000);
  return j <= 0 ? "aujourd'hui" : j === 1 ? "hier" : `il y a ${j} jours`;
}

function MesDemandes() {
  const qc = useQueryClient();
  const { data: user } = useQuery({ queryKey: ["current-user"], queryFn: fetchCurrentUser, staleTime: 5 * 60_000 });

  const { data: demandes = [], isLoading } = useQuery({
    queryKey: ["mes-demandes", user?.id],
    enabled: !!user,
    queryFn: async () => {
      const { data } = await supabase.from("demandes").select("*").eq("user_id", user!.id).order("created_at", { ascending: false });
      return data ?? [];
    },
  });

  const { data: justifs = [] } = useQuery({
    queryKey: ["mes-justifs", user?.id],
    enabled: !!user,
    queryFn: async () => {
      const { data } = await supabase.from("justificatifs_maladie").select("*").eq("user_id", user!.id).order("created_at", { ascending: false });
      return data ?? [];
    },
  });

  const { data: solde } = useQuery({
    queryKey: ["solde", user?.id],
    enabled: !!user,
    queryFn: async () => {
      const { data } = await supabase.from("solde_conges").select("solde_actuel").eq("user_id", user!.id).maybeSingle();
      return Number(data?.solde_actuel ?? 0);
    },
  });

  const aujourdhui = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Tunis" });
  // Annulable : en attente, ou congé / absence approuvé qui n'a pas encore commencé
  const annulable = (d: any) =>
    d.statut === "en_attente" ||
    (d.statut === "approuve" &&
      (d.type === "conge_annuel" || d.type === "absence_exceptionnelle") &&
      d.date_fin >= aujourdhui);

  const annuler = async (d: any) => {
    const info = d.statut === "approuve" ? infoAnnulationConge(d) : null;
    const ok = await confirmer(
      info
        ? { titre: info.titre, texte: info.texte, ok: info.ok, danger: true }
        : { titre: "Annuler cette demande ?", ok: "Annuler la demande", danger: true },
    );
    if (!ok) return;
    const { error } = await supabase.rpc("annuler_demande" as any, { _demande_id: d.id });
    if (error) return toast.error(error.message);
    toast.success(info?.enCours ? "Congé arrêté, jours restants rendus" : "Demande annulée");
    qc.invalidateQueries({ queryKey: ["mes-demandes"] });
    qc.invalidateQueries({ queryKey: ["solde"] });
  };

  if (!user) return <PageSkeleton metrics={3} />;

  const enAttente = demandes.filter((d) => d.statut === "en_attente").length + justifs.filter((j) => j.statut === "en_attente").length;
  const anneeISO = `${new Date().getFullYear()}-01-01`;
  const congesPris = demandes
    .filter((d) => d.type === "conge_annuel" && d.statut === "approuve" && d.date_debut >= anneeISO)
    .reduce((t, d) => t + Number(d.jours_deduits ?? 0), 0);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Mes demandes"
        description="Congés, sorties, absences, avances et justificatifs maladie."
        actions={
          <div className="grid grid-cols-2 sm:flex gap-2 w-full sm:w-auto [&_button]:w-full">
            <NouvelleDemandeDialog userId={user.id} solde={solde} onDone={() => qc.invalidateQueries({ queryKey: ["mes-demandes"] })} />
            <NouveauJustifDialog userId={user.id} onDone={() => qc.invalidateQueries({ queryKey: ["mes-justifs"] })} />
          </div>
        }
      />

      <div className="grid grid-cols-3 gap-3">
        <Metric label="Solde de congés" value={`${Number(solde ?? 0).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} j`} tone="gold" />
        <Metric label="En attente" value={enAttente} tone={enAttente ? "warning" : "neutral"} hint={enAttente ? "réponse à venir" : "rien en cours"} />
        <Metric label={`Congés pris en ${new Date().getFullYear()}`} value={`${congesPris.toLocaleString("fr-FR")} j`} tone="conge" />
      </div>

      <Panel title="Mes demandes" bodyClassName="p-0 sm:p-0">
        {isLoading ? (
          <RowsSkeleton rows={3} className="p-4" />
        ) : demandes.length === 0 ? (
          <EmptyState icon={Palmtree} title="Aucune demande pour l'instant">
            Besoin d'un congé ou d'une sortie ? Utilisez « Nouvelle demande ».
          </EmptyState>
        ) : (
          <ul className="divide-y">
            {demandes.map((d) => {
              const Icon = TYPE_ICON[d.type] ?? FileCheck;
              const nb = d.type === "conge_annuel" ? Number(d.jours_deduits ?? 0) : 0;
              return (
                <li key={d.id} className="flex items-start gap-3 px-4 py-3.5 sm:px-5">
                  <span className={cn(
                    "mt-0.5 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl",
                    d.statut === "approuve" ? "bg-success/10 text-success" : d.statut === "refuse" ? "bg-destructive/10 text-destructive" : "bg-gold-soft text-gold-deep",
                  )}>
                    <Icon className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-navy">{DEMANDE_TYPE_LABELS[d.type]}</span>
                      <StatusPill statut={d.statut} />
                    </div>
                    <div className="mt-0.5 text-sm text-navy/85">
                      {d.type === "avance"
                        ? d.montant ? `${Number(d.montant).toLocaleString("fr-FR")} DT` : ""
                        : <>
                            {jourCourt(d.date_debut)}{d.date_debut !== d.date_fin ? ` → ${jourCourt(d.date_fin)}` : ""}
                            {(d as any).demi_journee ? `, demi-journée (${DEMI_LABEL[(d as any).demi_journee] ?? ""})` : ""}
                            {d.heure_sortie ? `, sortie à ${d.heure_sortie.slice(0, 5)}` : ""}
                            {(d as any).type === "correction_pointage" && (d as any).pause_minutes != null
                              ? (d as any).pause_minutes === 0
                                ? ", pas de pause"
                                : `, pause ${(d as any).pause_minutes} min`
                              : ""}
                            {d.heure_retour ? `, retour à ${d.heure_retour.slice(0, 5)}` : ""}
                            {nb > 0 && d.statut === "approuve" ? ` (${nb} j)` : ""}
                          </>}
                    </div>
                    {d.motif && <p className="mt-1 text-sm text-muted-foreground">{d.motif}</p>}
                    {d.commentaire_admin && (
                      <p className="mt-2 rounded-lg bg-muted/70 px-3 py-2 text-sm text-navy/90">
                        <span className="text-muted-foreground">Réponse : </span>{d.commentaire_admin}
                      </p>
                    )}
                    <div className="mt-1 text-xs text-muted-foreground">Envoyée {depuis(d.created_at)}</div>
                  </div>
                  {annulable(d) && (
                    <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => annuler(d)}>
                      Annuler
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <Panel title="Justificatifs maladie">
        {justifs.length === 0 ? (
          <EmptyState icon={Stethoscope} title="Aucun justificatif envoyé">
            Après un arrêt maladie, envoyez votre certificat avec « Justificatif maladie ».
          </EmptyState>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {justifs.map((j) => (
              <div key={j.id} className="rounded-xl border p-4">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="font-medium text-navy">{majuscule(jourCourt(j.date_concernee))}</span>
                  <StatusPill statut={j.statut} />
                </div>
                {j.motif && <div className="text-sm text-muted-foreground">{j.motif}</div>}
                {j.image_url && <SignedImage path={j.image_url} bucket="justificatifs-maladie" />}
                {j.commentaire_admin && <p className="mt-2 rounded-lg bg-muted/70 px-3 py-2 text-sm">{j.commentaire_admin}</p>}
              </div>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}

function SignedImage({ path, bucket }: { path: string; bucket: string }) {
  const { data } = useQuery({
    queryKey: ["signed", bucket, path],
    queryFn: async () => {
      const { data } = await supabase.storage.from(bucket).createSignedUrl(path, 3600);
      return data?.signedUrl;
    },
  });
  if (!data) return <div className="h-32 rounded bg-muted animate-pulse" />;
  return <a href={data} target="_blank" rel="noopener"><img src={data} alt="justificatif" className="rounded max-h-40 object-cover w-full" /></a>;
}

const DEMI_LABEL: Record<string, string> = { matin: "matin", apres_midi: "après-midi" };

function NouvelleDemandeDialog({ userId, solde, onDone }: { userId: string; solde?: number; onDone: () => void }) {
  type TypeDemande = "conge_annuel" | "sortie_anticipee" | "absence_exceptionnelle" | "avance" | "correction_pointage";
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<TypeDemande>("conge_annuel");
  const [duree, setDuree] = useState<"jours" | "demi">("jours");
  const [demi, setDemi] = useState<"matin" | "apres_midi">("matin");
  const [dateDebut, setDateDebut] = useState("");
  const [dateFin, setDateFin] = useState("");
  const [heureSortie, setHeureSortie] = useState("");
  const [heureRetour, setHeureRetour] = useState("");
  const [montantAvance, setMontantAvance] = useState("");
  const [motif, setMotif] = useState("");
  const [loading, setLoading] = useState(false);
  // Correction de pointage : sortie réelle et durée de pause ("" = inchangée, "0" = non prise)
  const [pauseCorr, setPauseCorr] = useState<string>("");
  const estCorrection = type === "correction_pointage";
  const aujourdhuiISO = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Tunis" });
  const minCorrection = new Date(Date.now() - 31 * 86400000).toLocaleDateString("en-CA", { timeZone: "Africa/Tunis" });
  const { data: pointeJour } = useQuery({
    queryKey: ["mon-pointage-jour", userId, dateDebut],
    enabled: estCorrection && !!dateDebut,
    queryFn: async () => {
      const { data } = await supabase
        .from("pointages")
        .select("heure_pointage,heure_debut_pause,heure_fin_pause,heure_sortie")
        .eq("user_id", userId)
        .eq("date", dateDebut)
        .maybeSingle();
      return data ?? null;
    },
  });

  // Motif : plus demandé pour un congé ni pour une avance ; facultatif sinon
  const avecMotif = type === "sortie_anticipee" || type === "absence_exceptionnelle" || type === "correction_pointage";

  // Erreurs de la correction de pointage, affichées sous les champs (en français)
  const ddmmyyyy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
  const erreurDate =
    estCorrection && dateDebut && (dateDebut < minCorrection || dateDebut > aujourdhuiISO)
      ? dateDebut > aujourdhuiISO
        ? "On ne peut pas corriger un jour à venir."
        : `Correction possible sur les 31 derniers jours seulement : choisissez une date à partir du ${ddmmyyyy(minCorrection)}.`
      : null;
  const erreurJour =
    estCorrection && dateDebut && !erreurDate && pointeJour === null
      ? "Aucune arrivée pointée ce jour-là : la correction n'est pas possible. Adressez-vous à l'administration."
      : null;
  const erreurSortie =
    estCorrection && heureSortie && pointeJour?.heure_pointage && `${heureSortie}:00` <= pointeJour.heure_pointage
      ? `La sortie doit être après votre arrivée (${pointeJour.heure_pointage.slice(0, 5)}).`
      : null;
  const erreurCorrection = erreurDate ?? erreurJour ?? erreurSortie;
  const avecDemi = type === "conge_annuel" || type === "absence_exceptionnelle";
  const estDemi = avecDemi && duree === "demi";

  const nbJours =
    type !== "conge_annuel"
      ? 0
      : estDemi
        ? dateDebut ? 0.5 : 0
        : dateDebut && dateFin && dateFin >= dateDebut
          ? Math.round((new Date(dateFin).getTime() - new Date(dateDebut).getTime()) / 86400000) + 1
          : 0;

  const reinitialiser = () => {
    setMotif("");
    setDateDebut("");
    setDateFin("");
    setHeureSortie("");
    setHeureRetour("");
    setMontantAvance("");
    setDuree("jours");
    setDemi("matin");
    setPauseCorr("");
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dateDebut) return toast.error("Choisissez une date");
    if (type === "avance" && (!montantAvance || parseFloat(montantAvance) <= 0))
      return toast.error("Indiquez le montant de l'avance");
    if (type === "sortie_anticipee" && !heureSortie) return toast.error("Indiquez l'heure de sortie");
    if (estCorrection && !heureSortie && pauseCorr === "")
      return toast.error("Indiquez l'heure de sortie ou la durée de la pause");
    if (erreurCorrection) return;
    if (avecDemi && !estDemi && (!dateFin || dateFin < dateDebut))
      return toast.error("Choisissez une date de fin après la date de début");
    if (type === "conge_annuel" && solde != null && nbJours > solde)
      return toast.error(`Solde insuffisant : ${solde.toLocaleString("fr-FR")} j disponibles`);

    setLoading(true);
    const demandeData: any = {
      user_id: userId,
      type,
      motif: avecMotif && motif.trim() ? motif.trim() : null,
      date_debut: dateDebut,
      date_fin: type === "avance" || type === "sortie_anticipee" || estCorrection || estDemi ? dateDebut : dateFin,
      heure_sortie: type === "sortie_anticipee" || estCorrection ? heureSortie || null : null,
      pause_minutes: estCorrection && pauseCorr !== "" ? Number(pauseCorr) : null,
      heure_retour: type === "sortie_anticipee" ? heureRetour || null : null,
      montant: type === "avance" ? parseFloat(montantAvance) : null,
      demi_journee: estDemi ? demi : null,
    };
    const { error } = await supabase.from("demandes").insert(demandeData);
    setLoading(false);
    if (error) return toast.error(error.message);
    toast.success("Demande envoyée");
    setOpen(false);
    reinitialiser();
    onDone();
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button><Plus className="w-4 h-4 mr-2" />Nouvelle demande</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader><DialogTitle>Nouvelle demande</DialogTitle></DialogHeader>
        <form onSubmit={submit} noValidate className="space-y-4">
          <div className="space-y-2">
            <Label>Type</Label>
            <Select value={type} onValueChange={(v: TypeDemande) => setType(v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="conge_annuel">Congé annuel</SelectItem>
                <SelectItem value="sortie_anticipee">Sortie anticipée</SelectItem>
                <SelectItem value="absence_exceptionnelle">Absence exceptionnelle</SelectItem>
                <SelectItem value="avance">Demande d'avance</SelectItem>
                <SelectItem value="correction_pointage">Correction de pointage (sortie, pause)</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {avecDemi && (
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-secondary p-1" role="radiogroup" aria-label="Durée">
              {(
                [
                  ["jours", "Jour(s) entier(s)"],
                  ["demi", "Demi-journée"],
                ] as const
              ).map(([v, l]) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={duree === v}
                  onClick={() => setDuree(v)}
                  className={cn(
                    "rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                    duree === v ? "bg-card text-navy shadow-sm" : "text-muted-foreground hover:text-navy",
                  )}
                >
                  {l}
                </button>
              ))}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label>{avecDemi && !estDemi ? "Du" : "Date"}</Label>
              <Input
                type="date"
                required
                value={dateDebut}
                onChange={(e) => setDateDebut(e.target.value)}
                aria-invalid={!!erreurDate}
                className={cn(erreurDate && "border-destructive ring-1 ring-destructive/30")}
              />
            </div>

            {estCorrection ? (
              <div className="space-y-2">
                <Label>Heure de sortie réelle</Label>
                <Input
                  type="time"
                  value={heureSortie}
                  onChange={(e) => setHeureSortie(e.target.value)}
                  aria-invalid={!!erreurSortie}
                  className={cn(erreurSortie && "border-destructive ring-1 ring-destructive/30")}
                />
              </div>
            ) : type === "sortie_anticipee" ? (
              <div className="space-y-2">
                <Label>Heure de sortie</Label>
                <Input type="time" required value={heureSortie} onChange={(e) => setHeureSortie(e.target.value)} />
              </div>
            ) : type === "avance" ? (
              <div className="space-y-2">
                <Label>Montant (DT)</Label>
                <Input type="number" step="0.01" min="0" required value={montantAvance}
                  onChange={(e) => setMontantAvance(e.target.value)} placeholder="0,00" />
              </div>
            ) : estDemi ? (
              <div className="space-y-2">
                <Label>Moment</Label>
                <Select value={demi} onValueChange={(v: "matin" | "apres_midi") => setDemi(v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="matin">Matin</SelectItem>
                    <SelectItem value="apres_midi">Après-midi</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            ) : (
              <div className="space-y-2">
                <Label>Au</Label>
                <Input type="date" required value={dateFin} onChange={(e) => setDateFin(e.target.value)} min={dateDebut} />
              </div>
            )}
          </div>

          {estCorrection && (
            <>
              <div className="space-y-2">
                <Label>Pause prise</Label>
                <Select value={pauseCorr === "" ? "inchangee" : pauseCorr} onValueChange={(v) => setPauseCorr(v === "inchangee" ? "" : v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="inchangee">Ne pas modifier</SelectItem>
                    <SelectItem value="0">Pas de pause</SelectItem>
                    {[15, 20, 30, 45, 60, 75, 90].map((m) => (
                      <SelectItem key={m} value={String(m)}>
                        {m} min
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {erreurCorrection && (
                <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm font-medium text-destructive">
                  {erreurCorrection}
                </p>
              )}
              {dateDebut && !erreurDate && pointeJour && (
                <p className="rounded-lg bg-muted/60 px-3 py-2 text-sm text-muted-foreground">
                  {pointeJour
                    ? `Pointé ce jour-là : arrivée ${pointeJour.heure_pointage?.slice(0, 5) ?? "—"} · pause ${
                        pointeJour.heure_debut_pause
                          ? `${pointeJour.heure_debut_pause.slice(0, 5)}–${pointeJour.heure_fin_pause?.slice(0, 5) ?? "…"}`
                          : "non pointée"
                      } · sortie ${libelleSortie(pointeJour.heure_sortie, dateDebut)}`
                    : pointeJour === null
                      ? "Aucune arrivée pointée ce jour-là : la correction n'est pas possible."
                      : "…"}
                </p>
              )}
            </>
          )}

          {type === "sortie_anticipee" && (
            <div className="space-y-2">
              <Label>Heure de retour (facultatif)</Label>
              <Input type="time" value={heureRetour} onChange={(e) => setHeureRetour(e.target.value)} />
            </div>
          )}

          {type === "conge_annuel" && (
            <p className={cn("text-sm", nbJours > (solde ?? Infinity) ? "text-destructive" : "text-muted-foreground")}>
              {nbJours > 0 ? `${nbJours.toLocaleString("fr-FR")} jour${nbJours > 1 ? "s" : ""} décompté${nbJours > 1 ? "s" : ""}` : "Choisissez les dates"}
              {solde != null && ` · solde disponible : ${solde.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} j`}
            </p>
          )}

          {avecMotif && (
            <div className="space-y-2">
              <Label>Motif (facultatif)</Label>
              <Textarea value={motif} onChange={(e) => setMotif(e.target.value)} placeholder="Quelques mots pour votre responsable" />
            </div>
          )}

          <DialogFooter>
            <Button type="submit" disabled={loading || !!erreurCorrection}>{loading ? "Envoi…" : "Envoyer la demande"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function NouveauJustifDialog({ userId, onDone }: { userId: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState("");
  // CHANGEMENT #3: Ajout du motif (obligatoire)
  const [motif, setMotif] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    // CHANGEMENT #3: Motif obligatoire
    if (!motif.trim()) return toast.error("Le motif est obligatoire");
    setLoading(true);
    let path = null;
    // CHANGEMENT #3: Le fichier devient optionnel
    if (file) {
      const ext = file.name.split(".").pop();
      path = `${userId}/${Date.now()}.${ext}`;
      const { error: upErr } = await supabase.storage.from("justificatifs-maladie").upload(path, file);
      if (upErr) { setLoading(false); return toast.error(upErr.message); }
    }
    const { error } = await supabase.from("justificatifs_maladie").insert({ 
      user_id: userId, 
      date_concernee: date, 
      // CHANGEMENT #3: Ajout du motif
      motif,
      image_url: path 
    });
    setLoading(false);
    if (error) return toast.error(error.message);
    toast.success("Justificatif envoyé");
    setOpen(false); 
    setDate(""); 
    // CHANGEMENT #3: Réinitialisation du motif
    setMotif("");
    setFile(null);
    onDone();
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button variant="outline"><Upload className="w-4 h-4 mr-2" />Justificatif maladie</Button></DialogTrigger>
      <DialogContent>
        <DialogHeader><DialogTitle>Envoyer un justificatif maladie</DialogTitle></DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label>Date concernée</Label>
            <Input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          {/* CHANGEMENT #3: Motif obligatoire */}
          <div className="space-y-2">
            <Label>Motif <span className="text-destructive">*</span></Label>
            <Textarea required value={motif} onChange={(e) => setMotif(e.target.value)} placeholder="Décrivez le motif de votre arrêt..." />
          </div>
          {/* CHANGEMENT #3: Fichier devient optionnel */}
          <div className="space-y-2">
            <Label>Certificat médical (optionnel)</Label>
            <Input type="file" accept="image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <p className="text-xs text-muted-foreground">Vous pouvez joindre un certificat si vous en avez un</p>
          </div>
          <DialogFooter><Button type="submit" disabled={loading}>Envoyer</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}