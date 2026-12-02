import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Camera, Eye, EyeOff, LogOut, Pencil } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { fetchCurrentUser } from "@/lib/current-user";
import { formatDateFR } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageHeader, Panel, UserAvatar } from "@/components/v2/ui";

export const Route = createFileRoute("/_authenticated/profil")({
  component: ProfilPage,
});

// Ce que chacun peut modifier lui-même. L'identité et le poste sont gérés par
// l'administration (verrou aussi côté base, migration 20261202100000).
type Coordonnees = { telephone: string; adresse: string; date_naissance: string };
type Identite = { prenom: string; nom: string; poste: string; departement: string };

function ProfilPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: user } = useQuery({ queryKey: ["current-user"], queryFn: fetchCurrentUser });
  const { data: profile } = useQuery({
    queryKey: ["profile-full", user?.id],
    enabled: !!user,
    queryFn: async () => {
      const { data } = await supabase.from("profiles").select("*").eq("id", user!.id).maybeSingle();
      return data;
    },
  });

  const [edition, setEdition] = useState(false);
  const [saving, setSaving] = useState(false);
  const [coord, setCoord] = useState<Coordonnees>({ telephone: "", adresse: "", date_naissance: "" });
  const [ident, setIdent] = useState<Identite>({ prenom: "", nom: "", poste: "", departement: "" });
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [voirMdp, setVoirMdp] = useState(false);

  const reinitialiser = (p: any) => {
    setCoord({
      telephone: p?.telephone ?? "",
      adresse: p?.adresse ?? "",
      date_naissance: p?.date_naissance ?? "",
    });
    setIdent({
      prenom: p?.prenom ?? "",
      nom: p?.nom ?? "",
      poste: p?.poste ?? "",
      departement: p?.departement ?? "",
    });
  };
  useEffect(() => {
    if (profile) reinitialiser(profile);
  }, [profile]);

  const rafraichir = () => {
    qc.invalidateQueries({ queryKey: ["current-user"] });
    qc.invalidateQueries({ queryKey: ["profile-full"] });
  };

  if (!user || !profile) return null;
  const isAdmin = user.role === "admin";

  const enregistrer = async () => {
    setSaving(true);
    const maj: {
      telephone: string | null;
      adresse: string | null;
      date_naissance: string | null;
      prenom?: string;
      nom?: string;
      poste?: string | null;
      departement?: string | null;
    } = {
      telephone: coord.telephone.trim() || null,
      adresse: coord.adresse.trim() || null,
      date_naissance: coord.date_naissance || null,
    };
    if (isAdmin) {
      maj.prenom = ident.prenom.trim();
      maj.nom = ident.nom.trim();
      maj.poste = ident.poste.trim() || null;
      maj.departement = ident.departement.trim() || null;
    }
    const { error } = await supabase.from("profiles").update(maj).eq("id", user.id);
    setSaving(false);
    if (error) return toast.error(error.message);
    toast.success("Profil enregistré");
    setEdition(false);
    rafraichir();
  };

  const changerPhoto = async (file: File) => {
    const ext = file.name.split(".").pop();
    const path = `${user.id}/avatar-${Date.now()}.${ext}`;
    const { error } = await supabase.storage.from("photos-profil").upload(path, file, { upsert: true });
    if (error) return toast.error(error.message);
    const { data: signed } = await supabase.storage
      .from("photos-profil")
      .createSignedUrl(path, 60 * 60 * 24 * 365);
    const { error: e2 } = await supabase
      .from("profiles")
      .update({ photo_url: signed?.signedUrl })
      .eq("id", user.id);
    if (e2) return toast.error(e2.message);
    toast.success("Photo mise à jour");
    rafraichir();
  };

  const changerMotDePasse = async () => {
    if (password.length < 8) return toast.error("Au moins 8 caractères");
    if (password !== password2) return toast.error("Les deux mots de passe ne sont pas identiques");
    const { error } = await supabase.auth.updateUser({ password });
    if (error) return toast.error(error.message);
    toast.success("Mot de passe modifié");
    setPassword("");
    setPassword2("");
  };

  const seDeconnecter = async () => {
    await supabase.auth.signOut();
    navigate({ to: "/" });
  };

  const poste = [profile.poste, profile.departement].filter(Boolean).join(", ");

  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader
        title="Mon profil"
        description="Vos coordonnées et votre mot de passe."
        actions={
          <Button variant="outline" onClick={seDeconnecter}>
            <LogOut className="h-4 w-4" />
            Se déconnecter
          </Button>
        }
      />

      {/* Identité */}
      <section className="flex flex-col gap-4 rounded-2xl border bg-card p-4 sm:flex-row sm:items-center sm:p-5">
        <div className="relative w-fit">
          <UserAvatar user={profile} size="xl" ring />
          <input
            type="file"
            id="photo"
            hidden
            accept="image/*"
            onChange={(e) => e.target.files?.[0] && changerPhoto(e.target.files[0])}
          />
          <label
            htmlFor="photo"
            title="Changer la photo"
            className="absolute -bottom-1 -right-1 inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border bg-card text-navy shadow-sm hover:bg-secondary"
          >
            <Camera className="h-4 w-4" />
            <span className="sr-only">Changer la photo</span>
          </label>
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-xl font-semibold text-navy">
            {profile.prenom} {profile.nom}
          </div>
          <div className="text-muted-foreground">
            {poste || (isAdmin ? "Administrateur" : "Poste non renseigné")}
          </div>
        </div>
        <div className="text-sm sm:text-right">
          <div className="text-muted-foreground">Dans l'équipe depuis</div>
          <div className="font-medium text-navy">
            {profile.date_embauche ? formatDateFR(profile.date_embauche, "numeric") : "—"}
          </div>
        </div>
      </section>

      {/* Coordonnées (modifiables) */}
      <Panel
        title="Coordonnées"
        description="Vous pouvez les modifier vous-même."
        actions={
          edition ? (
            <>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  reinitialiser(profile);
                  setEdition(false);
                }}
              >
                Annuler
              </Button>
              <Button size="sm" onClick={enregistrer} disabled={saving}>
                {saving ? "Enregistrement…" : "Enregistrer"}
              </Button>
            </>
          ) : (
            <Button variant="outline" size="sm" onClick={() => setEdition(true)}>
              <Pencil className="h-4 w-4" />
              Modifier
            </Button>
          )
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Champ label="Téléphone">
            {edition ? (
              <Input
                value={coord.telephone}
                onChange={(e) => setCoord({ ...coord, telephone: e.target.value })}
                placeholder="+216 00 000 000"
                inputMode="tel"
              />
            ) : (
              <Valeur>{profile.telephone}</Valeur>
            )}
          </Champ>
          <Champ label="Date de naissance">
            {edition ? (
              <Input
                type="date"
                value={coord.date_naissance}
                onChange={(e) => setCoord({ ...coord, date_naissance: e.target.value })}
              />
            ) : (
              <Valeur>{profile.date_naissance ? formatDateFR(profile.date_naissance, "numeric") : null}</Valeur>
            )}
          </Champ>
          <Champ label="Adresse" className="sm:col-span-2">
            {edition ? (
              <Input
                value={coord.adresse}
                onChange={(e) => setCoord({ ...coord, adresse: e.target.value })}
                placeholder="Rue, ville"
              />
            ) : (
              <Valeur>{profile.adresse}</Valeur>
            )}
          </Champ>
        </div>
      </Panel>

      {/* Identité et poste */}
      <Panel
        title="Identité et poste"
        description={
          isAdmin
            ? "Modifiables avec le bouton « Modifier » ci-dessus."
            : "Gérés par l'administration. Pour un changement, adressez-vous à votre responsable."
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          {(
            [
              ["prenom", "Prénom"],
              ["nom", "Nom"],
              ["poste", "Poste"],
              ["departement", "Département"],
            ] as const
          ).map(([k, label]) => (
            <Champ key={k} label={label}>
              {isAdmin && edition ? (
                <Input value={ident[k]} onChange={(e) => setIdent({ ...ident, [k]: e.target.value })} />
              ) : (
                <Valeur>{profile[k]}</Valeur>
              )}
            </Champ>
          ))}
          <Champ label="Email">
            <Valeur>{profile.email}</Valeur>
          </Champ>
        </div>
      </Panel>

      {/* Mot de passe */}
      <Panel title="Mot de passe">
        <div className="grid gap-4 sm:grid-cols-2">
          <Champ label="Nouveau mot de passe">
            <div className="relative">
              <Input
                type={voirMdp ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="8 caractères minimum"
                autoComplete="new-password"
                className="pr-10"
              />
              <button
                type="button"
                onClick={() => setVoirMdp(!voirMdp)}
                aria-label={voirMdp ? "Masquer" : "Afficher"}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                {voirMdp ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </Champ>
          <Champ label="Confirmer">
            <Input
              type={voirMdp ? "text" : "password"}
              value={password2}
              onChange={(e) => setPassword2(e.target.value)}
              autoComplete="new-password"
            />
          </Champ>
        </div>
        <Button className="mt-4" variant="outline" onClick={changerMotDePasse} disabled={!password || !password2}>
          Changer le mot de passe
        </Button>
      </Panel>
    </div>
  );
}

function Champ({ label, className, children }: { label: string; className?: string; children: React.ReactNode }) {
  return (
    <div className={className}>
      <Label className="mb-1.5 block text-xs font-normal text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}

function Valeur({ children }: { children: React.ReactNode }) {
  return <div className="min-h-9 py-1.5 font-medium text-navy">{children || <span className="text-muted-foreground font-normal">—</span>}</div>;
}
