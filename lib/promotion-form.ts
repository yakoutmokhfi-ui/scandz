/** PROMO-A v1 -- règles de formulaire marchand (pures). Le serveur revalide TOUT. */

export const PROMO_MIN_PERCENTAGE = 1;
export const PROMO_MAX_PERCENTAGE = 90;
/** R10 : avertissement NON bloquant au-delà de ce seuil. */
export const PROMO_WARN_ABOVE = 50;

const pad = (n: number) => String(n).padStart(2, "0");

/** Valeur d'un <input type="datetime-local"> (heure locale du navigateur). */
export function toDatetimeLocal(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Instant ISO depuis un datetime-local ; null si illisible. */
export function fromDatetimeLocal(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Heure de fermeture déduite du texte libre `opening_hours` : seulement si TOUTES les
 * plages « HH:MM-HH:MM » / « HHhMM - HHhMM » trouvées finissent à la même heure, et que
 * cette heure est postérieure à minuit. Sinon null (le repli est 23:59). Aucune structure
 * d'horaires n'existe dans la base : c'est volontairement prudent.
 */
export function closingTimeFromOpeningHours(text: string | null | undefined): { h: number; m: number } | null {
  if (!text) return null;
  const ends = new Set<string>();
  for (const match of text.matchAll(/\b(\d{1,2})\s*[:hH]\s*(\d{2})?\s*(?:-|–|—|à|a)\s*(\d{1,2})\s*[:hH]\s*(\d{2})?/g)) {
    const h = Number(match[3]);
    const m = match[4] === undefined ? 0 : Number(match[4]);
    if (h > 23 || m > 59) return null;
    ends.add(`${h}:${m}`);
  }
  if (ends.size !== 1) return null;
  const [h, m] = [...ends][0].split(":").map(Number);
  return h === 0 && m === 0 ? null : { h, m };
}

/** « Aujourd'hui jusqu'à l'heure de fermeture (ou 23:59 sans horaire) », début = maintenant. */
export function defaultPromotionPeriod(now: Date, openingHours: string | null | undefined): { start: string; end: string } {
  const closing = closingTimeFromOpeningHours(openingHours);
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), closing?.h ?? 23, closing?.m ?? 59, 0, 0);
  // Fermeture déjà passée : repli 23:59 plutôt qu'une période vide ou inversée.
  const safeEnd = end.getTime() > now.getTime()
    ? end
    : new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 0, 0);
  return { start: toDatetimeLocal(now), end: toDatetimeLocal(safeEnd) };
}

export interface PromotionDraft {
  productId: string;
  percentage: string;
  start: string;
  end: string;
  modes: string[];
}

export type PromotionDraftError = "percentage" | "period" | "mode" | "product";

/** Contrôles de forme AVANT l'appel (pourcentage entier 1..90, période, au moins un mode). */
export function validatePromotionDraft(d: PromotionDraft): PromotionDraftError | null {
  if (!d.productId) return "product";
  if (!/^\d{1,3}$/.test(d.percentage.trim())) return "percentage";
  const pct = Number(d.percentage);
  if (pct < PROMO_MIN_PERCENTAGE || pct > PROMO_MAX_PERCENTAGE) return "percentage";
  const s = fromDatetimeLocal(d.start), e = fromDatetimeLocal(d.end);
  if (!s || !e || new Date(e) <= new Date(s)) return "period";
  if (d.modes.length === 0) return "mode";
  return null;
}

export function promotionWarnsOver50(percentageText: string): boolean {
  return /^\d{1,3}$/.test(percentageText.trim()) && Number(percentageText) > PROMO_WARN_ABOVE;
}

/** Code stable du serveur -> clé i18n. */
export function promotionErrorKey(code: string): string {
  switch (code) {
    case "PROMO_A_OVERLAP": return "promoErrOverlap";
    case "PROMO_A_INVALID_PERCENTAGE": return "promoErrPercentage";
    case "PROMO_A_INVALID_PERIOD": return "promoErrPeriod";
    case "PROMO_A_INVALID_MODE": return "promoErrMode";
    case "PROMO_A_REFERENCED_BY_ORDER": return "promoErrReferenced";
    default: return "promoErrGeneric";
  }
}
