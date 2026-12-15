// Carte de demande (admin) : tout ce qu'il faut pour décider, et la décision
// en un geste. Approuver : un clic (commentaire facultatif). Refuser : motif requis.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Check, FileText, Loader2, MessageSquare, X } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { displayName } from "@/lib/current-user";
import { DEMANDE_TYPE_LABELS, toISODate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { StatusPill, UserAvatar } from "@/components/v2/ui";
import { cn } from "@/lib/utils";
import { libelleSortie } from "@/lib/journee";

export type DemandeAdmin = {
  id: string;
  kind: "demande" | "justificatif";
  user_id: string;
  type?: string;
  statut: string;
  date_debut?: string;
  date_fin?: string;
  date_concernee?: string;
  heure_sortie?: string | null;
  heure_retour?: string | null;
  montant?: number | null;
  motif?: string | null;
  demi_journee?: string | null;
  pause_minutes?: number | null;
  image_url?: string | null;
  commentaire_admin?: string | null;
  created_at: string;
  profile?: {
    nom?: string | null;
    prenom?: string | null;
    email?: string | null;
    photo_url?: string | null;
    poste?: string | null;
  };
};

const jour = (iso?: string) =>
  iso
    ? new Date(`${iso}T12:00:00`).toLocaleDateString("fr-FR", {
        weekday: "short",
        day: "numeric",
        month: "short",
      })
    : "";

export function joursOuvres(debut?: string, fin?: string) {
  if (!debut || !fin) return 0;
  let n = 0;
  const cur = new Date(`${debut}T12:00:00`);
  const f = new Date(`${fin}T12:00:00`);
  while (cur <= f) {
    if (cur.getDay() !== 0 && cur.getDay() !== 6) n++;
    cur.setDate(cur.getDate() + 1);
  }
  return n;
}

export const libelleDemande = (d: DemandeAdmin) =>
  d.kind === "justificatif"
    ? "Justificatif maladie"
    : (DEMANDE_TYPE_LABELS[d.type ?? ""] ?? d.type ?? "Demande");

export function resumeDemande(d: DemandeAdmin) {
  if (d.kind === "justificatif") return jour(d.date_concernee);
  if (d.type === "avance")
    return d.montant ? `${Number(d.montant).toLocaleString("fr-FR")} DT` : "Montant non précisé";
  if (d.type === "correction_pointage")
    return [
      jour(d.date_debut),
      d.heure_sortie ? `sortie ${d.heure_sortie.slice(0, 5)}` : null,
      d.pause_minutes == null ? null : d.pause_minutes === 0 ? "pause non prise" : `pause ${d.pause_minutes} min`,
    ]
      .filter(Boolean)
      .join(" · ");
  const dates =
    d.date_debut === d.date_fin || !d.date_fin
      ? jour(d.date_debut)
      : `${jour(d.date_debut)} → ${jour(d.date_fin)}`;
  const demi = d.demi_journee
    ? `, demi-journée (${d.demi_journee === "apres_midi" ? "après-midi" : "matin"})`
    : "";
  const heures = d.heure_sortie
    ? `, sortie ${d.heure_sortie.slice(0, 5)}${d.heure_retour ? `, retour ${d.heure_retour.slice(0, 5)}` : ""}`
    : "";
  return dates + demi + heures;
}

export function DemandeCard({
  d,
  autresAbsents = [],
  solde,
  compact,
}: {
  d: DemandeAdmin;
  /** Noms des autres personnes absentes sur la même période */
  autresAbsents?: string[];
  solde?: number | null;
  compact?: boolean;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<"ok" | "ko" | null>(null);
  const [refusOuvert, setRefusOuvert] = useState(false);
  const [noteOuverte, setNoteOuverte] = useState(false);
  const [commentaire, setCommentaire] = useState("");
  const enAttente = d.statut === "en_attente";
  const estCorrection = d.kind === "demande" && d.type === "correction_pointage";
  const [sortieAdmin, setSortieAdmin] = useState(d.heure_sortie?.slice(0, 5) ?? "");
  const [pauseAdmin, setPauseAdmin] = useState(d.pause_minutes == null ? "" : String(d.pause_minutes));
  // Pour une correction : ce qui a été pointé ce jour-là
  const { data: pointe } = useQuery({
    queryKey: ["pointage-du-jour", d.user_id, d.date_debut],
    enabled: estCorrection && enAttente && !compact,
    queryFn: async () => {
      const { data } = await supabase
        .from("pointages")
        .select("heure_pointage,heure_debut_pause,heure_fin_pause,heure_sortie")
        .eq("user_id", d.user_id)
        .eq("date", d.date_debut!)
        .maybeSingle();
      return data;
    },
  });
  const nbJours =
    d.kind === "demande" && d.type === "conge_annuel"
      ? d.demi_journee ? 0.5 : joursOuvres(d.date_debut, d.date_fin)
      : 0;

  const { data: imageUrl } = useQuery({
    queryKey: ["signed-justif-admin", d.image_url],
    enabled: d.kind === "justificatif" && !!d.image_url,
    staleTime: 50 * 60_000,
    queryFn: async () =>
      (await supabase.storage.from("justificatifs-maladie").createSignedUrl(d.image_url!, 3600))
        .data?.signedUrl ?? null,
  });

  const traiter = async (approuve: boolean, com: string) => {
    setBusy(approuve ? "ok" : "ko");
    const { error } =
      d.kind === "justificatif"
        ? await supabase.rpc("traiter_justificatif", {
            _justif_id: d.id,
            _approuve: approuve,
            _commentaire: com || undefined,
          })
        : await (async () => {
            // Correction : l'admin a pu ajuster la sortie / la pause avant d'approuver
            if (approuve && estCorrection) {
              const sortie = sortieAdmin || null;
              const pause = pauseAdmin === "" ? null : Number(pauseAdmin);
              if (sortie !== (d.heure_sortie?.slice(0, 5) ?? null) || pause !== (d.pause_minutes ?? null)) {
                const r = await supabase.rpc("ajuster_correction" as any, {
                  _demande_id: d.id,
                  _sortie: sortie,
                  _pause: pause,
                });
                if (r.error) return r;
              }
            }
            return supabase.rpc(approuve ? "approuver_demande" : "refuser_demande", {
              _demande_id: d.id,
              _commentaire: com || undefined,
            });
          })();
    setBusy(null);
    if (error) return toast.error(error.message);
    toast.success(
      `${approuve ? "Approuvée" : "Refusée"} : ${libelleDemande(d).toLowerCase()} de ${d.profile ? displayName(d.profile as any) : "l'employé"}`,
    );
    setRefusOuvert(false);
    setCommentaire("");
    qc.invalidateQueries({ queryKey: ["admin-demandes"] });
    qc.invalidateQueries({ queryKey: ["admin-justifs"] });
    qc.invalidateQueries({ queryKey: ["demandes-en-attente-count"] });
    qc.invalidateQueries({ queryKey: ["dash-demandes"] });
  };

  return (
    <article className={cn("rounded-xl border bg-card", compact ? "p-3" : "p-4")}>
      <div className="flex items-start gap-3">
        <UserAvatar user={d.profile} size={compact ? "sm" : "md"} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-medium text-navy">
              {d.profile ? displayName(d.profile as any) : "Employé"}
            </span>
            <span className="text-sm text-muted-foreground">{libelleDemande(d)}</span>
            {!enAttente && <StatusPill statut={d.statut} />}
          </div>
          <div className="mt-0.5 text-sm text-navy/90">
            {resumeDemande(d)}
            {nbJours > 0 && (
              <span className="text-muted-foreground">
                {" "}
                ({nbJours.toLocaleString("fr-FR")} jour{nbJours > 1 ? "s" : ""}{d.demi_journee ? "" : ` ouvré${nbJours > 1 ? "s" : ""}`})
              </span>
            )}
          </div>
          {d.motif && (
            <p className={cn("mt-1.5 text-sm text-muted-foreground", compact && "line-clamp-1")}>
              « {d.motif} »
            </p>
          )}

          {estCorrection && enAttente && !compact && (
            <div className="mt-2 rounded-lg bg-muted/60 p-2.5 text-sm">
              <div className="text-xs text-muted-foreground">
                Pointé ce jour-là : arrivée {pointe?.heure_pointage?.slice(0, 5) ?? "—"} · pause{" "}
                {pointe?.heure_debut_pause
                  ? `${pointe.heure_debut_pause.slice(0, 5)}–${pointe.heure_fin_pause?.slice(0, 5) ?? "…"}`
                  : "non pointée"}{" "}
                · sortie {libelleSortie(pointe?.heure_sortie, d.date_debut)}
              </div>
              <div className="mt-2 flex flex-wrap items-end gap-3">
                <label className="text-xs text-muted-foreground">
                  Sortie retenue
                  <input
                    type="time"
                    value={sortieAdmin}
                    onChange={(e) => setSortieAdmin(e.target.value)}
                    className="mt-0.5 block h-8 rounded-md border bg-card px-2 text-sm text-navy"
                  />
                </label>
                <label className="text-xs text-muted-foreground">
                  Pause retenue (min)
                  <input
                    type="number"
                    min={0}
                    max={240}
                    step={5}
                    value={pauseAdmin}
                    placeholder="inchangée"
                    onChange={(e) => setPauseAdmin(e.target.value)}
                    className="mt-0.5 block h-8 w-28 rounded-md border bg-card px-2 text-sm text-navy"
                  />
                </label>
                <span className="text-xs text-muted-foreground">Ajustable avant d'approuver.</span>
              </div>
            </div>
          )}

          {enAttente && !compact && (nbJours > 0 || autresAbsents.length > 0) && (
            <div className="mt-2 flex flex-wrap gap-2 text-xs">
              {nbJours > 0 && solde != null && (
                <span
                  className={cn(
                    "rounded-full px-2 py-0.5",
                    solde >= nbJours
                      ? "bg-success/10 text-success"
                      : "bg-destructive/10 text-destructive",
                  )}
                >
                  Solde : {solde.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} j
                  {solde < nbJours ? " (insuffisant)" : ""}
                </span>
              )}
              {autresAbsents.length > 0 && (
                <span className="rounded-full bg-gold-soft px-2 py-0.5 text-gold-deep">
                  Aussi absent{autresAbsents.length > 1 ? "s" : ""} :{" "}
                  {autresAbsents.slice(0, 3).join(", ")}
                  {autresAbsents.length > 3 ? ` +${autresAbsents.length - 3}` : ""}
                </span>
              )}
            </div>
          )}
          {d.commentaire_admin && !enAttente && (
            <p className="mt-1.5 text-xs text-muted-foreground">Réponse : {d.commentaire_admin}</p>
          )}
        </div>
        {d.kind === "justificatif" &&
          !compact &&
          (imageUrl ? (
            <a href={imageUrl} target="_blank" rel="noopener" className="shrink-0">
              <img
                src={imageUrl}
                alt="Justificatif"
                className="h-16 w-16 rounded-lg object-cover border"
              />
            </a>
          ) : (
            <span className="inline-flex h-16 w-16 shrink-0 items-center justify-center rounded-lg bg-muted">
              <FileText className="h-5 w-5 text-muted-foreground" />
            </span>
          ))}
      </div>

      {enAttente && (
        <div
          className={cn(
            "flex flex-wrap items-center gap-2",
            compact ? "mt-2" : "mt-3 border-t pt-3",
          )}
        >
          {noteOuverte && (
            <Textarea
              value={commentaire}
              onChange={(e) => setCommentaire(e.target.value)}
              placeholder="Message pour l'employé (facultatif)"
              rows={2}
              className="basis-full"
            />
          )}
          <Button
            size="sm"
            disabled={!!busy}
            onClick={() => traiter(true, commentaire)}
            className="bg-success hover:bg-success/90"
          >
            {busy === "ok" ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Check className="h-4 w-4" />
            )}
            Approuver
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!!busy}
            onClick={() => setRefusOuvert(true)}
          >
            <X className="h-4 w-4" />
            Refuser
          </Button>
          {!compact && !noteOuverte && (
            <Button
              size="sm"
              variant="ghost"
              className="text-muted-foreground"
              onClick={() => setNoteOuverte(true)}
            >
              <MessageSquare className="h-4 w-4" />
              Ajouter un message
            </Button>
          )}
          <span className="ml-auto text-xs text-muted-foreground">
            Reçue le{" "}
            {new Date(d.created_at).toLocaleDateString("fr-FR", { day: "numeric", month: "short" })}
          </span>
        </div>
      )}

      <Dialog open={refusOuvert} onOpenChange={setRefusOuvert}>
        <DialogContent className="max-w-md w-[calc(100vw-1.5rem)] rounded-2xl">
          <DialogHeader>
            <DialogTitle>Refuser la demande</DialogTitle>
            <DialogDescription>
              Le motif sera envoyé à {d.profile ? displayName(d.profile as any) : "l'employé"}.
            </DialogDescription>
          </DialogHeader>
          <Textarea
            autoFocus
            placeholder="Motif du refus"
            value={commentaire}
            onChange={(e) => setCommentaire(e.target.value)}
            rows={3}
          />
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="ghost" onClick={() => setRefusOuvert(false)}>
              Annuler
            </Button>
            <Button
              variant="destructive"
              disabled={!commentaire.trim() || !!busy}
              onClick={() => traiter(false, commentaire)}
            >
              {busy === "ko" && <Loader2 className="h-4 w-4 animate-spin" />}
              Refuser la demande
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </article>
  );
}

/** Absences (congés approuvés) qui chevauchent une période, par user_id */
export function autresAbsentsSur(
  d: DemandeAdmin,
  toutes: DemandeAdmin[],
  noms: Map<string, string>,
): string[] {
  const deb = d.date_debut ?? d.date_concernee;
  const fin = d.date_fin ?? d.date_concernee;
  if (!deb || !fin) return [];
  const set = new Set<string>();
  toutes.forEach((o) => {
    if (o.id === d.id || o.user_id === d.user_id || o.kind !== "demande") return;
    if (
      o.statut !== "approuve" ||
      !["conge_annuel", "absence_exceptionnelle"].includes(o.type ?? "")
    )
      return;
    if ((o.date_debut ?? "") <= fin && (o.date_fin ?? "") >= deb)
      set.add(noms.get(o.user_id) ?? "Employé");
  });
  return [...set];
}

export const aujourdhuiISO = () => toISODate(new Date());
