"use client";

import { formatPrice } from "@/lib/whatsapp";
import { useI18n } from "@/lib/i18n-context";
import { type PublicPromotion } from "@/lib/promotions";
import Ltr from "@/components/Bidi";

/**
 * PROMO-A v1 -- prix affiché d'un produit. Sans promotion : strictement le prix du
 * catalogue (aucun élément ajouté). Avec promotion : prix de référence barré, prix
 * remisé, badge « −X % ». Les montants sont ceux du SERVEUR (jamais recalculés ici).
 */
export default function PromoPrice({
  price,
  currency,
  promo,
}: {
  price: number;
  currency: string;
  promo: PublicPromotion | null;
}) {
  const { t } = useI18n();
  if (!promo) return <Ltr>{formatPrice(price, currency)}</Ltr>;
  return (
    <span data-promo-price="" className="inline-flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <span data-promo-reference="" className="text-sm font-normal text-ink-on-bg-muted line-through">
        <span className="sr-only">{t("promoReferencePriceLabel")} </span>
        <Ltr>{formatPrice(promo.reference_price, currency)}</Ltr>
      </span>
      <span data-promo-unit="">
        <Ltr>{formatPrice(promo.unit_price, currency)}</Ltr>
      </span>
      <span
        data-promo-badge=""
        className="rounded-full bg-red-700 px-2 py-0.5 text-xs font-bold text-white"
      >
        <Ltr>{t("promoBadge").replace("{percent}", String(promo.percentage))}</Ltr>
      </span>
    </span>
  );
}
