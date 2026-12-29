// PROMO-A v1 -- client logic (pure): display amounts come from the server, payload carries ids only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  cartSavings, cartSubtotal, displayUnitPrice, parsePromoPriceChanged, promotionFor, lineSavings,
  PromoPriceChangedError, type PublicPromotion,
} from "../lib/promotions.ts";
import { buildCreateOrderPayload } from "../lib/services/order-payload.ts";

const promo = (over: Partial<PublicPromotion> = {}): PublicPromotion => ({
  product_id: "p1", mode_code: "pickup", promotion_id: "pr-1", percentage: 20,
  reference_price: 52.5, unit_price: 42, ends_at: "2030-01-01T00:00:00Z", ...over });
const item = (id: string, price: number) => ({ id, price }) as any;
const ctx = (mode: string) => ({ mode, customer: { name: "A B", firstName: "A", lastName: "B", street: "1 rue X", postalCode: "75001", city: "Paris", phone: "0612345678", email: "a@b.test" }, tableNumber: null }) as any;

test("promotionFor matches product AND mode; no promotion without a mode", () => {
  const list = [promo()];
  assert.equal(promotionFor(list, "p1", "pickup")?.promotion_id, "pr-1");
  assert.equal(promotionFor(list, "p1", "delivery"), null);
  assert.equal(promotionFor(list, "p2", "pickup"), null);
  assert.equal(promotionFor(list, "p1", null), null);
  assert.equal(promotionFor(null, "p1", "pickup"), null);
});

test("subtotal and savings use the server unit price (cart 105 -> 84, saves 21)", () => {
  const lines = [{ item: item("p1", 52.5), quantity: 2 }];
  assert.equal(cartSubtotal(lines, [promo()], "pickup"), 84);
  assert.equal(cartSavings(lines, [promo()], "pickup"), 21);
  assert.equal(cartSubtotal(lines, [promo()], "delivery"), 105, "promotion not covering the mode");
  assert.equal(cartSavings(lines, [], "pickup"), 0);
  assert.equal(displayUnitPrice(item("p1", 52.5), promo()), 42);
  assert.equal(lineSavings(null, 3), 0);
});

test("savings and subtotal are exact in cents (no float drift)", () => {
  const p = promo({ reference_price: 19.99, unit_price: 10 });
  const lines = [{ item: item("p1", 19.99), quantity: 3 }, { item: item("p2", 0.1), quantity: 3 }];
  assert.equal(cartSubtotal(lines, [p], "pickup"), 30.3);
  assert.equal(cartSavings(lines, [p], "pickup"), 29.97);
});

test("create_order payload: only expected promotion id + displayed unit price (compare-only) are added; historical payload unchanged", () => {
  const lines = [{ item: item("p1", 52.5), quantity: 2 }, { item: item("p2", 5), quantity: 1 }] as any;
  const base = buildCreateOrderPayload({ slug: "s", context: ctx("pickup"), lines, lang: "fr" });
  const withPromo = buildCreateOrderPayload({ slug: "s", context: ctx("pickup"), lines, lang: "fr", promotions: [promo()] });
  assert.deepEqual(base.p_items, [
    { menu_item_id: "p1", quantity: 2, option_item_id: null },
    { menu_item_id: "p2", quantity: 1, option_item_id: null }]);
  assert.deepEqual(withPromo.p_items, [
    { menu_item_id: "p1", quantity: 2, option_item_id: null, expected_promotion_id: "pr-1", expected_unit_price: 42 },
    { menu_item_id: "p2", quantity: 1, option_item_id: null }]);
  // Le prix AFFICHÉ n'est transmis que pour COMPARAISON (expected_unit_price) ; aucun champ facturable.
  assert.doesNotMatch(JSON.stringify(withPromo).replace(/expected_unit_price/g, ""), /unit_price|"price"|line_total|reference_price|percentage/);
  const other = buildCreateOrderPayload({ slug: "s", context: ctx("delivery"), lines, lang: "fr", promotions: [promo()] });
  assert.equal("expected_promotion_id" in other.p_items[0], false, "promotion of another mode is not announced");
});

test("PROMO_A_PRICE_CHANGED classification needs code AND message; lines come from details", () => {
  const details = JSON.stringify([{ menu_item_id: "p1", expected_promotion_id: "pr-1", promotion_id: null, percentage: null, reference_price: 52.5, unit_price: 52.5 }]);
  const lines = parsePromoPriceChanged({ code: "P0001", message: "PROMO_A_PRICE_CHANGED", details });
  assert.equal(lines?.length, 1); assert.equal(lines?.[0].unit_price, 52.5);
  assert.equal(parsePromoPriceChanged({ code: "P0001", message: "autre" }), null);
  assert.equal(parsePromoPriceChanged({ code: "22001", message: "PROMO_A_PRICE_CHANGED" }), null);
  assert.deepEqual(parsePromoPriceChanged({ code: "P0001", message: "PROMO_A_PRICE_CHANGED", details: "not json" }), []);
  assert.equal(new PromoPriceChangedError([]).message, "PROMO_A_PRICE_CHANGED");
});

test("wiring: MenuView reconfirms (no auto-retry, cart kept) and the RPC error is mapped before the generic one", () => {
  const menu = readFileSync("components/MenuView.tsx", "utf8");
  assert.match(menu, /err instanceof PromoPriceChangedError[\s\S]{0,260}setSubmitError\(t\("promoPriceChanged"\)\);\s*return;/);
  assert.match(menu, /const totalPrice = cartSubtotal\(lines, promotions, serviceMode\);/);
  assert.match(menu, /\n\s+promotions,\n\s+\/\/ OPTION « MISE SOUS VIDE »/);
  const orders = readFileSync("lib/services/orders.ts", "utf8");
  assert.ok(orders.indexOf("parsePromoPriceChanged(error)") < orders.indexOf("throw new Error(error.message)"));
  assert.match(readFileSync("components/CartPanel.tsx", "utf8"), /<PromoSavingsLine amount=\{cartSavings\(lines, promotions, serviceMode\)\}/);
});

test("WhatsApp staff message: line price follows the promotion, totals stay the server's", async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://placeholder.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "placeholder";
  const { buildWhatsAppUrl } = await import("../lib/whatsapp.ts");
  const restaurant = { slug: "s", name: "Sanaa", config: { currency: "EUR", whatsapp_number: "+33600000000" } } as never;
  const pickup = { mode: "pickup", customer: { name: "N", street: "", postalCode: "", city: "", phone: "0600000000", email: "" } } as never;
  const lines = [{ item: { id: "p1", name: "Camembert", price: 52.5 }, quantity: 2 }] as never;
  const totals = { subtotal: 84, deliveryFee: 0, total: 84 };
  const decode = (u: string) => decodeURIComponent(new URL(u).searchParams.get("text") ?? "").replace(/\s/g, " ");
  const withPromo = decode(buildWhatsAppUrl(restaurant, lines, pickup, totals, "fr", 7, null, null, [promo()]));
  assert.match(withPromo, /2x Camembert — 84,00/);
  assert.doesNotMatch(withPromo, /105,00/);
  const without = decode(buildWhatsAppUrl(restaurant, lines, pickup, { subtotal: 105, deliveryFee: 0, total: 105 }, "fr", 7));
  assert.match(without, /2x Camembert — 105,00/, "historical message unchanged without promotions");
});
