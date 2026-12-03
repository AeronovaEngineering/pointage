import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { fetchCurrentUser, displayName, initials } from "@/lib/current-user";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Download, Edit, UserX, UserCheck, Plus, Trash2,
  User, Mail, Phone, MapPin, Calendar, Briefcase,
  Building, CreditCard, IdCard, Heart, Users,
  Clock, Award, FileText, CheckCircle, XCircle,
  AlertCircle, ChevronLeft, ChevronRight, Home,
  CalendarDays, MessageCircle, DollarSign, Wallet, Pencil,
  Shield, Stethoscope, FileSignature, Coins, Banknote,
  Timer
} from "lucide-react";
import { toast } from "sonner";
import { formatDateFR, DEMANDE_TYPE_LABELS, DEMANDE_STATUT_LABELS, toISODate } from "@/lib/format";
import { HeuresSupEmploye } from "@/components/HeuresSupEmploye";
import { EmployeeCalendar } from "@/components/EmployeeCalendar";
import { estAbsentSansPointage, estRetard, fmtRetard, premiersPointages } from "@/lib/journee";
import { PageHeader, UserAvatar } from "@/components/v2/ui";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";

// ---- helper: calls a secure Netlify function with the current session token ----
async function callAdminFn(fn: string, body: any) {
  const { data: { session } } = await supabase.auth.getSession();
  const res = await fetch(`/api/${fn}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session?.access_token}`,
    },
    body: JSON.stringify(body),
  });

  const raw = await res.text();
  let json: any = {};
  if (raw) {
    try {
      json = JSON.parse(raw);
    } catch {
      json = {};
    }
  }

  if (!res.ok) {
    throw new Error(json?.error || `Erreur serveur (${res.status})`);
  }
  return json;
}

// ---- helper: human label for a statut code ----
function statutLabelFor(statut: string): string {
  if (statut === "ferie") return "Férié";
  if (statut === "present") return "Présent";
  if (statut === "retard") return "Retard";
  if (statut === "absent") return "Absent";
  if (statut === "absent_justifie") return "Absent";
  if (statut === "conge") return "Congé";
  return statut || "—";
}




// ---- helper: split a list of day records into chronological month buckets ----
function groupByMonth(days: any[]): { key: string; label: string; rows: any[] }[] {
  const map = new Map<string, any[]>();
  days.forEach((d: any) => {
    const key = d.date.slice(0, 7); // "YYYY-MM"
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(d);
  });
  return Array.from(map.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, rows]) => {
      const [y, m] = key.split("-").map(Number);
      const rawLabel = new Date(y, m - 1, 1).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
      return { key, label: rawLabel.charAt(0).toUpperCase() + rawLabel.slice(1), rows };
    });
}


// ---- helper: render one employee's presence report into an existing jsPDF doc ----
// One page per month. Inside each month, days are grouped by week
// (Semaine 1, 2, 3… with their dates), each day shows the time added (+)
// or deducted (-) from the overtime balance, with a total per week and per
// month. Times are shown as HH:MM. No summary page at the end.
const JOURS_COURTS = ["dim", "lun", "mar", "mer", "jeu", "ven", "sam"];
const NAVY_RGB: [number, number, number] = [27, 42, 74];

function hhmm(t: string | null | undefined): string {
  return t ? t.slice(0, 5) : "—";
}
function jourCourt(iso: string): string {
  const d = new Date(iso + "T00:00:00");
  return `${JOURS_COURTS[d.getDay()]} ${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}
function soldeSigne(min: number): string {
  const a = Math.abs(Math.round(min));
  const txt = `${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
  return min > 0 ? `+${txt}` : min < 0 ? `-${txt}` : txt;
}
function lundiDe(iso: string): Date {
  const d = new Date(iso + "T00:00:00");
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}
function ddmm(d: Date): string {
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function addEmployeePresenceReport(
  doc: jsPDF,
  title: string,
  subtitle: string,
  days: any[],
  isFirstSectionInDoc: boolean
) {
  const pageWidth = doc.internal.pageSize.getWidth();
  const marginLeft = 10;
  const marginRight = 10;
  const widths = [22, 15, 27, 26, 30, 15, 20]; // Jour, Arrivée, Pause, Sortie, Statut, Retard, Temps
  const tachesWidth = pageWidth - marginLeft - marginRight - widths.reduce((t, w) => t + w, 0);
  const NB_COL = 8;
  const aujourdhui = new Date().toISOString().slice(0, 10);

  const months = groupByMonth(days);

  months.forEach((month, idx) => {
    if (!isFirstSectionInDoc || idx > 0) doc.addPage();

    doc.setTextColor(...NAVY_RGB);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(15);
    doc.text(title, pageWidth / 2, 14, { align: "center" });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor(90, 90, 90);
    doc.text(subtitle, pageWidth / 2, 20, { align: "center" });
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.setTextColor(...NAVY_RGB);
    doc.text(month.label, pageWidth / 2, 28, { align: "center" });

    // Weeks of the month (Monday → Sunday), numbered 1, 2, 3…
    const semaines = new Map<string, any[]>();
    month.rows.forEach((r: any) => {
      const k = toISODate(lundiDe(r.date));
      if (!semaines.has(k)) semaines.set(k, []);
      semaines.get(k)!.push(r);
    });
    const [annee, mois] = month.key.split("-").map(Number);
    const premier = new Date(annee, mois - 1, 1);
    const dernier = new Date(annee, mois, 0);

    type Kind = "semaine" | "jour" | "total_semaine" | "total_mois";
    type Bloc = { body: any[]; kinds: { kind: Kind; minutes?: number | null }[] };
    const blocs: Bloc[] = [];
    let totalMois = 0;

    [...semaines.entries()]
      .sort(([x], [y]) => x.localeCompare(y))
      .forEach(([lundiIso, rows], i) => {
        const bloc: Bloc = { body: [], kinds: [] };
        const lundi = new Date(lundiIso + "T00:00:00");
        const dimanche = new Date(lundi);
        dimanche.setDate(dimanche.getDate() + 6);
        const du = lundi < premier ? premier : lundi;
        const au = dimanche > dernier ? dernier : dimanche;
        bloc.body.push([{ content: `Semaine ${i + 1}  ·  du ${ddmm(du)} au ${ddmm(au)}`, colSpan: NB_COL }]);
        bloc.kinds.push({ kind: "semaine" });

        let totalSemaine = 0;
        rows.forEach((r: any) => {
          const sortieAuto = !r.heure_sortie || r.heure_sortie === "22:00:00";
          const sortie = r.heure_pointage
            ? sortieAuto
              ? r.date < aujourdhui ? "non pointée" : "—"
              : hhmm(r.heure_sortie)
            : "—";
          const pause =
            r.heure_debut_pause || r.heure_fin_pause
              ? `${hhmm(r.heure_debut_pause)} - ${hhmm(r.heure_fin_pause)}`
              : r.heure_pointage ? "non pointée" : "—";
          const statut = r.isRestDayWorked ? "Samedi / repos (x2)" : statutLabelFor(r.statut);
          const retard = !r.isRestDayWorked && r.retard_minutes ? fmtRetard(r.retard_minutes) : "—";
          let temps = "—";
          let minutes: number | null = null;
          if (r.isRestDayWorked) {
            temps = "journée x2";
          } else if (r.bilan_jour_minutes !== null && r.bilan_jour_minutes !== undefined && r.heure_pointage) {
            const m: number = r.bilan_jour_minutes;
            minutes = m;
            temps = soldeSigne(m);
            totalSemaine += m;
          }
          bloc.body.push([jourCourt(r.date), hhmm(r.heure_pointage), pause, sortie, statut, retard, temps, r.taches_realisees ?? ""]);
          bloc.kinds.push({ kind: "jour", minutes });
        });

        bloc.body.push([{ content: `Total semaine ${i + 1}`, colSpan: 6 }, soldeSigne(totalSemaine), ""]);
        bloc.kinds.push({ kind: "total_semaine", minutes: totalSemaine });
        totalMois += totalSemaine;
        blocs.push(bloc);
      });
    blocs.push({
      body: [[{ content: `Total ${month.label}`, colSpan: 6 }, soldeSigne(totalMois), ""]],
      kinds: [{ kind: "total_mois", minutes: totalMois }],
    });

    const pageH = doc.internal.pageSize.getHeight();
    const ROW_H = 6.2; // approximate height of one row at this font size
    let y = 33;
    let headDrawnOnPage = false;

    blocs.forEach((bloc) => {
      // Keep a whole week on one page when it fits; otherwise at least its title + 2 days
      const besoin = Math.min(bloc.body.length, 3) * ROW_H + (headDrawnOnPage ? 0 : 7);
      const entier = bloc.body.length * ROW_H + (headDrawnOnPage ? 0 : 7);
      const reste = pageH - 12 - y;
      if (reste < besoin || (entier <= pageH - 45 && reste < entier)) {
        doc.addPage();
        y = 12;
        headDrawnOnPage = false;
      }
      autoTable(doc, {
        head: [["Jour", "Arrivée", "Pause", "Sortie", "Statut", "Retard", "Temps +/-", "Tâches réalisées"]],
        showHead: headDrawnOnPage ? "never" : "everyPage",
        body: bloc.body,
        startY: y,
        rowPageBreak: "avoid",
        margin: { left: marginLeft, right: marginRight, bottom: 12, top: 12 },
        styles: { fontSize: 8, cellPadding: 1.8, overflow: "linebreak", valign: "middle", lineColor: [225, 225, 225], lineWidth: 0.1 },
        headStyles: { fillColor: NAVY_RGB, textColor: 255, fontSize: 8.5, fontStyle: "bold" },
        columnStyles: {
          0: { cellWidth: widths[0] },
          1: { cellWidth: widths[1], halign: "center" },
          2: { cellWidth: widths[2], halign: "center" },
          3: { cellWidth: widths[3], halign: "center" },
          4: { cellWidth: widths[4] },
          5: { cellWidth: widths[5], halign: "center" },
          6: { cellWidth: widths[6], halign: "right", fontStyle: "bold" },
          7: { cellWidth: tachesWidth, overflow: "linebreak", valign: "top" },
        },
        didParseCell: (data) => {
          if (data.section !== "body") return;
          const k = bloc.kinds[data.row.index];
          if (!k) return;
          if (k.kind === "semaine") {
            data.cell.styles.fillColor = [244, 239, 228];
            data.cell.styles.textColor = NAVY_RGB;
            data.cell.styles.fontStyle = "bold";
          } else if (k.kind === "total_semaine" || k.kind === "total_mois") {
            data.cell.styles.fontStyle = "bold";
            data.cell.styles.fillColor = k.kind === "total_mois" ? [228, 232, 240] : [248, 248, 248];
            if (data.column.index === 0) data.cell.styles.halign = "right";
          }
          if (data.column.index === 6 && k.minutes !== undefined && k.minutes !== null) {
            if (k.minutes > 0) data.cell.styles.textColor = [22, 120, 60];
            else if (k.minutes < 0) data.cell.styles.textColor = [185, 40, 40];
          }
          if (k.kind === "jour" && data.column.index === 4 && String(data.cell.raw ?? "").startsWith("Samedi")) {
            data.cell.styles.textColor = [176, 90, 20];
            data.cell.styles.fontStyle = "bold";
          }
        },
      });
      headDrawnOnPage = true;
      y = (doc as any).lastAutoTable.finalY;
    });
  });
}


export const Route = createFileRoute("/_authenticated/admin/employes")({
  beforeLoad: async () => {
    const u = await fetchCurrentUser();
    if (!u || u.role !== "admin") throw new Error("Accès admin requis");
  },
  component: AdminEmployes,
});

function AdminEmployes() {
  const qc = useQueryClient();
  // ?id=… (lien « Fiche employé » depuis le calendrier) présélectionne la personne
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string | null>(() =>
    typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("id") : null,
  );
  const [recherche, setRecherche] = useState("");

  const { data: employeesRaw = [], isLoading: employesLoading } = useQuery({
    queryKey: ["admin-employes"],
    queryFn: async () => {
      const [{ data: profs }, { data: roles }, { data: soldes }] = await Promise.all([
        supabase.from("profiles").select("*").order("nom"),
        supabase.from("user_roles").select("user_id,role"),
        supabase.from("solde_conges").select("user_id,solde_actuel"),
      ]);
      const rMap = new Map((roles ?? []).map((r) => [r.user_id, r.role]));
      const sMap = new Map((soldes ?? []).map((s) => [s.user_id, s.solde_actuel]));
      return (profs ?? []).map((p) => ({ ...p, role: rMap.get(p.id) ?? "employe", solde: sMap.get(p.id) ?? 0 }));
    },
  });

  // L'admin n'est pas un employé
  const employees = employeesRaw.filter((e) => e.role !== "admin");

  const selectedEmployee = employees.find((e) => e.id === selectedEmployeeId) ?? employees[0] ?? null;
  if (selectedEmployee && selectedEmployeeId !== selectedEmployee.id) {
    queueMicrotask(() => setSelectedEmployeeId(selectedEmployee.id));
  }

  const deleteEmployee = async (userId: string) => {
    await callAdminFn("admin-delete-employee", { userId });
  };

  const toggleActif = async (id: string, actif: boolean) => {
    await supabase.from("profiles").update({ actif: !actif }).eq("id", id);
    toast.success(actif ? "Employé désactivé" : "Employé activé");
    qc.invalidateQueries({ queryKey: ["admin-employes"] });
  };

  const supprimer = async (id: string) => {
    try {
      await deleteEmployee(id);
      toast.success("Employé supprimé");
      qc.invalidateQueries({ queryKey: ["admin-employes"] });
      if (selectedEmployeeId === id) {
        setSelectedEmployeeId(employees.length > 1 ? employees.find((e) => e.id !== id)?.id || null : null);
      }
    } catch (e: any) {
      toast.error(e.message ?? "Erreur");
    }
  };

  return (
    <div className="space-y-4 max-w-full">
      <PageHeader
        title="Employés"
        description={`${employees.filter((e: any) => e.actif).length} actifs sur ${employees.length}. Choisissez une personne pour ouvrir sa fiche.`}
        actions={
          <div className="grid grid-cols-2 sm:flex gap-2 w-full sm:w-auto">
            <ExportPDFDialog employees={employees} />
            <CreerEmployeDialog onDone={() => qc.invalidateQueries({ queryKey: ["admin-employes"] })} />
          </div>
        }
      />

      {/* Équipe : choisir une personne d'un geste */}
      <div className="flex flex-col gap-3 rounded-2xl border bg-card p-3 lg:flex-row lg:items-center">
        <div className="min-w-0 flex-1">
        <div className="mb-2 flex items-center gap-2 px-1">
          <Input
            value={recherche}
            onChange={(e) => setRecherche(e.target.value)}
            placeholder="Rechercher un nom, un poste…"
            className="h-9 max-w-xs"
            aria-label="Rechercher un employé"
          />
        </div>
        {employesLoading ? (
          <div className="flex gap-3 px-1">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-20 w-20 rounded-xl" />)}</div>
        ) : (
          <div className="flex gap-1 overflow-x-auto no-scrollbar pb-1">
            {employees
              .filter((e: any) => !recherche || `${e.prenom} ${e.nom} ${e.poste ?? ""} ${e.departement ?? ""}`.toLowerCase().includes(recherche.toLowerCase()))
              .map((e: any) => {
                const actif = selectedEmployee?.id === e.id;
                return (
                  <button
                    key={e.id}
                    type="button"
                    onClick={() => setSelectedEmployeeId(e.id)}
                    className={cn(
                      "flex w-[84px] shrink-0 flex-col items-center gap-1.5 rounded-xl px-1 py-2 text-center transition-colors",
                      actif ? "bg-gold-soft" : "hover:bg-muted/60",
                      !e.actif && "opacity-50",
                    )}
                  >
                    <UserAvatar user={e} size="md" ring={actif} />
                    <span className={cn("w-full truncate text-xs", actif ? "font-semibold text-navy" : "text-muted-foreground")}>{e.prenom || e.email}</span>
                  </button>
                );
              })}
          </div>
        )}
        </div>
        {selectedEmployee && (
          <div className="border-t pt-3 lg:border-l lg:border-t-0 lg:pl-3 lg:pt-0">
            <ActionsEmploye
              employee={selectedEmployee}
              onRefresh={() => qc.invalidateQueries({ queryKey: ["admin-employes"] })}
              onToggleActif={toggleActif}
              onDelete={supprimer}
            />
          </div>
        )}
      </div>

      <FicheEmploye
        employee={selectedEmployee}
        allEmployees={employees}
        onSelectEmployee={setSelectedEmployeeId}
        onRefresh={() => qc.invalidateQueries({ queryKey: ["admin-employes"] })}
        onToggleActif={toggleActif}
        onDelete={supprimer}
      />
    </div>
  );
}

// ============================================================
// Actions sur l'employé sélectionné (dans la carte Équipe, à droite)
// ============================================================
function ActionsEmploye({
  employee,
  onRefresh,
  onToggleActif,
  onDelete,
}: {
  employee: any;
  onRefresh: () => void;
  onToggleActif: (id: string, actif: boolean) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center sm:justify-end">
      {!employee.actif && <Badge variant="destructive" className="col-span-2 justify-center sm:col-span-1">Inactif</Badge>}
      <EditerDialog key={employee.id} emp={employee} onDone={onRefresh} />
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button size="sm" variant="outline" className="text-destructive hover:text-destructive">
            <Trash2 className="w-4 h-4 mr-2" />
            Supprimer
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Supprimer {displayName(employee)} ?</AlertDialogTitle>
            <AlertDialogDescription>
              Cette action est irréversible. L'utilisateur, son profil, ses pointages, demandes et solde de congés seront supprimés.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Annuler</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground" onClick={() => onDelete(employee.id)}>
              Supprimer définitivement
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ============================================================
// InlineCardEdit - Reusable per-card inline edit
// ============================================================
type FieldConfig = {
  key: string;
  label: string;
  type?: "text" | "date" | "number" | "boolean" | "textarea" | "select";
  options?: { value: string; label: string }[];
};

function InlineCardEdit({
  employee,
  title,
  fields,
  onDone,
}: {
  employee: any;
  title: string;
  fields: FieldConfig[];
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<any>({});
  const [saving, setSaving] = useState(false);

  const openDialog = (o: boolean) => {
    setOpen(o);
    if (o) {
      setValues(Object.fromEntries(fields.map((f) => [f.key, employee?.[f.key] ?? (f.type === "boolean" ? false : "")])));
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const payload: any = {};
      fields.forEach((f) => {
        const v = values[f.key];
        payload[f.key] = v === "" || v === undefined ? null : v;
      });
      const { error } = await supabase.from("profiles").update(payload).eq("id", employee.id);
      if (error) throw error;
      toast.success(`${title} enregistré`);
      setOpen(false);
      onDone();
    } catch (e: any) {
      toast.error(e.message ?? "Erreur lors de l'enregistrement");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={openDialog}>
      <DialogTrigger asChild>
        <Button
          size="icon"
          variant="ghost"
          className="absolute top-2 right-2 h-7 w-7 text-muted-foreground hover:text-foreground z-10"
          aria-label={`Éditer ${title}`}
        >
          <Pencil className="w-3.5 h-3.5" />
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader><DialogTitle>Éditer — {title}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          {fields.map((f) => (
            <div key={f.key} className="space-y-1">
              <Label>{f.label}</Label>
              {f.type === "boolean" ? (
                <Select
                  value={values[f.key] ? "oui" : "non"}
                  onValueChange={(v) => setValues({ ...values, [f.key]: v === "oui" })}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="oui">Oui</SelectItem>
                    <SelectItem value="non">Non</SelectItem>
                  </SelectContent>
                </Select>
              ) : f.type === "select" ? (
                <Select
                  value={values[f.key] || undefined}
                  onValueChange={(v) => setValues({ ...values, [f.key]: v })}
                >
                  <SelectTrigger><SelectValue placeholder="Choisir…" /></SelectTrigger>
                  <SelectContent>
                    {(f.options ?? []).map((o) => (
                      <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  type={f.type === "date" ? "date" : f.type === "number" ? "number" : "text"}
                  value={values[f.key] ?? ""}
                  onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
                />
              )}
            </div>
          ))}
        </div>
        <DialogFooter>
          <Button onClick={save} disabled={saving}>{saving ? "Enregistrement…" : "Enregistrer"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// FICHE EMPLOYÉ COMPLÈTE — avec onglets
// ============================================================
function FicheEmploye({
  employee,
  allEmployees,
  onSelectEmployee,
  onRefresh,
  onToggleActif,
  onDelete,
}: {
  employee: any;
  allEmployees: any[];
  onSelectEmployee: (id: string) => void;
  onRefresh: () => void;
  onToggleActif: (id: string, actif: boolean) => void;
  onDelete: (id: string) => void;
}) {
  const [activeTab, setActiveTab] = useState("informations");
  const qc = useQueryClient();

  // ---- Données récupérées depuis la DB ----
  const { data: demandes = [] } = useQuery({
    queryKey: ["employee-demandes", employee?.id],
    enabled: !!employee,
    queryFn: async () => {
      const { data } = await supabase.from("demandes").select("*").eq("user_id", employee.id).order("created_at", { ascending: false });
      return data ?? [];
    },
  });

  const { data: primesData = [] } = useQuery({
    queryKey: ["employee-primes", employee?.id],
    enabled: !!employee,
    queryFn: async () => {
      const { data } = await supabase.from("primes").select("*").eq("user_id", employee.id).order("created_at", { ascending: false });
      return data ?? [];
    },
  });

  const { data: justifsData = [] } = useQuery({
    queryKey: ["employee-justifs", employee?.id],
    enabled: !!employee,
    queryFn: async () => {
      const { data } = await supabase.from("justificatifs_maladie").select("*").eq("user_id", employee.id).order("created_at", { ascending: false });
      return data ?? [];
    },
  });

  // Mois affiché dans l'onglet Présence (suit le calendrier)
  const [moisProfil, setMoisProfil] = useState(() => {
    const n = new Date();
    return new Date(n.getFullYear(), n.getMonth(), 1);
  });
  const { data: pointagesData = [] } = useQuery({
    queryKey: ["employee-pointages", employee?.id, toISODate(moisProfil)],
    enabled: !!employee,
    queryFn: async () => {
      const { data } = await supabase
        .from("pointages")
        .select("*")
        .eq("user_id", employee.id)
        .gte("date", toISODate(moisProfil))
        .lte("date", toISODate(new Date(moisProfil.getFullYear(), moisProfil.getMonth() + 1, 0)))
        .order("date", { ascending: false });
      return data ?? [];
    },
  });
  const { data: debutSuivi = null } = useQuery({
    queryKey: ["premier-pointage", employee?.id],
    enabled: !!employee,
    queryFn: async () => (await premiersPointages([employee.id])).get(employee.id) ?? null,
    staleTime: 10 * 60 * 1000,
  });

  // ---- Heures sup queries ----
  const { data: conversionsData = [] } = useQuery({
    queryKey: ["employee-conversions-heures-sup", employee?.id],
    enabled: !!employee,
    queryFn: async () => {
      const { data } = await supabase
        .from("conversions_heures_sup")
        .select("*")
        .eq("user_id", employee.id)
        .order("created_at", { ascending: false });
      return data ?? [];
    },
  });

  // ---- Fetch holidays for the current month ----
  // DÉCLARÉ AVANT LE EARLY RETURN - RESPECTE L'ORDRE DES HOOKS
  const now = moisProfil;
  const libelleMoisProfil =
    toISODate(moisProfil) === toISODate(new Date(new Date().getFullYear(), new Date().getMonth(), 1))
      ? "Ce mois-ci"
      : moisProfil.toLocaleDateString("fr-FR", { month: "long", year: "numeric" }).replace(/^./, (c) => c.toUpperCase());
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const { data: feries = [] } = useQuery({
    queryKey: ["employee-feries", employee?.id, now.getFullYear(), now.getMonth()],
    enabled: !!employee,
    queryFn: async () => {
      const start = toISODate(monthStart);
      const end = toISODate(monthEnd);
      const { data } = await supabase
        .from("jours_feries")
        .select("date,libelle")
        .gte("date", start)
        .lte("date", end);
      return data ?? [];
    },
  });

  // ---- EARLY RETURN - TOUS LES HOOKS SONT DÉJÀ DÉCLARÉS AVANT ----
  if (!employee) {
    return (
      <Card>
        <CardContent className="p-8 text-center text-muted-foreground">
          Aucun employé pour le moment. Cliquez sur <b>Nouvel employé</b>.
        </CardContent>
      </Card>
    );
  }

  // ---- Catégories ----
  const congesData = demandes.filter((d: any) => d.type === "conge_annuel");
  const avancesData = demandes.filter((d: any) => d.type === "avance");
  const autresData = demandes.filter((d: any) => d.type === "sortie_anticipee" || d.type === "absence_exceptionnelle");

  // Build ferieSet Map for the presence tab
  const ferieSet = new Map(feries.map((f: any) => [f.date, f.libelle]));

  // Build congeSet for the presence tab
  const congeSet = new Set();
  congesData.forEach((c: any) => {
    const start = new Date(c.date_debut);
    const end = new Date(c.date_fin);
    const current = new Date(start);
    while (current <= end) {
      const dateStr = toISODate(current);
      congeSet.add(dateStr);
      current.setDate(current.getDate() + 1);
    }
  });

  // ---- Calcul des stats du mois pour le résumé ----
  const monthStats = (() => {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    const today = new Date();
    
    const pointagesByDate = new Map();
    pointagesData.forEach((p: any) => {
      pointagesByDate.set(p.date, p);
    });

    const counts = { 
      present: 0, 
      retard: 0, 
      absent: 0, 
      absent_justifie: 0, 
      conge: 0 
    };

    const current = new Date(start);
    while (current <= end) {
      const dateStr = toISODate(current);
      const dayOfWeek = current.getDay();

      // Skip weekends
      if (dayOfWeek !== 0 && dayOfWeek !== 6) {
        // Check if it's a holiday
        if (ferieSet.has(dateStr)) {
          current.setDate(current.getDate() + 1);
          continue;
        }

        // Skip future days
        if (current > today) {
          current.setDate(current.getDate() + 1);
          continue;
        }

        const pointage = pointagesByDate.get(dateStr);
        
        if (pointage) {
          // Use actual pointage data
          // Retard compté seulement après 08:30 (minutes toujours depuis 08:00)
          const statut =
            pointage.statut === "present" || pointage.statut === "retard"
              ? estRetard(pointage) ? "retard" : "present"
              : pointage.statut;
          counts[statut as keyof typeof counts] = ((counts[statut as keyof typeof counts] as number) || 0) + 1;
        } else if (congeSet.has(dateStr)) {
          // Day is covered by approved congé
          counts.conge += 1;
        } else if (estAbsentSansPointage(dateStr, toISODate(today), debutSuivi)) {
          // Jour ouvré sans pointage : absent seulement depuis le 1er pointage
          // de la personne, et aujourd'hui seulement après 17:00
          counts.absent += 1;
        }
      }

      current.setDate(current.getDate() + 1);
    }

    return counts;
  })();

  const nextEmployee = () => {
    const currentIndex = allEmployees.findIndex((e) => e.id === employee.id);
    const nextIndex = (currentIndex + 1) % allEmployees.length;
    onSelectEmployee(allEmployees[nextIndex].id);
  };

  const prevEmployee = () => {
    const currentIndex = allEmployees.findIndex((e) => e.id === employee.id);
    const prevIndex = (currentIndex - 1 + allEmployees.length) % allEmployees.length;
    onSelectEmployee(allEmployees[prevIndex].id);
  };

  const statutBadge = (statut: string) => (
    <Badge variant={statut === "approuve" ? "default" : statut === "refuse" ? "destructive" : "secondary"}>
      {DEMANDE_STATUT_LABELS[statut] ?? statut}
    </Badge>
  );

  const demandeRow = (c: any, amountLabel?: (c: any) => string) => (
    <div key={c.id} className="flex items-start justify-between p-3 border rounded-lg gap-3">
      <div className="min-w-0">
        <div className="font-medium flex items-center gap-1">
          {c.statut === "approuve" ? <CheckCircle className="w-4 h-4 text-green-500" /> :
           c.statut === "refuse" ? <XCircle className="w-4 h-4 text-red-500" /> :
           <AlertCircle className="w-4 h-4 text-yellow-500" />}
          {DEMANDE_TYPE_LABELS[c.type] ?? c.type}
        </div>
        {amountLabel ? (
          <div className="text-sm text-muted-foreground">{amountLabel(c)}</div>
        ) : (
          <div className="text-sm text-muted-foreground">
            Du {formatDateFR(c.date_debut)} au {formatDateFR(c.date_fin)}
            {c.jours_deduits ? ` (${c.jours_deduits} jour${c.jours_deduits > 1 ? "s" : ""})` : c.nb_jours ? ` (${c.nb_jours} jour${c.nb_jours > 1 ? "s" : ""})` : ""}
          </div>
        )}
        {c.motif && <div className="text-sm text-muted-foreground truncate">Motif : {c.motif}</div>}
      </div>
      {statutBadge(c.statut)}
    </div>
  );

  return (
    <div className="space-y-4">
      {/* En-tête de la fiche */}
      <section className="overflow-hidden rounded-2xl border bg-card">
        <div className="relative bg-navy px-5 pt-5 pb-14 sm:px-6 text-white">
          <div className="pointer-events-none absolute -right-12 -top-16 h-48 w-48 rounded-full border border-gold/20" aria-hidden />
          <div className="relative flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full text-white/70 hover:bg-white/10 hover:text-white" onClick={prevEmployee} aria-label="Personne précédente">
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full text-white/70 hover:bg-white/10 hover:text-white" onClick={nextEmployee} aria-label="Personne suivante">
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
            {!employee.actif && <span className="rounded-full bg-destructive px-2.5 py-0.5 text-xs font-medium">Compte désactivé</span>}
          </div>
        </div>
        <div className="-mt-12 px-5 pb-5 sm:px-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:gap-4">
            <UserAvatar user={employee} size="xl" ring className="[&>span]:h-24 [&>span]:w-24 [&>span]:text-2xl" />
            <div className="min-w-0 flex-1 sm:pt-[54px]">
              <h2 className="text-2xl font-semibold tracking-tight text-navy">{employee.prenom} {employee.nom}</h2>
              <p className="text-muted-foreground">{[employee.poste, employee.departement].filter(Boolean).join(", ") || "Poste non renseigné"}</p>
            </div>
          </div>
          <dl className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              ["Dans l'équipe depuis", employee.date_embauche ? formatDateFR(employee.date_embauche, "numeric") : "—"],
              ["Solde de congés", `${Number(employee.solde ?? 0).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} jours`],
              ["Contrat", employee.type_contrat || "—"],
              [libelleMoisProfil, `${monthStats.present + monthStats.retard} j travaillés, ${monthStats.retard} retard${monthStats.retard > 1 ? "s" : ""}`],
            ].map(([k, v]) => (
              <div key={k} className="rounded-xl bg-muted/60 px-3 py-2.5">
                <dt className="text-xs text-muted-foreground">{k}</dt>
                <dd className="mt-0.5 font-medium text-navy">{v}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-sm text-muted-foreground">
            <span className="inline-flex items-center gap-1.5"><Mail className="h-4 w-4" />{employee.email}</span>
            {employee.telephone && <a href={`tel:${employee.telephone}`} className="inline-flex items-center gap-1.5 hover:text-navy"><Phone className="h-4 w-4" />{employee.telephone}</a>}
            {employee.whatsapp && (
              <a href={`https://wa.me/${String(employee.whatsapp).replace(/[^\d]/g, "")}`} target="_blank" rel="noopener" className="inline-flex items-center gap-1.5 hover:text-navy">
                <MessageCircle className="h-4 w-4 text-success" />{employee.whatsapp}
              </a>
            )}
            {employee.manager && <span className="inline-flex items-center gap-1.5"><Users className="h-4 w-4" />Manager : {employee.manager}</span>}
          </div>
        </div>
      </section>

      {/* ===== ONGLETS ===== */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
        <TabsList className="flex w-full h-auto justify-start overflow-x-auto no-scrollbar gap-1 p-1">
          <TabsTrigger value="informations" className="shrink-0 text-xs lg:text-sm">
            <User className="w-4 h-4 mr-2" />
            Infos
          </TabsTrigger>
          <TabsTrigger value="conges" className="shrink-0 text-xs lg:text-sm">
            <Calendar className="w-4 h-4 mr-2" />
            Congés
          </TabsTrigger>
          <TabsTrigger value="contrat" className="shrink-0 text-xs lg:text-sm">
            <FileSignature className="w-4 h-4 mr-2" />
            Contrat
          </TabsTrigger>
          <TabsTrigger value="presence" className="shrink-0 text-xs lg:text-sm">
            <Clock className="w-4 h-4 mr-2" />
            Présence
          </TabsTrigger>
          <TabsTrigger value="primes" className="shrink-0 text-xs lg:text-sm">
            <Coins className="w-4 h-4 mr-2" />
            Primes
          </TabsTrigger>
          <TabsTrigger value="heures_sup" className="shrink-0 text-xs lg:text-sm">
            <Timer className="w-4 h-4 mr-2" />
            Heures sup
          </TabsTrigger>
          <TabsTrigger value="sante" className="shrink-0 text-xs lg:text-sm">
            <Stethoscope className="w-4 h-4 mr-2" />
            Santé
          </TabsTrigger>
          <TabsTrigger value="banque" className="shrink-0 text-xs lg:text-sm">
            <Banknote className="w-4 h-4 mr-2" />
            Banque
          </TabsTrigger>
          <TabsTrigger value="urgence" className="shrink-0 text-xs lg:text-sm">
            <Heart className="w-4 h-4 mr-2" />
            Urgence
          </TabsTrigger>
        </TabsList>

        {/* ===== ONGLET INFORMATIONS ===== */}
        <TabsContent value="informations" className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Card className="relative">
              <InlineCardEdit
                employee={employee}
                title="Identité"
                onDone={onRefresh}
                fields={[
                  { key: "date_naissance", label: "Date de naissance", type: "date" },
                  { key: "nationalite", label: "Nationalité" },
                  { key: "cni", label: "CIN" },
                  { key: "situation_familiale", label: "Situation familiale", type: "select", options: [
                    { value: "Célibataire", label: "Célibataire" },
                    { value: "Marié(e)", label: "Marié(e)" },
                    { value: "Divorcé(e)", label: "Divorcé(e)" },
                    { value: "Veuf(ve)", label: "Veuf(ve)" },
                  ] },
                  { key: "nombre_enfants", label: "Nombre d'enfants", type: "number" },
                ]}
              />
              <CardHeader className="pb-2"><CardTitle className="text-sm font-medium flex items-center gap-2"><User className="w-4 h-4" />Identité</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="flex justify-between"><span className="text-muted-foreground">Nom complet</span><span className="font-medium">{employee.prenom} {employee.nom}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Date de naissance</span><span className="font-medium">{employee.date_naissance ? formatDateFR(employee.date_naissance) : "—"}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Nationalité</span><span className="font-medium">{employee.nationalite || "—"}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">CIN</span><span className="font-medium">{employee.cni || "—"}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Situation familiale</span><span className="font-medium">{employee.situation_familiale || "—"}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Nombre d'enfants</span><span className="font-medium">{employee.nombre_enfants ?? "—"}</span></div>
              </CardContent>
            </Card>

            <Card className="relative">
              <InlineCardEdit
                employee={employee}
                title="Coordonnées"
                onDone={onRefresh}
                fields={[
                  { key: "email_personnel", label: "Email personnel" },
                  { key: "telephone", label: "Téléphone" },
                  { key: "whatsapp", label: "WhatsApp" },
                  { key: "adresse", label: "Adresse" },
                ]}
              />
              <CardHeader className="pb-2"><CardTitle className="text-sm font-medium flex items-center gap-2"><MapPin className="w-4 h-4" />Coordonnées</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="flex justify-between"><span className="text-muted-foreground">Email personnel</span><span className="font-medium">{employee.email_personnel || employee.email}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Téléphone</span><span className="font-medium">{employee.telephone || "—"}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">WhatsApp</span><span className="font-medium">{employee.whatsapp || "—"}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Adresse</span><span className="font-medium">{employee.adresse || "—"}</span></div>
              </CardContent>
            </Card>

            <Card className="relative">
              <InlineCardEdit
                employee={employee}
                title="Poste & Département"
                onDone={onRefresh}
                fields={[
                  { key: "poste", label: "Poste" },
                  { key: "departement", label: "Département" },
                  { key: "manager", label: "Manager / Superviseur" },
                  { key: "date_embauche", label: "Date d'embauche", type: "date" },
                ]}
              />
              <CardHeader className="pb-2"><CardTitle className="text-sm font-medium flex items-center gap-2"><Briefcase className="w-4 h-4" />Poste & Département</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="flex justify-between"><span className="text-muted-foreground">Poste</span><span className="font-medium">{employee.poste || "—"}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Département</span><span className="font-medium">{employee.departement || "—"}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Manager / Superviseur</span><span className="font-medium">{employee.manager || "—"}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Date d'embauche</span><span className="font-medium">{employee.date_embauche ? formatDateFR(employee.date_embauche) : "—"}</span></div>
              </CardContent>
            </Card>

            <Card className="relative">
              <InlineCardEdit
                employee={employee}
                title="Politique horaire"
                onDone={onRefresh}
                fields={[
                  { key: "politique_horaire", label: "Type" },
                  { key: "heures_semaine", label: "Heures/semaine", type: "number" },
                  { key: "heures_jour", label: "Heures/jour", type: "number" },
                  { key: "jours_repos", label: "Jours de repos" },
                ]}
              />
              <CardHeader className="pb-2"><CardTitle className="text-sm font-medium flex items-center gap-2"><Clock className="w-4 h-4" />Politique horaire</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="flex justify-between"><span className="text-muted-foreground">Type</span><span className="font-medium">{employee.politique_horaire || "Standard (35h/semaine)"}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Heures/semaine</span><span className="font-medium">{employee.heures_semaine || "35"}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Heures/jour</span><span className="font-medium">{employee.heures_jour || "7"}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Jours de repos</span><span className="font-medium">{employee.jours_repos || "Samedi-Dimanche"}</span></div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* ===== ONGLET CONGÉS ===== */}
        <TabsContent value="conges" className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <Card className="lg:col-span-2">
              <CardHeader><CardTitle className="text-sm font-medium flex items-center gap-2"><Calendar className="w-4 h-4" />Congés</CardTitle></CardHeader>
              <CardContent>
                <ScrollArea className="h-[260px]">
                  {congesData.length === 0 ? (
                    <p className="text-center text-muted-foreground py-8">Aucune demande de congé</p>
                  ) : (
                    <div className="space-y-3">
                      {congesData.map((c: any) => demandeRow(c))}
                    </div>
                  )}
                </ScrollArea>
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle className="text-sm font-medium">Solde actuel</CardTitle></CardHeader>
              <CardContent>
                <div className="text-center">
                  <div className="text-4xl font-bold text-primary">{Number(employee.solde).toFixed(2)}</div>
                  <div className="text-sm text-muted-foreground">jours restants</div>
                  <div className="mt-4 p-3 bg-muted rounded-lg text-sm text-left space-y-1">
                    <div>Congés pris : <b>{congesData.filter((c: any) => c.statut === "approuve").reduce((sum: number, c: any) => sum + (c.jours_deduits || 0), 0)}</b> jours</div>
                    <div>Congés en attente : <b>{congesData.filter((c: any) => c.statut === "en_attente").length}</b></div>
                    <div>Avances en attente : <b>{avancesData.filter((c: any) => c.statut === "en_attente").length}</b></div>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Avances */}
          <Card>
            <CardHeader><CardTitle className="text-sm font-medium flex items-center gap-2"><Wallet className="w-4 h-4" />Avances</CardTitle></CardHeader>
            <CardContent>
              <ScrollArea className="h-[200px]">
                {avancesData.length === 0 ? (
                  <p className="text-center text-muted-foreground py-8">Aucune demande d'avance</p>
                ) : (
                  <div className="space-y-3">
                    {avancesData.map((c: any) => demandeRow(c, (c) => `Montant : ${c.montant ?? "—"} TND`))}
                  </div>
                )}
              </ScrollArea>
            </CardContent>
          </Card>

          {/* Autres demandes */}
          <Card>
            <CardHeader><CardTitle className="text-sm font-medium flex items-center gap-2"><AlertCircle className="w-4 h-4" />Autres demandes</CardTitle></CardHeader>
            <CardContent>
              <ScrollArea className="h-[200px]">
                {autresData.length === 0 ? (
                  <p className="text-center text-muted-foreground py-8">Aucune autre demande</p>
                ) : (
                  <div className="space-y-3">
                    {autresData.map((c: any) => demandeRow(c))}
                  </div>
                )}
              </ScrollArea>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ===== ONGLET CONTRAT ===== */}
        <TabsContent value="contrat" className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Card className="relative">
              <InlineCardEdit
                employee={employee}
                title="Contrat"
                onDone={onRefresh}
                fields={[
                  { key: "type_contrat", label: "Type de contrat" },
                  { key: "date_fin_contrat", label: "Date de fin", type: "date" },
                  { key: "periode_essai", label: "Période d'essai", type: "boolean" },
                  { key: "salaire_base", label: "Salaire mensuel (TND)", type: "number" },
                ]}
              />
              <CardHeader className="pb-2"><CardTitle className="text-sm font-medium flex items-center gap-2"><FileText className="w-4 h-4" />Contrat</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="flex justify-between"><span className="text-muted-foreground">Type de contrat</span><span className="font-medium">{employee.type_contrat || "CDI"}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Date de fin</span><span className="font-medium">{employee.date_fin_contrat ? formatDateFR(employee.date_fin_contrat) : "—"}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Période d'essai</span><span className="font-medium">{employee.periode_essai ? "Oui" : "Non"}</span></div>
                <Separator className="my-1" />
                <div className="flex justify-between"><span className="text-muted-foreground">Salaire mensuel</span><span className="font-bold">{employee.salaire_base ? `${Number(employee.salaire_base).toFixed(2)} TND` : "—"}</span></div>
              </CardContent>
            </Card>

            <Card className="relative">
              <InlineCardEdit
                employee={employee}
                title="Informations bancaires"
                onDone={onRefresh}
                fields={[
                  { key: "rib", label: "RIB" },
                  { key: "iban", label: "IBAN" },
                  { key: "banque", label: "Banque" },
                ]}
              />
              <CardHeader className="pb-2"><CardTitle className="text-sm font-medium flex items-center gap-2"><CreditCard className="w-4 h-4" />Informations bancaires</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="flex justify-between"><span className="text-muted-foreground">RIB</span><span className="font-medium font-mono">{employee.rib || "—"}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">IBAN</span><span className="font-medium font-mono">{employee.iban || "—"}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Banque</span><span className="font-medium">{employee.banque || "—"}</span></div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* ===== ONGLET PRÉSENCE ===== */}
        <TabsContent value="presence" className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <Card className="lg:col-span-2">
              <CardHeader><CardTitle className="text-sm font-medium">Calendrier de présence</CardTitle></CardHeader>
              <CardContent>
                <EmployeeCalendar userId={employee.id} admin onMoisChange={setMoisProfil} />
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle className="text-sm font-medium">Résumé — {libelleMoisProfil.toLowerCase()}</CardTitle></CardHeader>
              <CardContent>
                <div className="space-y-2">
                  <div className="flex justify-between text-sm p-2 border-b">
                    <span className="text-muted-foreground">Présents</span>
                    <span className="font-medium">{monthStats.present}</span>
                  </div>
                  <div className="flex justify-between text-sm p-2 border-b">
                    <span className="text-muted-foreground">Retards (après 08:30)</span>
                    <span className="font-medium text-yellow-600">{monthStats.retard}</span>
                  </div>
                  <div className="flex justify-between text-sm p-2 border-b">
                    <span className="text-muted-foreground">Absences</span>
                    <span className="font-medium text-red-500">{monthStats.absent}</span>
                  </div>
                  <div className="flex justify-between text-sm p-2 border-b">
                    <span className="text-muted-foreground">Congés</span>
                    <span className="font-medium text-purple-600">{monthStats.conge}</span>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* ===== ONGLET PRIMES ===== */}
        <TabsContent value="primes" className="space-y-4">
          <Card>
            <CardHeader><CardTitle className="text-sm font-medium flex items-center gap-2"><Award className="w-4 h-4" />Historique des primes</CardTitle></CardHeader>
            <CardContent>
              <ScrollArea className="h-[300px]">
                {primesData.length === 0 ? (
                  <p className="text-center text-muted-foreground py-8">Aucune prime enregistrée</p>
                ) : (
                  <div className="space-y-3">
                    {primesData.map((p: any) => (
                      <div key={p.id} className="flex items-start justify-between p-3 border rounded-lg gap-3">
                        <div className="min-w-0">
                          <div className="font-medium">Prime accordée</div>
                          <div className="text-sm text-muted-foreground">Date : {formatDateFR(p.created_at)}</div>
                          {p.commentaire && <div className="text-sm text-muted-foreground truncate">Commentaire : {p.commentaire}</div>}
                          {p.type && <div className="text-sm text-muted-foreground">Type : {p.type}</div>}
                        </div>
                        <div className="text-lg font-bold text-green-600 shrink-0">+{Number(p.montant).toFixed(2)} TND</div>
                      </div>
                    ))}
                  </div>
                )}
              </ScrollArea>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ===== ONGLET HEURES SUP ===== */}
        <TabsContent value="heures_sup" className="space-y-4">
          <HeuresSupEmploye userId={employee.id} />

          {/* Historique des anciennes conversions (supprimées depuis le nouvel accord) */}
          {conversionsData.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle className="text-sm font-medium flex items-center gap-2">
                <Clock className="w-4 h-4" />
                Anciennes conversions (historique)
              </CardTitle>
            </CardHeader>
            <CardContent>
              <ScrollArea className="h-[250px]">
                {conversionsData.length === 0 ? (
                  <p className="text-center text-muted-foreground py-8">Aucune conversion effectuée</p>
                ) : (
                  <div className="space-y-3">
                    {conversionsData.map((c: any) => (
                      <div key={c.id} className="flex items-start justify-between p-3 border rounded-lg gap-3">
                        <div className="min-w-0">
                          <div className="font-medium flex items-center gap-2">
                            {c.type === 'conge' ? (
                              <Calendar className="w-4 h-4 text-purple-500" />
                            ) : (
                              <Coins className="w-4 h-4 text-green-500" />
                            )}
                            {c.type === 'conge' ? 'Converti en congé' : 'Converti en prime'}
                          </div>
                          <div className="text-sm text-muted-foreground">
                            {c.heures}h → {c.type === 'conge' 
                              ? `${c.jours_conge} jour${c.jours_conge > 1 ? 's' : ''} de congé`
                              : `${c.montant} TND en prime`
                            }
                          </div>
                          {c.commentaire && (
                            <div className="text-sm text-muted-foreground truncate">
                              Commentaire : {c.commentaire}
                            </div>
                          )}
                          <div className="text-xs text-muted-foreground">
                            {formatDateFR(c.created_at)}
                          </div>
                        </div>
                        <Badge variant="outline" className="shrink-0">
                          {c.type === 'conge' ? '📅 Congé' : '💰 Prime'}
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
              </ScrollArea>
            </CardContent>
          </Card>
          )}
        </TabsContent>

        {/* ===== ONGLET SANTÉ ===== */}
        <TabsContent value="sante" className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Card>
              <CardHeader><CardTitle className="text-sm font-medium flex items-center gap-2"><Heart className="w-4 h-4" />Justificatifs maladie</CardTitle></CardHeader>
              <CardContent>
                <ScrollArea className="h-[250px]">
                  {justifsData.length === 0 ? (
                    <p className="text-center text-muted-foreground py-8">Aucun justificatif</p>
                  ) : (
                    <div className="space-y-2">
                      {justifsData.map((j: any) => (
                        <div key={j.id} className="p-3 border rounded-lg flex items-center justify-between gap-3">
                          <div>
                            <div className="font-medium">🏥 Arrêt maladie</div>
                            <div className="text-sm text-muted-foreground">Le {formatDateFR(j.date_concernee)}</div>
                            {j.commentaire && <div className="text-sm text-muted-foreground">{j.commentaire}</div>}
                          </div>
                          {statutBadge(j.statut)}
                        </div>
                      ))}
                    </div>
                  )}
                </ScrollArea>
              </CardContent>
            </Card>

            <Card className="relative">
              <InlineCardEdit
                employee={employee}
                title="Informations santé"
                onDone={onRefresh}
                fields={[
                  { key: "mutuelle", label: "Mutuelle" },
                  { key: "num_secu", label: "Numéro sécurité sociale" },
                  { key: "groupe_sanguin", label: "Groupe sanguin" },
                  { key: "allergies", label: "Allergies" },
                ]}
              />
              <CardHeader className="pb-2"><CardTitle className="text-sm font-medium flex items-center gap-2"><Stethoscope className="w-4 h-4" />Informations santé</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="flex justify-between"><span className="text-muted-foreground">Mutuelle</span><span className="font-medium">{employee.mutuelle || "—"}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Numéro sécurité sociale</span><span className="font-medium">{employee.num_secu || "—"}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Groupe sanguin</span><span className="font-medium">{employee.groupe_sanguin || "—"}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Allergies</span><span className="font-medium">{employee.allergies || "Aucune"}</span></div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* ===== ONGLET BANQUE ===== */}
        <TabsContent value="banque" className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Card className="relative">
              <InlineCardEdit
                employee={employee}
                title="Coordonnées bancaires"
                onDone={onRefresh}
                fields={[
                  { key: "rib", label: "RIB" },
                  { key: "iban", label: "IBAN" },
                  { key: "banque", label: "Banque" },
                  { key: "bic", label: "Code BIC/SWIFT" },
                ]}
              />
              <CardHeader className="pb-2"><CardTitle className="text-sm font-medium flex items-center gap-2"><CreditCard className="w-4 h-4" />Coordonnées bancaires</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="flex justify-between"><span className="text-muted-foreground">RIB</span><span className="font-medium font-mono">{employee.rib || "—"}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">IBAN</span><span className="font-medium font-mono">{employee.iban || "—"}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Banque</span><span className="font-medium">{employee.banque || "—"}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Code BIC/SWIFT</span><span className="font-medium font-mono">{employee.bic || "—"}</span></div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm font-medium flex items-center gap-2"><DollarSign className="w-4 h-4" />Résumé</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="flex justify-between"><span className="text-muted-foreground">Salaire mensuel</span><span className="font-bold">{employee.salaire_base ? `${Number(employee.salaire_base).toFixed(2)} TND` : "—"}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Total primes reçues</span><span className="font-medium text-green-600">{primesData.reduce((sum, p) => sum + Number(p.montant), 0).toFixed(2)} TND</span></div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* ===== ONGLET URGENCE ===== */}
        <TabsContent value="urgence" className="space-y-4">
          <Card className="relative">
            <InlineCardEdit
              employee={employee}
              title="Contact d'urgence"
              onDone={onRefresh}
              fields={[
                { key: "urgence_nom", label: "Nom du contact" },
                { key: "urgence_relation", label: "Relation" },
                { key: "urgence_telephone", label: "Téléphone" },
                { key: "urgence_adresse", label: "Adresse" },
              ]}
            />
            <CardHeader className="pb-2"><CardTitle className="text-sm font-medium flex items-center gap-2"><Heart className="w-4 h-4" />Contact d'urgence</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm">
              <div className="flex justify-between"><span className="text-muted-foreground">Nom</span><span className="font-medium">{employee.urgence_nom || "—"}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Relation</span><span className="font-medium">{employee.urgence_relation || "—"}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Téléphone</span><span className="font-medium">{employee.urgence_telephone || "—"}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Adresse</span><span className="font-medium">{employee.urgence_adresse || "—"}</span></div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm font-medium flex items-center gap-2"><AlertCircle className="w-4 h-4" />Notes</CardTitle></CardHeader>
            <CardContent className="text-sm text-muted-foreground">
              En cas d'urgence, ce contact doit être prévenu en priorité.
              Vérifiez que les coordonnées sont à jour.
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ============================================================
// Export PDF Dialog (updated)
// ============================================================
function ExportPDFDialog({ employees }: { employees: any[] }) {
  const [open, setOpen] = useState(false);
  const [debut, setDebut] = useState("");
  const [fin, setFin] = useState("");
  const [empId, setEmpId] = useState("tous");

  const generate = async () => {
    // Fetch all data needed
    const [pointagesResult, demandesResult, feriesResult] = await Promise.all([
      supabase
        .from("pointages")
        .select("date,heure_pointage,heure_sortie,heure_debut_pause,heure_fin_pause,statut,retard_minutes,taches_realisees,user_id,temps_supplementaire,bilan_jour_minutes")
        .order("date", { ascending: true })
        .limit(10000),
      supabase
        .from("demandes")
        .select("date_debut,date_fin,statut,type,user_id")
        .eq("type", "conge_annuel")
        .eq("statut", "approuve"),
      supabase
        .from("jours_feries")
        .select("date,recurrent")
    ]);

    const pointages = pointagesResult.data ?? [];
    const conges = demandesResult.data ?? [];
    const feries = feriesResult.data ?? [];

    // Build map of pointages by user_id + date
    const pointagesByUserDate = new Map();
    pointages.forEach((p: any) => {
      const key = `${p.user_id}|${p.date}`;
      pointagesByUserDate.set(key, p);
    });

    // Build map of congé dates by user_id
    const congeDatesByUser = new Map();
    conges.forEach((c: any) => {
      if (!congeDatesByUser.has(c.user_id)) {
        congeDatesByUser.set(c.user_id, new Set());
      }
      const start = new Date(c.date_debut);
      const end = new Date(c.date_fin);
      const current = new Date(start);
      while (current <= end) {
        const dateStr = toISODate(current);
        congeDatesByUser.get(c.user_id).add(dateStr);
        current.setDate(current.getDate() + 1);
      }
    });

    // Build set of holiday dates
    const ferieDates = new Set();
    feries.forEach((f: any) => {
      const dateStr = f.date;
      ferieDates.add(dateStr);
    });

    const profMap = new Map(employees.map((e) => [e.id, `${e.prenom ?? ""} ${e.nom ?? ""}`.trim() || e.email]));
    const doc = new jsPDF("landscape", "mm", "a4");

    // Every calendar day in the period, tagged so weekend dates can be
    // included per-employee only when actually worked.
    const dateRange: { date: string; isWeekend: boolean }[] = [];
    let startDate = new Date(debut || "2024-01-01");
    let endDate = new Date(fin || new Date());

    const current = new Date(startDate);
    while (current <= endDate) {
      const isWeekend = current.getDay() === 0 || current.getDay() === 6;
      dateRange.push({ date: toISODate(current), isWeekend });
      current.setDate(current.getDate() + 1);
    }

    const period = `${debut ? formatDateFR(debut, "numeric") : "début"} au ${fin ? formatDateFR(fin, "numeric") : "aujourd'hui"}`;
    let first = true;

    const userIds = empId !== "tous" ? [empId] : employees.map(e => e.id);

    for (const uid of userIds) {
      const userConges = congeDatesByUser.get(uid) || new Set();

      // Build day records for this employee: weekdays are always included
      // (present or absent), weekend dates only when actually worked —
      // flagged as a worked rest day rather than regular overtime.
      const days: any[] = [];
      dateRange.forEach(({ date: dateStr, isWeekend }) => {
        const key = `${uid}|${dateStr}`;
        const pointage = pointagesByUserDate.get(key);

        if (!isWeekend) {
          let statut = "absent";
          let heure_pointage = null;
          let heure_sortie = null;
          let heure_debut_pause = null;
          let heure_fin_pause = null;
          let retard_minutes = null;
          let taches_realisees = null;
          let temps_supplementaire = null;

          if (pointage) {
            statut = pointage.statut;
            heure_pointage = pointage.heure_pointage;
            heure_sortie = pointage.heure_sortie;
            heure_debut_pause = pointage.heure_debut_pause;
            heure_fin_pause = pointage.heure_fin_pause;
            retard_minutes = pointage.retard_minutes;
            taches_realisees = pointage.taches_realisees;
            temps_supplementaire = pointage.temps_supplementaire;
          } else if (ferieDates.has(dateStr)) {
            statut = "ferie";
          } else if (userConges.has(dateStr)) {
            statut = "conge";
          } else {
            statut = "absent";
          }

          days.push({
            date: dateStr, statut, heure_pointage, heure_sortie, heure_debut_pause, heure_fin_pause,
            retard_minutes, taches_realisees, temps_supplementaire, isRestDayWorked: false,
            bilan_jour_minutes: pointage?.bilan_jour_minutes ?? null,
          });
        } else if (pointage && pointage.heure_pointage) {
          days.push({
            date: dateStr,
            statut: pointage.statut,
            heure_pointage: pointage.heure_pointage,
            heure_sortie: pointage.heure_sortie,
            heure_debut_pause: pointage.heure_debut_pause,
            heure_fin_pause: pointage.heure_fin_pause,
            retard_minutes: null,
            taches_realisees: pointage.taches_realisees,
            temps_supplementaire: 0,
            isRestDayWorked: true,
          });
        }
      });

      addEmployeePresenceReport(
        doc,
        `Rapport de présence — ${profMap.get(uid) ?? uid}`,
        `Période : ${period}`,
        days,
        first
      );
      first = false;
    }

    doc.save(`presence_${debut || "all"}_${fin || "all"}${empId !== "tous" ? "_" + (profMap.get(empId) ?? "") : ""}.pdf`);
    toast.success("Export PDF généré");
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline"><Download className="w-4 h-4 mr-2" />Export PDF</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader><DialogTitle>Exporter le rapport de présence</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1"><Label>Du</Label><Input type="date" value={debut} onChange={(e) => setDebut(e.target.value)} /></div>
            <div className="space-y-1"><Label>Au</Label><Input type="date" value={fin} onChange={(e) => setFin(e.target.value)} /></div>
          </div>
          <div className="space-y-1">
            <Label>Employé</Label>
            <Select value={empId} onValueChange={setEmpId}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="tous">Tous les employés</SelectItem>
                {employees.map((e) => <SelectItem key={e.id} value={e.id}>{`${e.prenom ?? ""} ${e.nom ?? ""}`.trim() || e.email}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter><Button onClick={generate}>Générer le PDF</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// CreerEmployeDialog (unchanged)
// ============================================================
function CreerEmployeDialog({ onDone }: { onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState<any>({
    prenom: "",
    nom: "",
    email: "",
    password: "",
    poste: "",
    departement: "",
    role: "employe",
    date_embauche: "",
  });
  const [loading, setLoading] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      await callAdminFn("admin-create-employee", {
        email: f.email,
        password: f.password,
        nom: f.nom,
        prenom: f.prenom,
        poste: f.poste,
        departement: f.departement,
        role: f.role,
        date_embauche: f.date_embauche,
      });

      toast.success(`Employé ${f.prenom} ${f.nom} créé`);
      setF({ prenom: "", nom: "", email: "", password: "", poste: "", departement: "", role: "employe", date_embauche: "" });
      setOpen(false);
      onDone();
    } catch (err: any) {
      toast.error(err.message ?? "Erreur lors de la création");
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button size="sm"><Plus className="w-4 h-4 mr-2" />Nouvel employé</Button></DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Créer un employé</DialogTitle>
          <DialogDescription>L'employé recevra un compte immédiatement actif avec le mot de passe défini.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1"><Label>Prénom *</Label><Input required value={f.prenom} onChange={(e) => setF({ ...f, prenom: e.target.value })} /></div>
            <div className="space-y-1"><Label>Nom *</Label><Input required value={f.nom} onChange={(e) => setF({ ...f, nom: e.target.value })} /></div>
          </div>
          <div className="space-y-1"><Label>Email *</Label><Input type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
          <div className="space-y-1"><Label>Mot de passe temporaire *</Label><Input type="text" required minLength={6} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} placeholder="Min. 6 caractères" /></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1"><Label>Date d'embauche *</Label><Input type="date" required value={f.date_embauche} onChange={(e) => setF({ ...f, date_embauche: e.target.value })} /></div>
            <div className="space-y-1"><Label>Poste</Label><Input value={f.poste} onChange={(e) => setF({ ...f, poste: e.target.value })} /></div>
          </div>
          <div className="space-y-1"><Label>Département</Label><Input value={f.departement} onChange={(e) => setF({ ...f, departement: e.target.value })} /></div>
          <div className="space-y-1"><Label>Rôle</Label>
            <Select value={f.role} onValueChange={(v) => setF({ ...f, role: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="employe">Employé</SelectItem><SelectItem value="admin">Admin</SelectItem></SelectContent>
            </Select>
          </div>
          <DialogFooter><Button type="submit" disabled={loading}>{loading ? "Création…" : "Créer"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// EditerDialog - FIXED: solde congé is absolute (SET, not ADD)
// ============================================================
function EditerDialog({ emp, onDone }: { emp: any; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState<any>({
    prenom: emp.prenom ?? "", nom: emp.nom ?? "",
    telephone: emp.telephone ?? "", adresse: emp.adresse ?? "",
    poste: emp.poste ?? "", departement: emp.departement ?? "",
    date_embauche: emp.date_embauche ?? "", role: emp.role,
    nouveau_solde: emp.solde ?? 0, motif: "",
  });

  const save = async () => {
    // Update profile
    await supabase.from("profiles").update({
      prenom: f.prenom, nom: f.nom, telephone: f.telephone || null, adresse: f.adresse || null,
      poste: f.poste || null, departement: f.departement || null,
      date_embauche: f.date_embauche || null,
    }).eq("id", emp.id);
    
    // Update role if changed
    if (f.role !== emp.role) {
      await supabase.rpc("definir_role", { _user_id: emp.id, _role: f.role });
    }
    
    // FIXED: Set solde to EXACT value (absolute), not additive
    // We use ajuster_solde but with delta = (new_value - current_value)
    // This way it becomes SET instead of ADD
    const currentSolde = emp.solde ?? 0;
    const newSolde = Number(f.nouveau_solde);
    const delta = newSolde - currentSolde;
    
    if (delta !== 0) {
      await supabase.rpc("ajuster_solde", { 
        _user_id: emp.id, 
        _delta: delta, 
        _motif: f.motif || `Ajustement admin: ${currentSolde} → ${newSolde} jours` 
      });
    }
    
    toast.success("Enregistré");
    setOpen(false);
    onDone();
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button size="sm" variant="outline"><Edit className="w-4 h-4 mr-2" />Éditer</Button></DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Éditer {displayName(emp)}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1"><Label>Prénom</Label><Input value={f.prenom} onChange={(e) => setF({ ...f, prenom: e.target.value })} /></div>
            <div className="space-y-1"><Label>Nom</Label><Input value={f.nom} onChange={(e) => setF({ ...f, nom: e.target.value })} /></div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1"><Label>Téléphone</Label><Input value={f.telephone} onChange={(e) => setF({ ...f, telephone: e.target.value })} /></div>
            <div className="space-y-1"><Label>Date d'embauche</Label><Input type="date" value={f.date_embauche ?? ""} onChange={(e) => setF({ ...f, date_embauche: e.target.value })} /></div>
          </div>
          <div className="space-y-1"><Label>Adresse</Label><Input value={f.adresse} onChange={(e) => setF({ ...f, adresse: e.target.value })} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1"><Label>Poste</Label><Input value={f.poste} onChange={(e) => setF({ ...f, poste: e.target.value })} /></div>
            <div className="space-y-1"><Label>Département</Label><Input value={f.departement} onChange={(e) => setF({ ...f, departement: e.target.value })} /></div>
          </div>
          <div className="space-y-1"><Label>Rôle</Label>
            <Select value={f.role} onValueChange={(v) => setF({ ...f, role: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="employe">Employé</SelectItem><SelectItem value="admin">Admin</SelectItem></SelectContent>
            </Select>
          </div>
          
          {/* FIXED: Solde congé - absolute value, not additive */}
          <div className="pt-3 border-t space-y-1">
            <Label>Solde de congés (jours)</Label>
            <div className="flex gap-2">
              <Input 
                type="number" 
                step="0.5" 
                value={f.nouveau_solde} 
                onChange={(e) => setF({ ...f, nouveau_solde: e.target.value })} 
                placeholder="Nouveau solde exact"
                className="flex-1"
              />
              <Input 
                placeholder="Motif" 
                value={f.motif} 
                onChange={(e) => setF({ ...f, motif: e.target.value })}
                className="flex-1"
              />
            </div>
            <div className="text-xs text-muted-foreground">
              Solde actuel: <span className="font-medium">{Number(emp.solde).toFixed(2)} jours</span> → 
              Nouveau: <span className="font-medium text-primary">{Number(f.nouveau_solde).toFixed(2)} jours</span>
            </div>
          </div>
        </div>
        <DialogFooter><Button onClick={save}>Enregistrer</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}