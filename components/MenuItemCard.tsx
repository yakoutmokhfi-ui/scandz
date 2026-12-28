"use client";

import { useRef, useState } from "react";
import type { MenuItem } from "@/lib/types";
import { formatPrice } from "@/lib/whatsapp";
import QuantityControl from "@/components/QuantityControl";
import InlineOptions from "@/components/InlineOptions";
import Ltr from "@/components/Bidi";
import ProductInfoButton from "@/components/ProductInfoButton";
import ProductPhotoPlaceholder from "@/components/ProductPhotoPlaceholder";
import PhotoLightbox from "@/components/PhotoLightbox";
import ProductTags from "@/components/ProductTags";
import PromoPrice from "@/components/PromoPrice";
import { displayUnitPrice, type PublicPromotion } from "@/lib/promotions";
import { productPhotoThumbnailUrl } from "@/lib/product-photo-thumbnail";
import { isSoldOut } from "@/lib/storefront-sold-out";
import { useI18n } from "@/lib/i18n-context";
import { tName, tDescription, tShortDescription } from "@/lib/menu-i18n";
import { frontendRestrictedModes, serviceModeNameKey } from "@/lib/service-mode-restrictions";

// CATALOGUE FISCAL & PRODUCT MEASUREMENTS v1.1 (mandat §9/§10) --
// AUCUN champ technique séparé de poids/prix-au-kg n'est ajouté à la
// carte client. Le poids reste, quand le commerçant le souhaite, une
// mention ordinaire dans le nom/la description du produit (ex.
// "Raclette — portion env. 200 g") -- la carte publique reste
// STRICTEMENT INCHANGÉE par ce lot.

/**
 * Carte produit compacte horizontale : photo à gauche, informations à
 * droite, action en bas à droite.
 *
 * Produit sans option : le compteur agit directement sur le panier.
 * Produit à option : un compteur local règle la quantité voulue, puis
 * "Ajouter" ouvre la fenêtre de choix déjà réglée sur cette quantité.
 */
export default function MenuItemCard({
  item,
  currency,
  quantity,
  requiresChoice,
  inlineChoices,
  inlineCounts,
  onAdd,
  onRemove,
  onChangeChoice,
  variant = "classic",
  promo = null,
}: {
  item: MenuItem;
  currency: string;
  quantity: number;
  requiresChoice: boolean;
  /** Goûts affichés sur la carte (mode "inline") */
  inlineChoices?: MenuItem[];
  inlineCounts?: Record<string, number>;
  onAdd: () => void;
  onRemove: () => void;
  onChangeChoice?: (choice: MenuItem, delta: number) => void;
  variant?: "classic" | "editorial";
  /** PROMO-A v1 -- promotion applicable au mode choisi (montants du serveur), sinon null. */
  promo?: PublicPromotion | null;
}) {
  const { t, lang, sourceLanguage } = useI18n();
  // Photo cassée (URL présente mais 404/erreur réseau, V67) : jamais
  // affichée, jamais de bloc vide à sa place — la carte revient au
  // rendu "sans photo" dès le premier échec de chargement.
  const [photoFailed, setPhotoFailed] = useState(false);
  const hasPhoto = Boolean(item.image_url) && !photoFailed;
  // Vignette (issue #188) ; si elle échoue (transformations indisponibles),
  // on retombe d'abord sur l'original avant de déclarer la photo cassée.
  const [useOriginal, setUseOriginal] = useState(false);
  const photoSrc = item.image_url
    ? useOriginal
      ? item.image_url
      : productPhotoThumbnailUrl(item.image_url)
    : "";
  // Agrandissement au clic, en qualité d'origine (jamais la miniature).
  const [zoomed, setZoomed] = useState(false);
  const openerRef = useRef<HTMLButtonElement>(null);
  const closeZoom = () => {
    setZoomed(false);
    openerRef.current?.focus();
  };
  const zoomLabel = t("enlargePhoto", { name: tName(item, lang, sourceLanguage) });
  const lightbox =
    zoomed && item.image_url ? (
      <PhotoLightbox src={item.image_url} alt={tName(item, lang, sourceLanguage)} onClose={closeZoom} />
    ) : null;
  const zoomClass = (radius: string) =>
    `block shrink-0 cursor-zoom-in ${radius} focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-caramel`;
  const onPhotoError = () => {
    if (!useOriginal && photoSrc !== item.image_url) setUseOriginal(true);
    else setPhotoFailed(true);
  };
  // Issue #200 -- produit en rupture (affiché seulement si le commerçant l'a
  // choisi) : mention « En rupture » en TEXTE (jamais la couleur seule), aucun
  // bouton ni compteur, jamais d'ajout au panier depuis cette carte.
  const soldOut = isSoldOut(item);
  const soldOutBadge = soldOut ? (
    <span
      data-sold-out-badge=""
      className="inline-block w-fit rounded-full border border-[#F3B6B6] bg-[#FDECEC] px-3 py-1 text-sm font-semibold text-[#9B2C2C]"
    >
      {t("soldOutBadge")}
    </span>
  ) : null;
  const isInline = !soldOut && Boolean(inlineChoices && onChangeChoice);
  // CUSTOMER TAGS DISPLAY (LOT 01) -- nom accessible de la liste des
  // tags publiés du produit (rendu nul pour un produit sans tag).
  const tagsLabel = t("productTagsAria", { name: tName(item, lang, sourceLanguage) });
  // Corrige UIFIX-V3-01 (contre-audit Work, 4e tour) : cette carte
  // englobe des descendants dont le texte (text-ink-on-bg-muted,
  // text-accent-dark-on-bg, text-ink-on-bg) est calculé contre
  // --sc-bg, alors que la carte elle-même restait sur un fond littéral figé --
  // même défaut structurel que UIFIX-01/UIFIX-V2-01. bg-crema
  // (= var(--sc-bg)) réaligne le fond réellement affiché sur la même
  // source. Utilisée dans le parcours principal pour chaque produit.
  const cardClasses =
    variant === "editorial"
      ? "rounded-lg border border-gold/20 bg-crema p-3 shadow-sm shadow-espresso/5"
      : "rounded-2xl bg-crema p-3 shadow-md shadow-espresso/5";
  const imageRadius = variant === "editorial" ? "rounded-md" : "rounded-xl";

  // PRODUCT SERVICE MODES v1 -- badge "Retrait uniquement"-style
  // (issue #11, décision CIO). Réutilise pickup/delivery/modeTable
  // (lib/i18n.ts) pour {mode}/{modes} -- jamais un second jeu de
  // libellés de mode ("Retrait" vs "À emporter" ailleurs sur la même
  // carte). bg-amber-50/text-amber-900 : même paire à contraste élevé
  // déjà utilisée pour toute information de restriction/avertissement
  // dans ce dépôt (FulfillmentSelector "warn", submitError,
  // invoiceRequestError) -- jamais une pastille de couleur seule
  // (règle SCANYM globale : l'information importante ne dépend jamais
  // d'un contraste faible ni de la seule couleur). `null` = produit
  // disponible pour TOUS les modes de l'établissement -- aucun badge.
  //
  // CORRECTIF (audit indépendant CHATEAUBRIAND round 2, issue #11) :
  // une restriction EXPLICITE dont AUCUN mode n'est frontend-connu
  // (ex. allowed_sale_modes: ["room_service"] seul -- frontendRestrictedModes
  // retourne alors `[]`, distinct de `null`, voir lib/service-mode-
  // restrictions.ts) doit RESTER visible pour le client, même si aucun
  // mode précis ne peut être nommé -- sinon le produit apparaît comme
  // disponible pour tout alors qu'il est en réalité bloqué pour
  // table/pickup/delivery (le panier le bloquera bien, voir
  // CartPanel.tsx, mais sans indication ici le client ne comprend pas
  // pourquoi avant d'atteindre le panier). Jamais un libellé nommant un
  // mode précis ("Retrait uniquement") quand ce n'est pas vrai --
  // message générique dédié (mcServiceModeLimitedLabel, lib/i18n.ts).
  const restrictedModes = frontendRestrictedModes(item);
  const restrictionBadge =
    restrictedModes === null ? null : (
      <span
        data-testid="service-mode-restriction-badge"
        className="mt-1 inline-block w-fit rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-900"
      >
        {restrictedModes.length === 0
          ? t("modeLimitedLabel")
          : restrictedModes.length === 1
            ? t("modeOnlyLabel", { mode: t(serviceModeNameKey(restrictedModes[0])) })
            : t("modeSubsetLabel", {
                modes: restrictedModes.map((m) => t(serviceModeNameKey(m))).join(", "),
              })}
      </span>
    );

  if (isInline) {
    return (
      <article className={cardClasses}>
        {lightbox}
        <div className="flex gap-3">
          {hasPhoto ? (
            <button type="button" ref={openerRef} onClick={() => setZoomed(true)} aria-label={zoomLabel} aria-haspopup="dialog" className={zoomClass(imageRadius)}>
            <img
              src={photoSrc}
              alt={item.name}
              width={96}
              height={96}
              loading="lazy"
              decoding="async"
              onError={onPhotoError}
              className={`h-24 w-24 shrink-0 object-cover ${imageRadius}`}
            />
            </button>
          ) : (
            <ProductPhotoPlaceholder
              className={`h-24 w-24 shrink-0 ${imageRadius}`}
            />
          )}
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex items-start gap-1.5">
              <h3 className="min-w-0 font-semibold leading-snug">
                {tName(item, lang, sourceLanguage)}
              </h3>
              {tDescription(item, lang, sourceLanguage) && (
                <ProductInfoButton
                  description={tDescription(item, lang, sourceLanguage)!}
                  triggerLabel={t("moreInfoAbout", { name: tName(item, lang, sourceLanguage) })}
                  closeLabel={t("close")}
                />
              )}
            </div>
            {tShortDescription(item, lang, sourceLanguage) && (
              <p className="mt-0.5 text-sm text-ink-on-bg-muted">
                {tShortDescription(item, lang, sourceLanguage)}
              </p>
            )}
            <ProductTags tags={item.customer_tags} label={tagsLabel} />
            {restrictionBadge}
            <div className="mt-auto flex items-baseline justify-between gap-2 pt-2">
              <span className="font-bold text-accent-dark-on-bg">
                <PromoPrice price={item.price} currency={currency} promo={promo} />
              </span>
              {quantity > 0 && (
                <span className="text-sm font-semibold text-ink-on-bg">
                  <Ltr>
                    {quantity} × {formatPrice(displayUnitPrice(item, promo) * quantity, currency)}
                  </Ltr>
                </span>
              )}
            </div>
          </div>
        </div>

        <InlineOptions
          choices={inlineChoices!}
          counts={inlineCounts ?? {}}
          onChange={onChangeChoice!}
        />
      </article>
    );
  }

  return (
    <article
      className={`flex gap-3 ${cardClasses}`}
      data-sold-out={soldOut ? "true" : undefined}
    >
      {lightbox}
      {hasPhoto ? (
        <button type="button" ref={openerRef} onClick={() => setZoomed(true)} aria-label={zoomLabel} aria-haspopup="dialog" className={zoomClass(imageRadius)}>
        <img
          src={photoSrc}
          alt={item.name}
          width={112}
          height={112}
          loading="lazy"
          decoding="async"
          onError={onPhotoError}
          className={`h-28 w-28 shrink-0 object-cover ${imageRadius}${soldOut ? " opacity-60" : ""}`}
        />
        </button>
      ) : (
        <ProductPhotoPlaceholder className={`h-28 w-28 shrink-0 ${imageRadius}`} />
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-start gap-1.5">
          <h3 className="min-w-0 font-semibold leading-snug">
            {tName(item, lang, sourceLanguage)}
          </h3>
          {tDescription(item, lang, sourceLanguage) && (
            <ProductInfoButton
              description={tDescription(item, lang, sourceLanguage)!}
              triggerLabel={t("moreInfoAbout", { name: tName(item, lang, sourceLanguage) })}
              closeLabel={t("close")}
            />
          )}
        </div>
        {tShortDescription(item, lang, sourceLanguage) && (
          <p className="mt-0.5 line-clamp-2 text-sm text-ink-on-bg-muted">
            {tShortDescription(item, lang, sourceLanguage)}
          </p>
        )}
        <ProductTags tags={item.customer_tags} label={tagsLabel} />
        {restrictionBadge}

        <div className="mt-auto pt-2">
          <div className="flex items-end justify-between gap-2">
            <span className="font-bold text-accent-dark-on-bg">
              <PromoPrice price={item.price} currency={currency} promo={promo} />
            </span>

            {soldOut ? (
              soldOutBadge
            ) : requiresChoice ? (
              /*
               * Produit à options : la carte reflète le panier, jamais
               * un état local. À zéro on propose "Ajouter", qui ouvre
               * la fenêtre de choix ; rien n'entre au panier avant
               * confirmation. Au-delà, le compteur agit sur le panier
               * et le retrait de la dernière unité ramène au bouton.
               */
              quantity === 0 ? (
                <button
                  onClick={onAdd}
                  className="rounded-full bg-caramel px-4 py-1.5 text-sm font-semibold text-caramel-ink active:bg-caramel-dark"
                >
                  {t("add")}
                </button>
              ) : (
                <div className="flex items-center gap-3 rounded-full bg-crema px-2 py-1">
                  <button
                    onClick={onRemove}
                    aria-label={t("ariaDecrease")}
                    className="h-7 w-7 rounded-full bg-white font-bold text-stone-900 shadow-sm"
                  >
                    −
                  </button>
                  <span className="min-w-4 text-center font-semibold">
                    {quantity}
                  </span>
                  <button
                    onClick={onAdd}
                    aria-label={t("ariaIncrease")}
                    className="h-7 w-7 rounded-full bg-caramel font-bold text-caramel-ink"
                  >
                    +
                  </button>
                </div>
              )
            ) : (
              <QuantityControl
                quantity={quantity}
                onChange={(delta) => (delta > 0 ? onAdd() : onRemove())}
              />
            )}
          </div>

          {!soldOut && requiresChoice && quantity > 0 && (
            <p className="mt-2 text-right text-xs font-semibold text-accent-dark-on-bg">
              {t("alreadyInCart", { n: quantity })}
            </p>
          )}
        </div>
      </div>
    </article>
  );
}
