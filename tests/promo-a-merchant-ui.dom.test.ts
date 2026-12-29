// PROMO-A v1 -- page marchand « Promotions » (rendu DOM réel, services simulés).
// Les règles SERVEUR (chevauchement, bornes, rôles, tenant) sont prouvées en SQL
// (tests/promo-a-product-percentage-sql.test.ts) ; ici : présentation, relais des appels, messages.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import * as esbuild from "esbuild";
import { settle } from "./helpers/dom-settle.ts";
import { closingTimeFromOpeningHours, defaultPromotionPeriod, validatePromotionDraft, promotionWarnsOver50 } from "../lib/promotion-form.ts";

process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://placeholder.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "placeholder";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/dashboard/promotions?r=r1", pretendToBeVisual: true });
const { window } = dom;
(globalThis as any).window = window;
(globalThis as any).document = window.document;
Object.defineProperty(globalThis, "navigator", { value: window.navigator, configurable: true });
for (const k of ["HTMLElement", "Event", "HTMLInputElement", "HTMLSelectElement", "MouseEvent"]) (globalThis as any)[k] = (window as any)[k];
(globalThis as any).requestAnimationFrame = window.requestAnimationFrame.bind(window);
(globalThis as any).cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
(globalThis as any).__mockPathname = "/dashboard/promotions";
(globalThis as any).__calls = [];
(globalThis as any).__promos = [];
(globalThis as any).__role = "owner";
(globalThis as any).__createError = null;

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const REPO_ROOT = process.cwd();

const mocks: Record<string, string> = {
  "next/navigation": `export function usePathname() { return globalThis.__mockPathname; }
const ROUTER = { replace() {}, push() {} };
export function useRouter() { return ROUTER; }`,
  "@/lib/services/auth": `export async function signOut() {}
export async function getUser() { return { id: "u1" }; }`,
  "@/lib/services/establishments": `export async function isScanymOperator() { return false; }
export async function getEstablishmentSummary() { return { name: "Au lait cru" }; }`,
  "@/lib/sale-modes-public": `export async function getPublicSaleModes() { return [{ code: "pickup", label: "Retrait" }, { code: "delivery", label: "Livraison" }]; }`,
  "@/lib/services/dashboard": `
export async function getMerchantRestaurants() {
  const ids = globalThis.__restaurantIds ?? ["r1"];
  return ids.map((id) => ({ restaurant_id: id, role: globalThis.__role, restaurants: { id, name: "Etab " + id, slug: id } }));
}
export async function getMerchantCatalogue() { return [{ category_id: "c1", products: [
  { product_id: "p1", name: "Camembert", price: 8 }, { product_id: "p2", name: "Comté", price: 12 }],
  subcategories: [{ subcategory_id: "s1", products: [{ product_id: "p3", name: "Chèvre frais", price: 5 }] }] }]; }
export async function getRestaurantSettings() { return { opening_hours: globalThis.__hours ?? "Lun-Sam 9:00-19:00", currency: "EUR" }; }`,
  "@/lib/services/promotions": `
export class PromotionError extends Error { constructor(m) { super(m); this.code = m.startsWith("PROMO_A_") ? m : "UNKNOWN"; } }
const calls = () => globalThis.__calls;
export async function listMerchantPromotions(id) { return (globalThis.__promosBy && globalThis.__promosBy[id]) || globalThis.__promos; }
export async function createProductPromotion(p) {
  calls().push(["create", p]);
  if (globalThis.__createError) throw new PromotionError(globalThis.__createError);
  return { id: "new", warning_over_50: p.percentage > 50 };
}
export async function endProductPromotionNow(r, id) { calls().push(["end", r, id]); if (globalThis.__endGate) await globalThis.__endGate; }
export async function setProductPromotionActive(r, id, a) { calls().push(["active", r, id, a]); }
export async function deleteProductPromotion(r, id) { calls().push(["delete", r, id]); if (globalThis.__deleteError) throw new PromotionError(globalThis.__deleteError); }`,
};
const mockPlugin: esbuild.Plugin = {
  name: "scanym-mocks",
  setup(build) {
    build.onResolve({ filter: /.*/ }, (args) => {
      if (mocks[args.path]) return { path: args.path, namespace: "mock" };
      if (args.path.startsWith("@/")) {
        const base = path.join(REPO_ROOT, args.path.slice(2));
        return { path: ["", ".tsx", ".ts"].map((e) => base + e).find((p) => existsSync(p)) ?? base };
      }
      return undefined;
    });
    build.onLoad({ filter: /.*/, namespace: "mock" }, (args) => ({ contents: mocks[args.path], loader: "ts" }));
  },
};
const built = await esbuild.build({
  stdin: { contents: `export { default as Page } from "@/app/dashboard/promotions/page";`, resolveDir: REPO_ROOT, loader: "tsx" },
  bundle: true, write: false, format: "esm", jsx: "automatic", target: "es2022", plugins: [mockPlugin],
  external: ["react", "react-dom", "react-dom/client"],
});
const tmpDir = mkdtempSync(path.join(REPO_ROOT, "tests", "tmp-promo-merchant-"));
const tmpFile = path.join(tmpDir, "Page.mjs");
writeFileSync(tmpFile, built.outputFiles[0].text);
const { Page } = await import(pathToFileURL(tmpFile).href);
rmSync(tmpDir, { recursive: true, force: true });

const g = globalThis as any;
const soon = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
const promo = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id, product_id: "p1", product_name: "Camembert", reference_price: 8, percentage: 20, starts_at: soon(-1), ends_at: soon(2),
  mode_codes: ["pickup"], is_active: status !== "inactive", status, warning_over_50: false, ...extra });

async function mount(opts: { role?: string; promos?: unknown[]; url?: string; restaurants?: string[]; promosBy?: Record<string, unknown[]> } = {}) {
  g.__restaurantIds = opts.restaurants; g.__promosBy = opts.promosBy;
  g.__role = opts.role ?? "owner"; g.__promos = opts.promos ?? []; g.__calls.length = 0; g.__createError = null; g.__deleteError = null; g.__endGate = undefined;
  window.history.pushState({}, "", opts.url ?? "/dashboard/promotions?r=r1");
  const container = window.document.createElement("div");
  window.document.body.appendChild(container);
  const root = createRoot(container);
  root.render(React.createElement(Page));
  await settle();
  return { container, root };
}
const click = async (el: Element | null) => { assert.ok(el, "element to click"); (el as HTMLElement).dispatchEvent(new window.MouseEvent("click", { bubbles: true })); await settle(); };
const setValue = async (el: Element | null, value: string) => {
  assert.ok(el); const proto = el instanceof window.HTMLSelectElement ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  el.dispatchEvent(new window.Event(el instanceof window.HTMLSelectElement ? "change" : "input", { bubbles: true })); await settle();
};
const submit = async (c: Element) => { c.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); await settle(); };

test("list: active and upcoming apart from ended/deactivated, with state and percentage", async () => {
  const { container, root } = await mount({ promos: [promo("a", "active"), promo("u", "upcoming"), promo("e", "ended"), promo("i", "inactive")] });
  const current = [...container.querySelectorAll('[data-promo-list="current"] [data-promotion-row]')].map((r) => r.getAttribute("data-promotion-status"));
  const past = [...container.querySelectorAll('[data-promo-list="past"] [data-promotion-row]')].map((r) => r.getAttribute("data-promotion-status"));
  assert.deepEqual(current, ["active", "upcoming"]);
  assert.deepEqual(past, ["ended", "inactive"]);
  assert.match(container.textContent ?? "", /−20 %/);
  root.unmount();
});

test("« Terminer maintenant » calls end_product_promotion_now for that promotion only", async () => {
  const { container, root } = await mount({ promos: [promo("a", "active")] });
  await click(container.querySelector('[data-promotion-row="a"] [data-action="end-now"]'));
  assert.deepEqual(g.__calls.filter((c: any[]) => c[0] !== "list"), [["end", "r1", "a"]]);
  root.unmount();
});

test("deactivate / reactivate / delete relay to the server; a delete refusal shows the stable message", async () => {
  const { container, root } = await mount({ promos: [promo("a", "active"), promo("i", "inactive")] });
  await click(container.querySelector('[data-promotion-row="a"] [data-action="deactivate"]'));
  await click(container.querySelector('[data-promotion-row="i"] [data-action="reactivate"]'));
  g.__deleteError = "PROMO_A_REFERENCED_BY_ORDER";
  await click(container.querySelector('[data-promotion-row="a"] [data-action="delete"]'));
  assert.deepEqual(g.__calls, [["active", "r1", "a", false], ["active", "r1", "i", true], ["delete", "r1", "a"]]);
  assert.match(container.querySelector("[data-promo-error]")?.textContent ?? "", /ne peut plus être supprimée, désactivez-la/);
  root.unmount();
});

test("« Mettre en promo » from the product sheet pre-fills product, today and closing time (19:00)", async () => {
  const { container, root } = await mount({ url: "/dashboard/promotions?r=r1&product=p2" });
  const form = container.querySelector("[data-promo-form]");
  assert.ok(form, "form opened by the product sheet link");
  assert.equal((form!.querySelector('select[name="product"]') as HTMLSelectElement).value, "p2");
  const end = (form!.querySelector('input[name="end"]') as HTMLInputElement).value;
  const start = (form!.querySelector('input[name="start"]') as HTMLInputElement).value;
  assert.match(end, /T19:00$/);
  assert.equal(end.slice(0, 10), start.slice(0, 10), "same day");
  root.unmount();
});

test("create: relays product, integer percentage, ISO period and ticked modes; no confirmation needed", async () => {
  const { container, root } = await mount({ url: "/dashboard/promotions?r=r1&product=p1" });
  await setValue(container.querySelector('input[name="percentage"]'), "25");
  await click(container.querySelector('input[name="mode"][value="pickup"]'));
  await submit(container);
  const [name, p] = g.__calls[0];
  assert.equal(name, "create");
  assert.deepEqual([p.restaurantId, p.productId, p.percentage, p.modeCodes], ["r1", "p1", 25, ["pickup"]]);
  assert.match(p.startsAt, /Z$/); assert.ok(new Date(p.endsAt) > new Date(p.startsAt));
  root.unmount();
});

test("client guards refuse 0 %, 91 %, empty modes and inverted periods WITHOUT calling the server", async () => {
  const { container, root } = await mount({ url: "/dashboard/promotions?r=r1&product=p1" });
  await click(container.querySelector('input[name="mode"][value="pickup"]'));
  for (const bad of ["0", "91", "abc", ""]) {
    await setValue(container.querySelector('input[name="percentage"]'), bad); await submit(container);
    assert.match(container.querySelector("[data-promo-error]")?.textContent ?? "", /entre 1 et 90/, bad);
  }
  await setValue(container.querySelector('input[name="percentage"]'), "10");
  await click(container.querySelector('input[name="mode"][value="pickup"]')); await submit(container);
  assert.match(container.querySelector("[data-promo-error]")?.textContent ?? "", /au moins un mode/);
  await click(container.querySelector('input[name="mode"][value="pickup"]'));
  await setValue(container.querySelector('input[name="end"]'), "2000-01-01T10:00"); await submit(container);
  assert.match(container.querySelector("[data-promo-error]")?.textContent ?? "", /postérieure au début/);
  assert.equal(g.__calls.length, 0);
  root.unmount();
});

test("R10: > 50 % shows a NON blocking warning and still submits", async () => {
  const { container, root } = await mount({ url: "/dashboard/promotions?r=r1&product=p1" });
  await click(container.querySelector('input[name="mode"][value="delivery"]'));
  await setValue(container.querySelector('input[name="percentage"]'), "60");
  assert.ok(container.querySelector("[data-promo-over50]"), "inline warning while typing");
  await submit(container);
  assert.equal(g.__calls.length, 1, "submitted despite the warning");
  assert.match(container.querySelector("[data-promo-warning]")?.textContent ?? "", /supérieure à 50 %/);
  root.unmount();
});

test("server overlap refusal (PROMO_A_OVERLAP) is shown in French, form stays open", async () => {
  const { container, root } = await mount({ url: "/dashboard/promotions?r=r1&product=p1" });
  g.__createError = "PROMO_A_OVERLAP";
  await setValue(container.querySelector('input[name="percentage"]'), "10");
  await click(container.querySelector('input[name="mode"][value="pickup"]'));
  await submit(container);
  assert.match(container.querySelector("[data-promo-error]")?.textContent ?? "", /déjà une promotion active sur cette période/);
  assert.ok(container.querySelector("[data-promo-form]"));
  root.unmount();
});

test("AUDIT P2 : les produits des sous-catégories sont proposés dans le sélecteur", async () => {
  const { container, root } = await mount({ url: "/dashboard/promotions?r=r1&product=p3" });
  const select = container.querySelector('select[name="product"]') as HTMLSelectElement;
  assert.deepEqual([...select.options].map((o) => o.value), ["p1", "p2", "p3"]);
  assert.equal(select.value, "p3", "produit d'une sous-catégorie pré-sélectionné depuis la fiche");
  root.unmount();
});

test("AUDIT P2 : réponse tardive de A après bascule vers B -> B reste affiché, A n'est jamais réaffiché", async () => {
  let release!: () => void;
  const { container, root } = await mount({
    restaurants: ["r1", "r2"],
    promosBy: { r1: [promo("a", "active", { product_name: "Produit A" })], r2: [promo("b", "active", { product_name: "Produit B" })] },
  });
  assert.ok(container.querySelector('[data-promotion-row="a"]'), (container.textContent ?? "").slice(0, 300));
  g.__endGate = new Promise<void>((r) => { release = r; });
  await click(container.querySelector('[data-promotion-row="a"] [data-action="end-now"]')); // en vol (A)
  await setValue(container.querySelector("select:not([name])"), "r2");                          // bascule vers B
  assert.ok(container.querySelector('[data-promotion-row="b"]'), "B affiché");
  release(); await settle(); await settle();
  assert.ok(container.querySelector('[data-promotion-row="b"]'), "B toujours affiché");
  assert.equal(container.querySelector('[data-promotion-row="a"]'), null, "les promotions de A ne reviennent jamais");
  root.unmount();
});

test("staff may read the list but gets no creation button and no action buttons", async () => {
  const { container, root } = await mount({ role: "staff", promos: [promo("a", "active")] });
  assert.ok(container.querySelector('[data-promotion-row="a"]'));
  assert.equal(container.querySelector('[data-action="new"],[data-action="end-now"],[data-action="delete"],[data-promo-form]'), null);
  root.unmount();
});

test("catalogue product sheet links to the promotions page for that product and restaurant", async () => {
  const src = (await import("node:fs")).readFileSync("app/dashboard/catalogue/page.tsx", "utf8");
  assert.match(src, /href=\{`\/dashboard\/promotions\?r=\$\{encodeURIComponent\(restaurantId\)\}&product=\$\{encodeURIComponent\(p\.product_id\)\}`\}/);
  assert.match(src, /data-action="put-on-promotion"/);
});

test("form helpers: closing time only when unambiguous; fallback 23:59; guards", () => {
  assert.deepEqual(closingTimeFromOpeningHours("Lun-Sam 9:00-19:00"), { h: 19, m: 0 });
  assert.deepEqual(closingTimeFromOpeningHours("9h-12h30 / 14h-19h30 tous les jours"), null, "two different closings -> ambiguous");
  assert.equal(closingTimeFromOpeningHours(null), null);
  assert.equal(closingTimeFromOpeningHours("Ouvert toute la semaine"), null);
  const noon = new Date(2026, 11, 28, 12, 0, 0);
  assert.equal(defaultPromotionPeriod(noon, null).end, "2026-12-28T23:59");
  assert.equal(defaultPromotionPeriod(noon, "10:00-18:30").end, "2026-12-28T18:30");
  assert.equal(defaultPromotionPeriod(new Date(2026, 11, 28, 20, 0), "10:00-18:30").end, "2026-12-28T23:59", "closing already passed");
  assert.equal(validatePromotionDraft({ productId: "p", percentage: "90", start: "2026-12-28T10:00", end: "2026-12-28T11:00", modes: ["pickup"] }), null);
  assert.equal(validatePromotionDraft({ productId: "p", percentage: "91", start: "2026-12-28T10:00", end: "2026-12-28T11:00", modes: ["pickup"] }), "percentage");
  assert.equal(promotionWarnsOver50("51"), true); assert.equal(promotionWarnsOver50("50"), false);
});

after(() => { dom.window.close(); });
