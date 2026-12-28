"use client";

import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isWhatsappEnabled } from "@/lib/customer-contact";
import type { RestaurantFull, MenuItem } from "@/lib/types";
import {
  groupMenuItemsBySubcategory,
  deriveSubcategoryFilterOptions,
  translateSubcategoryFilterOptions,
  filterMenuItemGroupsBySubcategory,
  shouldStickSubcategoryFilter,
  stickyFocusScrollDelta,
} from "@/lib/catalogue-subcategory-grouping";
import {
  buildWhatsAppUrl,
  formatPrice,
  type CartLine,
  type OrderContext,
} from "@/lib/whatsapp";
import {
  getSettings,
  getOptionGroup,
  getChoices,
  type OptionGroup,
  type ServiceMode,
} from "@/lib/restaurants-config";
import { resolveActiveDeliveryStatus } from "@/lib/delivery";
import { resolveDeliveryCustomerNotice } from "@/lib/delivery-customer-notice";
import { usePublicDeliveryInfo } from "@/lib/use-public-delivery-info";
import { usePublicDeliveryFulfillments } from "@/lib/use-public-delivery-fulfillments";
import {
  usePublicSaleModes,
  canAttemptToSelectSaleMode,
} from "@/lib/use-public-sale-modes";
import {
  usePublicFieldRequirements,
  canAttemptSubmit,
} from "@/lib/use-public-field-requirements";
import {
  validateCustomerData,
  buildFieldRequirementDisplayItems,
  type FieldRequirementDisplayItem,
} from "@/lib/sale-modes-public";
import type { PublicDeliveryInfo, CustomerData } from "@/lib/sale-modes-types";
import {
  EMPTY_CUSTOMER,
  getCustomerErrors,
  formatAddress,
  genericFieldFormatError,
  type CustomerInfo,
} from "@/lib/customer";
import {
  EMPTY_INVOICE_REQUEST,
  composeBillingContactName,
  getInvoiceRequestErrors,
  hasInvoiceRequestErrors,
  normalizeOptional,
  type InvoiceRequestInfo,
} from "@/lib/invoice-request";
import { submitInvoiceRequest } from "@/lib/services/invoice-request";
import { cartHasVacuumPackable, effectiveVacuumPacking } from "@/lib/vacuum-packing";
import { useVacuumPackingChoice } from "@/lib/use-vacuum-packing-choice";
import { useSessionCart } from "@/lib/use-session-cart";
import RestaurantHeader from "@/components/RestaurantHeader";
import OrderHelpButton from "@/components/OrderHelpButton";
import { sanitizeThemeTokens, themeSurfaceStyle, themedAttribute } from "@/lib/theme-tokens";
import CategoryNav from "@/components/CategoryNav";
import SubcategoryFilter from "@/components/SubcategoryFilter";
import ProductSearch from "@/components/ProductSearch";
import {
  PRODUCT_SEARCH_MIN_ITEMS,
  PRODUCT_SEARCH_PAGE_SIZE,
  buildProductSearchIndex,
  productSearchTokens,
  searchProducts,
} from "@/lib/product-search";
import CollectionNav from "@/components/CollectionNav";
import { buildCustomerCollections, selectCollectionItems } from "@/lib/customer-collections";
import { translatedTagLabel } from "@/lib/customer-tag-translations";
import MenuItemCard from "@/components/MenuItemCard";
import { isSoldOut } from "@/lib/storefront-sold-out";
import CartPanel from "@/components/CartPanel";
import CheckoutSchedulePicker from "@/components/CheckoutSchedulePicker";
import { useCheckoutSchedule } from "@/lib/checkout-schedule/use-checkout-schedule";
import { scheduleHintKey, scheduleNoticeKey } from "@/lib/checkout-schedule/messages";
import {
  EMPTY_SCOPED_SCHEDULE_SELECTION,
  reconcileScopedSelection,
  scheduleAllowsSubmit,
  scheduleRequirement,
  selectionInScope,
  toSchedulePayload,
  type SchedulePayload,
  type ScheduleSelection,
  type ScopedScheduleSelection,
} from "@/lib/checkout-schedule/model";
// DELIVERY COUNTRY SCOPE v1 -- pays de livraison autorisés pour CET
// établissement (L2), projetés avec leurs capacités (L1). Rien ici ne
// connaît « FR » : tout vient du serveur.
import { getPublicDeliveryCountries } from "@/lib/services/delivery-countries";
import {
  type DeliveryCountryOption,
  countryValidationInput,
  effectiveCountry,
  isValidPostalCodeFor,
  resolveDeliveryCountry,
} from "@/lib/delivery-country";
// ADDRESS UX v1 -- résolution code postal -> ville (France uniquement,
// voir lib/services/postcode-lookup.ts) : même patron fail-soft/
// testable que l'autocomplétion IGN déjà en place pour la rue.
import { lookupCitiesForPostalCode, type PostcodeCity } from "@/lib/services/postcode-lookup";
import OptionModal from "@/components/OptionModal";
import OrderConfirmation from "@/components/OrderConfirmation";
import ProductInfoButton from "@/components/ProductInfoButton";
import { buildTrackingPath } from "@/lib/tracking/link";
import {
  fetchWithdrawalEligibility,
  getPublicCommunicationTexts,
  getPublicOrderHelpTexts,
  type OrderHelpTranslationSource,
} from "@/lib/services/merchant-communications";
import type { CommunicationTextOverrides } from "@/lib/communications/text-keys";

import { I18nProvider } from "@/lib/i18n-context";
import { getTheme, themeStyle } from "@/lib/themes";
import { patternUrl } from "@/lib/pattern";
import { getRestaurantPublicCgv, type PublicCgv } from "@/lib/services/legal-cgv";
import {
  createOrder,
  markWhatsappOpened,
  OrderNoteTooLongError,
  ItemUnavailableError,
  CgvAcceptanceRequiredError,
  ScheduleSelectionError,
  type CreatedOrder,
} from "@/lib/services/orders";
import { cartSubtotal, promotionFor, PromoPriceChangedError, type PublicPromotion } from "@/lib/promotions";
import { getPublicPromotions } from "@/lib/services/promotions";
import {
  addToCart,
  cartLines,
  changeLineQuantity,
  decrementItem,
  optionCountsForItem,
  quantityForItem,
  type CartEntry,
} from "@/lib/cart";
import { dirOf, translate, type Lang } from "@/lib/i18n";
import { tName, tCategoryDescription, tSubcategoryName } from "@/lib/menu-i18n";
import { blockingItemsByMode } from "@/lib/service-mode-restrictions";
import Ltr from "@/components/Bidi";
import BillingAddressDialog, { type BillingAddressValues } from "@/components/BillingAddressDialog";
import { startOnlineCheckout, type CheckoutBillingInput } from "@/lib/services/payment-checkout";
import { paymentBillingFromSavedInvoice, type InvoicePaymentBilling } from "@/lib/payment-invoice-billing";
import { submitPaymentRedirect } from "@/lib/payment-redirect";

/** Seul établissement où les variantes d'URL sont acceptées. */
const DEMO_SLUG = "le-sirocco";

/**
 * LOT 2B.4a.2 — erreurs de format par clé CustomerInfo, dérivées des
 * exigences génériques dynamiques (`displayItems`, construites par
 * buildFieldRequirementDisplayItems() à partir de
 * usePublicFieldRequirements()) -- remplace l'ancien calcul figé sur
 * un (keyof CustomerInfo)[] issu de settings.requiredCustomerFields
 * (legacy, restaurants-config.ts), désormais abandonné par le
 * formulaire actif.
 *
 * Règles appliquées PAR TYPE D'EXIGENCE du champ générique -- jamais
 * par mode de vente ni par établissement, aucune branche spécifique :
 *   - "required" : erreur de format toujours vérifiée (vide inclus,
 *     comme le faisait déjà getCustomerErrors() pour un champ requis) ;
 *   - "optional" : erreur de format vérifiée UNIQUEMENT si une valeur
 *     a été saisie -- jamais d'erreur sur un champ optionnel resté
 *     vide ;
 *   - "one_of"   : erreur de format vérifiée si la valeur est saisie
 *     (garde-fou : une saisie invalide reste signalée même si un
 *     autre champ du groupe suffirait déjà), OU si vide ET qu'AUCUN
 *     champ du même groupe n'est rempli (le groupe entier est alors
 *     non satisfait). Un "one_of" isolé sans groupe résolu (donnée
 *     backend incohérente, oneOfGroup null malgré requirement
 *     "one_of" -- ne devrait jamais se produire avec le catalogue
 *     actuel) est traité prudemment comme "optional", jamais
 *     bloquant.
 *
 * "delivery_address" (backend) n'est JAMAIS traité ici : ses 3
 * sous-champs UI (street/postalCode/city) restent validés séparément
 * par getCustomerErrors() (inchangée), cas spécial documenté dans
 * lib/sale-modes-types.ts -- voir addressFieldsToCheck, plus bas dans
 * ce composant. Un champ générique inconnu (ni un champ mappé, ni
 * "delivery_address") est également ignoré ici : sa présence reste de
 * toute façon validée génériquement par validateCustomerData()
 * (lib/sale-modes-public.ts), jamais par cette fonction de format.
 */
export function fieldRequirementFormatErrors(
  displayItems: FieldRequirementDisplayItem[],
  customer: CustomerInfo
): Partial<Record<keyof CustomerInfo, string>> {
  const errors: Partial<Record<keyof CustomerInfo, string>> = {};

  const infoKey = (field: string): keyof CustomerInfo | null => {
    switch (field) {
      case "customer_name":
        return "name";
      // CUSTOMER FOLLOW-UP + TRACKING EMAIL v1 -- deux champs backend
      // supplémentaires, traités par la MÊME mécanique générique que
      // les autres (aucune branche par mode de vente ajoutée ici).
      case "first_name":
        return "firstName";
      case "last_name":
        return "lastName";
      case "phone":
        return "phone";
      case "email":
        return "email";
      default:
        return null;
    }
  };
  // `?? ""` : firstName/lastName sont optionnels dans CustomerInfo
  // (lib/customer.ts). Une clé absente vaut exactement une chaîne vide
  // ici -- le champ est alors traité comme NON saisi, donc signalé si
  // le serveur l'a déclaré requis. Jamais l'inverse.
  const rawValue = (field: string): string => {
    const key = infoKey(field);
    return key ? (customer[key] ?? "") : "";
  };

  for (const item of displayItems) {
    if (item.kind === "field") {
      const field = item.requirement.field;
      const key = infoKey(field);
      if (!key) continue; // delivery_address ou champ inconnu : hors périmètre
      const value = rawValue(field);
      const shouldCheck =
        item.requirement.requirement === "required" || value.trim() !== "";
      if (shouldCheck) {
        const err = genericFieldFormatError(field, value);
        if (err) errors[key] = err;
      }
    } else {
      const groupSatisfied = item.fields.some((f) => rawValue(f.field).trim() !== "");
      for (const member of item.fields) {
        const key = infoKey(member.field);
        if (!key) continue;
        const value = rawValue(member.field);
        if (value.trim() !== "" || !groupSatisfied) {
          const err = genericFieldFormatError(member.field, value);
          if (err) errors[key] = err;
        }
      }
    }
  }

  return errors;
}

/**
 * Composant client racine : détient l'état du panier, de la catégorie
 * active, du mode de récupération, de la fenêtre de choix et de l'écran
 * de confirmation. Le panier est une liste de lignes identifiées par
 * item.id (+ note éventuelle), ce qui permet deux fois le même produit
 * avec des options différentes.
 */
export default function MenuView({
  restaurant,
}: {
  restaurant: RestaurantFull;
}) {
  const baseSettings = useMemo(
    () => getSettings(restaurant.slug),
    [restaurant.slug]
  );

  /**
   * Variante visuelle de démonstration : ?theme=terrasse applique
   * une autre identité sur le même établissement et le même
   * catalogue. Rien n'est dupliqué en base — c'est uniquement
   * l'apparence qui change.
   *
   * Réservée au Sirocco, l'établissement de démonstration : un
   * paramètre d'URL ne doit pas pouvoir modifier l'apparence d'un
   * menu réellement en service.
   */
  const [variant, setVariant] = useState<{ theme: string; banner: string } | null>(
    null
  );
  useEffect(() => {
    if (restaurant.slug !== DEMO_SLUG) return;
    const asked = new URLSearchParams(window.location.search).get("theme");
    const known: Record<string, { theme: string; banner: string }> = {
      nuit: { theme: "nuit", banner: "sirocco-nuit" },
      terrasse: { theme: "terrasse", banner: "sirocco-terrasse" },
    };
    setVariant(asked ? (known[asked] ?? null) : null);
  }, [restaurant.slug]);

  const settings = useMemo(
    () => (variant ? { ...baseSettings, theme: variant.theme } : baseSettings),
    [baseSettings, variant]
  );
  const menuVariant = restaurant.slug === DEMO_SLUG ? "editorial" : "classic";
  // CUSTOMER CONTACT + LIVE TRACKING v1 -- seule autorité : WhatsApp
  // n'intervient dans le parcours que si le commerçant ne l'a pas
  // désactivé ET que son numéro est utilisable (lib/customer-contact.ts).
  const whatsappEnabled = isWhatsappEnabled(restaurant.config);

  /**
   * LOT 2B.3 — NEW PUBLIC DELIVERY RESOLVER ACTIVE IN RUNTIME.
   * Chargement de PublicDeliveryInfo via un hook dédié (voir
   * lib/use-public-delivery-info.ts pour l'état loading/loaded/error
   * complet et la justification de sécurité).
   */
  /**
   * LOT 2B.3 — NEW PUBLIC DELIVERY RESOLVER ACTIVE IN RUNTIME.
   * Chargement de PublicDeliveryInfo via un hook dédié (voir
   * lib/use-public-delivery-info.ts pour l'état loading/loaded/error
   * complet et la justification de sécurité).
   *
   * Corrige L2B3-01 (contre-audit Work) : les 4 états sont désormais
   * explicitement distingués ici, un par un, jamais confondus sous un
   * simple `data: null`. "loading" et "error" restent traités de
   * façon IDENTIQUE en aval (null -- aucune éligibilité présentée,
   * aucun repli legacy) puisque c'est le comportement sûr requis pour
   * les deux, mais chacun reste un cas NOMMÉ et observable dans le
   * code, jamais une valeur anonyme confondue avec "loaded with
   * null". Aucun nouveau comportement utilisateur inventé : cette
   * distinction sert la clarté et la testabilité du code, pas un
   * nouveau rendu visuel par état (hors périmètre de ce lot).
   */
  const { state: deliveryInfoState } = usePublicDeliveryInfo(restaurant.id);
  const publicDeliveryInfo: PublicDeliveryInfo | null = (() => {
    if (deliveryInfoState.status === "loading") {
      // Comportement sûr : jamais d'éligibilité positive, jamais de
      // zone (legacy ou publique) affichée comme si elle était déjà
      // chargée.
      return null;
    }
    if (deliveryInfoState.status === "error") {
      // Comportement sûr : aucun repli legacy, aucun détail
      // technique de l'erreur exposé, jamais d'éligibilité positive
      // -- traité comme "aucune information disponible".
      return null;
    }
    // deliveryInfoState.status === "loaded" à partir d'ici.
    if (deliveryInfoState.data === null) {
      // "loaded with null" : distinct de "loading"/"error" dans le
      // code (la récupération a bien réussi, mais aucun mode
      // delivery n'est configuré/activé pour cet établissement) --
      // même traitement sûr en aval (aucune éligibilité), jamais un
      // repli legacy, mais un cas explicitement nommé, jamais
      // confondu avec les deux précédents.
      return null;
    }
    // "loaded with data" : donnée publique réelle.
    return deliveryInfoState.data;
  })();

  /**
   * FULFILLMENT ROUTING LOT C — ACTIVE FRONTEND RUNTIME ROUTING.
   *
   * Règles publiques de fulfillment (get_restaurant_public_delivery_fulfillments,
   * LOT B/2B.1, jusqu'ici jamais consommées par aucun hook -- voir
   * tests/v96-fulfillment-routing-lot-b.test.ts, mis à jour par ce lot
   * pour documenter cette activation). Appelée SANS CONDITION (règle
   * des hooks React), comme usePublicDeliveryInfo/usePublicSaleModes
   * ci-dessus -- son résultat n'est consulté que par
   * resolveActiveDeliveryStatus ci-dessous, jamais par le mode
   * "pickup"/"table" (voir orderContext plus bas : ces deux modes ne
   * lisent jamais `deliveryStatus`).
   */
  const { state: fulfillmentRulesState } = usePublicDeliveryFulfillments(restaurant.id);


  // Corrige L1A-02 (contre-audit Work, tour 1A.1) : la langue
  // publique initiale suit désormais RÉELLEMENT la configuration de
  // CET établissement -- plus jamais un "fr" figé indépendamment de
  // source_language/langues actives. Priorité : (1) source_language,
  // si elle appartient bien aux langues actives ; (2) sinon la
  // première langue active selon display_order (déjà l'ordre de
  // restaurant.activeLanguages, voir lib/services/restaurant.ts).
  // Aucun repli global "fr" tant qu'une configuration établissement
  // valide existe -- le "fr" ci-dessous n'est qu'un filet de sécurité
  // TypeScript, jamais atteint en pratique (activeLanguages contient
  // toujours au moins une langue, voir getRestaurantBySlug). Un
  // établissement V79 migré (source_language='fr' par défaut) garde
  // donc exactement son comportement historique.
  const [lang, setLang] = useState<Lang>(() => {
    const activeLanguages = restaurant.activeLanguages;
    const source = restaurant.config.source_language;
    if (source && activeLanguages.some((l) => l.code === source)) {
      return source;
    }
    return activeLanguages[0]?.code ?? "fr";
  });
  const { cart, setCart, suspendPersistence, resetPersistence, cartAdjusted, dismissCartAdjusted } = useSessionCart(restaurant);
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [activeCategoryId, setActiveCategoryId] = useState<string>(
    restaurant.categories[0]?.id ?? ""
  );

  // CUSTOMER MENU / SUBCATEGORY FILTER v1 -- null = "Tous" (aucun
  // filtre de sous-catégorie). Purement un état d'affichage : ne
  // modifie jamais le panier, ni la liste plate `menu_items` consommée
  // ailleurs (toujours indexée par item.id). Réinitialisé ci-dessous
  // à chaque changement de catégorie active pour qu'un filtre choisi
  // dans une catégorie ne "fuie" jamais vers une autre (mandat
  // scénario H : "switching category must not contaminate it").
  const [activeSubcategoryId, setActiveSubcategoryId] = useState<string | null>(null);

  // Corrige un piège classique useEffect(() => reset, [activeCategoryId]) :
  // un effect keyed sur activeCategoryId se déclenche de façon
  // ASYNCHRONE (passive effect), donc son flush peut se chevaucher avec
  // une mise à jour synchrone ultérieure de activeSubcategoryId (ex.
  // React flushe l'effect de montage EN RETARD, juste avant de traiter
  // le clic suivant sur une pilule de filtre -- l'effect écrase alors
  // silencieusement la sélection qui vient d'être faite, car les deux
  // setActiveSubcategoryId ciblent le même état et le dernier
  // enqueued gagne). La réinitialisation est donc faite ICI, de façon
  // SYNCHRONE, au même endroit exact que chaque changement de
  // activeCategoryId (jamais via un effect) -- voir
  // changeActiveCategory ci-dessous, seul point d'entrée pour changer
  // de catégorie active dans ce composant.
  function changeActiveCategory(categoryId: string) {
    setActiveCategoryId(categoryId);
    setActiveSubcategoryId(null);
    // P1 CUSTOMER COLLECTIONS BY TAGS -- choisir une catégorie quitte
    // le mode collection.
    setActiveCollectionId(null);
  }

  // P1 CUSTOMER COLLECTIONS BY TAGS -- null = catalogue normal. Vue
  // supplémentaire uniquement : activeCategoryId/activeSubcategoryId
  // restent intacts pendant le mode collection (lus, jamais réécrits,
  // par ce setter). NAVIGATION CATALOGUE MICRO-LOT (issue #11,
  // issuecomment-5875680103) -- il n'existe plus de bouton dédié pour
  // repasser à `null` sans changer de catégorie : le SEUL chemin de
  // sortie du mode collection est désormais changeActiveCategory
  // ci-dessus, qui remet aussi activeSubcategoryId à null. Décision
  // produit explicite : aucune restauration de l'ancienne
  // catégorie/sous-catégorie n'est effectuée.
  const [activeCollectionId, setActiveCollectionId] = useState<string | null>(null);

  // Récupération de la commande
  const [tableNumber, setTableNumber] = useState<number | null>(null);

  /**
   * AU LAIT CRU — SALE MODES / FULFILLMENT PREPARATION — BASCULE
   * RUNTIME RÉELLE : les modes de vente PROPOSÉS AU CLIENT sont
   * désormais chargés via usePublicSaleModes (get_restaurant_public_sale_modes,
   * LOT 2B.1), plus jamais lus depuis settings.allowedServiceModes
   * (legacy, restaurants-config.ts) -- cause racine identifiée du
   * problème Au Lait Cru (voir RAPPORT.md, audit point 5) : cet
   * établissement n'a aucune entrée dans la table statique legacy,
   * retombait donc systématiquement sur DEFAULT_SETTINGS
   * (mode "table" uniquement), quelle que soit la configuration réelle
   * en base -- exactement la même situation que
   * usePublicFieldRequirements avant sa propre activation (LOT 2B.4a.2).
   *
   * `availableServiceModes` ne retient QUE les codes que le frontend
   * sait structurellement rendre aujourd'hui ("table"/"pickup"/
   * "delivery" -- le seul domaine que ServiceMode/OrderContext
   * connaissent, lib/whatsapp.ts/lib/services/order-payload.ts inclus).
   * Un code retourné par le catalogue mais non encore supporté
   * frontend (ex. "click_collect", "room_service" -- catalogue déjà
   * plus large que ce que l'UI sait afficher, voir RAPPORT.md audit
   * point 1) est silencieusement IGNORÉ ici, jamais un crash ni un
   * mode mal rendu -- comportement fail-closed délibéré, cohérent
   * avec le reste de ce lot (un mode non reconnu ne peut simplement
   * jamais être choisi).
   */
  const { state: saleModesState, data: saleModesData } = usePublicSaleModes(restaurant.id);
  const saleModesReady = canAttemptToSelectSaleMode(saleModesState);
  const FRONTEND_SUPPORTED_MODES: ServiceMode[] = ["table", "pickup", "delivery"];
  const availableServiceModes: ServiceMode[] = useMemo(
    () =>
      (saleModesData ?? [])
        .map((m) => m.code)
        .filter((code): code is ServiceMode =>
          (FRONTEND_SUPPORTED_MODES as string[]).includes(code)
        ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [saleModesData]
  );

  // Mode retenu par le client ; pré-sélectionné si l'établissement
  // n'en propose qu'un seul. `availableServiceModes` n'est connu
  // qu'après résolution asynchrone (saleModesReady) -- ne peut donc
  // plus être décidé à l'initialisation synchrone de l'état comme
  // avant ce lot (settings.allowedServiceModes était statique,
  // disponible immédiatement) : la présélection a lieu dans l'effet
  // ci-dessous, une fois la liste réelle connue.
  const [serviceMode, setServiceMode] = useState<ServiceMode | null>(null);
  /** PROMO-A v1 -- promotions publiques en cours (montants calculés par le serveur, affichage seul). */
  const [promotions, setPromotions] = useState<PublicPromotion[]>([]);
  const refetchPromotions = async () => setPromotions(await getPublicPromotions(restaurant.slug));
  useEffect(() => {
    let cancelled = false;
    void getPublicPromotions(restaurant.slug).then((list) => {
      if (!cancelled) setPromotions(list);
    });
    return () => {
      cancelled = true;
    };
  }, [restaurant.slug]);
  /**
   * SCANYM — CUSTOMER ORDERING UX — FULFILLMENT CHOICE v1.1 (POST-
   * SELECTION AUTO-SCROLL / FOCUS).
   *
   * Compteur incrémenté UNIQUEMENT par une sélection EXPLICITE du
   * client (clic sur un mode dans le popup OU dans la rangée inline
   * "howToReceive" -- les deux passent par `onSelectFulfillment`
   * ci-dessous, seul point d'entrée). Ce n'est PAS un second état de
   * navigation parallèle à `serviceMode` : il ne représente jamais
   * "où se trouve le client", uniquement "un choix explicite vient de
   * se produire", pour que CartPanel puisse distinguer un changement
   * de `serviceMode` dû à un clic client d'un changement purement
   * programmatique (présélection automatique à mode unique ligne
   * ~397, réinitialisation de garde-fou ligne ~377) -- ces deux
   * derniers ne doivent JAMAIS déclencher le défilement/focus
   * automatique (mandat v1.1 : "must happen only because of an
   * explicit fulfillment selection/change").
   */
  const [fulfillmentSelectionSeq, setFulfillmentSelectionSeq] = useState(0);

  useEffect(() => {
    if (!saleModesReady) return;

    // Corrige ALC-SM-01 (audit Work, HIGH, CASE 1) -- volet MenuView :
    // si le mode actuellement sélectionné n'existe plus dans la liste
    // RÉELLEMENT résolue (ex. réponse RPC désormais différente pour la
    // même clé restaurant -- reconfiguration serveur --, ou, en amont,
    // le hook usePublicSaleModes lui-même vient de basculer vers un
    // nouveau restaurantId -- voir lib/use-public-sale-modes.ts),
    // réinitialise TOUT le parcours dépendant de ce mode plutôt que de
    // laisser un `serviceMode` fantôme piloter encore l'UI (numéro de
    // table d'un autre parcours, coordonnées déjà saisies pour un mode
    // qui n'a plus cours, erreurs de validation obsolètes). Générique
    // -- aucune branche `if restaurant === "au-lait-cru"` : ce garde-fou
    // s'applique à TOUT établissement, pour toute cause de changement
    // de la liste résolue.
    //
    // Si un seul mode subsiste, il est immédiatement re-sélectionné
    // dans le MÊME passage d'effet (pas d'attente d'un second cycle) --
    // sans quoi le client verrait transitoirement "aucun mode
    // sélectionné" alors qu'un seul choix existe déjà, sans raison de
    // le lui faire re-choisir.
    if (serviceMode !== null && !availableServiceModes.includes(serviceMode)) {
      setServiceMode(availableServiceModes.length === 1 ? availableServiceModes[0] : null);
      setTableNumber(null);
      setCustomer(EMPTY_CUSTOMER);
      setVacuumPacking(false);
      setShowErrors(false);
      // La note générale n'est pas structurellement "dépendante du
      // mode", mais reste rattachée à CETTE tentative de commande --
      // la conserver à travers une invalidation de mode (ex. bascule
      // de tenant) risquerait de rattacher par erreur un texte saisi
      // pour un établissement/parcours à la commande d'un autre.
      setNote("");
      return;
    }

    // Ne présélectionne QUE si aucun choix n'a encore été fait (ni par
    // ce même effet lors d'un rendu précédent, ni par le client) --
    // ce garde-fou (jamais un simple appel inconditionnel) empêche
    // d'écraser une sélection déjà faite par le client si cet effet
    // devait se redéclencher (ex. re-rendu avec une nouvelle référence
    // de tableau memoized, même contenu).
    if (serviceMode === null && availableServiceModes.length === 1) {
      setServiceMode(availableServiceModes[0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saleModesReady, availableServiceModes]);

  const [customer, setCustomer] = useState<CustomerInfo>(EMPTY_CUSTOMER);
  const [invoiceRequest, setInvoiceRequest] = useState<InvoiceRequestInfo>(EMPTY_INVOICE_REQUEST);
  // OPTION « MISE SOUS VIDE » -- l'état du choix vit plus bas (useVacuumPackingChoice),
  // après le calcul de `lines`, car il dépend de l'éligibilité du panier.

  /**
   * LOT 2B.4a.2 — BASCULE RUNTIME RÉELLE : les exigences client sont
   * désormais chargées via usePublicFieldRequirements (LOT 2B.4a.1),
   * plus jamais lues depuis settings.requiredCustomerFields (legacy,
   * restaurants-config.ts) -- ce chemin legacy n'est plus consulté du
   * tout par le formulaire actif à partir de ce lot.
   *
   * Appelé SANS CONDITION (règle des hooks React), comme
   * usePublicDeliveryInfo ci-dessus : quand serviceMode vaut "table"
   * (ou est encore null, avant tout choix), le modeCode transmis vaut
   * "table" par convention -- sans conséquence, puisque
   * CartPanel/FulfillmentSelector ne rendent JAMAIS le formulaire
   * client pour le mode "table" (aucun consommateur de `displayItems`
   * dans ce cas, voir plus bas). "table" est un code de mode réel du
   * catalogue backend (sale_mode_catalog), jamais une valeur inventée.
   */
  const { state: fieldRequirementsState, data: fieldRequirementsData } =
    usePublicFieldRequirements(restaurant.id, serviceMode ?? "table");
  /** Fail-closed (section 11, LOT 2B.4a.1) : jamais de soumission
   *  tentée tant que les exigences ne sont pas RÉELLEMENT résolues. */
  const fieldRequirementsReady = canAttemptSubmit(fieldRequirementsState);
  const fieldRequirements = fieldRequirementsData ?? [];

  /* ================================================================
   * DELIVERY COUNTRY SCOPE v1 -- L2 : pays de livraison autorisés.
   *
   * `null` = pas encore chargé (on ne conclut rien) ; `[]` = chargé et
   * VIDE, donc livraison indisponible. Les deux ne se confondent
   * jamais -- même discipline que fieldRequirementsReady.
   * ================================================================ */
  const [deliveryCountryOptions, setDeliveryCountryOptions] =
    useState<DeliveryCountryOption[] | null>(null);
  const [selectedCountryCode, setSelectedCountryCode] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setDeliveryCountryOptions(null);
    setSelectedCountryCode(null);
    getPublicDeliveryCountries(restaurant.id)
      .then((rows) => {
        if (!cancelled) setDeliveryCountryOptions(rows);
      })
      .catch(() => {
        // Échec de lecture : on NE suppose PAS que la livraison est
        // possible. Liste vide = fail-closed, le serveur refusera de
        // toute façon.
        if (!cancelled) setDeliveryCountryOptions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [restaurant.id]);

  const deliveryCountryResolution = resolveDeliveryCountry(
    deliveryCountryOptions ?? [],
    selectedCountryCode
  );
  const deliveryCountry = effectiveCountry(deliveryCountryResolution);
  /** Le sélecteur n'est proposé QUE s'il y a réellement un choix. */
  const deliveryCountryChoices =
    (deliveryCountryOptions?.length ?? 0) > 1 ? (deliveryCountryOptions ?? []) : [];

  /* ================================================================
   * ADDRESS UX v1 -- résolution code postal -> ville (France).
   *
   * `postcodeCityState` : dernière résolution EFFECTIVEMENT obtenue,
   * étiquetée par le (pays, code postal) qui l'a produite -- jamais
   * appliquée à un contexte différent de celui pour lequel elle a été
   * demandée (garde `postalCode`/`countryCode` ci-dessous, mission §6 :
   * "pas de fournisseur inter-pays", et pas davantage de résultat
   * d'un CP différent appliqué après une frappe ultérieure).
   *
   * Scopé FRANCE uniquement (`countryCode === "FR"`) : geo.api.gouv.fr
   * est une source strictement française, jamais un repli implicite
   * pour un autre pays. Un CP structurellement invalide (< 5 chiffres
   * en cours de frappe) ne déclenche aucun appel réseau.
   * ================================================================ */
  const [postcodeCityState, setPostcodeCityState] = useState<{
    countryCode: string;
    postalCode: string;
    cities: PostcodeCity[];
  } | null>(null);
  /** Dernière valeur AUTO-remplie par cette résolution -- distingue
   *  "le client n'a rien tapé" de "le client a tapé exactement la même
   *  chose que la résolution automatique" : dans les deux cas l'auto-
   *  remplissage reste autorisé à réécrire la valeur pour un nouveau
   *  CP ; dès que la valeur diverge (saisie manuelle réelle), elle
   *  n'est plus jamais écrasée silencieusement (mission §3). */
  const lastAutoFilledCityRef = useRef<string | null>(null);

  useEffect(() => {
    const countryCode = deliveryCountry?.countryCode ?? null;
    const postalCode = customer.postalCode.trim();
    if (serviceMode !== "delivery" || countryCode !== "FR" || !/^\d{5}$/.test(postalCode)) {
      setPostcodeCityState(null);
      return;
    }
    let cancelled = false;
    lookupCitiesForPostalCode(postalCode)
      .then((cities) => {
        if (!cancelled) setPostcodeCityState({ countryCode, postalCode, cities });
      })
      .catch(() => {
        // Panne du service (réseau/HTTP/parsing) : fail-soft, exactement
        // comme AddressSearchError pour l'autocomplétion IGN -- jamais
        // un blocage de la saisie pour un défaut d'un service tiers,
        // simple repli sur la saisie libre (aucun candidat connu).
        if (!cancelled) setPostcodeCityState(null);
      });
    return () => {
      cancelled = true;
    };
  }, [serviceMode, deliveryCountry?.countryCode, customer.postalCode]);

  /** Résolution actuellement APPLICABLE au CP saisi -- `null` si la
   *  dernière résolution obtenue ne correspond plus au CP courant
   *  (frappe ultérieure), jamais une résolution obsolète réutilisée. */
  const currentPostcodeCities =
    postcodeCityState &&
    postcodeCityState.countryCode === (deliveryCountry?.countryCode ?? null) &&
    postcodeCityState.postalCode === customer.postalCode.trim()
      ? postcodeCityState.cities
      : null;

  useEffect(() => {
    // CP -> UNE SEULE ville valide : auto-remplissage, jamais un champ
    // verrouillé (mission §1) -- n'écrase JAMAIS une ville que le
    // client a réellement tapée lui-même (voir lastAutoFilledCityRef
    // ci-dessus).
    if (!currentPostcodeCities || currentPostcodeCities.length !== 1) return;
    const resolvedName = currentPostcodeCities[0].name;
    const cityIsUntouched =
      customer.city.trim() === "" || customer.city === lastAutoFilledCityRef.current;
    if (cityIsUntouched && customer.city !== resolvedName) {
      lastAutoFilledCityRef.current = resolvedName;
      setCustomer((prev) => ({ ...prev, city: resolvedName }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPostcodeCities, customer.city]);

  const [showErrors, setShowErrors] = useState(false);
  // Note générale de commande (V65) : une seule note, aucune par ligne.
  const [note, setNote] = useState("");

  // Fenêtre de choix (goût, pâtisserie…)
  const [choiceItem, setChoiceItem] = useState<MenuItem | null>(null);
  const [choiceGroup, setChoiceGroup] = useState<OptionGroup | null>(null);
  const [choiceQuantity, setChoiceQuantity] = useState(1);

  // Écran de confirmation
  const [confirmedContext, setConfirmedContext] = useState<OrderContext | null>(
    null
  );
  const [isConfirmationOpen, setIsConfirmationOpen] = useState(false);
  // CUSTOMER TRACKING EXPERIENCE v2 (mandat §20) — construit UNE SEULE
  // FOIS par handleSendOrder(), à partir de l'order_id/public_token
  // RÉELS renvoyés par create_order (jamais reconstruit/régénéré).
  // Réinitialisé à `null` à la fermeture de l'écran de confirmation
  // (mandat §11, "no second durable tracking authority" -- un état
  // résiduel d'une commande précédente ne doit jamais fuiter vers la
  // suivante).
  const [confirmedTrackingPath, setConfirmedTrackingPath] = useState<
    string | null
  >(null);
  // CUSTOMER CONFIRMATION + TRACKING FINAL v1 (mandat, "total amount
  // visibility" / "invoice-request indicator") — figés par
  // completeOrderFlow() à partir de la réponse AUTORITATIVE de
  // create_order (order.total) et de l'issue CONNUE de la demande de
  // facture, jamais recalculés/déduits ici.
  const [confirmedTotal, setConfirmedTotal] = useState<number | null>(null);
  const [confirmedInvoiceRequested, setConfirmedInvoiceRequested] =
    useState(false);
  /**
   * MERCHANT CUSTOMER COMMUNICATIONS v1 — surcharges de texte du
   * commerçant, lues UNE fois par établissement depuis la projection
   * PUBLIQUE (les gabarits d'e-mail n'y figurent pas). Objet vide tant
   * que la lecture n'a pas abouti OU si elle échoue : la vitrine rend
   * alors exactement les formulations d'avant ce lot, elle ne tombe
   * jamais en panne pour un texte facultatif.
   */
  const [communicationTexts, setCommunicationTexts] =
    useState<CommunicationTextOverrides>({});
  const [orderHelpTranslations, setOrderHelpTranslations] =
    useState<OrderHelpTranslationSource[]>([]);
  /**
   * MERCHANT CUSTOMER COMMUNICATIONS v1.1 — PREUVE D'ÉLIGIBILITÉ LIÉE À
   * L'IDENTITÉ DE LA COMMANDE AFFICHÉE.
   *
   * ─── Ferme MCC-V1-WITHDRAWAL-ELIGIBILITY-RACE-01 (audit indépendant
   * OpenAI/Codex, blocker 1) ───
   *
   * v1 ne gardait qu'un BOOLÉEN (`confirmedWithdrawalEligible`) et
   * l'écrivait depuis le `.then()` de la requête, sans jamais vérifier
   * que la réponse appartenait encore à la commande affichée. Une
   * réponse LENTE de la commande A pouvait donc atterrir alors que
   * l'écran montrait déjà la commande B — et faire apparaître un appel
   * à l'action de rétractation sur une commande qui n'est PAS
   * rétractable. Un booléen ne porte aucune identité : il ne peut pas,
   * par construction, répondre à la question « de quelle commande
   * parle cette preuve ? ».
   *
   * La preuve porte donc maintenant son identité complète : la
   * GÉNÉRATION de confirmation qui l'a demandée, l'`order_id`, et le
   * `trackingPath` — c'est-à-dire la cible RÉELLE du lien que le CTA
   * va rendre. Les trois doivent coïncider avec l'écran courant pour
   * que le CTA s'affiche (voir `withdrawalEligibleForDisplayedOrder`).
   *
   * FERMÉ AU REPOS : `null` jusqu'à preuve explicite ET concordante.
   * Ce lot ne calcule aucune règle d'éligibilité, il transporte un
   * booléen déjà établi par l'instantané SQL — mais il le transporte
   * désormais avec l'identité de ce qu'il prouve.
   */
  interface WithdrawalEligibilityProof {
    readonly generation: number;
    readonly orderId: string;
    readonly trackingPath: string;
    readonly eligible: boolean;
  }
  const [withdrawalEligibilityProof, setWithdrawalEligibilityProof] =
    useState<WithdrawalEligibilityProof | null>(null);
  /**
   * `order_id` de la commande RÉELLEMENT affichée par l'écran de
   * confirmation. Distinct du `trackingPath` : les deux sont comparés,
   * parce qu'ils proviennent de la même réponse `create_order` et qu'une
   * divergence entre eux signalerait un état incohérent qu'il vaut mieux
   * fermer que rendre.
   */
  const [confirmedOrderId, setConfirmedOrderId] = useState<string | null>(null);
  /**
   * GÉNÉRATION DE CONFIRMATION — compteur MONOTONE, incrémenté à chaque
   * ouverture ET à chaque fermeture d'écran de confirmation.
   *
   * Une `ref` et non un `state` : elle doit être lisible de façon
   * SYNCHRONE depuis une continuation asynchrone (le `.then()` de la
   * requête d'éligibilité), à l'instant où cette continuation s'exécute.
   * Un `state` donnerait à la continuation la valeur CAPTURÉE au moment
   * du rendu qui l'a créée — exactement l'information périmée dont la
   * course se nourrissait.
   */
  const confirmationGenerationRef = useRef(0);

  // Envoi de la commande
  const [isSubmitting, setIsSubmitting] = useState(false);
  // CSDJ-2 / #158 -- verrou SYNCHRONE contre le double envoi : l'état
  // `isSubmitting` ne change qu'au rendu suivant, un second clic dans le
  // même instant verrait encore `false`. Le ref, lui, est visible tout de suite.
  const submitInFlightRef = useRef(false);
  // Issue #170 -- jour/créneau ENVOYÉS à create_order, retenus par id de
  // commande pour que le message au commerçant (completeOrderFlow, aussi
  // après une reprise de demande de facture) reprenne EXACTEMENT ce que
  // le serveur a reçu -- jamais l'état courant, modifiable.
  const sentScheduleByOrderRef = useRef<Map<string, SchedulePayload | null>>(new Map());
  const [submitError, setSubmitError] = useState<string | null>(null);
  // CSDJ-2 / #158 -- date et créneau choisis PARMI les offres du serveur,
  // et message d'une relecture déclenchée par un refus typé du serveur.
  // Issue #170 (P2) -- la sélection est rattachée à la PORTÉE pour laquelle le
  // client l'a faite (voir `checkoutScheduleScope`) : `scheduleSelection`
  // (dérivée plus bas) n'est jamais celle d'une autre adresse / règle / panier.
  const [scheduleChoice, setScheduleChoice] = useState<ScopedScheduleSelection>(
    EMPTY_SCOPED_SCHEDULE_SELECTION
  );
  const [scheduleNotice, setScheduleNotice] = useState<string | null>(null);

  /**
   * SELLER LEGAL PROFILE + CGV ENGINE v1 -- Phase 1. `cgvInfo` reflète
   * l'état SERVEUR authentique (RPC publique, tenant-safe) -- jamais
   * une supposition ; `cgvInfo === null` (marchand sans CGV publiée,
   * ou requête pas encore résolue) laisse le checkout STRICTEMENT
   * inchangé (aucune case, aucun blocage), comme avant ce lot. Chargée
   * une seule fois par slug -- une CGV nouvellement publiée par le
   * marchand pendant la session du client n'est prise en compte qu'au
   * prochain chargement de page (comportement acceptable en v1 : le
   * serveur reste de toute façon la seule autorité au moment de
   * `create_order`, quel que soit ce que cet état local affiche).
   */
  const [cgvInfo, setCgvInfo] = useState<PublicCgv | null>(null);
  const [cgvAccepted, setCgvAccepted] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getRestaurantPublicCgv(restaurant.slug)
      .then((info) => {
        if (!cancelled) setCgvInfo(info);
      })
      .catch(() => {
        // Échec de résolution (réseau, etc.) -- repli sur le
        // comportement pré-lot (aucune case affichée), jamais un
        // blocage du checkout à cause d'une info non critique pour
        // l'affichage : le serveur reste l'unique autorité à
        // create_order de toute façon.
        if (!cancelled) setCgvInfo(null);
      });
    return () => {
      cancelled = true;
    };
  }, [restaurant.slug]);

  /**
   * MERCHANT CUSTOMER COMMUNICATIONS v1 — surcharges de texte du
   * commerçant, lues UNE fois par établissement.
   *
   * Clé d'effet `restaurant.id` et NON `restaurant.slug` : la
   * projection publique est indexée par identifiant, et c'est lui qui
   * porte l'isolation multi-tenant (un seul établissement par appel).
   *
   * Échec = objet VIDE, jamais une exception remontée : la vitrine rend
   * alors exactement les formulations d'avant ce lot. `cancelled`
   * empêche qu'une réponse tardive d'un établissement précédent
   * n'écrase les textes de l'établissement courant.
   */
  useEffect(() => {
    let cancelled = false;
    setCommunicationTexts({});
    setOrderHelpTranslations([]);
    Promise.all([
      getPublicCommunicationTexts(restaurant.id),
      getPublicOrderHelpTexts(restaurant.id),
    ]).then(([texts, helpTranslations]) => {
      if (!cancelled) {
        setCommunicationTexts(texts);
        setOrderHelpTranslations(helpTranslations);
      }
    }).catch(() => {
      if (!cancelled) {
        setCommunicationTexts({});
        setOrderHelpTranslations([]);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [restaurant.id]);
  /**
   * CUSTOMER CHECKOUT — CLIENT / COMPANY INVOICE REQUEST v1.2 (FERME
   * "SILENT INVOICE LOSS"). Non-null UNIQUEMENT lorsqu'une commande a
   * été créée avec succès MAIS que la persistance de la demande de
   * facture a échoué -- permet une NOUVELLE tentative de la demande
   * de facture SEULE, réutilisant orderId/publicToken existants,
   * SANS jamais rappeler create_order (mandat, littéral : "It must
   * NOT call create_order again"). `null` = aucune reprise en attente
   * (chemin normal, wantsInvoice=false OU persistance déjà réussie).
   */
  /**
   * CUSTOMER CHECKOUT — CLIENT / COMPANY INVOICE REQUEST v1.3 (FERME
   * Cat Woman INVOICE-V12-RETRY-STATE-01, HIGH). v1.2 ne gelait que
   * `CreatedOrder` -- si le client modifiait quantités/note/contexte/
   * champs de facture PENDANT qu'une reprise était en attente, la
   * reprise réussie reconstruisait WhatsApp/confirmation depuis
   * L'ÉTAT COURANT (mutable) plutôt que l'état EXACT au moment où la
   * commande a été créée -- risque de divergence "commande persistée
   * != résumé affiché au client". Corrigé : un INSTANTANÉ COMPLET et
   * IMMUABLE de LA COMMANDE (jamais de la demande de facture
   * elle-même) est gelé au moment précis où `create_order` réussit --
   * `completeOrderFlow` n'utilise JAMAIS l'état React mutable courant
   * pour le panier/contexte/note pendant qu'une reprise est en
   * attente, UNIQUEMENT ce snapshot.
   *
   * CORRECTIF v1.4 (Cat Woman INVOICE-V13-RETRY-CORRECTION-01, HIGH) :
   * `frozenInvoiceRequest` a été RETIRÉ de cet instantané. v1.3 gelait
   * À TORT la charge utile de facture REJETÉE elle-même -- toute
   * reprise renvoyait alors indéfiniment les MÊMES données rejetées,
   * rendant la récupération structurellement IMPOSSIBLE si l'échec
   * provenait d'une donnée de facture invalide (ex. dépassement de
   * longueur). Seule LA COMMANDE (panier, contexte, note, réponse
   * monétaire) reste immuable -- la demande de facture, elle, DOIT
   * rester corrigible : la reprise utilise TOUJOURS `invoiceRequest`
   * COURANT (mutable), validé à nouveau juste avant l'appel réseau.
   */
  interface PendingInvoiceCompletion {
    order: CreatedOrder;
    frozenLines: CartEntry[];
    frozenOrderContext: OrderContext;
    frozenNote: string;
  }
  const [pendingInvoiceCompletion, setPendingInvoiceCompletion] = useState<PendingInvoiceCompletion | null>(null);
  const [invoiceRequestError, setInvoiceRequestError] = useState<string | null>(null);
  const [isRetryingInvoice, setIsRetryingInvoice] = useState(false);

  /**
   * PAYMENT P4-A -- PAIEMENT EN LIGNE (Monetico) APRÈS create_order.
   *
   * La commande est DÉJÀ créée quand ce flux commence ; ce composant ne
   * décide ni si le paiement est requis (serveur : configuration
   * prestataire de l'établissement), ni le montant, ni les URLs. Il
   * appelle la route de paiement et traite CHAQUE réponse :
   *   - not_needed       -> parcours historique (completeOrderFlow) ;
   *   - ready            -> formulaire signé rejoué tel quel vers Monetico
   *                         (le navigateur quitte la boutique ; la
   *                         confirmation se fait sur les pages de retour,
   *                         à partir du statut lu CÔTÉ SERVEUR) ;
   *   - billing_required -> dialogue d'adresse de facturation, puis
   *                         nouvel appel AVEC l'adresse (même commande) ;
   *   - billing_invalid  -> erreur dans le dialogue, saisie conservée ;
   *   - unavailable      -> la commande existe mais n'a pas pu être mise
   *                         en paiement : reprise CIBLÉE (même commande,
   *                         jamais une nouvelle création).
   * `pendingPayment` conserve TOUT ce qu'il faut pour terminer ou
   * reprendre sans recréer de commande.
   */
  interface PendingPayment extends PendingInvoiceCompletion {
    invoiceRequested: boolean;
    // Adresse exacte dont l'enregistrement de facture a réussi pour CETTE
    // commande ; conservée pour les reprises, jamais relue dans l'état mutable.
    invoiceBilling?: InvoicePaymentBilling;
  }
  const [pendingPayment, setPendingPayment] = useState<PendingPayment | null>(null);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [isRetryingPayment, setIsRetryingPayment] = useState(false);
  const [billingPromptOpen, setBillingPromptOpen] = useState(false);
  const [billingError, setBillingError] = useState<string | null>(null);
  const [billingBusy, setBillingBusy] = useState(false);
  const [confirmedNumber, setConfirmedNumber] = useState<number | null>(null);
  const savedPickupInvoiceBilling = pendingPayment?.frozenOrderContext.mode === "pickup"
    ? pendingPayment.invoiceBilling : undefined;

  const activeCategory = restaurant.categories.find(
    (c) => c.id === activeCategoryId
  );

  // P1 CUSTOMER COLLECTIONS BY TAGS -- collections déjà restreintes au
  // modèle public par le service, re-restreintes ici aux produits
  // AFFICHÉS (défense en profondeur : un identifiant inconnu n'expose
  // rien, une collection sans produit affiché disparaît). Une collection
  // inconnue ne sélectionne rien (fail closed), et ses produits sont
  // repris des catégories publiques affichées (mêmes objets que la
  // navigation normale : panier, options et badges inchangés).
  const collections = useMemo(
    () =>
      buildCustomerCollections(
        restaurant.collections ?? [],
        new Set(restaurant.categories.flatMap((c) => c.menu_items.map((i) => i.id)))
      ).map((collection) => ({
        ...collection,
        label: translatedTagLabel(collection.id, collection.label, lang, restaurant.config.source_language ?? "fr", restaurant.customerTagTranslations),
      })),
    [restaurant.collections, restaurant.categories, restaurant.config.source_language, restaurant.customerTagTranslations, lang]
  );
  const activeCollection =
    activeCollectionId === null
      ? null
      : (collections.find((c) => c.id === activeCollectionId) ?? null);
  const activeCollectionItems = useMemo(
    () => selectCollectionItems(restaurant.categories, activeCollection),
    [restaurant.categories, activeCollection]
  );

  // RECHERCHE DE PRODUITS (issue #169, PR #201).
  // Portée : le catalogue de l'établissement AFFICHÉ (`restaurant.categories`),
  // jamais autre chose. La requête est rattachée à l'identifiant de
  // l'établissement ET RÉINITIALISÉE dès que celui-ci change : si MenuView est
  // réutilisé pour un autre établissement sans démontage, la saisie de l'ancien
  // ne s'applique pas au nouveau et ne revient pas non plus au retour sur
  // l'ancien (séquence A -> B -> A). La réinitialisation est faite PENDANT le
  // rendu (mise à jour d'état autorisée par React pour dériver un état d'une
  // prop) : aucun rendu intermédiaire ne peint la saisie de l'autre
  // établissement. La valeur différée est rattachée à l'établissement de la
  // même façon, pour qu'un retard de rendu ne ressorte jamais la requête de
  // l'ancien établissement sur le nouveau.
  // Quand une recherche est active elle est GLOBALE (toutes les catégories) et
  // prime sur catégorie, sous-catégorie et collection, dont les sélections ne sont
  // ni lues ni réécrites : effacer la recherche ramène exactement la vue d'avant.
  // Le panier est un état indépendant : il n'est jamais touché.
  const [searchState, setSearchState] = useState({
    restaurantId: restaurant.id,
    query: "",
    pages: 1,
  });
  if (searchState.restaurantId !== restaurant.id) {
    setSearchState({ restaurantId: restaurant.id, query: "", pages: 1 });
  }
  const searchQuery = searchState.restaurantId === restaurant.id ? searchState.query : "";
  function setSearchQuery(query: string) {
    setSearchState({ restaurantId: restaurant.id, query, pages: 1 });
  }
  function showMoreSearchResults() {
    setSearchState({ restaurantId: restaurant.id, query: searchQuery, pages: searchState.pages + 1 });
  }
  const searchSourceLanguage = (restaurant.config.source_language ?? "fr") as Lang;
  const searchIndex = useMemo(
    () => buildProductSearchIndex(restaurant.categories, lang, searchSourceLanguage),
    [restaurant.categories, lang, searchSourceLanguage]
  );
  const searchEnabled = searchIndex.length >= PRODUCT_SEARCH_MIN_ITEMS;
  const deferredSearch = useDeferredValue(searchState);
  const deferredForThisRestaurant = deferredSearch.restaurantId === restaurant.id;
  const deferredSearchQuery = deferredForThisRestaurant ? deferredSearch.query : "";
  const searchPages = deferredForThisRestaurant ? deferredSearch.pages : 1;
  // La valeur différée garde la frappe fluide sur un grand catalogue, mais ne doit
  // JAMAIS retarder le retour à la vue normale : dès que la saisie courante est vide
  // (effacement, changement d'établissement, choix d'une catégorie), les résultats
  // disparaissent au rendu même, sans attendre le rattrapage de la valeur différée.
  // Tant que le rattrapage n'est pas fait, la section de résultats est marquée occupée.
  const searchActive = productSearchTokens(searchQuery).length > 0;
  const searchPending = searchQuery !== deferredSearchQuery;
  const searchResult = useMemo(
    () =>
      searchEnabled && searchActive
        ? searchProducts(
            restaurant.categories,
            searchIndex,
            deferredSearchQuery,
            searchPages * PRODUCT_SEARCH_PAGE_SIZE
          )
        : null,
    [searchEnabled, searchActive, restaurant.categories, searchIndex, deferredSearchQuery, searchPages]
  );

  // CATALOGUE / SUBCATEGORIES v1 -- segmente les produits de la
  // catégorie active en groupes consécutifs (produits directs, puis
  // chaque sous-catégorie) pour insérer un sous-titre visuel SANS
  // changer la liste plate consommée par le panier/les options
  // (toujours indexés par item.id, inchangé). Un seul groupe
  // `subcategoryId: null` pour un commerçant sans sous-catégorie --
  // rendu strictement identique au comportement historique.
  const activeCategoryItemGroups = useMemo(
    () => groupMenuItemsBySubcategory(activeCategory?.menu_items ?? []),
    [activeCategory]
  );

  // CUSTOMER MENU / SUBCATEGORY FILTER v1 -- options de la barre de
  // filtre + application du filtre sélectionné, via les fonctions
  // PURES de lib/catalogue-subcategory-grouping.ts (testables sans
  // rendu DOM ; voir tests/v169-*).
  // TRANSLATIONS MANAGEMENT v2 -- l'intitulé d'une sous-catégorie suit
  // désormais la langue du client, avec EXACTEMENT les mêmes règles de
  // repli que les catégories/produits (tSubcategoryName ->
  // resolveTranslatedField). Le filtre lui-même reste inchangé : mêmes
  // options, même ordre, sélection toujours par `id` -- jamais par le
  // libellé affiché, qui peut varier avec la langue.
  const subcategorySourceLanguage = restaurant.config.source_language ?? "fr";
  const subcategoryFilterOptions = useMemo(
    () =>
      translateSubcategoryFilterOptions(
        deriveSubcategoryFilterOptions(activeCategoryItemGroups),
        activeCategoryItemGroups,
        (group) =>
          tSubcategoryName(
            {
              name: group.subcategoryName ?? "",
              name_hash: group.subcategoryNameHash,
              translations: group.subcategoryTranslations,
            },
            lang,
            subcategorySourceLanguage as Lang
          )
      ),
    [activeCategoryItemGroups, lang, subcategorySourceLanguage]
  );
  const visibleCategoryItemGroups = useMemo(
    () => filterMenuItemGroupsBySubcategory(activeCategoryItemGroups, activeSubcategoryId),
    [activeCategoryItemGroups, activeSubcategoryId]
  );

  // LOT 02 -- STICKY SUBCATEGORIES : barre de filtre collée uniquement
  // si la catégorie active a PLUSIEURS sous-catégories réelles ET si sa
  // liste est réellement plus haute que l'écran (voir
  // shouldStickSubcategoryFilter). Sinon : rendu historique inchangé.
  //
  // Mesure synchrone avant peinture (useLayoutEffect) de la liste NON
  // filtrée uniquement : tant qu'une sous-catégorie est choisie, la
  // dernière mesure "Tous" est conservée -- filtrer ne fait jamais
  // basculer la barre. Re-mesure au redimensionnement / rotation via un
  // unique écouteur "resize", retiré au nettoyage de l'effet.
  const subcategoryFilterNavRef = useRef<HTMLElement>(null);
  const catalogueListRef = useRef<HTMLDivElement>(null);
  const [stickySubcategoryFilter, setStickySubcategoryFilter] = useState(false);
  const subcategoryCount = subcategoryFilterOptions.length;

  useLayoutEffect(() => {
    if (subcategoryCount < 2) {
      setStickySubcategoryFilter(false);
      return;
    }
    if (activeSubcategoryId !== null) return;
    function measure() {
      const list = catalogueListRef.current;
      if (!list) return;
      setStickySubcategoryFilter(
        shouldStickSubcategoryFilter({
          subcategoryCount,
          catalogueHeight: list.getBoundingClientRect().height,
          viewportHeight: window.innerHeight,
        })
      );
    }
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [activeCategoryItemGroups, subcategoryCount, activeSubcategoryId]);

  // Un élément focalisé au clavier dans la liste (carte, bouton +/−,
  // bouton (i)) ne doit jamais rester masqué sous la barre collée :
  // correction synchrone sur l'événement focus (bouillonnant en React),
  // aucun observer ni écouteur global à nettoyer. Focus CLAVIER
  // uniquement (:focus-visible, heuristique native du navigateur) : un
  // clic/tap sur un élément partiellement masqué ne fait jamais sauter
  // la page. Navigateur sans :focus-visible : correction conservée.
  function handleCatalogueFocus(event: React.FocusEvent<HTMLElement>) {
    if (!stickySubcategoryFilter) return;
    const nav = subcategoryFilterNavRef.current;
    if (!nav) return;
    const target = event.target as HTMLElement;
    try {
      if (!target.matches(":focus-visible")) return;
    } catch {
      // Sélecteur non supporté : on garde la correction clavier.
    }
    const delta = stickyFocusScrollDelta(
      target.getBoundingClientRect().top,
      nav.getBoundingClientRect().bottom
    );
    if (delta !== 0) window.scrollBy(0, delta);
  }

  const isInlineOptions = settings.optionsDisplay === "inline";

  /** Quantités par goût pour un produit donné (affichage sur la carte). */
  function countsFor(item: MenuItem): Record<string, number> {
    return optionCountsForItem(cart, item.id);
  }

  /** Ajout/retrait direct d'un goût depuis la carte produit. */
  function handleInlineChange(item: MenuItem, choice: MenuItem, delta: number) {
    if (delta > 0 && (isSoldOut(item) || isSoldOut(choice))) return;
    const group = getOptionGroup(restaurant.slug, item);
    setCart((c) =>
      addToCart(c, {
        item,
        quantity: delta,
        option: choice,
        optionKind: group?.title.includes("goût") ? "flavor" : "pastry",
      })
    );
  }

  const lines = useMemo(() => cartLines(cart), [cart]);
  // OPTION « MISE SOUS VIDE » (AUD190-01/02) -- proposée seulement si le panier contient un
  // article éligible ET hors service sur place ; le choix est RÉINITIALISÉ dès qu'elle
  // cesse d'être proposée (voir useVacuumPackingChoice), jamais seulement masqué.
  const vacuumPackingAvailable =
    serviceMode !== "table" && cartHasVacuumPackable(lines, restaurant.categories);
  const [vacuumPacking, setVacuumPacking] = useVacuumPackingChoice(vacuumPackingAvailable);

  const totalCount = lines.reduce((sum, l) => sum + l.quantity, 0);
  // PROMO-A v1 (R8) : sous-total APRÈS promotions produit (montants du serveur) ; c'est lui que
  // reçoit l'aperçu des frais de livraison, comme `create_order` le fait côté serveur.
  const totalPrice = cartSubtotal(lines, promotions, serviceMode);

  /**
   * PRODUCT SERVICE MODES v1 (issue #11, décision CIO) -- un mode déjà
   * CHOISI qui devient bloqué par le panier (ex. le client ajoute, une
   * fois "Livraison" déjà sélectionné, un produit restreint au retrait)
   * ne doit jamais rester silencieusement sélectionné : `orderContext`/
   * `canSubmit` plus bas n'ont aucune connaissance du contenu du panier,
   * donc sans ce garde-fou une commande resterait "prête à partir" pour
   * un mode que create_order (serveur) rejetterait de toute façon.
   *
   * Effet SÉPARÉ de celui ci-dessus (disponibilité établissement) --
   * jamais fusionné avec lui : celui-ci réagit à un changement de
   * PANIER (déclencheur local, fréquent), l'autre à un changement de
   * CATALOGUE établissement (déclencheur serveur, rare) ; les fusionner
   * risquerait de faire réagir l'un aux dépendances de l'autre.
   *
   * Ne touche QUE `serviceMode` -- jamais le panier lui-même (aucun
   * retrait d'article, aucun scindage, mandat CIO "keep all items") ni
   * les coordonnées déjà saisies (`customer`/`tableNumber`/`note`) :
   * un mode encore disponible pour ce panier (ex. "Retrait") reste
   * réutilisable tel quel si le client le choisit ensuite. La rangée
   * "howToReceive" (CartPanel.tsx) affiche déjà, en continu, le motif
   * exact (produits bloquants nommés) -- ce garde-fou ne fait que
   * réinitialiser le CHOIX devenu invalide, jamais expliquer pourquoi
   * (déjà fait ailleurs).
   */
  useEffect(() => {
    if (serviceMode === null) return;
    const blocked = blockingItemsByMode(lines.map((l) => l.item));
    if (blocked[serviceMode]) {
      setServiceMode(null);
    }
  }, [lines, serviceMode]);

  /**
   * Clic "Ajouter" ou "+" sur une carte du menu.
   * Produit à options : ouvre la fenêtre de choix, sans rien ajouter
   * au panier avant confirmation.
   */
  function handleAdd(item: MenuItem) {
    // Issue #200 : un produit en rupture n'entre jamais au panier.
    if (isSoldOut(item)) return;
    const group = getOptionGroup(restaurant.slug, item);
    if (group) {
      setChoiceItem(item);
      setChoiceGroup(group);
      setChoiceQuantity(1);
    } else {
      setCart((c) => addToCart(c, { item, quantity: 1 }));
    }
  }

  /** Clic "−" : retire une unité, et le produit s'il n'en reste plus. */
  function handleRemove(item: MenuItem) {
    setCart((c) => decrementItem(c, item.id));
  }

  /**
   * Confirmation de la répartition : une ligne de panier par goût
   * retenu, ce qui laisse le client ajuster chaque goût séparément.
   */
  function handleChoiceConfirm(
    distribution: { choice: MenuItem; quantity: number }[]
  ) {
    if (!choiceItem || !choiceGroup || isSoldOut(choiceItem)) return;
    const kind = choiceGroup.title.includes("goût") ? "flavor" : "pastry";
    setCart((c) => {
      let next = c;
      for (const { choice, quantity } of distribution) {
        next = addToCart(next, {
          item: choiceItem,
          quantity,
          option: choice,
          optionKind: kind,
        });
      }
      return next;
    });
    setChoiceItem(null);
    setChoiceGroup(null);
  }

  function closeChoice() {
    setChoiceItem(null);
    setChoiceGroup(null);
  }

  /** Quantité affichée sur une carte (toutes variantes confondues). */
  function quantityFor(item: MenuItem): number {
    return quantityForItem(cart, item.id);
  }

  /** Carte produit -- rendu IDENTIQUE en navigation normale et en mode
   *  collection (P1 CUSTOMER COLLECTIONS BY TAGS). */
  function renderMenuItem(item: MenuItem) {
    const group = getOptionGroup(restaurant.slug, item);
    const inline = isInlineOptions && group !== null;
    const translatedTags = item.customer_tags?.map((label) => {
      const tag = restaurant.collections?.find((collection) =>
        collection.label === label && collection.menuItemIds.includes(item.id)
      );
      return tag ? translatedTagLabel(tag.id, label, lang, restaurant.config.source_language ?? "fr", restaurant.customerTagTranslations) : label;
    });
    return (
      <MenuItemCard
        key={item.id}
        item={translatedTags ? { ...item, customer_tags: translatedTags } : item}
        currency={restaurant.config.currency}
        quantity={quantityFor(item)}
        requiresChoice={group !== null}
        inlineChoices={
          inline ? getChoices(restaurant, group!) : undefined
        }
        inlineCounts={inline ? countsFor(item) : undefined}
        onAdd={() => handleAdd(item)}
        onRemove={() => handleRemove(item)}
        variant={menuVariant}
        promo={promotionFor(promotions, item.id, serviceMode)}
        onChangeChoice={
          inline
            ? (choice, delta) =>
                handleInlineChange(item, choice, delta)
            : undefined
        }
      />
    );
  }

  /**
   * Éligibilité à la livraison : code postal saisi + montant du
   * panier (totalCount -- QUANTITÉ TOTALE d'articles, somme des
   * quantités de chaque ligne de panier, voir la définition de
   * `totalCount` ci-dessus ; PAS le nombre de lignes/produits
   * distincts -- même grandeur déjà transmise à getDeliveryStatus/
   * getDeliveryStatusFromPublicInfo avant ce lot, donc déjà le bon
   * contrat pour le résolveur fulfillment interne/resolveActiveDeliveryStatus,
   * aucune redéfinition nécessaire ici, mission §11).
   *
   * FULFILLMENT ROUTING LOT C — ACTIVE FRONTEND RUNTIME ROUTING :
   * resolveActiveDeliveryStatus (lib/delivery.ts) est le PONT DE
   * MIGRATION unique (mission §3/§10) -- selon l'état RÉEL des règles
   * publiques de fulfillment (fulfillmentRulesState ci-dessus) :
   *   - règles positivement vides -> chemin legacy
   *     (getDeliveryStatusFromPublicInfo), comportement IDENTIQUE à
   *     celui déjà en production avant ce lot (Sanaa non-régression,
   *     mission §2/§18/§29) ;
   *   - règles positivement non vides -> nouveau moteur
   *     (le résolveur fulfillment interne, lib/delivery.ts), EXCLUSIVEMENT ;
   *   - loading/error -> état sûr non éligible, jamais confondu avec
   *     l'un ou l'autre cas ci-dessus (mission §7/§28).
   * `deliveryStatus` reste du type DeliveryStatus (INCHANGÉ) : ni
   * FulfillmentSelector.tsx ni CartPanel.tsx n'ont besoin d'être
   * modifiés par ce lot (mission §32), les deux moteurs produisent la
   * MÊME forme de résultat via deliveryStatusFromFulfillmentResult
   * (lib/delivery.ts). */
  const deliveryStatus = useMemo(
    () =>
      resolveActiveDeliveryStatus(
        fulfillmentRulesState,
        publicDeliveryInfo,
        customer.postalCode,
        totalCount,
        totalPrice
      ).status,
    [fulfillmentRulesState, publicDeliveryInfo, customer.postalCode, totalCount, totalPrice]
  );

  const deliveryCustomerNotice = useMemo(
    () =>
      resolveDeliveryCustomerNotice(
        serviceMode,
        saleModesData ?? [],
        deliveryStatus,
        fulfillmentRulesState.status === "loaded" &&
          fulfillmentRulesState.rules.length > 0,
        // TRANSLATIONS MANAGEMENT v2 -- le texte client configuré par le
        // commerçant suit la langue du visiteur (mêmes règles de repli
        // que le reste du contenu marchand). Les libellés d'INTERFACE de
        // la popup restent, eux, dans les dictionnaires Scanym.
        { lang, sourceLanguage: (restaurant.config.source_language ?? "fr") as Lang }
      ),
    [serviceMode, saleModesData, deliveryStatus, fulfillmentRulesState, lang, restaurant.config.source_language]
  );

  /*
   * Le mode livraison reste sélectionné pendant la saisie, même si
   * l'adresse est encore incomplète, hors zone ou sous le minimum.
   * `orderContext` bloque déjà l'envoi tant que `deliveryStatus`
   * n'est pas éligible. Revenir automatiquement au retrait ferait
   * disparaître les champs nécessaires pour corriger la situation.
   */

  /**
   * LOT 2B.4a.2 — rendu dynamique : liste ordonnée d'éléments
   * d'affichage (champs isolés + groupes one_of fusionnés), dérivée
   * des exigences génériques réellement résolues pour ce
   * restaurant/mode -- transmise telle quelle à FulfillmentSelector
   * (via CartPanel), qui ne connaît plus aucun nom de champ codé en
   * dur par mode de vente.
   */
  const displayItems = useMemo(
    () => buildFieldRequirementDisplayItems(fieldRequirements),
    [fieldRequirements]
  );

  /**
   * Données client au format générique (CustomerData, LOT 2B.1),
   * dérivées de l'état CustomerInfo existant -- traduction locale à
   * ce composant, jamais un second état parallèle. "delivery_address"
   * (contrat documenté dans lib/sale-modes-types.ts) n'est composé
   * que si les 3 sous-champs UI sont TOUS non vides : une adresse
   * partiellement saisie doit rester "manquante" pour
   * validateCustomerData() ci-dessous, jamais considérée comme
   * présente sur la seule foi d'un fragment (ex. la rue seule) --
   * formatAddress() seule ne garantirait pas cette garantie (elle
   * produirait ", " même à vide, une chaîne non vide après trim).
   */
  const customerData: CustomerData = useMemo(
    () => ({
      customer_name: customer.name,
      // CUSTOMER FOLLOW-UP + TRACKING EMAIL v1 -- exposés au validateur
      // générique exactement comme les autres champs backend. Si le
      // résolveur ne les retourne pas pour ce mode (table,
      // click_collect, room_service), ils sont simplement ignorés par
      // validateCustomerData() -- aucun mode non suivi n'est affecté.
      // `?? ""` : ces deux clés sont optionnelles dans CustomerInfo
      // (lib/customer.ts) ; CustomerData est un Record<string, string>
      // où "non saisi" s'écrit "". validateCustomerData() applique
      // alors sa règle habituelle de présence, sans cas particulier.
      first_name: customer.firstName ?? "",
      last_name: customer.lastName ?? "",
      phone: customer.phone,
      email: customer.email,
      delivery_address:
        customer.street.trim() !== "" &&
        customer.postalCode.trim() !== "" &&
        customer.city.trim() !== ""
          ? formatAddress(customer)
          : "",
    }),
    [customer]
  );

  /** Validation générique de présence (required/one_of), LOT 2B.1 --
   *  jamais de logique de validation dupliquée ici. */
  const { missingRequired, unsatisfiedGroups } = useMemo(
    () => validateCustomerData(fieldRequirements, customerData),
    [fieldRequirements, customerData]
  );

  /** Cas spécial "delivery_address" (voir commentaire dédié dans
   *  lib/sale-modes-types.ts) : ses 3 sous-champs UI restent validés
   *  par getCustomerErrors() (inchangée) -- jamais par
   *  fieldRequirementFormatErrors() (qui l'ignore explicitement).
   *  Vérifiés uniquement si "delivery_address" apparaît réellement
   *  dans les exigences résolues pour ce mode, et seulement si requis
   *  (ou si un sous-champ a déjà été saisi pour un champ optionnel --
   *  jamais d'erreur sur une adresse optionnelle restée entièrement
   *  vide, même règle que pour tout autre champ optionnel). */
  const addressRequirement = fieldRequirements.find(
    (r) => r.field === "delivery_address"
  );
  const addressAnySubfieldFilled =
    customer.street.trim() !== "" ||
    customer.postalCode.trim() !== "" ||
    customer.city.trim() !== "";
  const addressFieldsToCheck: (keyof CustomerInfo)[] =
    !addressRequirement ||
    (addressRequirement.requirement === "optional" && !addressAnySubfieldFilled)
      ? []
      : ["street", "postalCode", "city"];

  // DELIVERY COUNTRY SCOPE v1.1 (DCS-COUNTRY-UI-02) -- entrée de
  // validation dérivée du pays résolu. Ses trois valeurs sont des
  // DÉPENDANCES du mémo ci-dessous : changer de pays (FR -> BE, BE ->
  // FR) revalide immédiatement le code postal déjà saisi. En v1, le
  // mémo ne dépendait pas du pays : la validation restait celle du pays
  // précédent tant que le client ne retouchait pas le formulaire.
  const countryValidation = countryValidationInput(serviceMode === "delivery", deliveryCountry);
  const customerErrors = useMemo(
    () => ({
      ...fieldRequirementFormatErrors(displayItems, customer),
      // DELIVERY COUNTRY SCOPE v1 -- les motifs viennent du pays
      // résolu (L1), jamais d'une hypothèse française.
      ...getCustomerErrors(customer, addressFieldsToCheck, {
        postalCodePattern: countryValidation.postalCodePattern,
        phonePattern: countryValidation.phonePattern,
        deliveryCountryMissing: countryValidation.countryMissing,
        postalCodeErrorKey: countryValidation.postalCodeErrorKey,
        // ADDRESS UX v1 -- incohérence CP/ville positivement détectée
        // (fail-open si aucune résolution n'est disponible pour ce CP,
        // voir cityMatchesCandidates).
        cityCandidates: currentPostcodeCities,
      }),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      displayItems,
      customer,
      addressRequirement,
      addressAnySubfieldFilled,
      countryValidation.postalCodePattern,
      countryValidation.phonePattern,
      countryValidation.countryMissing,
      countryValidation.postalCodeErrorKey,
      currentPostcodeCities,
    ]
  );
  const customerFormatValid = Object.keys(customerErrors).length === 0;

  /** CUSTOMER CHECKOUT — CLIENT / COMPANY INVOICE REQUEST v1.1.
   *  Validée UNIQUEMENT lorsque `wantsInvoice` est vrai (mandat,
   *  littéral : "If NO: preserve current checkout") -- une commande
   *  sans demande de facture n'est JAMAIS bloquée par ce contrat. */
  const invoiceRequestErrors = useMemo(
    () =>
      invoiceRequest.wantsInvoice
        ? // v2.1 (CBP-01) -- le repli est fourni pour que la limite de
          // stockage du nom de contact soit vérifiée sur le nom
          // RÉELLEMENT transmis, jamais sur une composition partielle.
          getInvoiceRequestErrors(invoiceRequest, customer)
        : {},
    // `customer` entre dans le calcul depuis v2.1 : il DOIT figurer
    // dans les dépendances, sinon la validation du nom final se
    // figerait sur un prénom/nom de commande périmé.
    [invoiceRequest, customer]
  );
  const invoiceRequestValid =
    !invoiceRequest.wantsInvoice || !hasInvoiceRequestErrors(invoiceRequest, customer);

  /** Contrat fail-closed (section 11, LOT 2B.4a.1) appliqué ICI pour
   *  la première fois par un formulaire actif : tant que
   *  fieldRequirementsReady est false (loading/error), customerValid
   *  reste false, quel que soit l'état de saisie -- jamais de
   *  soumission tentée sur des exigences non résolues. Le mode
   *  "table" n'est jamais concerné par ce booléen (voir orderContext
   *  ci-dessous, chemin "table" totalement indépendant). */
  const customerValid =
    fieldRequirementsReady &&
    missingRequired.length === 0 &&
    unsatisfiedGroups.length === 0 &&
    customerFormatValid &&
    // DELIVERY COUNTRY SCOPE v1.1 -- livraison sans pays résolu :
    // jamais de soumission, même si aucun champ d'adresse n'est vérifié.
    !countryValidation.countryMissing;

  /** Contexte de commande complet, ou null si le client n'a pas fini. */
  const orderContext: OrderContext | null = useMemo(() => {
    if (serviceMode === "table") {
      return tableNumber !== null ? { mode: "table", tableNumber } : null;
    }
    if (!customerValid) return null;
    if (serviceMode === "pickup") return { mode: "pickup", customer };
    if (serviceMode === "delivery" && deliveryStatus.eligible) {
      return {
        mode: "delivery",
        // Ajustement type-safe (LOT 2B.2 -- L2B2-01, mis à jour LOT
        // 2B.3) : DeliveryZone.label est string | null. Depuis la
        // bascule runtime LOT 2B.3, ce chemin est désormais alimenté
        // par le NOUVEAU résolveur public (getDeliveryStatusFromPublicInfo),
        // où label PEUT réellement être null (delivery_area_label de
        // la RPC) -- ce repli n'est donc plus seulement défensif,
        // il couvre un cas réel. Le WhatsApp reçoit alors une zone
        // vide plutôt que "null" littéral, jamais un texte inventé.
        zoneLabel: deliveryStatus.zone!.label ?? "",
        customer,
      };
    }
    return null;
  }, [settings, tableNumber, serviceMode, deliveryStatus, customer, customerValid]);

  /**
   * CSDJ-2 / #158 -- LECTURE SERVEUR des dates et créneaux du checkout.
   * Retrait : toujours. Livraison : dès qu'un code postal valide désigne
   * la règle. Table : jamais (aucune planification en salle). Le client
   * ne calcule rien : il choisit parmi ce que le serveur propose, et
   * `create_order` revalide.
   */
  const scheduleModeCode: "pickup" | "delivery" | null =
    serviceMode === "pickup"
      ? "pickup"
      : serviceMode === "delivery" &&
          isValidPostalCodeFor(deliveryCountry, customer.postalCode)
        ? "delivery"
        : null;
  const {
    state: scheduleState,
    scope: scheduleScope,
    refetch: refetchSchedule,
  } = useCheckoutSchedule({
    restaurantId: lines.length > 0 ? restaurant.id : null,
    modeCode: scheduleModeCode,
    postalCode: customer.postalCode,
    totalCount,
    subtotal: totalPrice,
  });

  // Jamais de sélection fantôme. Issue #170 (P2) : un choix n'est conservé que
  // pour la portée STRICTEMENT identique à celle où il a été fait (même mode,
  // même code postal, même panier de livraison) ET si le serveur le propose
  // encore ; toute autre portée le VIDE (date comprise) -- même si la nouvelle
  // règle propose la même date ou réutilise la même clé de créneau.
  useEffect(() => {
    if (scheduleState.status === "ready") {
      setScheduleChoice((prev) =>
        reconcileScopedSelection(scheduleState.view, prev, scheduleState.scope)
      );
    } else if (scheduleState.status === "idle") {
      setScheduleChoice(EMPTY_SCOPED_SCHEDULE_SELECTION);
      setScheduleNotice(null);
    } else {
      // lecture en cours / en échec : on garde le choix seulement si la
      // portée n'a pas changé (relecture), sinon il est abandonné tout de suite.
      setScheduleChoice((prev) =>
        prev.scope === scheduleState.scope ? prev : EMPTY_SCOPED_SCHEDULE_SELECTION
      );
    }
  }, [scheduleState]);
  // Sélection VALABLE À CE RENDU (dérivée : aucun rendu ne voit le choix d'une autre portée).
  const scheduleSelection: ScheduleSelection = selectionInScope(scheduleChoice, scheduleScope);

  /**
   * Le calendrier laisse-t-il partir la commande ? FAIL-CLOSED (audit de la
   * PR #160) : tant que l'état du calendrier est INCONNU, rien ne part.
   *  - lecture en cours : non (on ne sait pas encore si une date est exigée) ;
   *  - lecture en échec : NON -- l'écran le dit et propose de réessayer ;
   *  - réponse vide / invalide / au statut inconnu : NON (classée
   *    `unreadable` par le modèle, même chemin « Réessayer ») ;
   *  - lecture réussie : selon l'exigence du serveur (voir model.ts) ;
   *  - `idle` (table, ou livraison sans code postal valide) : rien à lire.
   */
  const scheduleOk =
    scheduleState.status === "ready"
      ? scheduleAllowsSubmit(scheduleState.view, scheduleSelection)
      : scheduleState.status === "idle";

  /** La commande est prête à partir (le lien est construit après coup). */
  const canSubmit =
    lines.length > 0 && orderContext !== null && invoiceRequestValid && scheduleOk;

  /** Indication affichée à la place du bouton quand SEUL le calendrier manque. */
  const scheduleHint: string | null =
    lines.length > 0 && orderContext !== null && invoiceRequestValid && !scheduleOk
      ? translate(lang, scheduleHintKey(scheduleState))
      : null;

  /**
   * Clic sur "Envoyer la commande".
   *
   * Ordre volontaire : la commande est d'abord enregistrée en base,
   * puis seulement WhatsApp est ouvert avec le numéro obtenu. En cas
   * d'échec, le panier est conservé intact et aucune confirmation
   * n'est affichée.
   */
  /**
   * Construit la charge utile de la demande de facture -- factorisée
   * pour être IDENTIQUE entre la première tentative et une reprise
   * (mandat : "The retry must use the existing orderId + publicToken").
   * Accepte `info` en PARAMÈTRE EXPLICITE (jamais une fermeture sur
   * `invoiceRequest` mutable) -- v1.3, FERME Cat Woman
   * INVOICE-V12-RETRY-STATE-01 : une reprise DOIT utiliser les champs
   * de facture GELÉS au moment de la création de la commande, jamais
   * une valeur modifiée entre-temps par le client.
   */
  function buildInvoicePayload(orderId: string, publicToken: string, info: InvoiceRequestInfo) {
    return {
      orderId,
      publicToken,
      invoiceType: info.invoiceType,
      addressLine1: info.addressLine1.trim(),
      city: info.city.trim(),
      postalCode: info.postalCode.trim(),
      country: info.country.trim(),
      addressLine2: normalizeOptional(info.addressLine2) ?? null,
      companyLegalName: normalizeOptional(info.companyLegalName) ?? null,
      vatNumber: normalizeOptional(info.vatNumber) ?? null,
      // CUSTOMER BILLING PROFILE v2 -- SIREN transmis TEL QUEL (seul
      // le blanc de bordure est retiré, comme pour tout autre champ
      // optionnel) : aucune normalisation, aucune correction.
      siren: normalizeOptional(info.siren) ?? null,
      // CUSTOMER BILLING PROFILE v2 -- prénom et nom saisis séparément
      // sont RECOMPOSÉS dans le champ de contact existant par
      // `composeBillingContactName` (lib/invoice-request.ts, qui
      // réutilise formatCustomerDisplayName) : aucune colonne
      // dupliquée, aucun second concept de nom.
      contactName: normalizeOptional(composeBillingContactName(info, customer)) ?? null,
      contactEmail: normalizeOptional(info.contactEmail) ?? null,
    };
  }

  /**
   * Finalise le flux de commande (ouverture WhatsApp, écran de
   * confirmation, réinitialisation du panier) -- appelée UNIQUEMENT
   * une fois l'issue de la demande de facture CONNUE (succès, ou
   * aucune facture demandée) -- jamais avant, jamais sur un échec de
   * persistance silencieusement ignoré.
   *
   * CORRECTIF v1.3 (Cat Woman INVOICE-V12-RETRY-STATE-01) :
   * `frozenLines`/`frozenOrderContext`/`frozenNote` sont désormais
   * des PARAMÈTRES EXPLICITES, jamais une fermeture sur `lines`/
   * `orderContext`/`note` mutables -- lors d'une reprise après échec,
   * l'appelant transmet l'INSTANTANÉ GELÉ au moment de la création de
   * la commande, garantissant que le résumé WhatsApp/confirmation
   * correspond EXACTEMENT à ce qui a été persisté, quelles que soient
   * les modifications faites par le client pendant l'attente.
   */
  function completeOrderFlow(
    order: CreatedOrder,
    frozenLines: CartEntry[],
    frozenOrderContext: OrderContext,
    frozenNote: string,
    // CUSTOMER CONFIRMATION + TRACKING FINAL v1 : paramètre EXPLICITE
    // (même discipline que frozenLines/frozenOrderContext/frozenNote),
    // toujours lu au moment de l'appel -- `completeOrderFlow` n'est
    // JAMAIS invoqué tant que l'issue de la demande de facture reste
    // inconnue ou en échec (voir handleSendOrder/handleRetryInvoiceRequest),
    // donc `true` ici signifie toujours "confirmée avec succès".
    invoiceRequested: boolean
  ) {
    // CUSTOMER CONTACT + LIVE TRACKING v1 -- WhatsApp OPTIONNEL par
    // commerçant (lib/customer-contact.ts, seule autorité). Désactivé :
    // AUCUN lien wa.me construit, AUCUNE ouverture, AUCUN
    // mark_whatsapp_opened, AUCUN repli -- la commande est déjà
    // enregistrée (create_order) et le parcours continue directement
    // vers la confirmation, où le suivi est l'action principale.
    if (whatsappEnabled) {
    const url = buildWhatsAppUrl(
      restaurant,
      frozenLines,
      frozenOrderContext,
      // SADFP-V2-01 : résumé monétaire AUTORITATIF -- ces 3 champs
      // proviennent de la réponse serveur de create_order (jamais
      // recalculés depuis `lines`, jamais une estimation client).
      {
        subtotal: order.subtotal,
        deliveryFee: order.deliveryFee,
        total: order.total,
      },
      // La base fait autorité : le gérant règle cette langue depuis
      // ses paramètres. Le fichier de configuration sert de repli.
      (restaurant.config.staff_receipt_language as Lang | undefined) ??
        settings.staffLanguage ??
        "fr",
      order.orderNumber,
      frozenNote,
      sentScheduleByOrderRef.current.get(order.orderId) ?? null,
      promotions
    );

    // Ouverture en onglet si possible ; si le navigateur la bloque,
    // on bascule sur une navigation directe (fiable sur mobile).
    const opened = window.open(url, "_blank", "noopener,noreferrer");
    if (!opened) {
      window.location.href = url;
    }
    void markWhatsappOpened(order.orderId, order.publicToken);
    }

    setConfirmedContext(frozenOrderContext);
    setConfirmedNumber(order.orderNumber);
    // CUSTOMER TRACKING EXPERIENCE v2 (mandat §20) : order_id/
    // public_token proviennent EXCLUSIVEMENT de cette réponse
    // serveur de create_order -- jamais un jeton régénéré/reconstruit
    // ici. Le lien porte le jeton en FRAGMENT d'URL (mandat §6/§7).
    // MERCHANT CUSTOMER COMMUNICATIONS v1.1 — le chemin de suivi est
    // calculé UNE fois ici, puis réutilisé tel quel : c'est la valeur
    // qui part dans la requête d'éligibilité ET celle qui sera comparée
    // au retour. Le recalculer deux fois ouvrirait la porte à deux
    // valeurs divergentes pour une même commande.
    const confirmedPath = buildTrackingPath(order.orderId, order.publicToken);
    setConfirmedTrackingPath(confirmedPath);
    setConfirmedOrderId(order.orderId);
    // CUSTOMER CONFIRMATION + TRACKING FINAL v1 : `order.total` est le
    // même champ AUTORITATIF déjà utilisé ci-dessus pour le résumé
    // WhatsApp (SADFP-V2-01) -- jamais une seconde source.
    setConfirmedTotal(order.total);
    setConfirmedInvoiceRequested(invoiceRequested);
    // MERCHANT CUSTOMER COMMUNICATIONS v1.1 (mandat §B) — l'appel à
    // l'action de rétractation n'est affiché que sur PREUVE serveur,
    // et seulement si cette preuve appartient À CETTE commande.
    //
    // La GÉNÉRATION est incrémentée AVANT la requête et capturée dans
    // la fermeture : toute réponse portant une génération périmée est
    // écartée sans jamais toucher l'état. La preuve est remise à `null`
    // d'abord — une commande précédente rétractable ne peut donc jamais
    // faire apparaître le bouton sur celle-ci, même pendant le vol de la
    // requête.
    //
    // La requête reste volontairement NON bloquante : l'écran de
    // confirmation ne doit pas attendre une information facultative
    // pour s'afficher. Son échec laisse `null` (fermé au repos).
    const confirmationGeneration = confirmationGenerationRef.current + 1;
    confirmationGenerationRef.current = confirmationGeneration;
    setWithdrawalEligibilityProof(null);
    void fetchWithdrawalEligibility(order.orderId, order.publicToken).then(
      (eligible) => {
        // Garde de PÉREMPTION, lue à l'instant de la continuation : si
        // l'écran a été fermé ou une commande plus récente confirmée,
        // cette réponse n'appartient plus à rien d'affiché.
        if (confirmationGenerationRef.current !== confirmationGeneration) return;
        setWithdrawalEligibilityProof({
          generation: confirmationGeneration,
          orderId: order.orderId,
          trackingPath: confirmedPath,
          eligible: eligible === true,
        });
      }
    );
    setIsCartOpen(false);
    setIsConfirmationOpen(true);

    // Le panier n'est vidé qu'après un enregistrement réussi. Ceci
    // réinitialise l'état COURANT du formulaire pour la PROCHAINE
    // commande -- n'affecte jamais le résumé déjà construit ci-dessus
    // depuis l'instantané gelé.
    resetPersistence();
    setCart({});
    setTableNumber(null);
    // Même règle qu'à l'initialisation (voir l'effet de
    // présélection ci-dessus) : `availableServiceModes` est déjà
    // connu de façon synchrone ici (résolu depuis longtemps à ce
    // stade du cycle de vie), donc appliqué directement -- pas
    // besoin de repasser par l'effet pour ce cas.
    setServiceMode(
      availableServiceModes.length === 1 ? availableServiceModes[0] : null
    );
    setCustomer(EMPTY_CUSTOMER);
    setInvoiceRequest(EMPTY_INVOICE_REQUEST);
    setVacuumPacking(false);
    setPendingInvoiceCompletion(null);
    setInvoiceRequestError(null);
    setShowErrors(false);
    setNote("");
  }

  async function handleSendOrder() {
    if (isSubmitting || submitInFlightRef.current) return;          // double-clic
    if (!orderContext || lines.length === 0) return;
    if (!invoiceRequestValid) return;  // garde défensif, cohérent avec canSubmit
    // CSDJ-2 / #158 : même garde défensive pour le calendrier.
    if (!scheduleOk) return;
    // Garde défensif, cohérent avec le bouton désactivé de
    // CartPanel : ne dépend jamais uniquement du disabled côté UI.
    if (cgvInfo?.enforced && !cgvAccepted) return;

    submitInFlightRef.current = true;
    setIsSubmitting(true);
    setSubmitError(null);

    try {
      // CORRECTIF v1.3 (Cat Woman INVOICE-V12-RETRY-STATE-01) :
      // capturés en LOCALES immuables au moment EXACT de l'appel --
      // si l'utilisateur modifie le panier/la note/le contexte
      // APRÈS ce point (pendant une reprise éventuelle), ces valeurs
      // figées restent celles utilisées pour CETTE commande précise.
      // CORRECTIF v1.4 (Cat Woman INVOICE-V13-RETRY-CORRECTION-01) :
      // `invoiceRequest` N'EST PLUS gelé ici -- seule LA COMMANDE
      // (panier/contexte/note) est immuable ; la demande de facture
      // utilise TOUJOURS l'état React COURANT, y compris lors d'une
      // future reprise après correction.
      const frozenLines = lines;
      const frozenOrderContext = orderContext;
      // UX LOT 2026-10 -- établissement sans champ note
      // (order_note_enabled = false) : AUCUNE note transmise, même si un
      // état résiduel existait (le champ n'est pas rendu, voir CartPanel).
      const frozenNote = restaurant.config.order_note_enabled === false ? "" : note;
      // CSDJ-2 / #158 -- `p_customer.schedule` : date et créneau choisis
      // parmi les offres du SERVEUR, jamais une valeur forgée. `null` =
      // rien à envoyer (aucun calendrier : parcours historique).
      const frozenSchedule =
        scheduleState.status === "ready"
          ? toSchedulePayload(
              scheduleState.view,
              scheduleRequirement(scheduleState.view),
              scheduleSelection
            )
          : null;

      suspendPersistence();
      const order = await createOrder({
        slug: restaurant.slug,
        context: frozenOrderContext,
        lines: frozenLines,
        lang,
        note: frozenNote,
        // Signal de consentement uniquement -- voir buildCreateOrderPayload.
        // Sans effet pour un marchand non CGV_ACTIVE (comportement
        // historique inchangé).
        cgvAccepted,
        // DELIVERY COUNTRY SCOPE v1 -- pays RÉSOLU depuis la
        // configuration du marchand, jamais une constante.
        deliveryCountryCode: deliveryCountry?.countryCode ?? null,
        schedule: frozenSchedule,
        // PROMO-A v1 -- promotions AFFICHÉES (identifiants seulement, jamais un prix).
        promotions,
        // OPTION « MISE SOUS VIDE » -- évalué sur le panier GELÉ de cette
        // tentative, transmis dans la création elle-même (atomique).
        vacuumPacking:
          frozenOrderContext.mode !== "table" &&
          effectiveVacuumPacking(
            vacuumPacking,
            cartHasVacuumPackable(frozenLines, restaurant.categories)
          ),
      });
      sentScheduleByOrderRef.current.set(order.orderId, frozenSchedule);

      // CUSTOMER CHECKOUT — CLIENT / COMPANY INVOICE REQUEST v1.2
      // (FERME "SILENT INVOICE LOSS", HIGH, RELEASE-BLOCKING).
      // Instruction métier EXPLICITE du client -- ne doit JAMAIS
      // échouer silencieusement. La commande N'EST PAS considérée
      // "complète" tant que l'issue de la demande de facture n'est
      // pas CONNUE (mandat, littéral).
      let invoiceBilling: InvoicePaymentBilling | undefined;
      if (invoiceRequest.wantsInvoice) {
        const invoicePayload = buildInvoicePayload(order.orderId, order.publicToken, invoiceRequest);
        const outcome = await submitInvoiceRequest(invoicePayload);
        if (!outcome.ok) {
          // ÉCHEC VISIBLE, jamais un faux succès. La commande N'EST
          // PAS recréée, N'EST PAS perdue -- l'instantané de LA
          // COMMANDE (panier + contexte + note) est conservé pour
          // permettre une reprise CIBLÉE de la FACTURE SEULE.
          // CORRECTIF v1.4 : les champs de facture restent
          // ENTIÈREMENT ÉDITABLES pendant que cet état persiste --
          // v1.3 gelait à tort la charge utile REJETÉE elle-même,
          // rendant toute correction structurellement sans effet
          // (mandat, littéral : "recovery can never succeed"). AUCUNE
          // ouverture WhatsApp, AUCUN écran de confirmation, AUCUNE
          // remise à zéro du panier tant que cet état persiste.
          setPendingInvoiceCompletion({
            order,
            frozenLines,
            frozenOrderContext,
            frozenNote,
          });
          setInvoiceRequestError(t("invoiceRequestFailed"));
          setIsSubmitting(false);
          return;
        }
        invoiceBilling = paymentBillingFromSavedInvoice(invoicePayload,
          frozenOrderContext.mode === "table" ? null : frozenOrderContext.customer);
      }

      await proceedAfterOrderCreated({
        order,
        frozenLines,
        frozenOrderContext,
        frozenNote,
        invoiceRequested: invoiceRequest.wantsInvoice,
        invoiceBilling,
      });
    } catch (err) {
      // CSDJ-2 / #158 -- refus TYPÉ de la date/du créneau par le serveur :
      // la sélection est vidée, les disponibilités sont RELUES, un message
      // compréhensible (générique, sans motif ni capacité) est affiché. Le
      // panier est conservé ; aucune confirmation.
      if (err instanceof ScheduleSelectionError) {
        setScheduleChoice(EMPTY_SCOPED_SCHEDULE_SELECTION);
        setScheduleNotice(translate(lang, scheduleNoticeKey(err.kind)));
        void refetchSchedule();
        return;
      }
      // PROMO-A v1 (R7) : le prix a changé depuis l'affichage -> aucune commande créée ;
      // les promotions sont relues, le panier est conservé, le client doit RECONFIRMER.
      if (err instanceof PromoPriceChangedError) {
        void refetchPromotions();
        setSubmitError(t("promoPriceChanged"));
        return;
      }
      // Le rejet serveur de note trop longue (V65) a un message dédié ;
      // toute autre erreur (réseau, règle métier, etc.) reste générique.
      // Le message Postgres brut n'est jamais affiché tel quel.
      setSubmitError(
        err instanceof OrderNoteTooLongError
          ? t("noteTooLong")
          : err instanceof CgvAcceptanceRequiredError
            ? t("cgvAcceptanceRequiredError")
            : err instanceof ItemUnavailableError
              ? t("orderItemUnavailable")
              : t("orderFailed")
      );
    } finally {
      submitInFlightRef.current = false;
      setIsSubmitting(false);
    }
  }

  /**
   * Reprise CIBLÉE de la demande de facture SEULE -- réutilise
   * EXACTEMENT orderId/publicToken de la commande déjà créée avec
   * succès (mandat, littéral : "It must NOT call create_order
   * again"). Le PANIER/CONTEXTE/NOTE proviennent du snapshot GELÉ
   * (`pendingInvoiceCompletion`) -- ferme Cat Woman
   * INVOICE-V12-RETRY-STATE-01.
   *
   * CORRECTIF v1.4 (Cat Woman INVOICE-V13-RETRY-CORRECTION-01, HIGH) :
   * la charge utile de FACTURE elle-même utilise désormais
   * TOUJOURS `invoiceRequest` COURANT (mutable, re-validé juste avant
   * l'appel), jamais une copie gelée de la version REJETÉE -- v1.3
   * renvoyait indéfiniment les mêmes données invalides, rendant toute
   * correction sans effet. L'upsert déterministe côté SQL
   * (set_order_invoice_request, PAYMENT-INDÉPENDANT) garantit qu'une
   * répétition de cette reprise, corrigée ou non, ne produit jamais
   * de seconde ligne.
   */
  /**
   * PAYMENT P4-A -- point de passage UNIQUE après create_order (et
   * après la demande de facture, le cas échéant) : tente le paiement en
   * ligne ; sans paiement requis, termine le parcours historique.
   */
  async function proceedAfterOrderCreated(pending: PendingPayment): Promise<void> {
    setPaymentError(null);
    setPendingInvoiceCompletion(null);
    setInvoiceRequestError(null);
    // Livraison : l'adresse de livraison de la commande sert de
    // facturation (copiée CÔTÉ BASE, jamais renvoyée depuis ici) ; le
    // pays est confirmé explicitement. Retrait avec facture enregistrée :
    // réutiliser cette adresse déjà saisie. Sans facture/adresse exploitable,
    // le dialogue existant reste disponible si le serveur le demande.
    const billing: CheckoutBillingInput | undefined =
      pending.frozenOrderContext.mode === "delivery"
        ? { source: "delivery_reuse", country: deliveryCountry?.countryCode ?? "FR" }
        : pending.frozenOrderContext.mode === "pickup" ? pending.invoiceBilling : undefined;
    await runOnlineCheckout(pending, billing);
  }

  async function runOnlineCheckout(
    pending: PendingPayment,
    billing: CheckoutBillingInput | undefined
  ): Promise<void> {
    const outcome = await startOnlineCheckout({
      orderId: pending.order.orderId,
      publicToken: pending.order.publicToken,
      language: lang,
      billing,
    });
    switch (outcome.kind) {
      case "not_needed":
        setPendingPayment(null);
        setBillingPromptOpen(false);
        completeOrderFlow(
          pending.order,
          pending.frozenLines,
          pending.frozenOrderContext,
          pending.frozenNote,
          pending.invoiceRequested
        );
        return;
      case "ready":
        // Le navigateur quitte la boutique : aucun état de confirmation
        // n'est posé ici (il viendrait d'une autorité NON serveur). Le
        // panier reste tel quel tant que la page n'est pas quittée.
        setPendingPayment(pending);
        setBillingPromptOpen(false);
        submitPaymentRedirect(document, outcome.submissionUrl, outcome.fields);
        return;
      case "billing_required":
        setPendingPayment(pending);
        setBillingError(null);
        setBillingPromptOpen(true);
        return;
      case "billing_invalid":
        setPendingPayment(pending);
        setBillingError(t("paymentBillingInvalid"));
        setBillingPromptOpen(true);
        return;
      case "decision_unavailable":
        // ISSUE #172 / T180-01 : la décision « sans paiement en ligne »
        // n'est pas acquise -> ni confirmation, ni WhatsApp, ni panier
        // vidé. La commande est conservée ; la reprise rejoue le checkout
        // sur la MÊME commande (create_order n'est jamais rappelée).
        setPendingPayment(pending);
        setBillingPromptOpen(false);
        setPaymentError(t("paymentDecisionUnavailable"));
        return;
      case "unavailable":
      default:
        setPendingPayment(pending);
        setBillingPromptOpen(false);
        setPaymentError(t("paymentUnavailable"));
        return;
    }
  }

  async function handleRetryPayment() {
    if (!pendingPayment || isRetryingPayment) return;
    setIsRetryingPayment(true);
    try {
      await proceedAfterOrderCreated(pendingPayment);
    } finally {
      setIsRetryingPayment(false);
    }
  }

  async function handleBillingSubmit(values: BillingAddressValues) {
    if (!pendingPayment || billingBusy) return;
    setBillingBusy(true);
    setBillingError(null);
    try {
      const ctx = pendingPayment.frozenOrderContext;
      const c = ctx.mode === "table" ? null : ctx.customer;
      await runOnlineCheckout(pendingPayment, {
        source: "manual",
        addressLine1: values.addressLine1,
        addressLine2: values.addressLine2 || undefined,
        city: values.city,
        postalCode: values.postalCode,
        country: values.country,
        customerName: c?.name || undefined,
        customerEmail: c?.email || undefined,
        customerPhone: c?.phone || undefined,
      });
    } finally {
      setBillingBusy(false);
    }
  }

  function handleBillingCancel() {
    // La commande existe déjà : on ne la perd pas, on laisse une reprise
    // ciblée du paiement (jamais une nouvelle commande).
    setBillingPromptOpen(false);
    setPaymentError(t("paymentUnavailable"));
  }

  async function handleRetryInvoiceRequest() {
    if (!pendingInvoiceCompletion || isRetryingInvoice) return;
    // Revalidation cliente de CONFORT avant l'appel réseau -- la RPC
    // SQL reste la SEULE autorité réelle (fail-closed), mais évite un
    // aller-retour inutile si la correction n'est pas encore valide.
    if (hasInvoiceRequestErrors(invoiceRequest, customer)) return;
    setIsRetryingInvoice(true);
    try {
      const { order, frozenLines, frozenOrderContext, frozenNote } = pendingInvoiceCompletion;
      const invoicePayload = buildInvoicePayload(order.orderId, order.publicToken, invoiceRequest);
      const outcome = await submitInvoiceRequest(invoicePayload);
      if (outcome.ok) {
        await proceedAfterOrderCreated({
          order,
          frozenLines,
          frozenOrderContext,
          frozenNote,
          invoiceRequested: invoiceRequest.wantsInvoice,
          invoiceBilling: paymentBillingFromSavedInvoice(invoicePayload,
            frozenOrderContext.mode === "table" ? null : frozenOrderContext.customer),
        });
      } else {
        setInvoiceRequestError(t("invoiceRequestFailed"));
      }
    } finally {
      setIsRetryingInvoice(false);
    }
  }

  function closeConfirmation() {
    setIsConfirmationOpen(false);
    setPendingPayment(null);
    setPaymentError(null);
    changeActiveCategory(restaurant.categories[0]?.id ?? "");
    // Mandat §11 : jamais d'état de suivi résiduel entre deux
    // commandes -- la prochaine commande reconstruira son propre
    // chemin depuis sa propre réponse create_order.
    setConfirmedTrackingPath(null);
    // MERCHANT CUSTOMER COMMUNICATIONS v1.1 — INVALIDATION des preuves
    // d'éligibilité EN VOL (ferme MCC-V1-WITHDRAWAL-ELIGIBILITY-RACE-01).
    //
    // Incrémenter la génération suffit à rendre orpheline toute réponse
    // encore en vol : sa continuation verra une génération différente et
    // n'écrira rien. L'effacement de la preuve et de l'identité de
    // commande est l'autre moitié — sans lui, une preuve concordante
    // d'une commande fermée resterait en mémoire et serait réutilisée si
    // la même commande était réaffichée.
    confirmationGenerationRef.current += 1;
    setWithdrawalEligibilityProof(null);
    setConfirmedOrderId(null);
  }

  const t = (key: string, params?: Record<string, string | number>) =>
    translate(lang, key, params);

  /**
   * MERCHANT CUSTOMER COMMUNICATIONS v1.1 — SEULE expression autorisée à
   * décider de l'affichage du CTA de rétractation.
   *
   * La preuve doit concorder sur les TROIS composantes de son identité :
   *   - `generation` : elle a été demandée par l'écran COURANT (ni par un
   *     écran fermé depuis, ni par une commande antérieure) ;
   *   - `orderId`    : elle parle de la commande réellement affichée ;
   *   - `trackingPath` : elle parle de la cible EXACTE que le CTA va
   *     rendre dans son `href` — c'est cette égalité-là qui garantit que
   *     « le CTA appartient à la commande dont l'éligibilité a été
   *     vérifiée », et non une simple cohérence d'identifiants.
   *
   * Toute discordance, toute preuve absente, tout `eligible` non
   * strictement `true` : pas de CTA. Fermé au repos sur chacune des
   * quatre conditions, indépendamment.
   */
  const withdrawalEligibleForDisplayedOrder =
    withdrawalEligibilityProof !== null &&
    withdrawalEligibilityProof.generation === confirmationGenerationRef.current &&
    withdrawalEligibilityProof.orderId === confirmedOrderId &&
    withdrawalEligibilityProof.trackingPath === confirmedTrackingPath &&
    withdrawalEligibilityProof.eligible === true;

  // Surcharges de couleur établissement (V69) — voir
  // restaurant_configs.primary_color/secondary_color/accent_color et
  // lib/themes.ts (ThemeColorOverrides). Absentes/null pour tout
  // établissement n'ayant jamais renseigné de couleur : themeStyle()
  // retombe alors intégralement sur le thème statique existant, rendu
  // strictement inchangé.
  const colorOverrides = {
    primary: restaurant.config.primary_color ?? null,
    secondary: restaurant.config.secondary_color ?? null,
    accent: restaurant.config.accent_color ?? null,
    // LOT 1A — couleur de fond personnalisable, réutilise
    // intégralement le mécanisme de contraste existant (aucune
    // nouvelle logique). NULL = fond du thème par défaut, rendu V79
    // strictement inchangé.
    bg: restaurant.config.bg_color ?? null,
  };

  // THEME & CONTENT SETTINGS v1 — jetons de surface du commerçant.
  // Toujours repassés par sanitizeThemeTokens (jamais lus bruts). Vide
  // pour tout établissement sans configuration : aucune variable, aucun
  // attribut -> rendu strictement historique.
  const surfaceTokens = sanitizeThemeTokens(restaurant.config.theme_tokens);
  const baseThemeVars = themeStyle(settings.theme, colorOverrides);
  const surfaceVars = themeSurfaceStyle(surfaceTokens, baseThemeVars["--sc-accent-dark"], baseThemeVars["--sc-highlight"]);

  /**
   * Les variables sont aussi posées sur <html> : sans cela, le fond
   * du body resterait celui du thème par défaut au-delà du
   * conteneur, ce qui laissait apparaître du crème sous une carte
   * bleue.
   */
  useEffect(() => {
    const root = document.documentElement;
    const vars = themeStyle(settings.theme, colorOverrides);
    for (const [key, value] of Object.entries(vars)) {
      root.style.setProperty(key, value);
    }
    return () => {
      for (const key of Object.keys(vars)) root.style.removeProperty(key);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.theme, colorOverrides.primary, colorOverrides.secondary, colorOverrides.accent, colorOverrides.bg]);

  return (
    <I18nProvider lang={lang} sourceLanguage={restaurant.config.source_language ?? "fr"} activeLanguages={restaurant.activeLanguages}>
    <div
      className={`mx-auto min-h-screen max-w-lg pb-28 ${
        menuVariant === "editorial" ? "sc-template-editorial" : ""
      }`}
      dir={dirOf(lang, restaurant.activeLanguages)}
      data-sc-themed={themedAttribute(surfaceTokens)}
      style={
        {
          ...themeStyle(settings.theme, colorOverrides),
          ...surfaceVars,
          // Motif sous les cartes, jamais derrière du texte.
          backgroundImage: patternUrl(
            settings.pattern,
            colorOverrides.secondary ?? getTheme(settings.theme).ink,
            0.05
          ),
        } as React.CSSProperties
      }
    >
      <RestaurantHeader
        restaurant={restaurant}
        lang={lang}
        onChangeLang={setLang}
        theme={settings.theme}
        banner={variant?.banner ?? settings.banner}
        veilInk={colorOverrides.secondary ?? getTheme(settings.theme).ink}
      />
      {/* ISSUE #184 : UNE SEULE entrée d'aide « Comment passer commande » --
          le texte général et indépendant du commerçant (order_help_body).
          Les textes par règle de livraison ne sont plus agrégés ici : ils
          restent dans le résultat du code postal saisi
          (DeliveryPostcodeResult). */}
      <OrderHelpButton communicationTexts={communicationTexts} translatedTexts={orderHelpTranslations} />

      {/* NAVIGATION CATALOGUE MICRO-LOT (issue #11, arbitrage CIO/Ravel
          issuecomment-5875680103) : Tags/Collections transversaux
          AU-DESSUS des catégories (ordre inversé par rapport à
          l'historique). CollectionNav possède désormais mt-6 (ancien
          espacement de CategoryNav sous le header), CategoryNav
          hérite du mt-3 (ancien espacement entre les deux blocs) --
          chaque bloc reste sans marge propre, l'appelant (ici) reste
          seul propriétaire de l'espacement vertical. */}
      {/* STOREFRONT UX POLISH v1 -- espacement resserré (mt-6 -> mt-3,
          mt-3 -> mt-1, sections mt-7 -> mt-5) et wrapper des collections
          rendu UNIQUEMENT s'il existe des collections (CollectionNav
          renvoie null sinon) : plus de marge vide avant les catégories. */}
      {searchEnabled && (
        <div className="mt-3">
          <ProductSearch value={searchQuery} onChange={setSearchQuery} />
        </div>
      )}

      {collections.length > 0 && (
      <div className="mt-3">
        <CollectionNav
          collections={collections}
          activeId={searchResult ? null : (activeCollection?.id ?? null)}
          onSelect={(id) => {
            setSearchQuery("");
            setActiveCollectionId(id);
          }}
          navLabel={t("collectionsNavLabel")}
        />
      </div>
      )}

      <div className={collections.length > 0 ? "mt-1" : "mt-3"}>
        <CategoryNav
          categories={restaurant.categories}
          activeId={activeCollection || searchResult ? "" : activeCategoryId}
          onSelect={(id) => {
            setSearchQuery("");
            changeActiveCategory(id);
          }}
          variant={menuVariant}
        />
      </div>

      <main className="px-4">
        {cartAdjusted && (
          <div role="status" className="my-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-950">
            {t("cartRestoreAdjusted")}{" "}
            <button type="button" className="underline" onClick={dismissCartAdjusted}>{t("cartRestoreDismiss")}</button>
          </div>
        )}
        {searchResult && (
          <section
            className="mt-5"
            data-product-search-results="true"
            aria-busy={searchPending ? "true" : undefined}
          >
            <p
              role="status"
              aria-live="polite"
              className="text-sm text-stone-700"
              data-product-search-status="true"
            >
              {searchResult.total === 0
                ? t("productSearchNoResults", { query: deferredSearchQuery.trim() })
                : t(
                    searchResult.total === 1 ? "productSearchResultsOne" : "productSearchResultsMany",
                    { n: searchResult.total }
                  )}
            </p>
            {searchResult.total === 0 && (
              <button
                type="button"
                data-product-search-reset="true"
                onClick={() => setSearchQuery("")}
                className="mt-3 rounded-full border border-espresso/20 px-4 py-2 text-sm font-medium"
              >
                {t("productSearchClear")}
              </button>
            )}
            {searchResult.groups.map(({ category, items }) => (
              <div key={category.id} className="mt-5" data-product-search-category={category.id}>
                <h2
                  dir="auto"
                  className="min-w-0 text-lg font-bold uppercase tracking-wide leading-snug text-accent-dark-on-bg"
                >
                  {tName(category, lang, searchSourceLanguage)}
                </h2>
                <div className="mt-1.5 h-px w-12 bg-gold" />
                <div className="mt-4 space-y-4">{items.map(renderMenuItem)}</div>
              </div>
            ))}
            {searchResult.shown < searchResult.total && (
              <button
                type="button"
                data-product-search-more="true"
                onClick={showMoreSearchResults}
                className="mt-6 w-full rounded-full border border-espresso/20 px-4 py-3 text-sm font-medium"
              >
                {t("productSearchShowMore")}
              </button>
            )}
          </section>
        )}
        {!searchResult && !activeCollection && activeCategory && (
          <section className="mt-5">
            <div className="flex items-start gap-1.5">
              <h2 className="min-w-0 text-lg font-bold uppercase tracking-wide leading-snug text-accent-dark-on-bg">
                {tName(activeCategory, lang, restaurant.config.source_language ?? "fr")}
              </h2>
              {tCategoryDescription(activeCategory, lang, restaurant.config.source_language ?? "fr") && (
                <ProductInfoButton
                  description={tCategoryDescription(activeCategory, lang, restaurant.config.source_language ?? "fr")!}
                  triggerLabel={t("moreInfoAbout", { name: tName(activeCategory, lang, restaurant.config.source_language ?? "fr") })}
                  closeLabel={t("close")}
                />
              )}
            </div>
            {/* Filet laiton : marque la section sans aplat doré */}
            <div className="mt-1.5 h-px w-12 bg-gold" />
            {/* CUSTOMER MENU / SUBCATEGORY FILTER v1.1 -- barre de FILTRE
                à l'intérieur de la catégorie active, jamais une
                nouvelle section. Masquée automatiquement par
                SubcategoryFilter lui-même UNIQUEMENT si la catégorie
                compte zéro sous-catégorie réelle (scénario A : rendu
                historique inchangé) -- dès qu'une seule existe, elle
                s'affiche (remédiation ONE-SUBCATEGORY CASE : jamais de
                cas particulier pour "une seule sous-catégorie couvrant
                tout"). */}
            <SubcategoryFilter
              options={subcategoryFilterOptions}
              activeId={activeSubcategoryId}
              onSelect={setActiveSubcategoryId}
              allLabel={t("subcategoryFilterAll")}
              sticky={stickySubcategoryFilter}
              navRef={subcategoryFilterNavRef}
            />
            <div
              ref={catalogueListRef}
              className="mt-4 space-y-6"
              onFocus={stickySubcategoryFilter ? handleCatalogueFocus : undefined}
            >
              {visibleCategoryItemGroups.map((itemGroup) => (
                <div
                  key={itemGroup.subcategoryId ?? "__direct__"}
                  className="space-y-4"
                >
                  {itemGroup.subcategoryName && (
                    <h3
                      data-subcategory-heading="true"
                      className="text-sm font-bold uppercase tracking-wide text-accent-dark-on-bg"
                    >
                      {tSubcategoryName(
                        {
                          name: itemGroup.subcategoryName,
                          name_hash: itemGroup.subcategoryNameHash,
                          translations: itemGroup.subcategoryTranslations,
                        },
                        lang,
                        subcategorySourceLanguage as Lang
                      )}
                    </h3>
                  )}
                  {itemGroup.items.map(renderMenuItem)}
                </div>
              ))}
            </div>
          </section>
        )}
        {!searchResult && activeCollection && (
          <section className="mt-5" data-customer-collection-view="true">
            <h2
              dir="auto"
              className="min-w-0 text-lg font-bold uppercase tracking-wide leading-snug text-accent-dark-on-bg"
            >
              {activeCollection.label}
            </h2>
            <div className="mt-1.5 h-px w-12 bg-gold" />
            <div className="mt-4 space-y-4">
              {activeCollectionItems.map(renderMenuItem)}
            </div>
          </section>
        )}
      </main>

      {/* Barre panier fixe en bas d'écran */}
      {totalCount > 0 && (
        <button
          onClick={() => setIsCartOpen(true)}
          className="fixed inset-x-0 bottom-0 z-40 mx-auto flex max-w-lg items-center justify-between border-t-2 border-gold bg-espresso px-6 py-4 text-ink-text"
        >
          <span className="font-medium">
            🛒{" "}
            {t(totalCount > 1 ? "cartBarItemsPlural" : "cartBarItems", {
              n: totalCount,
            })}
          </span>
          <span className="font-bold">
            <Ltr>{formatPrice(totalPrice, restaurant.config.currency)}</Ltr> —{" "}
            {t("cartBarAction")}
          </span>
        </button>
      )}

      {choiceItem && choiceGroup && (
        <OptionModal
          title={choiceGroup.title}
          choices={getChoices(restaurant, choiceGroup)}
          item={choiceItem}
          currency={restaurant.config.currency}
          unitPrice={promotionFor(promotions, choiceItem.id, serviceMode)?.unit_price}
          presets={choiceGroup.quantityPresets}
          initialQuantity={choiceQuantity}
          onConfirm={handleChoiceConfirm}
          onClose={closeChoice}
        />
      )}

      {isCartOpen && (
        <CartPanel
          restaurant={restaurant}
          promotions={promotions}
          vacuumPackingAvailable={vacuumPackingAvailable}
          vacuumPacking={vacuumPacking}
          onChangeVacuumPacking={setVacuumPacking}
          deliveryCountry={deliveryCountry}
          deliveryCountryOptions={deliveryCountryChoices}
          onSelectDeliveryCountry={setSelectedCountryCode}
          // ADDRESS UX v1 -- CIO ADDENDUM : liste COMPLETE et NON
          // filtrée des pays de livraison configurés (jamais seulement
          // deliveryCountryChoices, qui reste vide tant qu'il n'y a
          // qu'un seul pays) -- sert exclusivement au message
          // proéminent de périmètre pays, jamais au sélecteur.
          deliveryCountryScope={deliveryCountryOptions ?? []}
          cityOptions={
            currentPostcodeCities && currentPostcodeCities.length > 1
              ? currentPostcodeCities
              : null
          }
          lines={lines}
          totalCount={totalCount}
          totalPrice={totalPrice}
          tableNumber={tableNumber}
          serviceMode={serviceMode}
          fulfillmentSelectionSeq={fulfillmentSelectionSeq}
          availableServiceModes={availableServiceModes}
          saleModesState={saleModesState}
          displayItems={displayItems}
          fieldRequirementsReady={fieldRequirementsReady}
          deliveryStatus={deliveryStatus}
          deliveryPricingReady={fulfillmentRulesState.status === "loaded"}
          deliveryCustomerNotice={deliveryCustomerNotice}
          customer={customer}
          customerErrors={customerErrors}
          showErrors={showErrors}
          invoiceRequest={invoiceRequest}
          invoiceRequestErrors={invoiceRequestErrors}
          onChangeInvoiceRequest={setInvoiceRequest}
          note={note}
          canSubmit={canSubmit}
          scheduleHint={scheduleHint}
          scheduleSection={
            scheduleModeCode !== null ? (
              <CheckoutSchedulePicker
                t={t}
                lang={lang}
                mode={scheduleModeCode}
                state={scheduleState}
                selection={scheduleSelection}
                notice={scheduleNotice}
                onChange={(next) => {
                  setScheduleNotice(null);
                  setScheduleChoice({ scope: scheduleScope, selection: next });
                }}
                onRetry={() => {
                  setScheduleNotice(null);
                  void refetchSchedule();
                }}
              />
            ) : null
          }
          scheduleSummary={
            scheduleState.status === "ready"
              ? toSchedulePayload(
                  scheduleState.view,
                  scheduleRequirement(scheduleState.view),
                  scheduleSelection
                )
              : null
          }
          isSubmitting={isSubmitting}
          submitError={submitError}
          invoiceRequestError={invoiceRequestError}
          isRetryingInvoice={isRetryingInvoice}
          onRetryInvoiceRequest={handleRetryInvoiceRequest}
          paymentError={paymentError}
          isRetryingPayment={isRetryingPayment}
          onRetryPayment={() => void handleRetryPayment()}
          onChangeQuantity={(key, delta) =>
            setCart((c) => changeLineQuantity(c, key, delta))
          }
          onSelectTable={setTableNumber}
          onSelectFulfillment={(t) => {
            setServiceMode(t);
            setShowErrors(true);
            // FULFILLMENT CHOICE v1.1 : marque cette sélection comme
            // EXPLICITE (voir la doc de fulfillmentSelectionSeq
            // ci-dessus) -- même geste, que ce clic vienne du popup ou
            // de la rangée inline "howToReceive", puisque les deux
            // partagent ce seul callback.
            setFulfillmentSelectionSeq((n) => n + 1);
          }}
          onChangeCustomer={(patch) =>
            setCustomer((prev) => ({ ...prev, ...patch }))
          }
          onChangeNote={setNote}
          cgvEnforced={!!cgvInfo?.enforced}
          cgvAccepted={cgvAccepted}
          onChangeCgvAccepted={setCgvAccepted}
          cgvLegalHref={cgvInfo?.enforced ? `/legal/${restaurant.slug}` : null}
          onSendOrder={handleSendOrder}
          onRevealErrors={() => setShowErrors(true)}
          onClose={() => setIsCartOpen(false)}
          communicationTexts={communicationTexts}
        />
      )}

      <BillingAddressDialog
        open={billingPromptOpen}
        initial={{
          addressLine1:
            savedPickupInvoiceBilling?.addressLine1 ?? (pendingPayment && pendingPayment.frozenOrderContext.mode !== "table"
              ? pendingPayment.frozenOrderContext.customer.street
              : ""),
          addressLine2: savedPickupInvoiceBilling?.addressLine2 ?? "",
          postalCode:
            savedPickupInvoiceBilling?.postalCode ?? (pendingPayment && pendingPayment.frozenOrderContext.mode !== "table"
              ? pendingPayment.frozenOrderContext.customer.postalCode
              : ""),
          city:
            savedPickupInvoiceBilling?.city ?? (pendingPayment && pendingPayment.frozenOrderContext.mode !== "table"
              ? pendingPayment.frozenOrderContext.customer.city
              : ""),
          country: savedPickupInvoiceBilling?.country ?? deliveryCountry?.countryCode ?? "FR",
        }}
        error={billingError}
        busy={billingBusy}
        onSubmit={(values) => void handleBillingSubmit(values)}
        onCancel={handleBillingCancel}
      />

      {isConfirmationOpen && (
        <OrderConfirmation
          restaurant={restaurant}
          context={confirmedContext}
          orderNumber={confirmedNumber}
          trackingPath={confirmedTrackingPath}
          totalAmount={confirmedTotal}
          invoiceRequested={confirmedInvoiceRequested}
          communicationTexts={communicationTexts}
          withdrawalEligible={withdrawalEligibleForDisplayedOrder}
          onBackToMenu={closeConfirmation}
          onNewOrder={closeConfirmation}
        />
      )}
    </div>
    </I18nProvider>
  );
}
