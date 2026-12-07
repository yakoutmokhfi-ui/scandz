import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const schema = readFileSync("supabase/DRAFT-lot-vacuum-packing-help-multilingual-v1.sql", "utf8");
const seed = readFileSync("supabase/DRAFT-lot-vacuum-packing-help-au-lait-cru-v1.sql", "utf8");

test("[VP-HELP-SQL] catalogue et textes Au Lait Cru sur PostgreSQL local", async () => {
  const db = new PGlite();
  try {
    const oldLists = [...schema.matchAll(/if public\.(communication_text_keys|public_communication_text_keys)\(\) <> array\[([\s\S]*?)\]::text\[\]/g)];
    assert.equal(oldLists.length, 2);
    for (const [, name, values] of oldLists) {
      await db.exec(`create function public.${name}() returns text[] language sql immutable as $$ select array[${values}]::text[] $$;`);
    }
    await db.exec("create function public.communication_text_max_length(text) returns integer language sql immutable as $$ select 500 $$;");
    await db.exec("create table public.restaurants (id uuid primary key, slug text unique not null);");
    await db.exec("create table public.merchant_communication_text (restaurant_id uuid not null, text_key text not null, body text not null, primary key (restaurant_id,text_key));");
    await db.exec("insert into public.restaurants values ('e8647a29-4971-4629-a5e8-1f00650adfb4','au-lait-cru'), ('10000000-0000-0000-0000-000000000001','other-shop');");
    await db.exec(schema);
    await db.exec(seed);
    const keys = await db.query<{ keys: string[]; public_keys: string[] }>("select public.communication_text_keys() as keys, public.public_communication_text_keys() as public_keys");
    assert.deepEqual(keys.rows[0].keys.slice(-4), ["vacuum_packing_info_fr", "vacuum_packing_info_en", "vacuum_packing_info_ar", "vacuum_packing_info_nl"]);
    assert.deepEqual(keys.rows[0].public_keys.slice(-4), keys.rows[0].keys.slice(-4));
    const rows = await db.query<{ slug: string; text_key: string; body: string }>("select r.slug, m.text_key, m.body from public.merchant_communication_text m join public.restaurants r on r.id=m.restaurant_id order by m.text_key");
    assert.equal(rows.rows.length, 4);
    assert.ok(rows.rows.every((row) => row.slug === "au-lait-cru" && row.body.length > 30));
    assert.match(rows.rows.find((row) => row.text_key === "vacuum_packing_info_fr")!.body, /voyage en avion selon les règles de la compagnie/);
    await assert.rejects(() => db.exec(seed), /SCANYM_ALREADY_CONFIGURED/);
  } finally {
    await db.close();
  }
});
