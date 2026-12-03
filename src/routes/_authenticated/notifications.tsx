import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import {
  Bell,
  BellOff,
  BellRing,
  CheckCheck,
  CircleCheck,
  CircleX,
  Gift,
  Inbox,
  Loader2,
  MonitorSmartphone,
  Smartphone,
  Trash2,
  UserX,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { fetchCurrentUser } from "@/lib/current-user";
import { majuscule } from "@/lib/format";
import { activerPush, desactiverPush, endpointActuel, etatPush, type EtatPush } from "@/lib/push";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { EmptyState, PageHeader, PageSkeleton, Panel, RowsSkeleton } from "@/components/v2/ui";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/notifications")({
  component: NotifPage,
});

const db = supabase as any;

type Categorie = "demande" | "reponse" | "prime" | "paie" | "presence" | "autre";
const CATEGORIES: Record<
  Categorie,
  { label: string; aide: string; admin: boolean; employe: boolean }
> = {
  demande: {
    label: "Nouvelles demandes",
    aide: "Congé, sortie, avance ou justificatif à traiter",
    admin: true,
    employe: false,
  },
  reponse: {
    label: "Réponses à mes demandes",
    aide: "Demande approuvée ou refusée",
    admin: false,
    employe: true,
  },
  prime: { label: "Primes", aide: "Une prime vous est attribuée", admin: false, employe: true },
  paie: {
    label: "Fiches de paie",
    aide: "Une nouvelle fiche est disponible",
    admin: false,
    employe: true,
  },
  presence: {
    label: "Présence",
    aide: "Absence enregistrée, pointage manquant",
    admin: true,
    employe: true,
  },
  autre: { label: "Autres informations", aide: "Messages généraux", admin: true, employe: true },
};

function iconeDe(n: { categorie?: string; titre: string }) {
  const c = (n.categorie ?? "autre") as Categorie;
  if (c === "demande") return { Icon: Inbox, cls: "bg-gold-soft text-gold-deep" };
  if (c === "reponse")
    return /refus/i.test(n.titre)
      ? { Icon: CircleX, cls: "bg-destructive/10 text-destructive" }
      : { Icon: CircleCheck, cls: "bg-success/10 text-success" };
  if (c === "prime") return { Icon: Gift, cls: "bg-gold-soft text-gold-deep" };
  if (c === "paie") return { Icon: Wallet, cls: "bg-navy/8 text-navy" };
  if (c === "presence") return { Icon: UserX, cls: "bg-destructive/10 text-destructive" };
  return { Icon: Bell, cls: "bg-muted text-navy" };
}

/** Retire l'émoji de tête des anciens titres (« 🎉 Vous avez reçu une prime ») */
const sansEmoji = (t: string) => t.replace(/^[\p{Extended_Pictographic}️\s]+/u, "");

function groupe(iso: string) {
  const d = new Date(iso);
  const j0 = new Date();
  j0.setHours(0, 0, 0, 0);
  const diff = Math.floor(
    (j0.getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86400_000,
  );
  if (diff <= 0) return "Aujourd'hui";
  if (diff === 1) return "Hier";
  if (diff < 7) return "Cette semaine";
  return "Plus ancien";
}

function heure(iso: string) {
  const d = new Date(iso);
  const g = groupe(iso);
  if (g === "Aujourd'hui" || g === "Hier")
    return d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  return majuscule(
    d.toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" }),
  );
}

function NotifPage() {
  const [onglet, setOnglet] = useState<"fil" | "reglages">("fil");
  const { data: user } = useQuery({
    queryKey: ["current-user"],
    queryFn: fetchCurrentUser,
    staleTime: 5 * 60_000,
  });
  if (!user) return <PageSkeleton metrics={0} />;

  return (
    <div className="space-y-5 max-w-3xl">
      <PageHeader
        title="Notifications"
        description="Ce qui s'est passé, et où vous voulez en être averti."
      />
      <div className="inline-flex rounded-full border bg-card p-1" role="tablist">
        {(
          [
            ["fil", "Fil"],
            ["reglages", "Réglages"],
          ] as const
        ).map(([k, l]) => (
          <button
            key={k}
            role="tab"
            aria-selected={onglet === k}
            onClick={() => setOnglet(k)}
            className={cn(
              "rounded-full px-4 py-1.5 text-sm font-medium transition-colors",
              onglet === k ? "bg-navy text-white" : "text-muted-foreground hover:text-navy",
            )}
          >
            {l}
          </button>
        ))}
      </div>
      {onglet === "fil" ? <Fil userId={user.id} /> : <Reglages user={user} />}
    </div>
  );
}

// ------------------------------------------------------------------
// Fil des notifications
// ------------------------------------------------------------------
function Fil({ userId }: { userId: string }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [nonLues, setNonLues] = useState(false);

  const { data: notifs = [], isLoading } = useQuery({
    queryKey: ["notifications-all", userId],
    queryFn: async () => {
      const { data } = await supabase
        .from("notifications")
        .select("*")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(150);
      return (data ?? []) as any[];
    },
  });

  const rafraichir = () => {
    qc.invalidateQueries({ queryKey: ["notifications-all"] });
    qc.invalidateQueries({ queryKey: ["notif-count"] });
  };

  const ouvrir = async (n: any) => {
    if (!n.lue) {
      await supabase.from("notifications").update({ lue: true }).eq("id", n.id);
      rafraichir();
    }
    const lien = n.lien === "/employe/demandes" ? "/mes-demandes" : n.lien;
    if (lien) navigate({ to: lien });
  };

  const toutLire = async () => {
    await supabase
      .from("notifications")
      .update({ lue: true })
      .eq("user_id", userId)
      .eq("lue", false);
    rafraichir();
  };

  const visibles = nonLues ? notifs.filter((n) => !n.lue) : notifs;
  const groupes = useMemo(() => {
    const m = new Map<string, any[]>();
    visibles.forEach((n) => {
      const g = groupe(n.created_at);
      m.set(g, [...(m.get(g) ?? []), n]);
    });
    return [...m.entries()];
  }, [visibles]);
  const nbNonLues = notifs.filter((n) => !n.lue).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <Switch checked={nonLues} onCheckedChange={setNonLues} />
          Non lues seulement{" "}
          {nbNonLues > 0 && <span className="tabular text-navy font-medium">({nbNonLues})</span>}
        </label>
        {nbNonLues > 0 && (
          <Button variant="ghost" size="sm" onClick={toutLire}>
            <CheckCheck className="h-4 w-4" />
            Tout marquer comme lu
          </Button>
        )}
      </div>

      {isLoading ? (
        <RowsSkeleton rows={5} />
      ) : visibles.length === 0 ? (
        <Panel>
          <EmptyState icon={BellOff} title={nonLues ? "Tout est lu" : "Aucune notification"}>
            {nonLues
              ? "Vous êtes à jour."
              : "Les demandes, réponses et fiches de paie apparaîtront ici."}
          </EmptyState>
        </Panel>
      ) : (
        groupes.map(([g, items]) => (
          <section key={g}>
            <h2 className="mb-2 px-1 text-sm font-medium text-muted-foreground">{g}</h2>
            <ul className="divide-y overflow-hidden rounded-2xl border bg-card">
              {items.map((n) => {
                const { Icon, cls } = iconeDe(n);
                return (
                  <li key={n.id}>
                    <button
                      type="button"
                      onClick={() => ouvrir(n)}
                      className={cn(
                        "flex w-full items-start gap-3 px-4 py-3.5 text-left transition-colors hover:bg-muted/40",
                        !n.lue && "bg-gold-soft/30",
                      )}
                    >
                      <span
                        className={cn(
                          "mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl",
                          cls,
                        )}
                      >
                        <Icon className="h-[18px] w-[18px]" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline justify-between gap-3">
                          <span
                            className={cn("text-navy", n.lue ? "font-medium" : "font-semibold")}
                          >
                            {sansEmoji(n.titre)}
                          </span>
                          <span className="shrink-0 text-xs text-muted-foreground tabular">
                            {heure(n.created_at)}
                          </span>
                        </span>
                        {n.message && (
                          <span className="mt-0.5 block text-sm text-muted-foreground">
                            {n.message}
                          </span>
                        )}
                      </span>
                      {!n.lue && (
                        <span
                          className="mt-2 h-2 w-2 shrink-0 rounded-full bg-gold"
                          aria-label="Non lue"
                        />
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}

// ------------------------------------------------------------------
// Réglages : cet appareil, mes appareils, quoi recevoir et où
// ------------------------------------------------------------------
function Reglages({
  user,
}: {
  user: { id: string; role: string; telephone?: string; whatsapp?: string };
}) {
  const qc = useQueryClient();
  const [etat, setEtat] = useState<EtatPush | null>(null);
  const [busy, setBusy] = useState(false);
  const [monEndpoint, setMonEndpoint] = useState<string | null>(null);

  useEffect(() => {
    etatPush().then(setEtat);
    endpointActuel().then(setMonEndpoint);
  }, []);

  const { data: appareils = [], isLoading: appLoading } = useQuery({
    queryKey: ["mes-appareils", user.id],
    queryFn: async () =>
      (
        await db
          .from("appareils_notifications")
          .select("*")
          .eq("user_id", user.id)
          .order("created_at")
      ).data ?? [],
  });
  const { data: prefs } = useQuery({
    queryKey: ["mes-preferences", user.id],
    queryFn: async () => {
      const { data } = await db
        .from("preferences_notifications")
        .select("*")
        .eq("user_id", user.id);
      return new Map<string, { push: boolean; whatsapp: boolean; sms: boolean }>(
        (data ?? []).map((p: any) => [p.categorie, p]),
      );
    },
  });

  const basculerAppareil = async () => {
    setBusy(true);
    try {
      if (etat === "actif") {
        await desactiverPush();
        setEtat("inactif");
        toast.success("Notifications désactivées sur cet appareil");
      } else {
        const e = await activerPush(user.id);
        setEtat(e);
        if (e === "actif") toast.success("Cet appareil recevra vos notifications");
        else if (e === "refuse")
          toast.error(
            "Notifications bloquées par le navigateur. Autorisez-les dans les réglages du site.",
          );
      }
      setMonEndpoint(await endpointActuel());
      qc.invalidateQueries({ queryKey: ["mes-appareils"] });
    } catch (err: any) {
      toast.error(err.message ?? "Activation impossible");
    } finally {
      setBusy(false);
    }
  };

  const retirer = async (id: string) => {
    await db.from("appareils_notifications").delete().eq("id", id);
    qc.invalidateQueries({ queryKey: ["mes-appareils"] });
    etatPush().then(setEtat);
  };

  const changer = async (
    categorie: Categorie,
    canal: "push" | "whatsapp" | "sms",
    valeur: boolean,
  ) => {
    const actuel = prefs?.get(categorie) ?? { push: true, whatsapp: false, sms: false };
    const { error } = await db
      .from("preferences_notifications")
      .upsert({
        user_id: user.id,
        categorie,
        ...actuel,
        [canal]: valeur,
        updated_at: new Date().toISOString(),
      });
    if (error) return toast.error(error.message);
    qc.invalidateQueries({ queryKey: ["mes-preferences"] });
  };

  const cats = (Object.keys(CATEGORIES) as Categorie[]).filter((c) =>
    user.role === "admin" ? CATEGORIES[c].admin : CATEGORIES[c].employe,
  );

  const messageEtat: Record<EtatPush, string> = {
    actif: "Cet appareil reçoit vos notifications, même application fermée.",
    inactif:
      "Recevez les notifications sur ce téléphone ou cet ordinateur, même application fermée.",
    refuse:
      "Les notifications sont bloquées pour ce site. Autorisez-les dans les réglages du navigateur, puis réessayez.",
    non_supporte:
      "Ce navigateur ne permet pas les notifications. Essayez Chrome, Edge, Firefox ou Safari récent.",
    ios_installer:
      "Sur iPhone : touchez Partager puis « Sur l'écran d'accueil », ouvrez Aeronova depuis l'icône, puis revenez ici.",
    non_configure:
      "Les notifications sur appareil ne sont pas encore configurées sur le serveur (clé VAPID manquante).",
  };

  return (
    <div className="space-y-4">
      <Panel title="Cet appareil">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <span
            className={cn(
              "inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl",
              etat === "actif" ? "bg-success/10 text-success" : "bg-muted text-navy",
            )}
          >
            {etat === "actif" ? (
              <BellRing className="h-5 w-5" />
            ) : (
              <Smartphone className="h-5 w-5" />
            )}
          </span>
          <p className="flex-1 text-sm text-muted-foreground">{etat ? messageEtat[etat] : "…"}</p>
          {(etat === "actif" || etat === "inactif" || etat === "refuse") && (
            <Button
              variant={etat === "actif" ? "outline" : "default"}
              disabled={busy}
              onClick={basculerAppareil}
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {etat === "actif" ? "Désactiver" : "Activer sur cet appareil"}
            </Button>
          )}
        </div>
        {appLoading ? (
          <RowsSkeleton rows={1} className="mt-4" />
        ) : appareils.length > 0 ? (
          <ul className="mt-4 divide-y rounded-xl border">
            {appareils.map((a: any) => (
              <li key={a.id} className="flex items-center gap-3 px-3 py-2.5">
                <MonitorSmartphone className="h-4 w-4 text-muted-foreground" />
                <span className="flex-1 text-sm text-navy">
                  {a.libelle ?? "Appareil"}
                  {a.endpoint === monEndpoint && (
                    <span className="ml-2 rounded-full bg-gold-soft px-2 py-0.5 text-xs text-gold-deep">
                      celui-ci
                    </span>
                  )}
                </span>
                <span className="hidden sm:block text-xs text-muted-foreground">
                  ajouté le{" "}
                  {new Date(a.created_at).toLocaleDateString("fr-FR", {
                    day: "numeric",
                    month: "short",
                  })}
                </span>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  aria-label="Retirer cet appareil"
                  onClick={() => retirer(a.id)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
      </Panel>

      <Panel
        title="Quoi recevoir, et où"
        description="La cloche de l'application reçoit tout. Choisissez en plus ce qui arrive sur vos appareils."
      >
        {etat === "non_configure" && (
          <p className="mb-3 rounded-lg bg-muted/70 px-3 py-2 text-sm text-muted-foreground">
            Les envois sur appareil ne sont pas encore en service : ces réglages s'appliqueront dès leur mise en
            route. En attendant, tout arrive dans la cloche.
          </p>
        )}
        <div className="overflow-x-auto -mx-1">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-muted-foreground">
                <th className="py-2 pl-1 text-left font-normal" />
                <th className="w-20 py-2 text-center font-normal">Appareil</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {cats.map((c) => {
                const p = prefs?.get(c) ?? { push: true, whatsapp: false, sms: false };
                return (
                  <tr key={c}>
                    <td className="py-3 pl-1 pr-3">
                      <div className="font-medium text-navy">{CATEGORIES[c].label}</div>
                      <div className="text-xs text-muted-foreground">{CATEGORIES[c].aide}</div>
                    </td>
                    {(["push"] as const).map((canal) => (
                      <td key={canal} className="py-3 text-center">
                        <Switch
                          checked={p[canal]}
                          onCheckedChange={(v) => changer(c, canal, v)}
                          disabled={etat === "non_configure"}
                          aria-label={`${CATEGORIES[c].label} sur l'appareil`}
                        />
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
