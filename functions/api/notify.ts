// functions/api/notify.ts
// Route : POST /api/notify   (appelée par la base à chaque nouvelle notification)
//
// Envoie la notification sur les canaux choisis par la personne pour cette
// catégorie : push (appareils inscrits), WhatsApp (Meta Cloud API) et SMS
// (Twilio). Les canaux non configurés sont simplement ignorés.
//
// Variables d'environnement (Cloudflare) :
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY   (déjà utilisées)
//   NOTIFY_SECRET            = même valeur que parametres_notifications.secret
//   VAPID_PRIVATE_JWK        = clé privée VAPID (JSON), voir npx @pushforge/builder vapid
//   VAPID_CONTACT            = mailto:vous@aeronova.tn
//   META_PHONE_NUMBER_ID, META_ACCESS_TOKEN, META_TEMPLATE_NAME, META_TEMPLATE_LANG (WhatsApp, facultatif)
//   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM (SMS, facultatif)
import { buildPushHTTPRequest } from "@pushforge/builder";
import { getAdminClient, type Env } from "./_shared";

interface NotifyEnv extends Env {
  NOTIFY_SECRET?: string;
  VAPID_PRIVATE_JWK?: string;
  VAPID_CONTACT?: string;
  META_TEMPLATE_NAME?: string;
  META_TEMPLATE_LANG?: string;
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  TWILIO_FROM?: string;
}

const DEFAUT = { push: true, whatsapp: false, sms: false };

/** Numéro tunisien au format international : 20 123 456 → +21620123456 */
function normaliserNumero(n?: string | null): string | null {
  if (!n) return null;
  let d = n.replace(/[^\d+]/g, "");
  if (d.startsWith("00")) d = "+" + d.slice(2);
  if (!d.startsWith("+")) d = d.length === 8 ? "+216" + d : "+" + d;
  return d.length >= 10 ? d : null;
}

export const onRequestPost: PagesFunction<NotifyEnv> = async ({ request, env }) => {
  if (!env.NOTIFY_SECRET || request.headers.get("x-notify-secret") !== env.NOTIFY_SECRET) {
    return new Response("Unauthorized", { status: 401 });
  }
  const { notification_id } = (await request.json().catch(() => ({}))) as {
    notification_id?: string;
  };
  if (!notification_id) return new Response("notification_id manquant", { status: 400 });

  const db = getAdminClient(env);
  const { data: n } = await db
    .from("notifications")
    .select("*")
    .eq("id", notification_id)
    .maybeSingle();
  if (!n) return new Response("Notification introuvable", { status: 404 });

  const categorie = (n as any).categorie ?? "autre";
  const [{ data: pref }, { data: profil }] = await Promise.all([
    db
      .from("preferences_notifications")
      .select("push,whatsapp,sms")
      .eq("user_id", n.user_id)
      .eq("categorie", categorie)
      .maybeSingle(),
    db.from("profiles").select("telephone,whatsapp,prenom").eq("id", n.user_id).maybeSingle(),
  ]);
  const canaux = { ...DEFAUT, ...(pref ?? {}) };
  const texte = `${n.titre}\n${n.message ?? ""}`.trim();
  const resultat: Record<string, unknown> = { categorie };

  // ---------- Push ----------
  if (canaux.push && env.VAPID_PRIVATE_JWK) {
    const { data: appareils } = await db
      .from("appareils_notifications")
      .select("*")
      .eq("user_id", n.user_id);
    let ok = 0;
    for (const a of appareils ?? []) {
      try {
        const req = await buildPushHTTPRequest({
          privateJWK: env.VAPID_PRIVATE_JWK,
          subscription: { endpoint: a.endpoint, keys: { p256dh: a.p256dh, auth: a.auth } },
          message: {
            payload: {
              title: n.titre,
              body: n.message ?? "",
              url: n.lien ?? "/notifications",
              tag: n.id,
            },
            adminContact: env.VAPID_CONTACT ?? "mailto:rh@aeronova.tn",
            options: { ttl: 86400, urgency: categorie === "demande" ? "high" : "normal" },
          },
        });
        const r = await fetch(req.endpoint, {
          method: "POST",
          headers: req.headers,
          body: req.body,
        });
        if (r.status === 404 || r.status === 410) {
          // Abonnement expiré (navigateur désinstallé, permission retirée)
          await db.from("appareils_notifications").delete().eq("id", a.id);
        } else if (r.ok) {
          ok++;
          await db
            .from("appareils_notifications")
            .update({ dernier_envoi: new Date().toISOString() })
            .eq("id", a.id);
        }
      } catch (e) {
        console.error("push", a.id, e);
      }
    }
    resultat.push = ok;
  }

  // ---------- WhatsApp (Meta Cloud API) ----------
  const numeroWa = normaliserNumero((profil as any)?.whatsapp ?? profil?.telephone);
  if (canaux.whatsapp && numeroWa && env.META_PHONE_NUMBER_ID && env.META_ACCESS_TOKEN) {
    // Hors fenêtre de 24 h, Meta n'accepte que des modèles approuvés : on utilise
    // META_TEMPLATE_NAME (un paramètre = le texte) s'il est défini.
    const body = env.META_TEMPLATE_NAME
      ? {
          messaging_product: "whatsapp",
          to: numeroWa.replace("+", ""),
          type: "template",
          template: {
            name: env.META_TEMPLATE_NAME,
            language: { code: env.META_TEMPLATE_LANG ?? "fr" },
            components: [
              { type: "body", parameters: [{ type: "text", text: texte.slice(0, 1000) }] },
            ],
          },
        }
      : {
          messaging_product: "whatsapp",
          to: numeroWa.replace("+", ""),
          type: "text",
          text: { body: texte },
        };
    const r = await fetch(`https://graph.facebook.com/v21.0/${env.META_PHONE_NUMBER_ID}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.META_ACCESS_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    resultat.whatsapp = r.status;
    if (!r.ok) console.error("whatsapp", await r.text());
  }

  // ---------- SMS (Twilio) ----------
  const numeroSms = normaliserNumero(profil?.telephone);
  if (
    canaux.sms &&
    numeroSms &&
    env.TWILIO_ACCOUNT_SID &&
    env.TWILIO_AUTH_TOKEN &&
    env.TWILIO_FROM
  ) {
    const r = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`,
      {
        method: "POST",
        headers: {
          Authorization: "Basic " + btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`),
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          To: numeroSms,
          From: env.TWILIO_FROM,
          Body: texte.slice(0, 600),
        }),
      },
    );
    resultat.sms = r.status;
    if (!r.ok) console.error("sms", await r.text());
  }

  return Response.json(resultat);
};
