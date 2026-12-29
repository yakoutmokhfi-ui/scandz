"use client";

import { formatPrice } from "@/lib/whatsapp";
import { useI18n } from "@/lib/i18n-context";

/** PROMO-A v1 -- ligne « Vous économisez X € » du panier (montant déduit des prix du serveur). */
export default function PromoSavingsLine({ amount, currency }: { amount: number; currency: string }) {
  const { t } = useI18n();
  if (!(amount > 0)) return null;
  return (
    <div
      data-promo-savings=""
      className="mb-1 flex items-center justify-between text-sm font-semibold text-green-800"
    >
      <span>{t("promoYouSave", { amount: formatPrice(amount, currency) })}</span>
    </div>
  );
}
