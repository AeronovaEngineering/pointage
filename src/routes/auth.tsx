import { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { fetchCurrentUser } from "@/lib/current-user";
import { CompletionProfil } from '@/components/CompletionProfil';
import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";

export const Route = createFileRoute("/auth")({ ssr: false, component: AuthPage });

function AuthPage() {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [resetMode, setResetMode] = useState(false);

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });
      if (error) throw error;

      // Vérifier si le compte est actif
      const { data: profile, error: profileError } = await supabase
        .from("profiles")
        .select("actif")
        .eq("id", data.user.id)
        .single();

      // Si le profil est trouvé et actif est false, déconnecter l'utilisateur
      if (profile && profile.actif === false) {
        await supabase.auth.signOut();
        toast.error("Votre compte est désactivé. Contactez votre administrateur.");
        return;
      }

      navigate({ to: "/dashboard" });
    } catch (error: any) {
      const m = String(error?.message ?? "");
      toast.error(/invalid login credentials/i.test(m) ? "Email ou mot de passe incorrect." : /email not confirmed/i.test(m) ? "Compte pas encore confirmé. Contactez l'administration." : m);
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: window.location.origin + "/reset-password",
      });
      if (error) throw error;
      toast.success("Lien envoyé. Vérifiez votre boîte mail.");
      setResetMode(false);
    } catch (error: any) {
      toast.error(error.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen grid lg:grid-cols-[1.05fr_1fr] bg-background">
      {/* Panneau de marque */}
      <aside className="relative overflow-hidden bg-navy-deep text-white px-6 pt-10 pb-8 lg:p-14 flex flex-col justify-between">
        <div className="pointer-events-none absolute -right-24 -top-24 h-[28rem] w-[28rem] rounded-full border border-gold/20" aria-hidden />
        <div className="pointer-events-none absolute -right-8 -top-8 h-72 w-72 rounded-full border border-gold/15" aria-hidden />
        <div className="pointer-events-none absolute right-24 top-24 h-24 w-24 rounded-full border border-gold/25" aria-hidden />
        <div className="relative flex items-center gap-3">
          <LogoMarque />
        </div>
        <div className="relative mt-10 lg:mt-0 max-w-md">
          <h1 className="text-[2rem] lg:text-[2.75rem] font-semibold leading-[1.08] tracking-[-0.03em]">
            Votre journée, en un geste.
          </h1>
          <p className="mt-4 text-white/70 lg:text-lg">
            Pointage, congés, demandes et fiches de paie de l'équipe Aeronova Engineering, au même endroit.
          </p>
        </div>
        <div className="relative mt-8 hidden lg:block text-sm text-white/45">Raoued, Ariana</div>
      </aside>

      {/* Formulaire */}
      <main className="flex items-start lg:items-center justify-center px-6 py-10 lg:py-0">
        <div className="w-full max-w-sm">
          <h2 className="text-2xl font-semibold tracking-tight text-navy">
            {resetMode ? "Mot de passe oublié" : "Connexion"}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {resetMode
              ? "Saisissez votre email : nous vous envoyons un lien pour choisir un nouveau mot de passe."
              : "Avec l'email et le mot de passe fournis par l'administration."}
          </p>

          {!resetMode ? (
            <form onSubmit={handleSignIn} className="mt-8 space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="email">Email</Label>
                <Input id="email" type="email" autoComplete="email" placeholder="prenom@aeronova.tn" className="h-11" value={email} onChange={(e) => setEmail(e.target.value)} required />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="password">Mot de passe</Label>
                  <button type="button" onClick={() => setResetMode(true)} className="text-xs text-muted-foreground hover:text-navy">
                    Mot de passe oublié ?
                  </button>
                </div>
                <Input id="password" type="password" autoComplete="current-password" className="h-11" value={password} onChange={(e) => setPassword(e.target.value)} required />
              </div>
              <Button type="submit" className="h-11 w-full text-base" disabled={loading}>
                {loading ? "Connexion…" : "Se connecter"}
              </Button>
            </form>
          ) : (
            <form onSubmit={handleResetPassword} className="mt-8 space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="reset-email">Email</Label>
                <Input id="reset-email" type="email" autoComplete="email" placeholder="prenom@aeronova.tn" className="h-11" value={email} onChange={(e) => setEmail(e.target.value)} required />
              </div>
              <Button type="submit" className="h-11 w-full" disabled={loading}>
                {loading ? "Envoi…" : "Envoyer le lien"}
              </Button>
              <button type="button" onClick={() => setResetMode(false)} className="w-full text-sm text-muted-foreground hover:text-navy">
                Retour à la connexion
              </button>
            </form>
          )}
        </div>
      </main>
    </div>
  );
}

function LogoMarque() {
  const [ok, setOk] = useState(true);
  return ok ? (
    <img src="/logo.png" alt="Aeronova Engineering" className="h-14 w-auto" onError={() => setOk(false)} />
  ) : (
    <span className="text-xl font-semibold tracking-[0.04em]">Aeronova</span>
  );
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [showCompletion, setShowCompletion] = useState(false);
  const [currentUser, setCurrentUser] = useState<any>(null);

  const { data: user, isLoading } = useQuery({
    queryKey: ["current-user"],
    queryFn: fetchCurrentUser,
  });

  useEffect(() => {
    if (user) {
      setCurrentUser(user);
      // Vérifier si le profil doit être complété
      // L'admin n'a pas besoin de compléter son profil
      if (user.role !== "admin" && !user.profil_completed) {
        setShowCompletion(true);
      }
    }
  }, [user]);

  const handleCompletionComplete = () => {
    setShowCompletion(false);
    // Rafraîchir les données de l'utilisateur
    window.location.reload();
  };

  if (isLoading) {
    return <div>Chargement...</div>;
  }

  return (
    <>
      {children}
      <CompletionProfil
        open={showCompletion}
        onComplete={handleCompletionComplete}
        userId={currentUser?.id}
        userEmail={currentUser?.email}
        userData={currentUser}
      />
    </>
  );
}