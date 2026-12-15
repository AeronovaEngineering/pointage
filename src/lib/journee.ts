import type React from "react";
// Couleur d'une journée selon le temps travaillé (et non l'heure d'arrivée),
// et règle du retard (compté à partir de 08:30:01 ; minutes affichées depuis 08:00).
//
//   court    : moins que la journée due (8 h, 6 h en août 2026)   → orange
//   complet  : journée due, jusqu'à +1 h                            → vert
//   sup      : plus de 1 h au-delà de la journée due               → bleu
//   repos    : samedi / dimanche / férié travaillé (payé double)   → doré
//   en_cours : journée pas encore terminée                          → neutre

export type CategorieJour = "court" | "complet" | "sup" | "repos" | "en_cours";

export const STYLE_JOUR: Record<CategorieJour, { cell: string; dot: string; label: string }> = {
  court: { cell: "bg-warning/[0.16] text-navy", dot: "bg-warning", label: "Moins de 8 h" },
  complet: { cell: "bg-success/[0.10] text-navy", dot: "bg-success", label: "8 h, jusqu'à +1 h" },
  sup: { cell: "bg-[#2563eb]/[0.12] text-navy", dot: "bg-[#2563eb]", label: "Plus de 1 h sup." },
  repos: { cell: "bg-gold-soft text-navy", dot: "bg-gold", label: "Samedi / repos travaillé" },
  en_cours: { cell: "bg-secondary text-navy", dot: "bg-navy/40", label: "En cours" },
};

export const COULEUR_RETARD = "text-[#c2410c]"; // orange : retard compté (après 08:30)
export const COULEUR_TOLERE = "text-success"; //   vert : 08:01 → 08:30, toléré

type P = {
  date: string;
  heure_pointage?: string | null;
  heure_debut_pause?: string | null;
  heure_fin_pause?: string | null;
  heure_sortie?: string | null;
  retard_minutes?: number | null;
  bilan_jour_minutes?: number | null;
};

const min = (t: string) => {
  const [h, m, s] = t.split(":").map(Number);
  return h * 60 + m + (s ?? 0) / 60;
};

export function estJourRepos(iso: string, feries?: { has: (d: string) => boolean }): boolean {
  const j = new Date(`${iso}T12:00:00`).getDay();
  return j === 0 || j === 6 || !!feries?.has(iso);
}

/** Retard compté : arrivée après 08:30:00, en semaine. */
export function estRetard(
  p: P | null | undefined,
  feries?: { has: (d: string) => boolean },
  demi?: "matin" | "apres_midi" | null,
): boolean {
  const seuil = demi === "matin" ? "13:05:00" : "08:30:00";
  return !!p?.heure_pointage && p.heure_pointage > seuil && !estJourRepos(p.date, feries);
}

/** Minutes de retard affichées (depuis 08:00), 0 si à l'heure. */
export function minutesRetard(p: P | null | undefined): number {
  if (!p?.heure_pointage) return 0;
  if (p.retard_minutes != null) return p.retard_minutes;
  return Math.max(0, Math.floor(min(p.heure_pointage) - 8 * 60));
}

/** Solde du jour en minutes (+ au-delà de la journée due, − en dessous), null si non terminé. */
export function soldeJour(p: P | null | undefined, todayISO: string): number | null {
  if (!p?.heure_pointage) return null;
  const sortieReelle = p.heure_sortie && p.heure_sortie !== "22:00:00" ? p.heure_sortie : null;
  if (!sortieReelle && p.date >= todayISO) return null;
  if (p.bilan_jour_minutes != null) return p.bilan_jour_minutes;
  const aout = p.date >= "2026-08-01" && p.date <= "2026-08-31";
  const sortie = sortieReelle ?? (aout ? "14:00:00" : "17:00:00");
  let pause = 0;
  if (!aout) {
    if (p.heure_debut_pause && p.heure_fin_pause) pause = min(p.heure_fin_pause) - min(p.heure_debut_pause);
    else if (p.heure_debut_pause || p.heure_fin_pause) pause = 60;
  }
  const travaille = min(sortie) - min(p.heure_pointage) - pause;
  return Math.round(travaille - (aout ? 360 : 480));
}

export function categorieJour(
  p: P | null | undefined,
  todayISO: string,
  feries?: { has: (d: string) => boolean },
): CategorieJour | null {
  if (!p?.heure_pointage) return null;
  if (estJourRepos(p.date, feries)) return "repos";
  const s = soldeJour(p, todayISO);
  if (s == null) return "en_cours";
  if (s < 0) return "court";
  if (s <= 60) return "complet";
  return "sup";
}

export function fmtSolde(m: number): string {
  const a = Math.abs(m);
  const t = `${Math.floor(a / 60)}h${String(a % 60).padStart(2, "0")}`;
  return m > 0 ? `+${t}` : m < 0 ? `−${t}` : "0h00";
}

// ---------------------------------------------------------------- Absences
// Un jour sans pointage n'est « absent » que :
//   * à partir du premier pointage de la personne (avant : elle n'était pas
//     encore suivie sur la plateforme) ;
//   * pour aujourd'hui, seulement après 17:00 sans pointage d'arrivée.
export const HEURE_LIMITE_ABSENCE = 17;

export function estAbsentSansPointage(iso: string, todayISO: string, debutSuivi: string | null | undefined): boolean {
  if (!debutSuivi || iso < debutSuivi) return false;
  if (iso < todayISO) return true;
  if (iso === todayISO) return new Date().getHours() >= HEURE_LIMITE_ABSENCE;
  return false;
}

/** Date du tout premier pointage de chaque personne. */
export async function premiersPointages(ids: string[]): Promise<Map<string, string>> {
  const { supabase } = await import("@/integrations/supabase/client");
  const res = await Promise.all(
    ids.map((id) =>
      supabase.from("pointages").select("date").eq("user_id", id).order("date", { ascending: true }).limit(1),
    ),
  );
  const m = new Map<string, string>();
  res.forEach((r, i) => {
    const d = (r.data as any)?.[0]?.date;
    if (d) m.set(ids[i], d);
  });
  return m;
}

/** Sortie non pointée : pas de sortie (ou sortie automatique 22:00) sur un jour passé. */
export function sortieNonPointee(p: { date: string; heure_sortie?: string | null } | null | undefined, todayISO: string): boolean {
  return !!p && (!p.heure_sortie || p.heure_sortie === "22:00:00") && p.date < todayISO;
}

/** Durée de retard lisible : « 45 min », au-delà de 60 → « 5 h 01 ». */
export function fmtRetard(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`;
}

// Annulation d'un congé approuvé : possible tant qu'il n'est pas terminé.
// En cours : arrêté à hier, seuls les jours restants (aujourd'hui compris) sont rendus.
export function infoAnnulationConge(d: { date_debut: string; date_fin: string; type?: string; jours_deduits?: number | string | null }) {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Tunis" });
  const termine = d.date_fin < today;
  const enCours = !termine && d.date_debut < today;
  const jours = Number(d.jours_deduits ?? 0);
  const restants = enCours
    ? Math.min(jours, Math.round((new Date(d.date_fin).getTime() - new Date(today).getTime()) / 86400000) + 1)
    : jours;
  const hier = new Date(new Date(today).getTime() - 86400000).toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" });
  const conge = d.type === "conge_annuel";
  return {
    termine,
    enCours,
    titre: enCours ? (conge ? "Arrêter ce congé ?" : "Arrêter cette absence ?") : conge ? "Annuler ce congé ?" : "Annuler cette absence ?",
    texte: [
      enCours ? `Il se terminera hier (${hier}) ; les jours déjà pris restent comptés.` : null,
      conge && restants > 0 ? `${restants.toLocaleString("fr-FR")} j seront rendus au solde.` : null,
    ].filter(Boolean).join(" ") || undefined,
    ok: enCours ? (conge ? "Arrêter le congé" : "Arrêter l'absence") : conge ? "Annuler le congé" : "Annuler l'absence",
  };
}

// ---------------------------------------------------------------- Demi-journées
export type Demi = "matin" | "apres_midi";

/** Fond d'une case un jour de demi-journée : moitié « congé » (gauche = matin, droite = après-midi). */
export function fondDemi(demi: Demi | null | undefined): React.CSSProperties | undefined {
  if (!demi) return undefined;
  const conge = "color-mix(in oklch, var(--color-conge) 20%, white)";
  return {
    backgroundImage:
      demi === "matin"
        ? `linear-gradient(to right, ${conge} 50%, transparent 50%)`
        : `linear-gradient(to right, transparent 50%, ${conge} 50%)`,
  };
}

/** Heure à partir de laquelle le retard est compté (tolérance comprise). */
export function seuilRetard(demi?: Demi | null): string {
  return demi === "matin" ? "13:05:00" : "08:30:00";
}

/** Liste des demi-journées approuvées : Map clé → demi (clé = date, ou user|date). */
export function demisDepuis(rows: { user_id?: string; date_debut: string; demi_journee?: string | null }[], avecUser = false) {
  const m = new Map<string, Demi>();
  rows.forEach((r) => {
    if (r.demi_journee) m.set(avecUser ? `${r.user_id}|${r.date_debut}` : r.date_debut, r.demi_journee as Demi);
  });
  return m;
}

/** Sortie affichée : une sortie non pointée (vide ou automatique 22:00) est comptée 17:00 (14:00 en août 2026). */
export function libelleSortie(sortie: string | null | undefined, date?: string | null): string {
  if (sortie && sortie !== "22:00:00") return sortie.slice(0, 5);
  const fin = date && date >= "2026-08-01" && date <= "2026-08-31" ? "14:00" : "17:00";
  return `non pointée (comptée ${fin})`;
}
