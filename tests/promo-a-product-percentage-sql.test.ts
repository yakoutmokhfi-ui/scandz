// PROMO-A v1 -- isolated PGlite proofs (no remote connection, no mocked pricing).
// Baseline = repository chain through B234 + B5, then DRAFT-lot-promo-a-product-percentage-v1.sql.
// Run: node --experimental-strip-types --import ./tests/register.mjs --test tests/promo-a-product-percentage-sql.test.ts
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { makeBaseline, readSql, coSig, resSig, migrationFile as b5 } from "../supabase/tests/b5/bootstrap.mjs";

const MIGRATION = "DRAFT-lot-promo-a-product-percentage-v1.sql";
const ROLLBACK = "DRAFT-lot-promo-a-product-percentage-v1-ROLLBACK.sql";
const PRE_PROMO_CREATE_ORDER_MD5 = "dffdcb4a14555780f3b8b510b494b1e6";
const md5Of = async (d: any, sig: string) => (await d.query(
  "select md5(replace(pg_get_functiondef($1::regprocedure), chr(13)||chr(10), chr(10))) m", [sig])).rows[0].m as string;

const db = await makeBaseline({ withBtreeGist: true });
after(async () => { await db.close(); });
await db.exec(readSql(b5));

const id = (n: number) => `0a000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const A = id(1), B = id(2), owner = id(3), manager = id(4), staff = id(5), operator = id(6), ownerB = id(7), catA = id(9), catB = id(10);
await db.exec(`insert into auth.users(id,email) values ${[owner, manager, staff, operator, ownerB].map((u, i) => `('${u}','pa-${i}@example.test')`).join(",")};
  insert into restaurants(id,name,slug,status,is_active,country) values ('${A}','Promo A','promo-a','active',true,'FR'),('${B}','Promo B','promo-b','active',true,'FR');
  insert into restaurant_users(restaurant_id,user_id,role) values ('${A}','${owner}','owner'),('${A}','${manager}','manager'),('${A}','${staff}','staff'),('${B}','${ownerB}','owner');
  insert into scanym_operators(user_id) values ('${operator}');
  insert into restaurant_configs(restaurant_id,whatsapp_number,currency,next_order_number) values ('${A}','+33600000000','EUR',1),('${B}','+33600000000','EUR',1);
  insert into restaurant_sale_modes(restaurant_id,mode_code,enabled,config) values
    ('${A}','delivery',true,'{}'),('${A}','pickup',true,'{}'),('${B}','delivery',true,'{}'),('${B}','pickup',true,'{}');
  insert into restaurant_delivery_countries(restaurant_id,country_code) values ('${A}','FR'),('${B}','FR');
  insert into restaurant_sale_mode_fulfillments(restaurant_id,mode_code,fulfillment_code,provider,enabled,display_order,zone_prefixes,is_fallback,pricing_mode,fixed_fee)
    values ('${A}','delivery','local','internal',true,1,array['75'],false,'fixed',6.90),('${B}','delivery','local','internal',true,1,array['75'],false,'fixed',6.90);
  insert into menu_categories(id,restaurant_id,name,display_order) values ('${catA}','${A}','Cat A',1),('${catB}','${B}','Cat B',1);`);

let seq = 100;
const product = async (price: string | number, cat = catA) => (await db.query<{ id: string }>(
  "insert into menu_items(category_id,name,price,is_available,display_order) values ($1,$2,$3,true,1) returning id",
  [cat, `P${seq++}`, price])).rows[0].id;
const customer = { first_name: "Ada", last_name: "Lovelace", phone: "0612345678", email: "ada@example.test",
  address: "1 rue Test, 75001 Paris", postalCode: "75001", street: "1 rue Test", city: "Paris", country: "FR" };
const asUser = async (sql: string, args: unknown[] = [], uid: string | null = owner, role = "authenticated") =>
  db.transaction(async tx => {
    await tx.query("select set_config('test.uid',$1,true)", [uid ?? ""]);
    await tx.exec(`set local role ${role}`);
    return tx.query<Record<string, any>>(sql, args);
  });
const order = async (items: any[], { slug = "promo-a", mode = "pickup" } = {}) => db.transaction(async tx => {
  await tx.exec("set local role anon");
  return (await tx.query<Record<string, any>>(
    `select order_id, subtotal::text, delivery_fee::text, total::text
       from public.create_order($1,$2,$3::jsonb,null,$4::jsonb,null,'fr',false)`,
    [slug, mode, JSON.stringify(items), JSON.stringify(customer)])).rows[0];
});
const counts = async () => JSON.stringify((await db.query(
  `select (select count(*) from orders) o,(select count(*) from order_items) i,(select sum(next_order_number) from restaurant_configs) n`)).rows[0]);
const hour = 3600_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();
const promo = async (productId: string, pct: number, { from = -hour, to = 24 * hour, modes = ["pickup", "delivery"], uid = owner, rid = A } = {}) =>
  (await asUser("select public.create_product_promotion($1,$2,$3,$4,$5,$6::text[]) r",
    [rid, productId, pct, iso(from), iso(to), modes], uid)).rows[0].r as { id: string; warning_over_50: boolean };
const price = async (p: string, mode = "pickup", at = new Date().toISOString(), rid = A) => (await db.query<Record<string, any>>(
  "select reference_price::text rp, promotion_id, percentage, unit_price::text up from public.resolve_product_price($1,$2,$3,$4)", [rid, p, mode, at])).rows;

// Capture pre-PROMO-A behaviour on an unpromoted product, before the migration.
const legacyProduct = await product("12.40");
const legacyBefore = await order([{ menu_item_id: legacyProduct, quantity: 3 }]);
const aclBefore = (await db.query("select proacl::text acl, pg_get_function_arguments(oid) args, prosecdef, proconfig::text cfg from pg_proc where oid=$1::regprocedure", [coSig])).rows[0];
assert.equal(await md5Of(db, coSig), PRE_PROMO_CREATE_ORDER_MD5, "pre-PROMO-A create_order pin");
const resolverBefore = await md5Of(db, resSig);
await db.exec(readSql(MIGRATION));

test("R1 table shape, bounds and RLS: no anonymous or direct writes", async () => {
  const cols = (await db.query("select column_name from information_schema.columns where table_name='product_promotion' order by 1")).rows.map((r: any) => r.column_name);
  for (const c of ["id", "restaurant_id", "product_id", "percentage", "starts_at", "ends_at", "mode_codes", "is_active", "created_by", "created_at", "updated_at"]) assert.ok(cols.includes(c), c);
  assert.equal((await db.query<Record<string, any>>("select relrowsecurity r from pg_class where relname='product_promotion'")).rows[0].r, true);
  const p = await product(10);
  await assert.rejects(asUser("insert into product_promotion(restaurant_id,product_id,percentage,starts_at,ends_at,mode_codes) values ($1,$2,10,now(),now()+interval '1 day',array['pickup'])", [A, p], owner), /permission denied/);
  await assert.rejects(asUser("select * from product_promotion", [], null, "anon"), /permission denied/);
  for (const bad of [0, 91, -5]) await assert.rejects(promo(p, bad), /PROMO_A_INVALID_PERCENTAGE/);
  await assert.rejects(asUser("select create_product_promotion($1,$2,10,$3,$3,array['pickup'])", [A, p, iso(0)]), /PROMO_A_INVALID_PERIOD/);
  await assert.rejects(promo(p, 10, { modes: [] }), /PROMO_A_INVALID_MODE/);
  await assert.rejects(promo(p, 10, { modes: ["table"] }), /PROMO_A_INVALID_MODE/); // not a sale mode of this merchant
  await assert.rejects(db.query("insert into product_promotion(restaurant_id,product_id,percentage,starts_at,ends_at,mode_codes) values ($1,$2,10,now(),now()+interval '1 day',array['teleport'])", [A, p]), /PROMO_A_INVALID_MODE/);
  await assert.rejects(db.query("insert into product_promotion(restaurant_id,product_id,percentage,starts_at,ends_at,mode_codes) values ($1,$2,10,now(),now()+interval '1 day','{}')", [A, p]), /product_promotion_modes_chk/);
  const ok = await promo(p, 90); assert.equal(ok.warning_over_50, true);
  const q = await product(10); assert.equal((await promo(q, 50)).warning_over_50, false);
  assert.equal((await promo(await product(10), 51)).warning_over_50, true);
});

test("R1 immutability: only is_active / ends_at move", async () => {
  const p = await product(10); const { id: pid } = await promo(p, 20);
  for (const set of ["percentage=30", "starts_at=starts_at-interval '1 hour'", "mode_codes=array['delivery']", "product_id='" + (await product(5)) + "'", "restaurant_id='" + B + "'"])
    await assert.rejects(db.query(`update product_promotion set ${set} where id=$1`, [pid]), /PROMO_A_IMMUTABLE/);
  await db.query("update product_promotion set is_active=false where id=$1", [pid]);
});

test("R2 overlap refused with PROMO_A_OVERLAP; adjacency, inactive and reactivation", async () => {
  const p = await product(10);
  const first = await promo(p, 10, { from: 0, to: 2 * hour });
  await assert.rejects(promo(p, 20, { from: hour, to: 3 * hour }), /PROMO_A_OVERLAP/);
  await assert.rejects(promo(p, 20, { from: -hour, to: hour, modes: ["delivery"] }), /PROMO_A_OVERLAP/, "overlap is per product, whatever the modes");
  const next = await promo(p, 20, { from: 2 * hour, to: 4 * hour }); // [) -> adjacent allowed
  await asUser("select set_product_promotion_active($1,$2,false)", [A, first.id]);
  const during = await promo(p, 30, { from: hour, to: 90 * 60_000 }); // fits in the gap left by the inactive one
  await assert.rejects(asUser("select set_product_promotion_active($1,$2,true)", [A, first.id]), /PROMO_A_OVERLAP/);
  assert.ok(next.id && during.id);
  // Raw DB constraint also refuses (defence in depth, no RPC involved).
  await assert.rejects(db.query("insert into product_promotion(restaurant_id,product_id,percentage,starts_at,ends_at,mode_codes) values ($1,$2,10,$3,$4,array['pickup'])", [A, p, iso(hour), iso(3 * hour)]), /product_promotion_no_overlap/);
});

test("R3/R4/R5 resolve_product_price: active, inactive, expired, future, uncovered mode, boundaries", async () => {
  const p = await product("20.00");
  const act = await promo(p, 25, { from: -hour, to: hour, modes: ["pickup"] });
  const now = new Date().toISOString();
  assert.deepEqual((await price(p, "pickup", now))[0], { rp: "20.00", promotion_id: act.id, percentage: 25, up: "15.00" });
  assert.equal((await price(p, "delivery", now))[0].promotion_id, null, "uncovered mode");
  assert.equal((await price(p, "delivery", now))[0].up, "20.00");
  assert.equal((await price(p, "pickup", iso(2 * hour)))[0].promotion_id, null, "expired");
  assert.equal((await price(p, "pickup", iso(-2 * hour)))[0].promotion_id, null, "future (before starts_at)");
  const row = (await db.query<any>("select starts_at, ends_at from product_promotion where id=$1", [act.id])).rows[0];
  assert.equal((await price(p, "pickup", row.starts_at.toISOString()))[0].promotion_id, act.id, "starts_at inclusive");
  assert.equal((await price(p, "pickup", row.ends_at.toISOString()))[0].promotion_id, null, "ends_at exclusive");
  await asUser("select set_product_promotion_active($1,$2,false)", [A, act.id]);
  assert.equal((await price(p, "pickup", now))[0].promotion_id, null, "inactive");
  assert.equal((await db.query<Record<string, any>>("select price::text p from menu_items where id=$1", [p])).rows[0].p, "20.00", "R3 reference never modified");
});

test("R4 half-up rounding on edge cases", async () => {
  const cases: [string, number, string][] = [
    ["4.69", 50, "2.35"],   // 2.345  -> half-up (banker's would give 2.34)
    ["19.99", 50, "10.00"], // 9.995  -> 10.00
    ["2.01", 50, "1.01"],   // 1.005  -> 1.01 (binary float would give 1.00)
    ["0.05", 90, "0.01"],   // 0.005  -> 0.01
    ["0.01", 90, "0.00"],   // 0.001  -> 0.00 : free line, flagged in the report
    ["9.99", 1, "9.89"],    // 9.8901 -> 9.89
  ];
  for (const [ref, pct, expected] of cases) {
    const p = await product(ref); await promo(p, pct);
    assert.equal((await price(p))[0].up, expected, `${ref} at ${pct}%`);
  }
});

test("R6/R4 order: tampered client price ignored, snapshot persisted, line_total and subtotal exact", async () => {
  const p = await product("19.99"); const q = await product("5.00");
  const pr = await promo(p, 50);
  const row = await order([
    { menu_item_id: p, quantity: 3, expected_promotion_id: pr.id, expected_unit_price: 10, unit_price: 0.01, price: 0.01, line_total: 0.03 },
    { menu_item_id: q, quantity: 2 }]);
  assert.equal(row.subtotal, "40.00"); // 3 x 10.00 + 2 x 5.00
  const lines = (await db.query<any>("select menu_item_id, unit_price::text up, line_total::text lt, reference_price::text rp, promotion_id, promotion_percentage from order_items where order_id=$1", [row.order_id])).rows;
  const lp = lines.find((l: any) => l.menu_item_id === p), lq = lines.find((l: any) => l.menu_item_id === q);
  assert.deepEqual([lp.up, lp.lt, lp.rp, lp.promotion_id, lp.promotion_percentage], ["10.00", "30.00", "19.99", pr.id, 50]);
  assert.deepEqual([lq.up, lq.lt, lq.rp, lq.promotion_id, lq.promotion_percentage], ["5.00", "10.00", "5.00", null, null]);
});

test("non-regression: unpromoted order is byte-identical in amounts to pre-migration behaviour", async () => {
  const after = await order([{ menu_item_id: legacyProduct, quantity: 3 }]);
  assert.deepEqual([after.subtotal, after.delivery_fee, after.total], [legacyBefore.subtotal, legacyBefore.delivery_fee, legacyBefore.total]);
  assert.equal(after.subtotal, "37.20");
});

test("R7 price changed between cart and validation: PROMO_A_PRICE_CHANGED, whole order rolled back", async () => {
  const p = await product("10.00"); const q = await product("4.00");
  const pr = await promo(p, 20);
  // Cart saw the promotion and the order passes while it is live.
  await order([{ menu_item_id: p, quantity: 1, expected_promotion_id: pr.id, expected_unit_price: 8 }]);
  const before = await counts();
  // Client without knowledge of the promotion (absent key) while one is live -> refused, no silent change.
  await assert.rejects(order([{ menu_item_id: q, quantity: 1 }, { menu_item_id: p, quantity: 1 }]), (e: any) => {
    assert.match(e.message, /PROMO_A_PRICE_CHANGED/);
    const lines = JSON.parse(e.detail);
    assert.equal(lines.length, 1); assert.equal(lines[0].menu_item_id, p); assert.equal(lines[0].promotion_id, pr.id); assert.equal(lines[0].unit_price, 8);
    return true;
  });
  assert.equal(await counts(), before, "no order, no item, no order number consumed");
  // The promotion expires between cart and validation.
  await asUser("select end_product_promotion_now($1,$2)", [A, pr.id]);
  await assert.rejects(order([{ menu_item_id: p, quantity: 1, expected_promotion_id: pr.id, expected_unit_price: 8 }]), (e: any) => {
    const lines = JSON.parse(e.detail); assert.equal(lines[0].promotion_id, null); assert.equal(lines[0].unit_price, 10); return true;
  });
  assert.equal(await counts(), before);
  // Re-confirmed cart (no promotion any more) passes at the full price.
  assert.equal((await order([{ menu_item_id: p, quantity: 1 }])).subtotal, "10.00");
});

test("AUDIT P1 : même promotion, prix catalogue modifié (15 -> 30) => PROMO_A_PRICE_CHANGED, aucune commande", async () => {
  const p = await product("30.00"); const pr = await promo(p, 50);
  // Le client affiche 15,00 ; le prix de référence passe à 60 (promotion inchangée -> 30,00).
  await db.query("update menu_items set price=60 where id=$1", [p]);
  const before = await counts();
  await assert.rejects(order([{ menu_item_id: p, quantity: 1, expected_promotion_id: pr.id, expected_unit_price: 15 }]), (e: any) => {
    assert.match(e.message, /PROMO_A_PRICE_CHANGED/);
    const lines = JSON.parse(e.detail);
    assert.equal(lines[0].promotion_id, pr.id); assert.equal(lines[0].unit_price, 30); assert.equal(lines[0].expected_unit_price, 15);
    return true;
  });
  assert.equal(await counts(), before, "aucune commande ni numéro consommé");
  // Reconfirmé à 30,00 : accepté, et c'est bien le prix serveur qui est facturé.
  assert.equal((await order([{ menu_item_id: p, quantity: 1, expected_promotion_id: pr.id, expected_unit_price: 30 }])).subtotal, "30.00");
  // Prix attendu absent alors qu'une promotion est annoncée : refusé (fail-closed).
  await assert.rejects(order([{ menu_item_id: p, quantity: 1, expected_promotion_id: pr.id }]), /PROMO_A_PRICE_CHANGED/);
});

test("R8 delivery threshold discount computed on the subtotal AFTER product promotions", async () => {
  const rule = (await db.query<any>("select id from restaurant_sale_mode_fulfillments where restaurant_id=$1", [A])).rows[0].id;
  await db.query("update restaurant_sale_mode_fulfillments set discount_enabled=true, discount_threshold=100, discount_percentage=50 where id=$1", [rule]);
  const p = await product("52.50");
  // Before promotion: 2 x 52.50 = 105 >= 100 -> delivery fee discounted (6.90 -> 3.45).
  const base = await order([{ menu_item_id: p, quantity: 2 }], { mode: "delivery" });
  assert.deepEqual([base.subtotal, base.delivery_fee], ["105.00", "3.45"]);
  // After a 20 % promotion: 2 x 42.00 = 84 < 100 -> delivery discount NOT applied.
  const pr = await promo(p, 20);
  const promoted = await order([{ menu_item_id: p, quantity: 2, expected_promotion_id: pr.id, expected_unit_price: 42 }], { mode: "delivery" });
  assert.deepEqual([promoted.subtotal, promoted.delivery_fee, promoted.total], ["84.00", "6.90", "90.90"]);
  assert.equal(await md5Of(db, resSig), resolverBefore, "delivery resolver untouched");
  // Promotion not covering delivery leaves the delivery cart at 105.
  const p2 = await product("52.50"); const pr2 = await promo(p2, 20, { modes: ["pickup"] });
  assert.equal((await order([{ menu_item_id: p2, quantity: 2 }], { mode: "delivery" })).delivery_fee, "3.45");
  assert.ok(pr2.id);
  await db.query("update restaurant_sale_mode_fulfillments set discount_enabled=false, discount_threshold=null, discount_percentage=null where id=$1", [rule]);
});

test("R9 deletion refused once referenced; deactivation accepted; validated order keeps its prices", async () => {
  const p = await product("10.00"); const pr = await promo(p, 30);
  const row = await order([{ menu_item_id: p, quantity: 2, expected_promotion_id: pr.id, expected_unit_price: 7 }]);
  await assert.rejects(asUser("select delete_product_promotion($1,$2)", [A, pr.id]), /PROMO_A_REFERENCED_BY_ORDER/);
  await assert.rejects(db.query("delete from product_promotion where id=$1", [pr.id]), /order_items_promotion_fk|violates foreign key/);
  await asUser("select set_product_promotion_active($1,$2,false)", [A, pr.id]);
  await asUser("select end_product_promotion_now($1,$2)", [A, pr.id]);
  const line = (await db.query<any>("select unit_price::text up, line_total::text lt, promotion_id, promotion_percentage from order_items where order_id=$1", [row.order_id])).rows[0];
  assert.deepEqual([line.up, line.lt, line.promotion_id, line.promotion_percentage], ["7.00", "14.00", pr.id, 30]);
  assert.equal((await db.query<Record<string, any>>("select subtotal::text s from orders where id=$1", [row.order_id])).rows[0].s, "14.00");
  const unused = await promo(await product("3.00"), 10);
  await asUser("select delete_product_promotion($1,$2)", [A, unused.id]);
  assert.equal((await db.query<Record<string, any>>("select count(*)::int n from product_promotion where id=$1", [unused.id])).rows[0].n, 0);
});

test("« Terminer maintenant »: running -> ends_at=now(); upcoming -> deactivated; idempotent", async () => {
  const p = await product(10); const running = await promo(p, 10, { from: -hour, to: hour });
  await asUser("select end_product_promotion_now($1,$2)", [A, running.id]);
  const r = (await db.query<any>("select ends_at, is_active from product_promotion where id=$1", [running.id])).rows[0];
  assert.ok(r.ends_at.getTime() <= Date.now() && r.is_active);
  assert.equal((await price(p))[0].promotion_id, null);
  const upcoming = await promo(await product(10), 10, { from: hour, to: 2 * hour });
  await asUser("select end_product_promotion_now($1,$2)", [A, upcoming.id]);
  assert.equal((await db.query<Record<string, any>>("select is_active a from product_promotion where id=$1", [upcoming.id])).rows[0].a, false);
  await asUser("select end_product_promotion_now($1,$2)", [A, running.id]);
});

test("multi-tenant isolation: forged product_id never reaches another tenant", async () => {
  const pa = await product("10.00"), pb = await product("10.00", catB);
  const prA = await promo(pa, 50);
  assert.equal((await price(pa, "pickup", new Date().toISOString(), B)).length, 0, "A product through B restaurant: no row");
  assert.equal((await price(pb, "pickup", new Date().toISOString(), A)).length, 0);
  assert.equal((await price(pb, "pickup", new Date().toISOString(), B))[0].up, "10.00");
  await assert.rejects(order([{ menu_item_id: pa, quantity: 1, expected_promotion_id: prA.id }], { slug: "promo-b" }), /Article indisponible/);
  assert.equal((await order([{ menu_item_id: pb, quantity: 1 }], { slug: "promo-b" })).subtotal, "10.00");
  await assert.rejects(promo(pa, 10, { uid: ownerB, rid: B }), /PROMO_A_PRODUCT_UNAVAILABLE/);
  await assert.rejects(promo(pa, 10, { uid: ownerB, rid: A }), /Not authorized/);
  await assert.rejects(asUser("select set_product_promotion_active($1,$2,false)", [B, prA.id], ownerB), /PROMO_A_NOT_FOUND/);
  await assert.rejects(asUser("select end_product_promotion_now($1,$2)", [B, prA.id], ownerB), /PROMO_A_NOT_FOUND/);
  await assert.rejects(asUser("select delete_product_promotion($1,$2)", [B, prA.id], ownerB), /PROMO_A_NOT_FOUND/);
  assert.equal((await asUser("select count(*)::int n from product_promotion", [], ownerB)).rows[0].n, 0, "RLS: B sees none of A");
  assert.equal((await asUser("select public.list_merchant_product_promotions($1) r", [A], owner)).rows[0].r.length > 0, true);
  await assert.rejects(asUser("select public.list_merchant_product_promotions($1)", [A], ownerB), /Not authorized/);
});

test("access control: merchant RPCs need owner/manager/operator; anon and staff refused; resolver internal", async () => {
  const p = await product(10);
  const call = (uid: string | null, role = "authenticated") => asUser("select create_product_promotion($1,$2,10,$3,$4,array['pickup'])", [A, p, iso(-hour), iso(hour)], uid, role);
  await assert.rejects(call(null, "anon"), /permission denied/);
  await assert.rejects(call(null), /Authentication required/);
  await assert.rejects(call(staff), /Not authorized/);
  const pr = await promo(p, 10, { uid: manager });
  await asUser("select set_product_promotion_active($1,$2,false)", [A, pr.id], operator);
  await assert.rejects(asUser("select resolve_product_price($1,$2,'pickup',now())", [A, p], owner), /permission denied/);
  await assert.rejects(asUser("select resolve_product_price($1,$2,'pickup',now())", [A, p], null, "anon"), /permission denied/);
  assert.equal((await asUser("select count(*)::int n from product_promotion", [], staff)).rows[0].n > 0, true, "staff may read (RLS member)");
  assert.equal((await asUser("select * from get_restaurant_public_promotions('promo-a')", [], null, "anon")).rowCount, 1);
});

test("public RPC returns only live promotions with server-computed prices", async () => {
  const p = await product("10.00"); const pr = await promo(p, 15, { modes: ["pickup"] });
  await promo(await product("10.00"), 15, { from: hour, to: 2 * hour });
  const list = (await asUser("select get_restaurant_public_promotions('promo-a') r", [], null, "anon")).rows[0].r as any[];
  const mine = list.filter(x => x.product_id === p);
  assert.deepEqual(mine.map(x => [x.mode_code, x.promotion_id, x.percentage, x.reference_price, x.unit_price]), [["pickup", pr.id, 15, 10, 8.5]]);
  assert.equal(list.some(x => x.promotion_id !== null && new Date(x.ends_at) < new Date()), false);
  assert.deepEqual((await asUser("select get_restaurant_public_promotions('unknown') r", [], null, "anon")).rows[0].r, []);
});

test("migration hygiene: ACL/signature of create_order unchanged, no trigger disabled, idempotent re-run", async () => {
  const after = (await db.query("select proacl::text acl, pg_get_function_arguments(oid) args, prosecdef, proconfig::text cfg from pg_proc where oid=$1::regprocedure", [coSig])).rows[0];
  assert.deepEqual(after, aclBefore);
  assert.equal((await db.query<Record<string, any>>("select count(*)::int n from pg_proc where proname='create_order' and pronamespace='public'::regnamespace")).rows[0].n, 1);
  assert.equal((await db.query<Record<string, any>>("select count(*)::int n from pg_trigger t join pg_class c on c.oid=t.tgrelid where not t.tgisinternal and t.tgenabled <> 'O'")).rows[0].n, 0);
  const md5 = await md5Of(db, coSig);
  await db.exec(readSql(MIGRATION));
  assert.equal(await md5Of(db, coSig), md5, "idempotent re-run keeps the same body");
  assert.equal(await md5Of(db, resSig), resolverBefore);
});

test("rollback: restores create_order byte-for-byte, drops PROMO-A objects, refuses when orders reference promotions", async () => {
  await assert.rejects(db.exec(readSql(ROLLBACK)), /PROMO_A_ROLLBACK_REFUSED/); // earlier tests created promoted orders
  // Clean isolated chain: migration then rollback.
  const d2 = await makeBaseline({ withBtreeGist: true });
  try {
    await d2.exec(readSql(b5));
    assert.equal(await md5Of(d2, coSig), PRE_PROMO_CREATE_ORDER_MD5);
    const cols0 = (await d2.query("select column_name from information_schema.columns where table_name='order_items' order by 1")).rows;
    await d2.exec(readSql(MIGRATION));
    assert.notEqual(await md5Of(d2, coSig), PRE_PROMO_CREATE_ORDER_MD5);
    await d2.exec(readSql(ROLLBACK));
    assert.equal(await md5Of(d2, coSig), PRE_PROMO_CREATE_ORDER_MD5, "create_order restored exactly");
    assert.equal(await md5Of(d2, resSig), resolverBefore);
    assert.deepEqual((await d2.query("select column_name from information_schema.columns where table_name='order_items' order by 1")).rows, cols0);
    assert.equal((await d2.query<Record<string, any>>("select to_regclass('public.product_promotion') t, to_regprocedure('public.resolve_product_price(uuid,uuid,text,timestamptz)') f")).rows[0].t, null);
    await d2.exec(readSql(ROLLBACK)); // idempotent
    await d2.exec(readSql(MIGRATION)); // and re-applicable
    assert.equal((await d2.query<Record<string, any>>("select to_regclass('public.product_promotion') is not null ok")).rows[0].ok, true);
  } finally { await d2.close(); }
});

test("AUDIT P2 réapplication : une restriction ajoutée après coup n'est JAMAIS effacée (SCANYM_SCHEMA_DRIFT)", async () => {
  const d2 = await makeBaseline({ withBtreeGist: true });
  try {
    await d2.exec(readSql(b5)); await d2.exec(readSql(MIGRATION));
    await d2.exec(readSql(MIGRATION)); // inchangée : ré-application acceptée
    // (1) corps durci par un opérateur
    const sig = "public.create_product_promotion(uuid,uuid,integer,timestamptz,timestamptz,text[])";
    const def = (await d2.query<Record<string, any>>("select pg_get_functiondef($1::regprocedure) d", [sig])).rows[0].d as string;
    const hardened = def.replace(/begin\n/, "begin\n  if true then null; end if; -- restriction ajoutée après coup\n");
    assert.notEqual(hardened, def);
    await d2.exec(hardened);
    const md5Hard = await md5Of(d2, sig);
    await assert.rejects(d2.exec(readSql(MIGRATION)), /SCANYM_SCHEMA_DRIFT/);
    assert.equal(await md5Of(d2, sig), md5Hard, "le corps durci est conservé");
    // (2) droit retiré (REVOKE) sur la RPC publique
    const d3 = await makeBaseline({ withBtreeGist: true });
    try {
      await d3.exec(readSql(b5)); await d3.exec(readSql(MIGRATION));
      await d3.exec("revoke execute on function public.get_restaurant_public_promotions(text) from anon");
      await assert.rejects(d3.exec(readSql(MIGRATION)), /SCANYM_SCHEMA_DRIFT/);
      assert.equal((await d3.query<Record<string, any>>("select has_function_privilege('anon','public.get_restaurant_public_promotions(text)','execute') x")).rows[0].x, false, "le REVOKE est conservé");
    } finally { await d3.close(); }
  } finally { await d2.close(); }
});

test("AUDIT P2 rollback : statistique tierce ou fonction dépendante => refus, objets intacts", async () => {
  // (a) statistique étendue tierce sur order_items référençant une colonne PROMO-A
  const d2 = await makeBaseline({ withBtreeGist: true });
  try {
    await d2.exec(readSql(b5)); await d2.exec(readSql(MIGRATION));
    await d2.exec("create statistics public.third_party_stat (dependencies) on promotion_id, reference_price from public.order_items");
    await assert.rejects(d2.exec(readSql(ROLLBACK)), /PROMO_A_ROLLBACK_REFUSED/);
    assert.equal((await d2.query<Record<string, any>>("select count(*)::int n from pg_statistic_ext where stxname='third_party_stat'")).rows[0].n, 1, "statistique tierce intacte");
    assert.ok((await d2.query<Record<string, any>>("select to_regclass('public.product_promotion') t")).rows[0].t, "rien n'a été supprimé");
  } finally { await d2.close(); }
  // (b) fonction existante (non PROMO-A) qui lit une colonne PROMO-A
  const d3 = await makeBaseline({ withBtreeGist: true });
  try {
    await d3.exec(readSql(b5)); await d3.exec(readSql(MIGRATION));
    await d3.exec("create function public.third_party_report() returns bigint language sql as $$ select count(*) from public.order_items where promotion_id is not null $$");
    await assert.rejects(d3.exec(readSql(ROLLBACK)), /PROMO_A_ROLLBACK_REFUSED/);
    assert.equal((await d3.query<Record<string, any>>("select count(*)::int n from pg_proc where proname='third_party_report'")).rows[0].n, 1);
    assert.ok((await d3.query<Record<string, any>>("select to_regclass('public.product_promotion') t")).rows[0].t);
  } finally { await d3.close(); }
});
