import { displayUnitPrice, promotionFor, type PublicPromotion } from "@/lib/promotions";
import type { RestaurantFull, MenuItem } from "@/lib/types";
import type { CustomerInfo } from "@/lib/customer";
import { formatAddress, formatCustomerDisplayName } from "@/lib/customer";
import { translate, type Lang } from "@/lib/i18n";
import { tName } from "@/lib/menu-i18n";
import { normalizeOrderNote } from "@/lib/order-note";

export interface CartLine {
  item: MenuItem;
  quantity: number;
  /**
   * Option retenue, conservée comme référence (et non comme texte)
   * pour être rendue dans la langue du lecteur : celle du client
   * dans le panier, celle du personnel dans le message de commande.
   */
  option?: MenuItem;
  /** Type d'option, pour choisir le bon libellé traduit */
  optionKind?: "flavor" | "pastry";
}

/** Comment le client récupère sa commande. */
export type OrderContext =
  | { mode: "table"; tableNumber: number }
  | { mode: "pickup"; customer: CustomerInfo }
  | { mode: "delivery"; zoneLabel: string; customer: CustomerInfo };

/**
 * SADFP-V2-01 (CORRECTION v3, mission §2/§3/§4) — sous-ensemble
 * monétaire AUTORITATIVE d'une commande déjà enregistrée
 * (lib/services/orders.ts, `CreatedOrder`) : subtotal/deliveryFee/total
 * proviennent tous les trois de la réponse serveur de `create_order`,
 * jamais recalculés côté client. Volontairement un sous-ensemble dédié
 * (pas `CreatedOrder` en entier) : le message WhatsApp n'a besoin
 * d'aucun autre champ (orderId/publicToken/orderNumber restent des
 * paramètres séparés de buildWhatsAppUrl, inchangés).
 */
export interface AuthoritativeOrderTotals {
  subtotal: number;
  deliveryFee: number;
  total: number;
}

export function formatPrice(price: number, currency: string): string {
  if (currency === "EUR") {
    return new Intl.NumberFormat("fr-FR", {
      style: "currency",
      currency: "EUR",
    }).format(price);
  }
  // Le dinar s'écrit "DA" dans l'usage courant, pas "DZD".
  if (currency === "DZD") {
    return `${Math.round(price).toLocaleString("fr-FR")} DA`;
  }
  return `${price.toLocaleString("fr-FR")} ${currency}`;
}

// ------------------------------------------------------------------
// Numéro WhatsApp (V64) — normalisation et validation partagées entre
// l'interface (validation immédiate, avant tout appel RPC) et le SQL
// (revalidation défensive dans update_restaurant_whatsapp). Les deux
// implémentent la même règle : indicatif international obligatoire.
// ------------------------------------------------------------------

/**
 * Nettoie une saisie WhatsApp : seuls les espaces et les tirets sont
 * retirés (séparateurs de lisibilité légitimes, ex. "+213 550-00-00-00").
 *
 * Ne retire JAMAIS silencieusement une lettre ou une parenthèse : un
 * numéro qui en contient doit être rejeté par isValidWhatsappNumber,
 * pas "réparé" à l'aveugle. C'est délibéré : "+213ABC666510901" ne
 * doit jamais devenir un numéro valide simplement parce que les
 * lettres ont disparu au nettoyage, et "+213 (0) 550…" ne doit plus
 * être traité comme un format accepté — le zéro entre parenthèses
 * dénote un préfixe de tri national qui ne fait pas partie du numéro
 * international et ne doit pas être deviné/conservé automatiquement.
 * Le format attendu est "+213 550…", sans parenthèses.
 */
export function normalizeWhatsappNumber(raw: string): string {
  return raw.trim().replace(/[ \-]/g, "");
}

/**
 * Indicatif international ('+') obligatoire, puis 8 à 15 chiffres
 * uniquement, sans zéro immédiatement après l'indicatif. Toute lettre,
 * parenthèse ou autre caractère fait échouer la validation : ils ne
 * sont pas retirés par normalizeWhatsappNumber avant ce test.
 * Proche du format E.164, sans validation stricte par pays (pas de
 * liste d'indicatifs).
 */
const WHATSAPP_PATTERN = /^\+[1-9][0-9]{7,14}$/;

export function isValidWhatsappNumber(raw: string): boolean {
  return WHATSAPP_PATTERN.test(normalizeWhatsappNumber(raw));
}

/** Ligne d'en-tête du message décrivant le mode de récupération.
 *
 *  CUSTOMER FOLLOW-UP + TRACKING EMAIL v1 : le nom affiché passe par
 *  `formatCustomerDisplayName` (lib/customer.ts), SEULE autorité de
 *  composition -- le commerçant voit donc EXACTEMENT le nom qui sera
 *  persisté dans `orders.customer_name`, que le client l'ait saisi en
 *  un champ (modes non suivis) ou en deux (prénom + nom). Aucune autre
 *  ligne de ce message n'est modifiée. */
function contextLines(ctx: OrderContext, lang: Lang): string[] {
  const t = (k: string, p?: Record<string, string | number>) =>
    translate(lang, k, p);
  switch (ctx.mode) {
    case "table":
      return [t("waTable", { n: ctx.tableNumber })];
    case "pickup": {
      const displayName = formatCustomerDisplayName(ctx.customer);
      return [
        t("waPickup"),
        displayName ? `🙋 ${displayName}` : "",
        ctx.customer.phone ? `📞 ${ctx.customer.phone}` : "",
        ctx.customer.email ? `✉️ ${ctx.customer.email}` : "",
      ].filter(Boolean);
    }
    case "delivery": {
      const displayName = formatCustomerDisplayName(ctx.customer);
      return [
        t("waDelivery", { zone: ctx.zoneLabel }),
        `📍 ${formatAddress(ctx.customer)}`,
        displayName ? `🙋 ${displayName}` : "",
        ctx.customer.phone ? `📞 ${ctx.customer.phone}` : "",
        ctx.customer.email ? `✉️ ${ctx.customer.email}` : "",
      ].filter(Boolean);
    }
  }
}

/**
 * Jour et créneau choisis par le client (issue #170) -- ligne du message
 * destiné au commerçant. Valeurs STRICTEMENT celles de
 * `p_customer.schedule` envoyées à create_order (offres du serveur) :
 * rien n'est calculé, déduit ni complété ici. `null` => aucune ligne
 * (parcours historique : message strictement inchangé).
 */
export interface WhatsAppSchedule {
  date: string;
  slot_key: string | null;
  starts_at: string | null;
  ends_at: string | null;
}

const SCHEDULE_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function scheduleLine(schedule: WhatsAppSchedule | null | undefined, lang: Lang): string[] {
  if (!schedule || !SCHEDULE_DATE_RE.test(schedule.date)) return [];
  const [y, m, d] = schedule.date.split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  // Date impossible (31 février) : jamais normalisée en une autre date.
  if (utc.getUTCFullYear() !== y || utc.getUTCMonth() !== m - 1 || utc.getUTCDate() !== d) return [];
  const locale = lang === "ar" ? "ar" : lang === "en" ? "en-GB" : "fr-FR";
  const day = new Intl.DateTimeFormat(locale, {
    weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
  }).format(utc);
  const slot =
    schedule.starts_at && schedule.ends_at ? ` · ${schedule.starts_at}–${schedule.ends_at}` : "";
  return [translate(lang, "waSchedule", { when: `${day}${slot}` })];
}

/**
 * Construit le lien wa.me contenant le message de commande.
 *
 * Le message reste TOUJOURS en français, quelle que soit la langue
 * choisie par le client : c'est le personnel du restaurant qui le
 * lit, et les noms de produits doivent correspondre à ceux de la
 * carte en cuisine.
 * Le numéro est nettoyé pour ne garder que les chiffres
 * (format attendu par WhatsApp : indicatif pays sans "+").
 */
export function buildWhatsAppUrl(
  restaurant: RestaurantFull,
  lines: CartLine[],
  ctx: OrderContext,
  totals: AuthoritativeOrderTotals,
  staffLang: Lang = "fr",
  orderNumber?: number,
  note?: string | null,
  schedule?: WhatsAppSchedule | null,
  /** PROMO-A v1 -- promotions affichées au client : seul le prix unitaire PAR LIGNE en dépend
   *  (les totaux viennent toujours de `totals`, réponse serveur). Omis = comportement historique. */
  promotions?: readonly PublicPromotion[] | null
): string {
  const t = (k: string, p?: Record<string, string | number>) =>
    translate(staffLang, k, p);
  const { currency, whatsapp_number, source_language } = restaurant.config;
  const sourceLanguage: Lang = source_language ?? "fr";

  const orderLines = lines
    .map((l) => {
      // Nom du produit dans la langue du personnel, pas dans celle
      // du client : le ticket doit correspondre à la carte en cuisine.
      const name = tName(l.item, staffLang, sourceLanguage);
      const note = l.option
        ? ` (${t(l.optionKind === "flavor" ? "optFlavor" : "optPastry")} : ${tName(
            l.option,
            staffLang,
            sourceLanguage
          )})`
        : "";
      return `• ${l.quantity}x ${name}${note} — ${formatPrice(
        displayUnitPrice(l.item, promotionFor(promotions, l.item.id, ctx.mode)) * l.quantity,
        currency
      )}`;
    })
    .join("\n");

  // Note générale (V65) : uniquement si non vide après normalisation.
  // Toujours en français dans le message (voir remarque ci-dessus sur
  // la langue du personnel) — c'est le texte saisi par le client, il
  // n'est pas traduit, seul le libellé "waNote" l'est.
  const { value: noteValue, isEmpty: noteEmpty } = normalizeOrderNote(note);

  // SADFP-V2-01 : résumé monétaire final, EXCLUSIVEMENT depuis
  // `totals` (réponse serveur de create_order) -- jamais recalculé
  // depuis `lines`. Frais de livraison affiché séparément UNIQUEMENT
  // s'il est > 0 (mode pickup/table/livraison gratuite : aucune ligne
  // "Livraison : 0" ajoutée, on préserve l'UX existante d'un simple
  // total unique).
  const moneyLines =
    totals.deliveryFee > 0
      ? [
          t("waSubtotal", { amount: formatPrice(totals.subtotal, currency) }),
          t("waDeliveryFee", { amount: formatPrice(totals.deliveryFee, currency) }),
          t("waTotal", { amount: formatPrice(totals.total, currency) }),
        ]
      : [t("waTotal", { amount: formatPrice(totals.total, currency) })];

  const message = [
    orderNumber !== undefined
      ? t("waHeaderNumbered", { n: orderNumber, name: restaurant.name })
      : t("waHeader", { name: restaurant.name }),
    ...contextLines(ctx, staffLang),
    // Issue #170 : LIVRAISON planifiée uniquement. Retrait et table : message strictement inchangé.
    ...(ctx.mode === "delivery" ? scheduleLine(schedule, staffLang) : []),
    "",
    orderLines,
    ...(noteEmpty ? [] : ["", t("waNote", { note: noteValue })]),
    "",
    ...moneyLines,
  ].join("\n");

  const digits = whatsapp_number.replace(/\D/g, "");
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}
