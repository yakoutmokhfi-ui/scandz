/**
 * PROMO-A v1 -- promotion en pourcentage sur UN produit (côté client, fonctions pures).
 *
 * Le navigateur ne CALCULE jamais un prix remisé : il affiche les montants
 * renvoyés par le serveur (`get_restaurant_public_promotions`, calculés par
 * `resolve_product_price`). Il ne transmet à `create_order` que
 * `expected_promotion_id` -- l'identifiant de la promotion qu'il a affichée --
 * afin que le serveur puisse détecter un changement (R7). Jamais un prix.
 */
import type { MenuItem } from "@/lib/types";

export interface PublicPromotion {
  product_id: string;
  mode_code: string;
  promotion_id: string;
  percentage: number;
  reference_price: number;
  unit_price: number;
  ends_at: string;
}

export const PROMO_A_PRICE_CHANGED = "PROMO_A_PRICE_CHANGED";

export function promotionFor(
  promotions: readonly PublicPromotion[] | null | undefined,
  productId: string,
  mode: string | null | undefined
): PublicPromotion | null {
  if (!promotions || !mode) return null;
  return promotions.find((p) => p.product_id === productId && p.mode_code === mode) ?? null;
}

/** Prix unitaire à afficher : celui du serveur si une promotion s'applique, sinon le prix du catalogue. */
export function displayUnitPrice(item: Pick<MenuItem, "id" | "price">, promo: PublicPromotion | null): number {
  return promo ? promo.unit_price : item.price;
}

const cents = (n: number) => Math.round(n * 100);

/** Total d'une ligne en centimes entiers (serveur : round(unit_price × quantité, 2)). */
export function lineTotal(unit: number, quantity: number): number {
  return cents(unit * quantity) / 100;
}

/** Économie d'une ligne = (prix de référence − prix remisé) × quantité, depuis les montants du serveur. */
export function lineSavings(promo: PublicPromotion | null, quantity: number): number {
  if (!promo) return 0;
  return (cents(promo.reference_price) - cents(promo.unit_price)) * quantity / 100;
}

export function cartSavings(
  lines: readonly { item: Pick<MenuItem, "id">; quantity: number }[],
  promotions: readonly PublicPromotion[] | null | undefined,
  mode: string | null | undefined
): number {
  const total = lines.reduce(
    (sum, l) => sum + cents(lineSavings(promotionFor(promotions, l.item.id, mode), l.quantity)),
    0
  );
  return total / 100;
}

export function cartSubtotal(
  lines: readonly { item: Pick<MenuItem, "id" | "price">; quantity: number }[],
  promotions: readonly PublicPromotion[] | null | undefined,
  mode: string | null | undefined
): number {
  return (
    lines.reduce(
      (sum, l) =>
        sum + cents(lineTotal(displayUnitPrice(l.item, promotionFor(promotions, l.item.id, mode)), l.quantity)),
      0
    ) / 100
  );
}

/** Ligne signalée par le serveur dans le détail de PROMO_A_PRICE_CHANGED. */
export interface PromoChangedLine {
  menu_item_id: string;
  expected_promotion_id: string | null;
  promotion_id: string | null;
  percentage: number | null;
  reference_price: number;
  unit_price: number;
}

/** Erreur PostgREST -> lignes concernées, ou null si ce n'est pas PROMO_A_PRICE_CHANGED (code ET message). */
export function parsePromoPriceChanged(
  error: { message?: string | null; code?: string | null; details?: string | null } | null | undefined
): PromoChangedLine[] | null {
  if (!error || error.code !== "P0001" || error.message !== PROMO_A_PRICE_CHANGED) return null;
  try {
    const parsed = JSON.parse(error.details ?? "[]");
    return Array.isArray(parsed) ? (parsed as PromoChangedLine[]) : [];
  } catch {
    return [];
  }
}

export class PromoPriceChangedError extends Error {
  readonly lines: PromoChangedLine[];
  constructor(lines: PromoChangedLine[]) {
    super(PROMO_A_PRICE_CHANGED);
    this.name = "PromoPriceChangedError";
    this.lines = lines;
  }
}

/** « −X % » */
export function promoBadgeText(percentage: number): string {
  return `−${percentage} %`;
}
