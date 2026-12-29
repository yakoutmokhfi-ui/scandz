import { supabase } from "@/lib/supabase";
import type { PublicPromotion } from "@/lib/promotions";

/** PROMO-A v1 -- lecture publique (affichage) : montants calculés par le serveur. */
export async function getPublicPromotions(slug: string): Promise<PublicPromotion[]> {
  // Un échec d'affichage (réseau, RPC absente tant que la migration n'est pas passée, exception)
  // ne bloque JAMAIS le menu : le prix du catalogue reste affiché, et le serveur refusera
  // (PROMO_A_PRICE_CHANGED) toute commande dont le prix affiché serait faux.
  try {
    const { data, error } = await supabase.rpc("get_restaurant_public_promotions", { p_slug: slug });
    if (error) {
      console.warn("getPublicPromotions:", error.message);
      return [];
    }
    return Array.isArray(data) ? (data as PublicPromotion[]) : [];
  } catch (e) {
    console.warn("getPublicPromotions:", e instanceof Error ? e.message : String(e));
    return [];
  }
}

export interface MerchantPromotion {
  id: string;
  product_id: string;
  product_name: string;
  reference_price: number;
  percentage: number;
  starts_at: string;
  ends_at: string;
  mode_codes: string[];
  is_active: boolean;
  status: "active" | "upcoming" | "ended" | "inactive";
  warning_over_50: boolean;
}

/** Codes stables renvoyés par les RPC PROMO-A (message exact). */
export const PROMO_A_ERROR_CODES = [
  "PROMO_A_OVERLAP",
  "PROMO_A_INVALID_PERCENTAGE",
  "PROMO_A_INVALID_PERIOD",
  "PROMO_A_INVALID_MODE",
  "PROMO_A_PRODUCT_UNAVAILABLE",
  "PROMO_A_NOT_FOUND",
  "PROMO_A_REFERENCED_BY_ORDER",
] as const;
export type PromoAErrorCode = (typeof PROMO_A_ERROR_CODES)[number];

export class PromotionError extends Error {
  readonly code: PromoAErrorCode | "UNKNOWN";
  constructor(message: string) {
    const code = (PROMO_A_ERROR_CODES as readonly string[]).includes(message)
      ? (message as PromoAErrorCode)
      : "UNKNOWN";
    super(message);
    this.name = "PromotionError";
    this.code = code;
  }
}

export async function listMerchantPromotions(restaurantId: string): Promise<MerchantPromotion[]> {
  const { data, error } = await supabase.rpc("list_merchant_product_promotions", { p_restaurant_id: restaurantId });
  if (error) throw new PromotionError(error.message);
  return Array.isArray(data) ? (data as MerchantPromotion[]) : [];
}

export async function createProductPromotion(params: {
  restaurantId: string;
  productId: string;
  percentage: number;
  startsAt: string;
  endsAt: string;
  modeCodes: string[];
}): Promise<{ id: string; warning_over_50: boolean }> {
  const { data, error } = await supabase.rpc("create_product_promotion", {
    p_restaurant_id: params.restaurantId,
    p_product_id: params.productId,
    p_percentage: params.percentage,
    p_starts_at: params.startsAt,
    p_ends_at: params.endsAt,
    p_mode_codes: params.modeCodes,
  });
  if (error) throw new PromotionError(error.message);
  return data as { id: string; warning_over_50: boolean };
}

export async function endProductPromotionNow(restaurantId: string, promotionId: string): Promise<void> {
  const { error } = await supabase.rpc("end_product_promotion_now", { p_restaurant_id: restaurantId, p_promotion_id: promotionId });
  if (error) throw new PromotionError(error.message);
}

export async function setProductPromotionActive(restaurantId: string, promotionId: string, active: boolean): Promise<void> {
  const { error } = await supabase.rpc("set_product_promotion_active", { p_restaurant_id: restaurantId, p_promotion_id: promotionId, p_active: active });
  if (error) throw new PromotionError(error.message);
}

export async function deleteProductPromotion(restaurantId: string, promotionId: string): Promise<void> {
  const { error } = await supabase.rpc("delete_product_promotion", { p_restaurant_id: restaurantId, p_promotion_id: promotionId });
  if (error) throw new PromotionError(error.message);
}
