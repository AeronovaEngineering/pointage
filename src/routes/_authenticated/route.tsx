import { createFileRoute, redirect, Outlet, Link, useRouter } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { LucideIcon } from "lucide-react";
import {
  Bell,
  CalendarDays,
  CalendarRange,
  FileCheck,
  LayoutDashboard,
  LogOut,
  Menu,
  QrCode,
  Timer,
  User,
  Users,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { fetchCurrentUser, displayName } from "@/lib/current-user";
import { CompletionProfil } from "@/components/CompletionProfil";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { PageSkeleton, UserAvatar } from "@/components/v2/ui";
import { cn } from "@/lib/utils";
import { majuscule } from "@/lib/format";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  // Session locale (instantané). Les données restent protégées côté base (RLS).
  beforeLoad: async () => {
    const { data } = await supabase.auth.getSession();
    if (!data.session) throw redirect({ to: "/auth" });
  },
  pendingComponent: () => <ShellSkeleton />,
  component: AuthenticatedLayout,
});

type NavItem = { to: string; label: string; short?: string; icon: LucideIcon; badge?: number };
type NavGroup = { titre?: string; items: NavItem[] };

// Logo : /logo.png dans public ; à défaut, le nom en toutes lettres
function Logo({ compact }: { compact?: boolean }) {
  const [ok, setOk] = useState(true);
  return (
    <span className="flex items-center gap-2.5">
      {ok ? (
        <img
          src="/logo.png"
          alt="Aeronova Engineering"
          onError={() => setOk(false)}
          className={compact ? "h-8 w-auto" : "h-10 w-auto"}
        />
      ) : (
        <span
          className={cn(
            "inline-flex items-center justify-center rounded-lg bg-gold font-bold text-navy-deep",
            compact ? "h-8 w-8 text-sm" : "h-10 w-10",
          )}
        >
          A
        </span>
      )}
      <span className="leading-tight">
        <span
          className={cn(
            "block font-semibold tracking-[0.02em]",
            compact ? "text-[15px] text-navy" : "text-white",
          )}
        >
          Aeronova
        </span>
        {!compact && (
          <span className="block text-[11px] text-sidebar-foreground/60">Pointage & RH</span>
        )}
      </span>
    </span>
  );
}

function ShellSkeleton() {
  return (
    <div className="min-h-screen flex bg-background">
      <aside className="hidden md:block md:w-64 shrink-0 bg-sidebar" />
      <div className="flex-1 min-w-0">
        <div className="h-14 md:h-16 border-b bg-card flex items-center justify-end gap-3 px-4 md:px-8">
          <Skeleton className="h-8 w-8 rounded-full" />
          <Skeleton className="h-8 w-32 rounded-full hidden sm:block" />
        </div>
        <div className="p-4 md:p-8 max-w-6xl">
          <PageSkeleton />
        </div>
      </div>
    </div>
  );
}

function AuthenticatedLayout() {
  const router = useRouter();
  const qc = useQueryClient();

  const { data: user } = useQuery({
    queryKey: ["current-user"],
    queryFn: fetchCurrentUser,
    staleTime: 5 * 60_000,
  });
  const { data: notifCount = 0 } = useQuery({
    queryKey: ["notif-count"],
    queryFn: async () => {
      const { count } = await supabase
        .from("notifications")
        .select("*", { count: "exact", head: true })
        .eq("lue", false);
      return count ?? 0;
    },
    refetchInterval: 30000,
  });
  const isAdmin = user?.role === "admin";
  const { data: demandesEnAttente = 0 } = useQuery({
    queryKey: ["demandes-en-attente-count"],
    enabled: isAdmin,
    queryFn: async () => {
      const [d, j] = await Promise.all([
        supabase
          .from("demandes")
          .select("*", { count: "exact", head: true })
          .eq("statut", "en_attente"),
        supabase
          .from("justificatifs_maladie")
          .select("*", { count: "exact", head: true })
          .eq("statut", "en_attente"),
      ]);
      return (d.count ?? 0) + (j.count ?? 0);
    },
    refetchInterval: 60000,
  });
  const [menuOuvert, setMenuOuvert] = useState(false);

  if (!user) return <ShellSkeleton />;

  const needsCompletion = user.role !== "admin" && !user.profil_completed;

  const signOut = async () => {
    await qc.cancelQueries();
    qc.clear();
    await supabase.auth.signOut();
    toast.success("Déconnecté");
    router.navigate({ to: "/auth", replace: true });
  };

  const empGroups: NavGroup[] = [
    {
      items: [
        { to: "/dashboard", label: "Ma journée", short: "Aujourd'hui", icon: LayoutDashboard },
        { to: "/mes-demandes", label: "Mes demandes", short: "Demandes", icon: FileCheck },
        { to: "/mes-fiches-paie", label: "Mes fiches de paie", short: "Paie", icon: Wallet },
        { to: "/profil", label: "Mon profil", short: "Profil", icon: User },
      ],
    },
  ];
  const adminGroups: NavGroup[] = [
    {
      titre: "Suivi",
      items: [
        { to: "/dashboard", label: "Aujourd'hui", short: "Accueil", icon: LayoutDashboard },
        { to: "/admin/calendrier", label: "Calendrier", icon: CalendarRange },
        { to: "/admin/demandes", label: "Demandes", icon: FileCheck, badge: demandesEnAttente },
      ],
    },
    { titre: "Équipe", items: [{ to: "/admin/employes", label: "Employés", icon: Users }] },
    {
      titre: "Paie",
      items: [
        { to: "/admin/fiches-paie", label: "Fiches de paie", short: "Paie", icon: Wallet },
        { to: "/admin/heures-sup", label: "Bilan annuel", icon: Timer },
      ],
    },
    {
      titre: "Réglages",
      items: [
        { to: "/admin/feries", label: "Jours fériés", icon: CalendarDays },
        { to: "/admin/qr-code", label: "QR et GPS", icon: QrCode },
        { to: "/profil", label: "Mon profil", icon: User },
      ],
    },
  ];
  const groups = isAdmin ? adminGroups : empGroups;
  const all = groups.flatMap((g) => g.items);
  const bas = isAdmin
    ? ["/dashboard", "/admin/calendrier", "/admin/demandes", "/admin/employes"].map((t) =>
        all.find((i) => i.to === t)!,
      )
    : all;

  const Pastille = ({ n, className }: { n?: number; className?: string }) =>
    n ? (
      <span
        className={cn(
          "min-w-5 h-5 px-1.5 rounded-full bg-gold text-navy-deep text-[11px] font-semibold inline-flex items-center justify-center tabular",
          className,
        )}
      >
        {n > 99 ? "99+" : n}
      </span>
    ) : null;

  return (
    <div
      className={cn(
        "min-h-screen flex bg-background",
        needsCompletion && "pointer-events-none select-none",
      )}
    >
      {/* Barre latérale (ordinateur) */}
      <aside className="hidden md:flex md:w-64 shrink-0 flex-col bg-sidebar text-sidebar-foreground sticky top-0 h-screen">
        <div className="h-20 flex items-center px-5 border-b border-sidebar-border">
          <Logo />
        </div>
        <nav className="flex-1 overflow-y-auto px-3 py-5 space-y-6">
          {groups.map((g, gi) => (
            <div key={gi}>
              {g.titre && (
                <div className="px-3 pb-1.5 text-xs text-sidebar-foreground/45">{g.titre}</div>
              )}
              <div className="space-y-0.5">
                {g.items.map((item) => (
                  <Link
                    key={item.to}
                    to={item.to}
                    className="group relative flex items-center gap-3 rounded-lg px-3 py-2 text-[0.92rem] text-sidebar-foreground/75 transition-colors hover:bg-sidebar-accent hover:text-white"
                    activeProps={{
                      className:
                        "!bg-sidebar-accent !text-white before:absolute before:left-0 before:top-2 before:bottom-2 before:w-[3px] before:rounded-r before:bg-gold",
                    }}
                  >
                    <item.icon className="w-[18px] h-[18px] shrink-0" />
                    <span className="flex-1">{item.label}</span>
                    <Pastille n={item.badge} />
                  </Link>
                ))}
              </div>
            </div>
          ))}
        </nav>
      </aside>

      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-30 h-14 md:h-16 border-b bg-card/90 backdrop-blur supports-[backdrop-filter]:bg-card/75 flex items-center justify-between gap-4 px-4 md:px-8">
          <div className="md:hidden">
            <Logo compact />
          </div>
          <div className="hidden md:block text-sm text-muted-foreground">
            {majuscule(
              new Date().toLocaleDateString("fr-FR", {
                weekday: "long",
                day: "numeric",
                month: "long",
                year: "numeric",
              }),
            )}
          </div>
          <div className="flex items-center gap-1 sm:gap-2">
            <Button
              asChild
              variant="ghost"
              size="icon"
              className="relative rounded-full"
              aria-label={`Notifications${notifCount ? ` (${notifCount} non lues)` : ""}`}
            >
              <Link to="/notifications">
                <Bell className="w-[18px] h-[18px]" />
                {notifCount > 0 && (
                  <span className="absolute top-1.5 right-1.5 min-w-4 h-4 px-1 rounded-full bg-gold text-navy-deep text-[10px] font-semibold flex items-center justify-center tabular">
                    {notifCount > 9 ? "9+" : notifCount}
                  </span>
                )}
              </Link>
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="rounded-full p-0.5 hover:bg-muted"
                  aria-label="Mon compte"
                >
                  <UserAvatar user={user} size="sm" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                <DropdownMenuLabel className="font-normal">
                  <div className="font-medium text-navy">{displayName(user)}</div>
                  <div className="text-xs text-muted-foreground truncate">{user.email}</div>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <Link to="/profil">
                    <User className="w-4 h-4 mr-2" />
                    Mon profil
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={signOut}>
                  <LogOut className="w-4 h-4 mr-2" />
                  Se déconnecter
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        <main className="flex-1 w-full max-w-[1200px] px-4 py-5 md:px-8 md:py-8 overflow-x-hidden pb-safe-nav md:pb-10">
          <Outlet />
        </main>
      </div>

      {/* Navigation mobile : barre fixe en bas */}
      <nav
        className="md:hidden fixed bottom-0 inset-x-0 z-40 border-t bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/85"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
        aria-label="Navigation principale"
      >
        <div className="flex">
          {bas.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              className="relative flex-1 flex flex-col items-center gap-0.5 pt-2 pb-1.5 text-[11px] text-muted-foreground"
              activeProps={{
                className:
                  "!text-navy font-semibold before:absolute before:top-0 before:inset-x-5 before:h-[2px] before:rounded-b before:bg-gold",
              }}
            >
              <span className="relative">
                <item.icon className="w-5 h-5" />
                {!!item.badge && (
                  <Pastille
                    n={item.badge}
                    className="absolute -top-2 -right-3 min-w-4 h-4 text-[10px]"
                  />
                )}
              </span>
              {item.short ?? item.label}
            </Link>
          ))}
          {isAdmin && (
            <Sheet open={menuOuvert} onOpenChange={setMenuOuvert}>
              <SheetTrigger asChild>
                <button
                  type="button"
                  className="flex-1 flex flex-col items-center gap-0.5 pt-2 pb-1.5 text-[11px] text-muted-foreground"
                >
                  <Menu className="w-5 h-5" />
                  Plus
                </button>
              </SheetTrigger>
              <SheetContent
                side="bottom"
                className="rounded-t-2xl max-h-[85vh] overflow-y-auto pb-[calc(1rem+env(safe-area-inset-bottom))]"
              >
                <SheetHeader>
                  <SheetTitle className="text-left">Menu</SheetTitle>
                </SheetHeader>
                <div className="mt-2 space-y-4">
                  {groups.map((g, gi) => (
                    <div key={gi}>
                      {g.titre && (
                        <div className="text-xs text-muted-foreground mb-1.5">{g.titre}</div>
                      )}
                      <div className="grid grid-cols-2 gap-2">
                        {g.items.map((item) => (
                          <Link
                            key={item.to}
                            to={item.to}
                            onClick={() => setMenuOuvert(false)}
                            className="flex items-center gap-2 rounded-xl border p-3 text-sm font-medium text-navy"
                            activeProps={{ className: "!border-gold bg-gold-soft" }}
                          >
                            <item.icon className="w-4 h-4 shrink-0" />
                            <span className="truncate flex-1">{item.label}</span>
                            <Pastille n={item.badge} />
                          </Link>
                        ))}
                      </div>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={signOut}
                    className="flex w-full items-center gap-2 rounded-xl border p-3 text-sm text-destructive"
                  >
                    <LogOut className="w-4 h-4" />
                    Se déconnecter
                  </button>
                </div>
              </SheetContent>
            </Sheet>
          )}
        </div>
      </nav>

      <CompletionProfil
        open={needsCompletion}
        onComplete={() => qc.invalidateQueries({ queryKey: ["current-user"] })}
        userId={user.id}
        userEmail={user.email}
        userData={user}
      />
    </div>
  );
}
