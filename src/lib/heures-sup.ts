// Heures supplémentaires payées en fin d'année.
// Toute la logique de calcul est côté SQL (migrations 20261124120000 et
// 20261201120000, règles v4 : comptage à la minute, solde net) ; ce
// fichier ne fait qu'appeler les fonctions et typer les résultats.
import { supabase } from "@/integrations/supabase/client";

// Les RPC ajoutés par la migration ne sont pas encore dans types.ts
// (à régénérer avec `supabase gen types`) : on passe par un client non typé.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

export interface HeuresSupMois {
  mois: string;
  jours: number;
  minutes_net: number;
  heures: number;
  cumul_minutes: number;
  cumul: number;
  minutes_repos: number;
  jours_repos: number;
  jours_a_verifier: number;
  retard_minutes: number;
  sorties_supposees: number;
}

export interface HeuresSupJour {
  pointage_id: string;
  jour: string;
  statut: string;
  arrivee: string | null;
  debut_pause: string | null;
  fin_pause: string | null;
  sortie: string | null;
  sortie_supposee: boolean;
  pause_minutes: number | null;
  /** pointee | incomplete | declaree | non_prise | sans */
  pause_source: string | null;
  jour_repos: boolean;
  a_verifier: boolean;
  motif_verification: string | null;
  /** Arrivée après 09:00 (contrôle ponctuel uniquement) */
  arrivee_apres_9h: boolean;
  horaire: string;
  minutes_dues: number | null;
  minutes_travaillees: number | null;
  /** Solde du jour en minutes (null : hors solde ou à vérifier) */
  bilan_minutes: number | null;
  /** Minutes travaillées un jour de repos (payées double) */
  minutes_repos: number | null;
  retard_minutes: number;
}

export interface CalculHeuresSup {
  user_id: string;
  annee: number;
  periode_debut: string;
  periode_fin: string;
  salaire_base: number;
  taux_journalier: number;
  taux_horaire: number;
  taux_heure_sup: number;
  taux_personnalise: boolean;
  majoration: number;
  coefficient_repos: number;
  jours_comptes: number;
  jours_sortie_supposee: number;
  jours_a_verifier: number;
  retard_minutes: number;
  /** Solde de l'année (minutes, peut être négatif) */
  minutes_net: number;
  /** Solde négatif reporté de l'année précédente (minutes, ≤ 0) */
  report_minutes: number;
  /** Solde + report */
  minutes_total: number;
  heures: number;
  /** Heures payées : max(0, solde + report) */
  heures_payees: number;
  montant_heures_sup: number;
  jours_repos_travailles: number;
  minutes_repos: number;
  heures_repos: number;
  montant_repos: number;
  montant_calcule: number;
  montant_deja_paye_fiches: number;
  nb_anomalies: number;
  par_mois: HeuresSupMois[];
}

export type BilanStatut = "brouillon" | "validee";

export interface LigneManuelle {
  libelle: string;
  montant: number;
}

export interface BilanHeuresSup {
  id: string;
  user_id: string;
  annee: number;
  statut: BilanStatut;
  periode_debut: string;
  periode_fin: string;
  salaire_base: number;
  taux_journalier: number;
  taux_heure_sup: number;
  jours_comptes: number;
  jours_sortie_supposee: number;
  jours_a_verifier: number;
  heures: number;
  minutes_net: number;
  report_minutes: number;
  montant_heures_sup: number;
  jours_repos_travailles: number;
  heures_repos: number;
  montant_repos: number;
  lignes_manuelles: LigneManuelle[];
  montant_lignes: number;
  montant_total: number;
  nb_anomalies: number;
  details: {
    par_mois?: HeuresSupMois[];
    majoration?: number;
    coefficient_repos?: number;
    taux_horaire?: number;
    heures_payees?: number;
    minutes_repos?: number;
    retard_minutes?: number;
    taux_personnalise?: boolean;
    montant_deja_paye_fiches?: number;
  };
  commentaire_admin: string | null;
  date_paiement: string | null;
  genere_at: string;
  valide_at: string | null;
}

export type Gravite = "erreur" | "avertissement" | "info";

export interface Anomalie {
  user_id: string;
  employe: string;
  jour: string;
  gravite: Gravite;
  code: string;
  message: string;
  pointage_id: string | null;
}

export interface HoraireSpecial {
  id: string;
  libelle: string;
  date_debut: string;
  date_fin: string;
  heure_debut: string;
  heure_fin: string;
  pause_minutes: number;
}

async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw error;
  return data as T;
}

// Postgres NUMERIC arrive parfois en string : on normalise.
const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

function normBilan(b: any): BilanHeuresSup {
  const out: any = { ...b };
  for (const k of [
    "salaire_base",
    "taux_journalier",
    "taux_heure_sup",
    "heures",
    "montant_heures_sup",
    "heures_repos",
    "montant_repos",
    "montant_lignes",
    "montant_total",
  ])
    out[k] = num(b[k]);
  out.lignes_manuelles = Array.isArray(b.lignes_manuelles) ? b.lignes_manuelles : [];
  return out as BilanHeuresSup;
}

export const calculerHeuresSup = (userId: string, annee: number) =>
  rpc<CalculHeuresSup>("calculer_heures_sup_annuelles", { _user_id: userId, _annee: annee });

export async function heuresSupDetail(
  userId: string,
  debut: string,
  fin: string,
): Promise<HeuresSupJour[]> {
  const rows = await rpc<any[]>("heures_sup_detail", {
    _user_id: userId,
    _debut: debut,
    _fin: fin,
  });
  return rows ?? [];
}

/** Pause non pointée = non prise. L'admin peut déclarer qu'elle a été prise (−60 min). */
export const definirPausePrise = (pointageId: string, prise: boolean) =>
  rpc<unknown>("definir_pause_prise", { _pointage_id: pointageId, _prise: prise });

export interface ComparaisonMois {
  employe: string;
  mois: string;
  ancien_heures_sup: number;
  nouveau_minutes: number;
  nouveau_solde_hhmm: string;
  sans_9h_minutes: number;
  sans_9h_hhmm: string;
  jours_apres_9h: number;
  jours_repos: number;
}
/** Contrôle ponctuel : ancien calcul (sauvegardé) / nouveau, avec et sans les arrivées après 09:00. */
export const comparerHeuresSup = async (): Promise<ComparaisonMois[]> =>
  ((await rpc<any[]>("comparer_heures_sup", {})) ?? []).map((r) => ({
    ...r,
    ancien_heures_sup: num(r.ancien_heures_sup),
  }));

export interface ArriveeApres9h {
  employe: string;
  jour: string;
  arrivee: string;
  sortie: string;
  bilan_minutes: number | null;
  bilan_hhmm: string | null;
  pointage_id: string;
}
/** Journées où l'arrivée est après 09:00, à vérifier une par une. */
export const arriveesApres9h = async (): Promise<ArriveeApres9h[]> =>
  (await rpc<ArriveeApres9h[]>("arrivees_apres_9h", {})) ?? [];

export const verifierPointages = (debut: string, fin: string, userId?: string) =>
  rpc<Anomalie[]>("verifier_pointages", { _debut: debut, _fin: fin, _user_id: userId ?? null });

export async function fetchBilans(annee: number): Promise<BilanHeuresSup[]> {
  const { data, error } = await db.from("bilans_heures_sup").select("*").eq("annee", annee);
  if (error) throw error;
  return (data ?? []).map(normBilan);
}

export const genererBilansAnnee = async (annee: number) =>
  (await rpc<any[]>("generer_bilans_heures_sup_annee", { _annee: annee })).map(normBilan);

export const genererBilan = async (userId: string, annee: number) =>
  normBilan(await rpc<any>("generer_bilan_heures_sup", { _user_id: userId, _annee: annee }));

export const validerBilan = async (id: string) =>
  normBilan(await rpc<any>("valider_bilan_heures_sup", { _bilan_id: id }));

export const devaliderBilan = async (id: string) =>
  normBilan(await rpc<any>("devalider_bilan_heures_sup", { _bilan_id: id }));

export const definirLignesBilan = async (id: string, lignes: LigneManuelle[]) =>
  normBilan(await rpc<any>("definir_lignes_bilan", { _bilan_id: id, _lignes: lignes }));

/** Taux d'une heure sup. propre à une personne (DT/h) ; null = calcul automatique. */
export async function definirTauxHeureSup(userId: string, taux: number | null) {
  const { error } = await db.from("profiles").update({ taux_heure_sup: taux }).eq("id", userId);
  if (error) throw error;
}

export async function updateBilan(
  id: string,
  patch: { commentaire_admin?: string | null; date_paiement?: string | null },
) {
  const { error } = await db.from("bilans_heures_sup").update(patch).eq("id", id);
  if (error) throw error;
}

export async function fetchHorairesSpeciaux(): Promise<HoraireSpecial[]> {
  const { data, error } = await db
    .from("horaires_speciaux")
    .select("*")
    .order("date_debut", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

export async function ajouterHoraireSpecial(h: Omit<HoraireSpecial, "id">) {
  const { error } = await db.from("horaires_speciaux").insert(h);
  if (error) throw error;
}

export async function supprimerHoraireSpecial(id: string) {
  const { error } = await db.from("horaires_speciaux").delete().eq("id", id);
  if (error) throw error;
}

export function fmtHeures(h: number): string {
  return `${Number(num(h).toFixed(2))} h`;
}

/** Durée en minutes → « 01:21 » ; avec signe : « +01:21 » / « −00:35 ». */
export function fmtDuree(min: number | null | undefined, signe = false): string {
  if (min === null || min === undefined) return "—";
  const m = Math.round(num(min));
  const a = Math.abs(m);
  const txt = `${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
  if (!signe) return m < 0 ? `−${txt}` : txt;
  return m > 0 ? `+${txt}` : m < 0 ? `−${txt}` : txt;
}

/** Heures (décimales) → « 02:09 ». */
export const fmtHM = (h: number, signe = false) => fmtDuree(Math.round(num(h) * 60), signe);

/** Heure « 14:21:05 » → « 14:21 ». */
export const fmtHeure = (t: string | null | undefined) => (t ? t.slice(0, 5) : "—");

export function fmtDT(n: number): string {
  const [i, d] = Math.abs(num(n)).toFixed(3).split(".");
  return `${n < 0 ? "-" : ""}${i.replace(/\B(?=(\d{3})+(?!\d))/g, " ")}.${d} DT`;
}

export const ANOMALIE_LIBELLES: Record<string, string> = {
  ARRIVEE_MANQUANTE: "Arrivée manquante",
  SORTIE_AVANT_ARRIVEE: "Sortie avant arrivée",
  PAUSE_INVERSEE: "Pause inversée",
  STATUT_SANS_HEURE: "Présent sans heure",
  SORTIE_MANQUANTE: "Sortie non pointée",
  PAUSE_INCOMPLETE: "Pause incomplète",
  PAUSE_HORS_JOURNEE: "Pause hors journée",
  JOURNEE_LONGUE: "Journée très longue",
  HEURE_INHABITUELLE: "Heure inhabituelle",
  POINTAGE_PENDANT_CONGE: "Pointage pendant congé",
  AVANT_EMBAUCHE: "Avant embauche",
  STATUT_INCOHERENT: "Statut incohérent",
  PAUSE_NON_POINTEE: "Pause non pointée (non prise)",
  PAUSE_DECLAREE: "Pause déclarée prise",
  PAUSE_LONGUE: "Pause longue",
  JOUR_REPOS_TRAVAILLE: "Samedi / repos travaillé (× 2)",
  JOUR_SANS_POINTAGE: "Jour sans pointage",
};
