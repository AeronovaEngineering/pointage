import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
// Même identité que la fiche de paie (fiche-paie-pdf.ts, non modifié).
const COMPANY = {
  name: "AERONOVA ENGINEERING",
  adresse: "N°47 Rue Fathi Zouhir Cité Nkhilette 2083 Raoued Ariana-Tunisie",
  mf: "1919265 L/A/M/000",
  cnssEmployeur: "696028 - 53",
};
import { BilanHeuresSup, fmtDT, fmtHeures } from "@/lib/heures-sup";
import { moisLabel } from "@/lib/fiche-paie";

interface EmployeeInfo {
  nom?: string | null;
  prenom?: string | null;
  poste?: string | null;
  departement?: string | null;
  cni?: string | null;
  num_secu?: string | null;
  date_embauche?: string | null;
}

type RGB = [number, number, number];
const BLACK: RGB = [23, 23, 23];
const GOLD: RGB = [176, 137, 62];
const GOLD_LIGHT: RGB = [232, 219, 189];
const GRAY: RGB = [120, 120, 120];

function fmtDate(iso?: string | null): string {
  if (!iso) return "—";
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

export function buildBilanHeuresSupPDF(bilan: BilanHeuresSup, emp: EmployeeInfo): jsPDF {
  const doc = new jsPDF("portrait", "mm", "a4");
  const W = doc.internal.pageSize.getWidth();
  const L = 15;
  const R = W - 15;

  // En-tête société
  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  doc.setTextColor(...BLACK);
  doc.text(COMPANY.name, L, 18);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(...GRAY);
  doc.text(COMPANY.adresse, L, 23);
  doc.text(`MF : ${COMPANY.mf}   ·   CNSS employeur : ${COMPANY.cnssEmployeur}`, L, 27);

  doc.setDrawColor(...GOLD);
  doc.setLineWidth(0.8);
  doc.line(L, 31, R, 31);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.setTextColor(...BLACK);
  doc.text(`Bilan annuel ${bilan.annee}`, W / 2, 40, { align: "center" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.text("Heures supplémentaires et jours de repos travaillés", W / 2, 45.5, {
    align: "center",
  });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(...GRAY);
  doc.text(
    `Période du ${fmtDate(bilan.periode_debut)} au ${fmtDate(bilan.periode_fin)}` +
      (bilan.statut === "brouillon" ? "   ·   BROUILLON" : ""),
    W / 2,
    50.5,
    { align: "center" },
  );

  // Employé
  autoTable(doc, {
    startY: 56,
    theme: "plain",
    styles: { fontSize: 9, cellPadding: 1.5, textColor: BLACK },
    columnStyles: {
      0: { fontStyle: "bold", cellWidth: 35 },
      2: { fontStyle: "bold", cellWidth: 35 },
    },
    body: [
      ["Employé", `${emp.prenom ?? ""} ${emp.nom ?? ""}`.trim() || "—", "Poste", emp.poste ?? "—"],
      ["CIN", emp.cni ?? "—", "Département", emp.departement ?? "—"],
      ["N° CNSS", emp.num_secu ?? "—", "Date d'embauche", fmtDate(emp.date_embauche)],
    ],
  });

  // Synthèse
  const coefRepos = bilan.details?.coefficient_repos ?? 2;
  const maj = Math.round((bilan.details?.majoration ?? 1.25) * 100);
  const R3 = {
    1: { halign: "right" as const },
    2: { halign: "right" as const },
    3: { halign: "right" as const },
  };
  autoTable(doc, {
    startY: (doc as any).lastAutoTable.finalY + 6,
    head: [
      [
        "Rubrique",
        ...["Quantité", "Taux (DT)", "Montant"].map((c) => ({
          content: c,
          styles: { halign: "right" as const },
        })),
      ],
    ],
    headStyles: { fillColor: BLACK, textColor: [255, 255, 255], fontSize: 9 },
    styles: { fontSize: 9, cellPadding: 2 },
    columnStyles: R3,
    body: [
      [
        bilan.details?.taux_personnalise ? "Heures supplémentaires" : `Heures supplémentaires (${maj} %)`,
        fmtHeures(bilan.heures),
        bilan.taux_heure_sup.toFixed(3),
        fmtDT(bilan.montant_heures_sup),
      ],
      [
        coefRepos === 2 ? "Week-ends / jours fériés travaillés (payés double)" : `Week-ends / jours fériés travaillés (× ${coefRepos})`,
        `${bilan.jours_repos_travailles} j`,
        (bilan.taux_journalier * coefRepos).toFixed(3),
        fmtDT(bilan.montant_repos),
      ],
      ...bilan.lignes_manuelles.map((l) => [l.libelle, "", "", fmtDT(Number(l.montant))]),
    ],
    foot: [
      [
        { content: "Total à payer", styles: { halign: "left" } },
        "",
        "",
        fmtDT(bilan.montant_total),
      ],
    ],
    footStyles: {
      fillColor: GOLD_LIGHT,
      textColor: BLACK,
      fontStyle: "bold",
      fontSize: 10,
      halign: "right",
    },
  });

  doc.setFontSize(8);
  doc.setTextColor(...GRAY);
  doc.text(
    `Heure sup. : salaire ${bilan.salaire_base.toFixed(3)} DT ÷ 22 ÷ 8 × ${Number(bilan.details?.majoration ?? 1.25).toLocaleString("fr-FR")} = ${bilan.taux_heure_sup.toFixed(3)} DT. ` +
      `Samedi / repos : 2 × (salaire ÷ 22 = ${bilan.taux_journalier.toFixed(3)} DT).`,
    L,
    (doc as any).lastAutoTable.finalY + 5,
  );

  // Détail mensuel
  const mois = bilan.details?.par_mois ?? [];
  if (mois.length) {
    autoTable(doc, {
      startY: (doc as any).lastAutoTable.finalY + 10,
      head: [
        [
          { content: "Mois", styles: { halign: "left" } },
          "Jours",
          "Heures sup.",
          "Cumul",
          "Repos trav.",
        ],
      ],
      headStyles: { fillColor: GOLD, textColor: [255, 255, 255], fontSize: 8, halign: "right" },
      styles: { fontSize: 8, cellPadding: 1.6, halign: "right" },
      columnStyles: { 0: { halign: "left" } },
      body: mois.map((m) => [
        moisLabel(m.mois),
        String(m.jours),
        fmtHeures(Number(m.heures)),
        fmtHeures(Number(m.cumul)),
        m.jours_repos ? `${m.jours_repos} j` : "—",
      ]),
    });
  }

  // Signatures
  const y = Math.min((doc as any).lastAutoTable.finalY + 22, 265);
  doc.setFontSize(9);
  doc.setTextColor(...BLACK);
  doc.text("Signature de l'employé", L, y);
  doc.text("Cachet et signature de l'employeur", R, y, { align: "right" });
  if (bilan.date_paiement) {
    doc.setFontSize(8);
    doc.setTextColor(...GRAY);
    doc.text(`Payé le ${fmtDate(bilan.date_paiement)}`, L, y + 20);
  }

  return doc;
}

export function downloadBilanHeuresSupPDF(bilan: BilanHeuresSup, emp: EmployeeInfo) {
  const name = `${emp.nom ?? "employe"}_${emp.prenom ?? ""}`.replace(/\s+/g, "_");
  buildBilanHeuresSupPDF(bilan, emp).save(`heures_sup_${bilan.annee}_${name}.pdf`);
}
