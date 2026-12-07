"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useI18n } from "@/lib/i18n-context";
import { resolveCommunicationText } from "@/lib/communications/resolve";
import type { CommunicationTextOverrides } from "@/lib/communications/text-keys";

/**
 * OPTION « MISE SOUS VIDE » -- case facultative, décochée par défaut.
 *
 * Rendue UNIQUEMENT par CartPanel quand le panier contient au moins un article
 * d'une catégorie éligible (voir lib/vacuum-packing.ts). Le bouton « i » est un
 * vrai <button> : atteignable au clavier, nom accessible dédié, état
 * `aria-expanded` relié à une fenêtre modale native par `aria-controls`.
 * Échap et le bouton Fermer la referment et rendent le focus au bouton (i).
 * La fenêtre est dans le top layer, hors du défilement du panier.
 */
export default function VacuumPackingOption({
  checked,
  onChange,
  communicationTexts,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  communicationTexts?: CommunicationTextOverrides | null;
}) {
  const { t, lang } = useI18n();
  const merchantInfoKey = lang === "fr" ? "vacuum_packing_info_fr"
    : lang === "en" ? "vacuum_packing_info_en"
    : lang === "ar" ? "vacuum_packing_info_ar"
    : lang === "nl" ? "vacuum_packing_info_nl" : null;
  const infoText = merchantInfoKey
    ? resolveCommunicationText(merchantInfoKey, communicationTexts, t, t("vacuumPackingInfo")).text
    : t("vacuumPackingInfo");
  const uid = useId();
  const checkId = `${uid}-check`;
  const infoId = `${uid}-info`;
  const infoTextId = `${uid}-info-text`;
  const [open, setOpen] = useState(false);
  const infoButtonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <div data-vacuum-packing-option="" className="mt-4">
      <div className="flex items-start gap-2">
        <input
          id={checkId}
          type="checkbox"
          data-vacuum-packing-checkbox=""
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          aria-describedby={open ? infoTextId : undefined}
          className="mt-1 h-5 w-5 shrink-0 accent-green-700"
        />
        <label htmlFor={checkId} className="min-w-0 flex-1 py-0.5 text-sm font-medium">
          {t("vacuumPackingLabel")}
        </label>
        <button
          type="button"
          ref={infoButtonRef}
          data-vacuum-packing-info-button=""
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={infoId}
          aria-label={t("vacuumPackingInfoButton")}
          onClick={() => setOpen(true)}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-espresso/30 text-sm font-bold italic"
        >
          <span aria-hidden="true">i</span>
        </button>
      </div>
      <dialog
        id={infoId}
        ref={dialogRef}
        data-vacuum-packing-dialog=""
        data-sc-surface="popup"
        aria-label={t("vacuumPackingInfoButton")}
        onClose={() => {
          setOpen(false);
          infoButtonRef.current?.focus();
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            dialogRef.current?.close();
          }
        }}
        onClick={(e) => {
          if (e.target === dialogRef.current) dialogRef.current.close();
        }}
        className="m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-sm overflow-y-auto rounded-2xl border border-espresso/10 bg-crema p-5 text-ink-on-bg shadow-xl backdrop:bg-espresso/40"
      >
        <p id={infoTextId} data-vacuum-packing-info="" className="text-sm leading-relaxed">
          {infoText}
        </p>
        <button
          type="button"
          data-vacuum-packing-info-close=""
          onClick={() => dialogRef.current?.close()}
          className="mt-5 min-h-11 w-full rounded-xl bg-caramel px-4 py-2.5 font-bold text-caramel-ink"
        >
          {t("vacuumPackingInfoClose")}
        </button>
      </dialog>
    </div>
  );
}
