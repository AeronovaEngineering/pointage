// Confirmation dans l'application (à la place du confirm() natif du navigateur).
//
//   if (!(await confirmer({ titre: "Annuler ce congé ?", texte: "2 j seront rendus au solde." }))) return;
//
// La fenêtre se monte toute seule au premier appel : rien à ajouter dans les pages.
import { useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";

export type OptionsConfirmation = {
  titre: string;
  texte?: string;
  /** Libellé du bouton de confirmation (défaut : « Confirmer ») */
  ok?: string;
  /** Libellé du bouton d'abandon (défaut : « Retour ») */
  retour?: string;
  /** Action destructrice : bouton rouge */
  danger?: boolean;
};

type Demande = OptionsConfirmation & { resoudre: (v: boolean) => void };

let root: Root | null = null;
let ouvrir: ((d: Demande) => void) | null = null;
const enAttente: Demande[] = [];

function Hote() {
  const [demande, setDemande] = useState<Demande | null>(null);
  useEffect(() => {
    ouvrir = (d) => setDemande(d);
    const premiere = enAttente.shift();
    if (premiere) setDemande(premiere);
    return () => {
      ouvrir = null;
    };
  }, []);

  const fermer = (v: boolean) => {
    demande?.resoudre(v);
    setDemande(null);
  };

  return (
    <AlertDialog open={!!demande} onOpenChange={(o) => !o && fermer(false)}>
      <AlertDialogContent className="max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle className="text-navy">{demande?.titre}</AlertDialogTitle>
          {demande?.texte && <AlertDialogDescription>{demande.texte}</AlertDialogDescription>}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => fermer(false)}>{demande?.retour ?? "Retour"}</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => fermer(true)}
            className={cn(demande?.danger && "bg-destructive text-white hover:bg-destructive/90")}
          >
            {demande?.ok ?? "Confirmer"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function confirmer(options: OptionsConfirmation): Promise<boolean> {
  return new Promise((resoudre) => {
    const demande = { ...options, resoudre };
    if (typeof document === "undefined") return resoudre(false);
    if (!root) {
      const el = document.createElement("div");
      el.id = "confirmer-hote";
      document.body.appendChild(el);
      root = createRoot(el);
      enAttente.push(demande);
      root.render(<Hote />);
      return;
    }
    if (ouvrir) ouvrir(demande);
    else enAttente.push(demande);
  });
}
