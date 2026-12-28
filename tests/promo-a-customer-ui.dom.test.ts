import { test, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import * as esbuild from "esbuild";

// PROMO-A v1 -- rendu DOM réel : catalogue / fiche produit (MenuItemCard) et ligne d'économie du panier.

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost/",
  pretendToBeVisual: true,
});
const { window } = dom;
(globalThis as any).window = window;
(globalThis as any).document = window.document;
Object.defineProperty(globalThis, "navigator", {
  value: window.navigator,
  configurable: true,
});
(globalThis as any).HTMLElement = window.HTMLElement;
(globalThis as any).Event = window.Event;
(globalThis as any).requestAnimationFrame = window.requestAnimationFrame.bind(window);
(globalThis as any).cancelAnimationFrame = window.cancelAnimationFrame.bind(window);

const React = await import("react");
const { createRoot } = await import("react-dom/client");

const REPO_ROOT = process.cwd();

const aliasPlugin: esbuild.Plugin = {
  name: "at-alias",
  setup(build) {
    build.onResolve({ filter: /^@\// }, (args) => {
      const rel = args.path.slice(2);
      const base = path.join(REPO_ROOT, rel);
      const candidate = ["", ".tsx", ".ts"]
        .map((ext) => base + ext)
        .find((p) => existsSync(p));
      return { path: candidate ?? base };
    });
  },
};

const entrySource = `
export { default as MenuItemCard } from "@/components/MenuItemCard";
export { default as PromoSavingsLine } from "@/components/PromoSavingsLine";
export { default as PromoPrice } from "@/components/PromoPrice";
export { I18nProvider } from "@/lib/i18n-context";
`;

const buildResult = await esbuild.build({
  stdin: {
    contents: entrySource,
    resolveDir: REPO_ROOT,
    loader: "tsx",
  },
  bundle: true,
  write: false,
  format: "esm",
  jsx: "automatic",
  target: "es2022",
  plugins: [aliasPlugin],
  external: ["react", "react-dom", "react-dom/client"],
});
const code = buildResult.outputFiles[0].text;
const tmpDir = mkdtempSync(path.join(REPO_ROOT, "tests", "tmp-dom-"));
const tmpFile = path.join(tmpDir, "PromoUi.mjs");
writeFileSync(tmpFile, code);
const { MenuItemCard, PromoSavingsLine, PromoPrice, I18nProvider } = await import(pathToFileURL(tmpFile).href);
rmSync(tmpDir, { recursive: true, force: true });


const item = { id: "p1", category_id: "c1", name: "Camembert", description: null, short_description: "Lait cru",
  price: 52.5, image_url: null, display_order: 0, is_available: true };
const promo = { product_id: "p1", mode_code: "pickup", promotion_id: "pr-1", percentage: 20,
  reference_price: 52.5, unit_price: 42, ends_at: "2030-01-01T00:00:00Z" };

function mount(node: unknown) {
  const container = window.document.createElement("div");
  window.document.body.appendChild(container);
  const root = createRoot(container);
  root.render(node as never);
  return { container, root };
}
const card = (props: Record<string, unknown>, lang = "fr") =>
  mount(React.createElement(I18nProvider, { lang }, React.createElement(MenuItemCard, {
    item, currency: "EUR", quantity: 0, requiresChoice: false, onAdd: () => {}, onRemove: () => {}, ...props })));
async function waitFor(c: () => boolean, d: string) {
  const start = Date.now();
  while (!c()) { if (Date.now() - start > 2000) throw new Error("waitFor: " + d); await new Promise((r) => setTimeout(r, 5)); }
}
const digits = (s: string | null | undefined) => (s ?? "").replace(/[^0-9,.]/g, "");

for (const variant of ["classic", "editorial"] as const) {
  test(`[${variant}] catalogue/product sheet: struck reference price, discounted price and badge "−20 %"`, async () => {
    const { container, root } = card({ variant, promo });
    await waitFor(() => container.querySelector("[data-promo-price]") !== null, "promo block");
    const ref = container.querySelector("[data-promo-reference]")!;
    assert.ok(ref.className.includes("line-through"), "reference price is struck through")
    assert.match(ref.textContent ?? "", /52,50/);
    assert.match(container.querySelector("[data-promo-unit]")!.textContent ?? "", /42,00/);
    assert.match(container.querySelector("[data-promo-badge]")!.textContent ?? "", /−20 %/);
    assert.match(ref.textContent ?? "", /Prix avant promotion/, "accessible label for the struck price");
    root.unmount();
  });

  test(`[${variant}] no promotion: strictly the historical price, nothing added`, async () => {
    const { container, root } = card({ variant, promo: null });
    await waitFor(() => (container.textContent ?? "").includes("52,50"), "price");
    assert.equal(container.querySelector("[data-promo-price],[data-promo-badge],[data-promo-reference]"), null);
    root.unmount();
  });
}

test("inline card: selected quantity shows the server unit price × quantity", async () => {
  const { container, root } = card({ variant: "classic", promo, quantity: 2, requiresChoice: true,
    inlineChoices: [{ ...item, id: "g1", name: "Nature", short_description: null }], inlineCounts: {}, onChangeChoice: () => {} });
  await waitFor(() => /2\s*×/.test(container.textContent ?? ""), "quantity line");
  assert.match((container.textContent ?? "").replace(/\s/g, " "), /2 × 84,00/);
  root.unmount();
});

test("badge and labels are localised (en/ar) and the percent is the server value", async () => {
  const en = card({ variant: "classic", promo }, "en");
  await waitFor(() => en.container.querySelector("[data-promo-badge]") !== null, "en badge");
  assert.match(en.container.querySelector("[data-promo-badge]")!.textContent ?? "", /−20%/);
  assert.match(en.container.textContent ?? "", /Price before promotion/);
  en.root.unmount();
  const ar = card({ variant: "classic", promo }, "ar");
  await waitFor(() => ar.container.querySelector("[data-promo-badge]") !== null, "ar badge");
  assert.match(ar.container.querySelector("[data-promo-badge]")!.textContent ?? "", /20/);
  ar.root.unmount();
});

test("cart: « Vous économisez X € » is shown only when the saving is positive", async () => {
  const on = mount(React.createElement(I18nProvider, { lang: "fr" }, React.createElement(PromoSavingsLine, { amount: 21, currency: "EUR" })));
  await waitFor(() => on.container.querySelector("[data-promo-savings]") !== null, "savings line");
  assert.match(on.container.textContent ?? "", /Vous économisez/);
  assert.match(on.container.textContent ?? "", /21,00/);
  on.root.unmount();
  const off = mount(React.createElement(I18nProvider, { lang: "fr" }, React.createElement(PromoSavingsLine, { amount: 0, currency: "EUR" })));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(off.container.querySelector("[data-promo-savings]"), null);
  off.root.unmount();
});

test("cart line: unit price block exposes reference, discounted price and badge (PromoPrice)", async () => {
  const { container, root } = mount(React.createElement(I18nProvider, { lang: "fr" }, React.createElement(PromoPrice, { price: 52.5, currency: "EUR", promo })));
  await waitFor(() => container.querySelector("[data-promo-badge]") !== null, "block");
  assert.equal(digits(container.querySelector("[data-promo-unit]")!.textContent), "42,00");
  root.unmount();
});

after(() => { dom.window.close(); });
