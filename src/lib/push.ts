// Inscription de cet appareil aux notifications push (Web Push).
// Nécessite VITE_VAPID_PUBLIC_KEY (clé publique VAPID) dans l'environnement du site.
import { supabase } from "@/integrations/supabase/client";

const db = supabase as any;
export const VAPID_PUBLIC_KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined;

export type EtatPush =
  "non_supporte" | "non_configure" | "ios_installer" | "refuse" | "inactif" | "actif";

const estIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
const estInstallee = () =>
  window.matchMedia?.("(display-mode: standalone)").matches ||
  (navigator as any).standalone === true;

function b64ToUint8(base64: string) {
  const pad = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

export function nomAppareil() {
  const ua = navigator.userAgent;
  const os = /android/i.test(ua)
    ? "Android"
    : estIOS()
      ? "iPhone"
      : /windows/i.test(ua)
        ? "Windows"
        : /mac/i.test(ua)
          ? "Mac"
          : "Appareil";
  const nav = /edg\//i.test(ua)
    ? "Edge"
    : /chrome|crios/i.test(ua)
      ? "Chrome"
      : /firefox|fxios/i.test(ua)
        ? "Firefox"
        : /safari/i.test(ua)
          ? "Safari"
          : "";
  return nav ? `${nav} sur ${os}` : os;
}

async function enregistrement() {
  return (
    (await navigator.serviceWorker.getRegistration("/")) ??
    navigator.serviceWorker.register("/sw.js")
  );
}

export async function etatPush(): Promise<EtatPush> {
  if (
    !("serviceWorker" in navigator) ||
    !("PushManager" in window) ||
    !("Notification" in window)
  ) {
    return estIOS() && !estInstallee() ? "ios_installer" : "non_supporte";
  }
  if (!VAPID_PUBLIC_KEY) return "non_configure";
  if (Notification.permission === "denied") return "refuse";
  const reg = await navigator.serviceWorker.getRegistration("/");
  const sub = await reg?.pushManager.getSubscription();
  return sub ? "actif" : "inactif";
}

export async function activerPush(userId: string): Promise<EtatPush> {
  const etat = await etatPush();
  if (etat === "non_supporte" || etat === "non_configure" || etat === "ios_installer") return etat;
  const perm = await Notification.requestPermission();
  if (perm !== "granted") return "refuse";
  const reg = await enregistrement();
  await navigator.serviceWorker.ready;
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: b64ToUint8(VAPID_PUBLIC_KEY!),
    }));
  const j = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  const { error } = await db
    .from("appareils_notifications")
    .upsert(
      {
        user_id: userId,
        endpoint: j.endpoint,
        p256dh: j.keys.p256dh,
        auth: j.keys.auth,
        libelle: nomAppareil(),
      },
      { onConflict: "endpoint" },
    );
  if (error) throw error;
  return "actif";
}

export async function desactiverPush() {
  const reg = await navigator.serviceWorker.getRegistration("/");
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    await db.from("appareils_notifications").delete().eq("endpoint", sub.endpoint);
    await sub.unsubscribe();
  }
}

export async function endpointActuel(): Promise<string | null> {
  if (!("serviceWorker" in navigator)) return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  return (await reg?.pushManager.getSubscription())?.endpoint ?? null;
}
