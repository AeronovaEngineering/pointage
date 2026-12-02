import { createFileRoute } from "@tanstack/react-router";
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
import { Plus, Upload, FileCheck, Palmtree, DoorOpen, CalendarX2, Banknote, Stethoscope } from "lucide-react";

export const Route = createFileRoute("/_authenticated/mes-demandes")({
  component: MesDemandes,
});

const TYPE_ICON: Record<string, typeof Palmtree> = {
  conge_annuel: Palmtree,
  sortie_anticipee: DoorOpen,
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

  const supprimer = async (id: string) => {
    if (!confirm("Annuler cette demande ?")) return;
    const { error } = await supabase.from("demandes").delete().eq("id", id);
    if (error) return toast.error(error.message);
    toast.success("Demande annulée");
    qc.invalidateQueries({ queryKey: ["mes-demandes"] });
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
            <NouvelleDemandeDialog userId={user.id} onDone={() => qc.invalidateQueries({ queryKey: ["mes-demandes"] })} />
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
                            {d.heure_sortie ? `, sortie à ${d.heure_sortie.slice(0, 5)}` : ""}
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
                  {d.statut === "en_attente" && (
                    <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => supprimer(d.id)}>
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

function NouvelleDemandeDialog({ userId, onDone }: { userId: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<"conge_annuel" | "sortie_anticipee" | "absence_exceptionnelle" | "avance">("conge_annuel");
  const [dateDebut, setDateDebut] = useState("");
  const [dateFin, setDateFin] = useState("");
  const [heureSortie, setHeureSortie] = useState("");
  const [heureRetour, setHeureRetour] = useState("");
  const [montantAvance, setMontantAvance] = useState("");
  const [motif, setMotif] = useState("");
  const [loading, setLoading] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    // Validation commune
    if (!motif.trim()) {
      return toast.error("Merci d'indiquer le motif de votre demande");
    }
    
    // Validation spécifique à l'avance
    if (type === "avance") {
      if (!montantAvance || parseFloat(montantAvance) <= 0) {
        return toast.error("Veuillez entrer un montant valide pour l'avance");
      }
      if (!dateDebut) {
        return toast.error("Veuillez sélectionner une date");
      }
    }
    
    // Validation pour les autres types
    if (type === "sortie_anticipee" && !heureSortie) {
      return toast.error("Veuillez indiquer l'heure de sortie");
    }
    
    if (type === "conge_annuel" && (!dateDebut || !dateFin)) {
      return toast.error("Veuillez sélectionner les dates de début et fin");
    }

    setLoading(true);
    
    // Construire l'objet de la demande
    const demandeData: any = {
      user_id: userId,
      type,
      motif,
    };

    // Ajouter les champs selon le type
    if (type === "avance") {
      demandeData.date_debut = dateDebut;
      demandeData.date_fin = dateDebut;
      demandeData.montant = parseFloat(montantAvance);
      demandeData.heure_sortie = null;
      demandeData.heure_retour = null;
    } else if (type === "sortie_anticipee") {
      demandeData.date_debut = dateDebut;
      demandeData.date_fin = dateDebut;
      demandeData.heure_sortie = heureSortie;
      demandeData.heure_retour = heureRetour || null;
      demandeData.montant = null;
    } else {
      demandeData.date_debut = dateDebut;
      demandeData.date_fin = dateFin;
      demandeData.heure_sortie = null;
      demandeData.heure_retour = null;
      demandeData.montant = null;
    }

    const { error } = await supabase.from("demandes").insert(demandeData);
    
    setLoading(false);
    if (error) {
      console.error("Error creating demande:", error);
      return toast.error(error.message);
    }
    
    toast.success("Demande envoyée");
    setOpen(false);
    setMotif("");
    setDateDebut("");
    setDateFin("");
    setHeureSortie("");
    setHeureRetour("");
    setMontantAvance("");
    onDone();
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button><Plus className="w-4 h-4 mr-2" />Nouvelle demande</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader><DialogTitle>Nouvelle demande</DialogTitle></DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label>Type</Label>
            <Select value={type} onValueChange={(v: any) => setType(v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="conge_annuel">Congé annuel</SelectItem>
                <SelectItem value="sortie_anticipee">Sortie anticipée</SelectItem>
                <SelectItem value="absence_exceptionnelle">Absence exceptionnelle</SelectItem>
                <SelectItem value="avance">Demande d'avance</SelectItem>
              </SelectContent>
            </Select>
          </div>
          
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label>{type === "sortie_anticipee" ? "Date" : "Date début"}</Label>
              <Input type="date" required value={dateDebut} onChange={(e) => setDateDebut(e.target.value)} />
            </div>
            
            {type === "sortie_anticipee" ? (
              <div className="space-y-2">
                <Label>Heure de sortie</Label>
                <Input type="time" required value={heureSortie} onChange={(e) => setHeureSortie(e.target.value)} />
              </div>
            ) : type === "avance" ? (
              <div className="space-y-2">
                <Label>Montant (DT)</Label>
                <Input 
                  type="number" 
                  step="0.01" 
                  min="0"
                  required 
                  value={montantAvance} 
                  onChange={(e) => setMontantAvance(e.target.value)} 
                  placeholder="0.00" 
                />
              </div>
            ) : (
              <div className="space-y-2">
                <Label>Date fin</Label>
                <Input type="date" required value={dateFin} onChange={(e) => setDateFin(e.target.value)} min={dateDebut} />
              </div>
            )}
          </div>
          
          {type === "sortie_anticipee" && (
            <div className="space-y-2">
              <Label>Heure de retour (optionnel)</Label>
              <Input type="time" value={heureRetour} onChange={(e) => setHeureRetour(e.target.value)} />
              <p className="text-xs text-muted-foreground">Laissez vide si vous ne connaissez pas encore l'heure de retour</p>
            </div>
          )}
          
          <div className="space-y-2">
            <Label>Motif <span className="text-destructive">*</span></Label>
            <Textarea required value={motif} onChange={(e) => setMotif(e.target.value)} placeholder="Précisez la raison de votre demande (obligatoire)…" />
          </div>
          
          <DialogFooter>
            <Button type="submit" disabled={loading}>Envoyer</Button>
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