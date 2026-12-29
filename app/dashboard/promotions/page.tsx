"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { getUser } from "@/lib/services/auth";
import {
  getMerchantCatalogue,
  getMerchantRestaurants,
  getRestaurantSettings,
  type CatalogueProduct,
} from "@/lib/services/dashboard";
import type { MerchantRestaurant } from "@/lib/dashboard-types";
import { isScanymOperator } from "@/lib/services/establishments";
import {
  createProductPromotion,
  deleteProductPromotion,
  endProductPromotionNow,
  listMerchantPromotions,
  PromotionError,
  setProductPromotionActive,
  type MerchantPromotion,
} from "@/lib/services/promotions";
import {
  defaultPromotionPeriod,
  fromDatetimeLocal,
  promotionErrorKey,
  promotionWarnsOver50,
  validatePromotionDraft,
  type PromotionDraft,
} from "@/lib/promotion-form";
import { formatPrice } from "@/lib/whatsapp";
import { getPublicSaleModes } from "@/lib/sale-modes-public";
import DashboardNav from "@/components/dashboard/DashboardNav";
import { resolveRestaurantContext } from "@/lib/dashboard-nav";
import { useRestaurantContextGuard } from "@/lib/restaurant-context-guard";
import { translate, type Lang } from "@/lib/i18n";

/**
 * PROMO-A v1 -- page « Promotions » du commerçant. Le serveur reste l'unique autorité
 * (rôle, tenant, chevauchement, bornes) : cette page ne fait que présenter et relayer.
 * Réservée aux rôles qui peuvent écrire (owner / manager / opérateur) ; le personnel
 * (staff) peut seulement consulter.
 */
export default function PromotionsPage() {
  const router = useRouter();
  const guard = useRestaurantContextGuard();
  const [mappings, setMappings] = useState<MerchantRestaurant[]>([]);
  const [restaurantId, setRestaurantId] = useState("");
  const [isOperator, setIsOperator] = useState(false);
  const [uiLang] = useState<Lang>("fr");
  const [loading, setLoading] = useState(true);
  const [promotions, setPromotions] = useState<MerchantPromotion[]>([]);
  const [products, setProducts] = useState<CatalogueProduct[]>([]);
  const [modes, setModes] = useState<{ code: string; label: string }[]>([]);
  const [openingHours, setOpeningHours] = useState<string | null>(null);
  const [currency, setCurrency] = useState("EUR");
  const [draft, setDraft] = useState<PromotionDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const preselected = useRef<string | null>(null);

  const t = (k: string, p?: Record<string, string | number>) => translate(uiLang, k, p);
  const mapping = mappings.find((m) => m.restaurant_id === restaurantId);
  const canEdit = isOperator || mapping?.role === "owner" || mapping?.role === "manager";

  const openForm = useCallback(
    (productId: string, hours: string | null) => {
      const period = defaultPromotionPeriod(new Date(), hours);
      setDraft({ productId, percentage: "", start: period.start, end: period.end, modes: [] });
    },
    []
  );

  const load = useCallback(
    async (id: string) => {
      // Jamais d'adoption d'un contexte périmé : `beginRequest` ADOPTE l'identifiant reçu, donc une
      // reprise tardive (A) après bascule (B) réafficherait A. On refuse avant.
      if (!id || id !== guard.currentRestaurantId()) return;
      const token = guard.beginRequest(id);
      setError(null);
      try {
        const [list, catalogue, saleModes, settings] = await Promise.all([
          listMerchantPromotions(id),
          getMerchantCatalogue(id),
          getPublicSaleModes(id),
          getRestaurantSettings(id),
        ]);
        if (!token.isCurrent()) return;
        setPromotions(list);
        const flat = catalogue.flatMap((c) => [...c.products, ...(c.subcategories ?? []).flatMap((sc) => sc.products)]);
        setProducts(flat);
        setModes(saleModes.map((m) => ({ code: m.code, label: m.label })));
        setOpeningHours(settings.opening_hours);
        setCurrency(settings.currency || "EUR");
        // Arrivée depuis la fiche produit du catalogue : formulaire pré-rempli.
        const wanted = preselected.current;
        if (wanted && flat.some((p) => p.product_id === wanted)) {
          openForm(wanted, settings.opening_hours);
          preselected.current = null;
        }
      } catch {
        if (!token.isCurrent()) return;
        setError(t("promoErrGeneric"));
      }
    },
    [guard, openForm]
  );

  useEffect(() => {
    (async () => {
      const user = await getUser();
      if (!user) {
        router.replace("/dashboard/login");
        return;
      }
      try {
        const [next, opFlag] = await Promise.all([getMerchantRestaurants(), isScanymOperator()]);
        setIsOperator(opFlag);
        setMappings(next);
        const params = new URLSearchParams(window.location.search);
        preselected.current = params.get("product");
        const resolution = resolveRestaurantContext({ requestedId: params.get("r"), mappings: next, isOperator: opFlag });
        if (resolution.kind === "unavailable" || resolution.kind === "none") {
          setError(t("mcNoRestaurant"));
        } else {
          guard.enterContext(resolution.restaurantId);
          setRestaurantId(resolution.restaurantId);
        }
      } catch {
        setError(t("promoErrGeneric"));
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  useEffect(() => {
    if (restaurantId) void load(restaurantId);
  }, [restaurantId, load]);

  function handleSelectRestaurant(id: string) {
    guard.enterContext(id);
    setPromotions([]);
    setProducts([]);
    setDraft(null);
    setWarning(null);
    setRestaurantId(id);
  }

  async function act(fn: () => Promise<void>) {
    if (busy) return;
    const rid = restaurantId;
    const stale = () => rid !== guard.currentRestaurantId();
    setBusy(true);
    setError(null);
    try {
      await fn();
      if (stale()) return; // bascule d'établissement pendant l'appel : aucun effet sur l'interface de B
      await load(rid);
    } catch (e) {
      if (stale()) return;
      setError(t(promotionErrorKey(e instanceof PromotionError ? e.code : "UNKNOWN")));
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (!draft) return;
    setWarning(null);
    const invalid = validatePromotionDraft(draft);
    if (invalid) {
      setError(t(invalid === "percentage" ? "promoErrPercentage" : invalid === "period" ? "promoErrPeriod" : "promoErrMode"));
      return;
    }
    const rid = restaurantId;
    const startsAt = fromDatetimeLocal(draft.start)!;
    const endsAt = fromDatetimeLocal(draft.end)!;
    await act(async () => {
      const res = await createProductPromotion({
        restaurantId: rid, productId: draft.productId, percentage: Number(draft.percentage),
        startsAt, endsAt, modeCodes: draft.modes,
      });
      if (rid !== guard.currentRestaurantId()) return;
      if (res.warning_over_50) setWarning(t("promoWarnOver50"));
      setDraft(null);
    });
  }

  const current = promotions.filter((p) => p.status === "active" || p.status === "upcoming");
  const past = promotions.filter((p) => p.status === "ended" || p.status === "inactive");
  const statusLabel = (s: MerchantPromotion["status"]) =>
    t(({ active: "promoStatusActive", upcoming: "promoStatusUpcoming", ended: "promoStatusEnded", inactive: "promoStatusInactive" } as const)[s]);
  const when = (iso: string) => new Date(iso).toLocaleString(uiLang === "fr" ? "fr-FR" : "en-GB", { dateStyle: "short", timeStyle: "short" });

  const row = (p: MerchantPromotion) => (
    <li key={p.id} data-promotion-row={p.id} data-promotion-status={p.status} className="rounded-xl border border-stone-200 bg-white p-3 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-semibold">{p.product_name}</span>
        <span className="rounded-full bg-red-700 px-2 py-0.5 text-xs font-bold text-white">−{p.percentage} %</span>
      </div>
      <p className="text-stone-600">
        {formatPrice(p.reference_price, currency)} · {when(p.starts_at)} → {when(p.ends_at)} · {p.mode_codes.join(", ")}
      </p>
      <p className="text-xs font-semibold" data-promotion-state="">{statusLabel(p.status)}</p>
      {p.warning_over_50 && <p className="text-xs text-amber-800">{t("promoWarnOver50")}</p>}
      {canEdit && (
        <div className="mt-2 flex flex-wrap gap-2">
          {(p.status === "active" || p.status === "upcoming") && (
            <button type="button" disabled={busy} data-action="end-now"
              onClick={() => act(() => endProductPromotionNow(restaurantId, p.id))}
              className="min-h-11 rounded-lg bg-stone-900 px-3 text-white disabled:opacity-60">{t("promoEndNow")}</button>
          )}
          {p.is_active ? (
            <button type="button" disabled={busy} data-action="deactivate"
              onClick={() => act(() => setProductPromotionActive(restaurantId, p.id, false))}
              className="min-h-11 rounded-lg border border-stone-300 px-3 disabled:opacity-60">{t("promoDeactivate")}</button>
          ) : (
            <button type="button" disabled={busy} data-action="reactivate"
              onClick={() => act(() => setProductPromotionActive(restaurantId, p.id, true))}
              className="min-h-11 rounded-lg border border-stone-300 px-3 disabled:opacity-60">{t("promoReactivate")}</button>
          )}
          <button type="button" disabled={busy} data-action="delete"
            onClick={() => act(() => deleteProductPromotion(restaurantId, p.id))}
            className="min-h-11 rounded-lg border border-red-300 px-3 text-red-800 disabled:opacity-60">{t("promoDelete")}</button>
        </div>
      )}
    </li>
  );

  return (
    <main className="min-h-screen bg-stone-50 text-stone-900">
      <DashboardNav
        restaurantName={mapping?.restaurants?.name ?? ""}
        restaurantId={restaurantId}
        mappings={mappings}
        onSelectRestaurant={handleSelectRestaurant}
      />
      <div className="mx-auto max-w-3xl space-y-4 p-4">
        <h1 className="text-xl font-bold">{t("promoPageTitle")}</h1>
        <p className="text-sm text-stone-600">{t("promoPageIntro")}</p>
        {loading && <p role="status">…</p>}
        {error && <p role="alert" data-promo-error="" className="rounded-xl bg-red-50 p-3 text-sm text-red-900">{error}</p>}
        {warning && <p role="status" data-promo-warning="" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{warning}</p>}

        {canEdit && !draft && (
          <button type="button" data-action="new" onClick={() => openForm(products[0]?.product_id ?? "", openingHours)}
            className="min-h-11 rounded-xl bg-stone-900 px-4 font-bold text-white">{t("promoCreateButton")}</button>
        )}

        {canEdit && draft && (
          <form data-promo-form="" className="space-y-3 rounded-2xl border border-stone-300 bg-white p-4"
            onSubmit={(e) => { e.preventDefault(); void submit(); }}>
            <h2 className="font-bold">{t("promoFormTitle")}</h2>
            <label className="block text-sm">{t("promoFormProduct")}
              <select name="product" value={draft.productId} onChange={(e) => setDraft({ ...draft, productId: e.target.value })}
                className="mt-1 block min-h-11 w-full rounded-lg border border-stone-300 px-2">
                {products.map((p) => <option key={p.product_id} value={p.product_id}>{p.name}</option>)}
              </select>
            </label>
            <label className="block text-sm">{t("promoFormPercentage")}
              <input name="percentage" inputMode="numeric" value={draft.percentage}
                onChange={(e) => setDraft({ ...draft, percentage: e.target.value })}
                className="mt-1 block min-h-11 w-full rounded-lg border border-stone-300 px-2" />
            </label>
            {promotionWarnsOver50(draft.percentage) && (
              <p data-promo-over50="" className="text-sm text-amber-900">{t("promoWarnOver50")}</p>
            )}
            <label className="block text-sm">{t("promoFormStart")}
              <input name="start" type="datetime-local" value={draft.start} onChange={(e) => setDraft({ ...draft, start: e.target.value })}
                className="mt-1 block min-h-11 w-full rounded-lg border border-stone-300 px-2" />
            </label>
            <label className="block text-sm">{t("promoFormEnd")}
              <input name="end" type="datetime-local" value={draft.end} onChange={(e) => setDraft({ ...draft, end: e.target.value })}
                className="mt-1 block min-h-11 w-full rounded-lg border border-stone-300 px-2" />
            </label>
            <fieldset className="text-sm">
              <legend>{t("promoFormModes")}</legend>
              {modes.map((m) => (
                <label key={m.code} className="me-4 inline-flex min-h-11 items-center gap-2">
                  <input type="checkbox" name="mode" value={m.code} checked={draft.modes.includes(m.code)}
                    onChange={(e) => setDraft({ ...draft, modes: e.target.checked ? [...draft.modes, m.code] : draft.modes.filter((x) => x !== m.code) })} />
                  {m.label}
                </label>
              ))}
            </fieldset>
            <div className="flex gap-2">
              <button type="submit" disabled={busy} className="min-h-11 rounded-xl bg-stone-900 px-4 font-bold text-white disabled:opacity-60">{t("promoFormSubmit")}</button>
              <button type="button" onClick={() => setDraft(null)} className="min-h-11 rounded-xl border border-stone-300 px-4">{t("promoFormCancel")}</button>
            </div>
          </form>
        )}

        <section aria-labelledby="promo-current">
          <h2 id="promo-current" className="mb-2 font-bold">{t("promoListActive")}</h2>
          {current.length === 0 ? <p className="text-sm text-stone-600">{t("promoEmpty")}</p> : <ul className="space-y-2" data-promo-list="current">{current.map(row)}</ul>}
        </section>
        {past.length > 0 && (
          <section aria-labelledby="promo-past">
            <h2 id="promo-past" className="mb-2 font-bold">{t("promoListEnded")}</h2>
            <ul className="space-y-2" data-promo-list="past">{past.map(row)}</ul>
          </section>
        )}
      </div>
    </main>
  );
}
