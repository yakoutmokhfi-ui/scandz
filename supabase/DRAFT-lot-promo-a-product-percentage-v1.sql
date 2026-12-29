-- ============================================================================
-- DRAFT -- LOT PROMO-A v1 -- promotion en pourcentage sur UN produit
-- ----------------------------------------------------------------------------
-- STATUT : DRAFT. NON APPLIQUÉ sur Production, Preprod ni Supabase hébergé.
--          Aucune application sans contre-audit favorable puis GO distinct
--          du CIO. Rollback testé : DRAFT-lot-promo-a-product-percentage-v1-ROLLBACK.sql
--
-- PRÉREQUIS (chaîne auditée) : B1 snapshot + B234 + B5 (remise livraison par
-- seuil). `create_order` est modifié par ANCRES UNIQUES (même technique que B5),
-- jamais copié : signature, SECURITY DEFINER, search_path et ACL conservés
-- (pg_get_functiondef + execute). Pré-vol fail-closed :
--   P-1 prérequis B5 (colonnes discount_*) présents ;
--   P-2 exactement UNE surcharge create_order, md5 du corps = empreinte
--       post-B5 ci-dessous (v_pin_create_order) ;
--   P-3 resolve_delivery_fulfillment présent, md5 post-B5 91531a80… ;
--       cette migration NE LE MODIFIE PAS (R8 : on lui passe le sous-total
--       déjà remisé) ;
--   P-4 aucun objet PROMO-A déjà présent sous un autre shape.
-- L'empreinte v_pin_create_order a été calculée dans la chaîne PGlite isolée ;
-- elle DOIT être confirmée par un pré-vol hébergé en lecture seule avant toute
-- application (voir docs/scheduling/promo-a.md, limites restantes).
--
-- RÈGLES : R1..R10 (voir docs/scheduling/promo-a.md).
-- Extension requise : btree_gist (contrainte d'exclusion R2).
-- ============================================================================

create extension if not exists btree_gist;

do $promo_a_preflight$
declare
  v_pin_create_order constant text := 'dffdcb4a14555780f3b8b510b494b1e6';
begin
  if to_regclass('public.order_delivery_fulfillment_snapshot') is null
     or not exists (select 1 from information_schema.columns
                    where table_schema='public' and table_name='order_delivery_fulfillment_snapshot'
                      and column_name='discount_threshold')
     or not exists (select 1 from information_schema.columns
                    where table_schema='public' and table_name='restaurant_sale_mode_fulfillments'
                      and column_name='discount_enabled') then
    raise exception 'SCANYM_SCHEMA_DRIFT: PROMO-A requires B5 (delivery threshold discount)';
  end if;
  if (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname='create_order') <> 1
     or to_regprocedure('public.create_order(text,text,jsonb,integer,jsonb,text,text,boolean)') is null then
    raise exception 'SCANYM_SCHEMA_DRIFT: PROMO-A expects exactly one create_order overload';
  end if;
  -- Idempotence: a re-run on an already patched function is accepted.
  if position('PROMO_A_PRICE_CHANGED' in pg_get_functiondef('public.create_order(text,text,jsonb,integer,jsonb,text,text,boolean)'::regprocedure)) = 0
     and md5(replace(pg_get_functiondef('public.create_order(text,text,jsonb,integer,jsonb,text,text,boolean)'::regprocedure), chr(13)||chr(10), chr(10)))
         is distinct from v_pin_create_order then
    raise exception 'SCANYM_SCHEMA_DRIFT: expected audited post-B5 create_order; reconcile before applying PROMO-A';
  end if;
  if to_regprocedure('public.resolve_delivery_fulfillment(uuid,text,text,integer,numeric)') is null
     or md5(replace(pg_get_functiondef('public.resolve_delivery_fulfillment(uuid,text,text,integer,numeric)'::regprocedure), chr(13)||chr(10), chr(10)))
        is distinct from '91531a809117e3dc882b005c6e372774' then
    raise exception 'SCANYM_SCHEMA_DRIFT: expected audited post-B5 resolve_delivery_fulfillment (PROMO-A never modifies it)';
  end if;
  if to_regprocedure('public.has_role_in(uuid,text[])') is null
     or to_regprocedure('public.is_scanym_operator()') is null
     or to_regprocedure('public.is_member_of(uuid)') is null then
    raise exception 'SCANYM_SCHEMA_DRIFT: role helpers missing';
  end if;
end $promo_a_preflight$;

-- ---------------------------------------------------------------------------
-- Ré-application : JAMAIS d'écrasement silencieux (audit R1, P2).
-- Si des objets PROMO-A existent déjà, chacun doit être EXACTEMENT celui livré
-- (empreinte du corps + droits d'exécution anon/authenticated/public) ; sinon la
-- migration s'arrête AVANT toute écriture : une restriction ajoutée depuis (corps durci,
-- REVOKE, politique RLS resserrée) ne peut pas être effacée par un `create or replace`.
-- ---------------------------------------------------------------------------
do $promo_a_reapply$
declare
  v_fn  record;
  v_bad text := '';
  v_oid oid;
begin
  for v_fn in
    select * from (values
      ('public.product_promotion_guard()',                                                                  'cba1acedc6ab65f431163066d58dc0d9',    true,  true,  true),
      ('public.resolve_product_price(uuid,uuid,text,timestamptz)',                                          'adf68d24ffb02632602d5a2bc024d0ab',  false, false, false),
      ('public.get_restaurant_public_promotions(text)',                                                     'a7410601b71f417cecf661b730cbf9bb',   true,  true,  false),
      ('public.promo_a_assert_merchant(uuid)',                                                              '16e64747fd5846cf5a96198ed6dd2c7a',   false, false, false),
      ('public.create_product_promotion(uuid,uuid,integer,timestamptz,timestamptz,text[])',                 '6ec9948fe466148c8ab9b87c7e0ed589',   false, true,  false),
      ('public.set_product_promotion_active(uuid,uuid,boolean)',                                            '92457b54910ec6d3e4ed3c167cb3d75d',   false, true,  false),
      ('public.end_product_promotion_now(uuid,uuid)',                                                       'b517e0d3270620f3a4956705b2b79c74',      false, true,  false),
      ('public.delete_product_promotion(uuid,uuid)',                                                        '89c529c798f71d4ef3b3884542039732',   false, true,  false),
      ('public.list_merchant_product_promotions(uuid)',                                                     'e3841017cbc16376e5b2f04e5e66a176',     false, true,  false)
    ) as t(sig, pin, anon_exec, auth_exec, public_exec)
  loop
    v_oid := to_regprocedure(v_fn.sig);
    if v_oid is null then continue; end if;   -- première application de cet objet
    if md5(replace(pg_get_functiondef(v_oid), chr(13)||chr(10), chr(10))) is distinct from v_fn.pin
       or has_function_privilege('anon', v_oid, 'execute') is distinct from v_fn.anon_exec
       or has_function_privilege('authenticated', v_oid, 'execute') is distinct from v_fn.auth_exec
       or exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                  where p.oid = v_oid and a.grantee = 0 and a.privilege_type = 'EXECUTE') is distinct from v_fn.public_exec then
      v_bad := v_bad || ' ' || v_fn.sig;
    end if;
  end loop;
  if exists (select 1 from pg_policies where schemaname='public' and tablename='product_promotion'
               and policyname='product_promotion_select_member'
               and md5(coalesce(qual,'') || '|' || cmd || '|' || roles::text) is distinct from '1aa134ac4722ec4698b8fc83925f17c0') then
    v_bad := v_bad || ' policy:product_promotion_select_member';
  end if;
  if v_bad <> '' then
    raise exception 'SCANYM_SCHEMA_DRIFT: PROMO-A objects already present and modified (%); refusing to overwrite', v_bad;
  end if;
end $promo_a_reapply$;

-- ---------------------------------------------------------------------------
-- R1 / R2 -- table product_promotion
-- ---------------------------------------------------------------------------
create table if not exists public.product_promotion (
  id            uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  product_id    uuid not null references public.menu_items(id) on delete cascade,
  percentage    integer not null,
  starts_at     timestamptz not null,
  ends_at       timestamptz not null,
  mode_codes    text[] not null,
  is_active     boolean not null default true,
  created_by    uuid references auth.users(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint product_promotion_percentage_chk check (percentage between 1 and 90),
  constraint product_promotion_period_chk check (ends_at > starts_at),
  constraint product_promotion_modes_chk check (cardinality(mode_codes) >= 1
    and array_position(mode_codes, null) is null),
  -- R2 : au plus UNE promotion active par produit et par période [starts_at, ends_at).
  constraint product_promotion_no_overlap exclude using gist (
    product_id with =,
    tstzrange(starts_at, ends_at, '[)') with &&
  ) where (is_active)
);

create index if not exists product_promotion_restaurant_idx
  on public.product_promotion (restaurant_id, product_id);

-- Garde-fou de cohérence : le produit appartient au restaurant, modes connus du
-- catalogue. Immuabilité : seules is_active / ends_at / updated_at évoluent
-- (modifier = désactiver + recréer, donc promotion_id détermine pourcentage et modes).
create or replace function public.product_promotion_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if not exists (select 1 from public.menu_items mi
                   join public.menu_categories mc on mc.id = mi.category_id
                   where mi.id = new.product_id and mc.restaurant_id = new.restaurant_id) then
      raise exception using errcode = '42501', message = 'PROMO_A_PRODUCT_UNAVAILABLE';
    end if;
    if exists (select 1 from unnest(new.mode_codes) m
               where not exists (select 1 from public.sale_mode_catalog c where c.code = m)) then
      raise exception using errcode = '22023', message = 'PROMO_A_INVALID_MODE';
    end if;
    return new;
  end if;
  if new.id is distinct from old.id or new.restaurant_id is distinct from old.restaurant_id
     or new.product_id is distinct from old.product_id
     or new.percentage is distinct from old.percentage
     or new.starts_at is distinct from old.starts_at
     or new.mode_codes is distinct from old.mode_codes
     or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at then
    raise exception using errcode = '55000', message = 'PROMO_A_IMMUTABLE';
  end if;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists product_promotion_guard_trg on public.product_promotion;
create trigger product_promotion_guard_trg
  before insert or update on public.product_promotion
  for each row execute function public.product_promotion_guard();

alter table public.product_promotion enable row level security;
drop policy if exists product_promotion_select_member on public.product_promotion;
create policy product_promotion_select_member on public.product_promotion
  for select to authenticated
  using (public.is_member_of(restaurant_id) or public.is_scanym_operator());
grant select on public.product_promotion to authenticated;
revoke insert, update, delete, truncate on public.product_promotion from public, anon, authenticated;
revoke all on public.product_promotion from anon;

-- ---------------------------------------------------------------------------
-- R6 -- snapshot sur la ligne de commande (colonnes ajoutées, nullable, sans backfill)
-- ---------------------------------------------------------------------------
alter table public.order_items
  add column if not exists reference_price numeric(12,2),
  add column if not exists promotion_id uuid,
  add column if not exists promotion_percentage integer;

do $promo_a_fk$
begin
  -- R9 : NO ACTION (contrôlé en fin d'instruction) -> une promotion référencée
  -- par une ligne de commande ne peut pas être supprimée ; on désactive.
  if not exists (select 1 from pg_constraint where conname = 'order_items_promotion_fk') then
    alter table public.order_items
      add constraint order_items_promotion_fk foreign key (promotion_id)
      references public.product_promotion(id) on delete no action;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'order_items_promotion_snapshot_chk') then
    alter table public.order_items
      add constraint order_items_promotion_snapshot_chk check (
        (promotion_id is null) = (promotion_percentage is null));
  end if;
end $promo_a_fk$;

-- ---------------------------------------------------------------------------
-- R4 / R5 -- résolveur de prix SERVEUR (interne ; jamais appelé par le client)
-- ---------------------------------------------------------------------------
create or replace function public.resolve_product_price(
  p_restaurant_id uuid, p_product_id uuid, p_mode_code text, p_at timestamptz)
returns table (reference_price numeric, promotion_id uuid, percentage integer, unit_price numeric)
language sql stable security definer set search_path = '' as $$
  select mi.price,
         p.id,
         p.percentage,
         case when p.id is null then mi.price
              -- R4 : arrondi half-up au centime (numeric : half away from zero, prix >= 0).
              else round(mi.price * (100 - p.percentage)::numeric / 100, 2) end
  from public.menu_items mi
  join public.menu_categories mc on mc.id = mi.category_id
  left join lateral (
    select pp.id, pp.percentage
    from public.product_promotion pp
    where pp.product_id = mi.id
      and pp.restaurant_id = mc.restaurant_id
      and pp.is_active
      and pp.starts_at <= p_at and p_at < pp.ends_at
      and p_mode_code = any (pp.mode_codes)
    order by pp.starts_at desc, pp.id
    limit 1
  ) p on true
  where mi.id = p_product_id
    and mc.restaurant_id = p_restaurant_id;
$$;

revoke all on function public.resolve_product_price(uuid, uuid, text, timestamptz)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Lecture publique (affichage uniquement) : prix calculés par le serveur
-- ---------------------------------------------------------------------------
create or replace function public.get_restaurant_public_promotions(p_slug text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_rid uuid;
  v_at  timestamptz := clock_timestamp();
begin
  select id into v_rid from public.restaurants
   where slug = p_slug and is_active = true and status = 'active';
  if v_rid is null then return '[]'::jsonb; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'product_id', pp.product_id,
             'mode_code', m.mode_code,
             'promotion_id', r.promotion_id,
             'percentage', r.percentage,
             'reference_price', r.reference_price,
             'unit_price', r.unit_price,
             'ends_at', pp.ends_at)
           order by pp.product_id, m.mode_code)
    from public.product_promotion pp
    cross join lateral unnest(pp.mode_codes) as m(mode_code)
    cross join lateral public.resolve_product_price(v_rid, pp.product_id, m.mode_code, v_at) r
    where pp.restaurant_id = v_rid and pp.is_active
      and pp.starts_at <= v_at and v_at < pp.ends_at
      and r.promotion_id = pp.id
  ), '[]'::jsonb);
end $$;

revoke all on function public.get_restaurant_public_promotions(text) from public, service_role;
grant execute on function public.get_restaurant_public_promotions(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- RPC marchand (owner/manager ou opérateur Scanym) -- jamais anon
-- ---------------------------------------------------------------------------
create or replace function public.promo_a_assert_merchant(p_restaurant_id uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception using errcode = '28000', message = 'Authentication required';
  end if;
  if not public.has_role_in(p_restaurant_id, array['owner','manager'])
     and not public.is_scanym_operator() then
    raise exception using errcode = '42501', message = 'Not authorized for this restaurant';
  end if;
end $$;
revoke all on function public.promo_a_assert_merchant(uuid) from public, anon, authenticated, service_role;

create or replace function public.create_product_promotion(
  p_restaurant_id uuid, p_product_id uuid, p_percentage integer,
  p_starts_at timestamptz, p_ends_at timestamptz, p_mode_codes text[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_modes text[];
begin
  perform public.promo_a_assert_merchant(p_restaurant_id);
  -- R10 : refus bloquant hors 1..90 ; avertissement non bloquant > 50.
  if p_percentage is null or p_percentage < 1 or p_percentage > 90 then
    raise exception using errcode = '22023', message = 'PROMO_A_INVALID_PERCENTAGE';
  end if;
  if p_starts_at is null or p_ends_at is null or p_ends_at <= p_starts_at then
    raise exception using errcode = '22023', message = 'PROMO_A_INVALID_PERIOD';
  end if;
  select array_agg(distinct m order by m) into v_modes
    from unnest(coalesce(p_mode_codes, array[]::text[])) m where m is not null;
  if v_modes is null or cardinality(v_modes) = 0
     or (select count(*) from public.restaurant_sale_modes rsm
          where rsm.restaurant_id = p_restaurant_id and rsm.enabled
            and rsm.mode_code = any (v_modes)) <> cardinality(v_modes) then
    raise exception using errcode = '22023', message = 'PROMO_A_INVALID_MODE';
  end if;
  begin
    insert into public.product_promotion
      (restaurant_id, product_id, percentage, starts_at, ends_at, mode_codes, created_by)
    values (p_restaurant_id, p_product_id, p_percentage, p_starts_at, p_ends_at, v_modes, auth.uid())
    returning id into v_id;
  exception when exclusion_violation then
    raise exception using errcode = '23P01', message = 'PROMO_A_OVERLAP';
  end;
  return jsonb_build_object('id', v_id, 'warning_over_50', p_percentage > 50);
end $$;
revoke all on function public.create_product_promotion(uuid, uuid, integer, timestamptz, timestamptz, text[])
  from public, anon, service_role;
grant execute on function public.create_product_promotion(uuid, uuid, integer, timestamptz, timestamptz, text[])
  to authenticated;

create or replace function public.set_product_promotion_active(
  p_restaurant_id uuid, p_promotion_id uuid, p_active boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.promo_a_assert_merchant(p_restaurant_id);
  if p_active is null then
    raise exception using errcode = '22023', message = 'PROMO_A_INVALID_ARGUMENT';
  end if;
  begin
    update public.product_promotion set is_active = p_active
     where id = p_promotion_id and restaurant_id = p_restaurant_id;
  exception when exclusion_violation then
    raise exception using errcode = '23P01', message = 'PROMO_A_OVERLAP';
  end;
  if not found then
    raise exception using errcode = '42501', message = 'PROMO_A_NOT_FOUND';
  end if;
end $$;
revoke all on function public.set_product_promotion_active(uuid, uuid, boolean)
  from public, anon, service_role;
grant execute on function public.set_product_promotion_active(uuid, uuid, boolean) to authenticated;

-- « Terminer maintenant » : ends_at = now(). Une promotion pas encore commencée
-- (starts_at >= now()) ne peut pas avoir ends_at <= starts_at : elle est désactivée.
create or replace function public.end_product_promotion_now(
  p_restaurant_id uuid, p_promotion_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_row public.product_promotion%rowtype;
  v_now timestamptz := clock_timestamp();
begin
  perform public.promo_a_assert_merchant(p_restaurant_id);
  select * into v_row from public.product_promotion
   where id = p_promotion_id and restaurant_id = p_restaurant_id for update;
  if not found then
    raise exception using errcode = '42501', message = 'PROMO_A_NOT_FOUND';
  end if;
  if v_row.ends_at <= v_now or not v_row.is_active then
    return;
  elsif v_row.starts_at >= v_now then
    update public.product_promotion set is_active = false where id = v_row.id;
  else
    update public.product_promotion set ends_at = v_now where id = v_row.id;
  end if;
end $$;
revoke all on function public.end_product_promotion_now(uuid, uuid) from public, anon, service_role;
grant execute on function public.end_product_promotion_now(uuid, uuid) to authenticated;

-- R9 : suppression refusée (code stable) si une ligne de commande la référence.
create or replace function public.delete_product_promotion(
  p_restaurant_id uuid, p_promotion_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.promo_a_assert_merchant(p_restaurant_id);
  if exists (select 1 from public.order_items oi where oi.promotion_id = p_promotion_id) then
    raise exception using errcode = '23503', message = 'PROMO_A_REFERENCED_BY_ORDER';
  end if;
  begin
    delete from public.product_promotion
     where id = p_promotion_id and restaurant_id = p_restaurant_id;
  exception when foreign_key_violation then
    raise exception using errcode = '23503', message = 'PROMO_A_REFERENCED_BY_ORDER';
  end;
  if not found then
    raise exception using errcode = '42501', message = 'PROMO_A_NOT_FOUND';
  end if;
end $$;
revoke all on function public.delete_product_promotion(uuid, uuid) from public, anon, service_role;
grant execute on function public.delete_product_promotion(uuid, uuid) to authenticated;

create or replace function public.list_merchant_product_promotions(p_restaurant_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_now timestamptz := clock_timestamp();
begin
  if auth.uid() is null then
    raise exception using errcode = '28000', message = 'Authentication required';
  end if;
  if not public.is_member_of(p_restaurant_id) and not public.is_scanym_operator() then
    raise exception using errcode = '42501', message = 'Not authorized for this restaurant';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', pp.id, 'product_id', pp.product_id, 'product_name', mi.name,
      'reference_price', mi.price, 'percentage', pp.percentage,
      'starts_at', pp.starts_at, 'ends_at', pp.ends_at, 'mode_codes', pp.mode_codes,
      'is_active', pp.is_active,
      'status', case when not pp.is_active then 'inactive'
                     when pp.ends_at <= v_now then 'ended'
                     when pp.starts_at > v_now then 'upcoming'
                     else 'active' end,
      'warning_over_50', pp.percentage > 50)
      order by pp.starts_at desc, pp.id)
    from public.product_promotion pp
    join public.menu_items mi on mi.id = pp.product_id
    where pp.restaurant_id = p_restaurant_id), '[]'::jsonb);
end $$;
revoke all on function public.list_merchant_product_promotions(uuid) from public, anon, service_role;
grant execute on function public.list_merchant_product_promotions(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- R6 / R7 / R8 -- create_order : trois ancres uniques (pattern B5)
-- ---------------------------------------------------------------------------
do $promo_a_patch$
declare
  v_def text := replace(pg_get_functiondef('public.create_order(text,text,jsonb,integer,jsonb,text,text,boolean)'::regprocedure), chr(13)||chr(10), chr(10));
  v_old text;
  v_new text;
begin
  if position('PROMO_A_PRICE_CHANGED' in v_def) > 0 then
    if position('expected_unit_price' in v_def) = 0 then
      raise exception 'SCANYM_SCHEMA_DRIFT: create_order carries an older PROMO-A patch; reconcile before re-applying';
    end if;
    return;  -- idempotent : déjà patché
  end if;

  v_old := $promo_a_old0$  v_expected_delivery_fee numeric;
$promo_a_old0$;
  v_new := $promo_a_new0$  v_expected_delivery_fee numeric;
  -- PROMO-A v1
  v_promo_at      timestamptz := clock_timestamp();
  v_price         record;
  v_promo_changes jsonb := '[]'::jsonb;
$promo_a_new0$;
  if (length(v_def) - length(replace(v_def, v_old, ''))) <> length(v_old) then
    raise exception 'SCANYM_SCHEMA_DRIFT: PROMO-A create_order anchor 1 not unique';
  end if;
  v_def := replace(v_def, v_old, v_new);

  v_old := $promo_a_old1$    insert into public.order_items (
      order_id, menu_item_id, option_item_id, item_name, option_name,
      quantity, unit_price, line_total,
      tax_rate_snapshot, unit_weight_grams_snapshot, weight_is_approximate_snapshot,
      withdrawal_exempt_at_order_time, withdrawal_legal_basis_at_order_time,
      merchant_withdrawal_regime_at_order_time, service_mode_eligible_at_order_time
    ) values (
      v_order_id, v_menu_item.id, v_option.id, v_menu_item.name, v_option.name,
      v_qty, v_menu_item.price, v_menu_item.price * v_qty,
      v_menu_item.tax_rate, v_menu_item.unit_weight_grams, v_menu_item.weight_is_approximate,
      case when v_withdrawal_regime_snapshot is null then null
           else (v_withdrawal_regime_snapshot = 'EXEMPT_PERISHABLE') end,
      v_withdrawal_legal_basis,
      v_withdrawal_regime_snapshot, true
    );

    v_subtotal  := v_subtotal + v_menu_item.price * v_qty;
$promo_a_old1$;
  v_new := $promo_a_new1$    -- PROMO-A v1 (R4/R5/R6/R7) : le prix vient UNIQUEMENT du serveur, à
    -- l'instant de validation. Le client ne transmet qu'un identifiant de
    -- promotion « vu » (expected_promotion_id), jamais un prix.
    select * into v_price
    from public.resolve_product_price(v_restaurant.id, v_menu_item.id, p_service_mode, v_promo_at);
    -- v1.1 : l'identifiant de promotion ne suffit pas (le prix catalogue peut changer sous la
    -- MÊME promotion : 15 € affichés -> 30 € facturés). Le client renvoie aussi le prix unitaire
    -- AFFICHÉ, utilisé UNIQUEMENT pour COMPARER ; il n'est jamais facturé ni stocké.
    if v_price.promotion_id is distinct from nullif(v_item->>'expected_promotion_id','')::uuid
       or (v_price.promotion_id is not null
           and nullif(v_item->>'expected_unit_price','')::numeric is distinct from v_price.unit_price) then
      v_promo_changes := v_promo_changes || jsonb_build_array(jsonb_build_object(
        'menu_item_id', v_menu_item.id,
        'expected_promotion_id', nullif(v_item->>'expected_promotion_id','')::uuid,
        'expected_unit_price', nullif(v_item->>'expected_unit_price','')::numeric,
        'promotion_id', v_price.promotion_id,
        'percentage', v_price.percentage,
        'reference_price', v_price.reference_price,
        'unit_price', v_price.unit_price));
    end if;

    insert into public.order_items (
      order_id, menu_item_id, option_item_id, item_name, option_name,
      quantity, unit_price, line_total,
      reference_price, promotion_id, promotion_percentage,
      tax_rate_snapshot, unit_weight_grams_snapshot, weight_is_approximate_snapshot,
      withdrawal_exempt_at_order_time, withdrawal_legal_basis_at_order_time,
      merchant_withdrawal_regime_at_order_time, service_mode_eligible_at_order_time
    ) values (
      v_order_id, v_menu_item.id, v_option.id, v_menu_item.name, v_option.name,
      v_qty, v_price.unit_price, round(v_price.unit_price * v_qty, 2),
      v_price.reference_price, v_price.promotion_id, v_price.percentage,
      v_menu_item.tax_rate, v_menu_item.unit_weight_grams, v_menu_item.weight_is_approximate,
      case when v_withdrawal_regime_snapshot is null then null
           else (v_withdrawal_regime_snapshot = 'EXEMPT_PERISHABLE') end,
      v_withdrawal_legal_basis,
      v_withdrawal_regime_snapshot, true
    );

    v_subtotal  := v_subtotal + round(v_price.unit_price * v_qty, 2);
$promo_a_new1$;
  v_old := replace(v_old, chr(13)||chr(10), chr(10));
  v_new := replace(v_new, chr(13)||chr(10), chr(10));
  if (length(v_def) - length(replace(v_def, v_old, ''))) <> length(v_old) then
    raise exception 'SCANYM_SCHEMA_DRIFT: PROMO-A create_order anchor 2 not unique';
  end if;
  v_def := replace(v_def, v_old, v_new);

  v_old := $promo_a_old2$  end loop;

  if p_service_mode = 'delivery' and not v_new_engine then
$promo_a_old2$;
  v_new := $promo_a_new2$  end loop;

  -- PROMO-A v1 (R7) : prix différent de celui vu par le client -> aucune
  -- commande (l'exception annule toute la transaction), lignes concernées en detail.
  if jsonb_array_length(v_promo_changes) > 0 then
    raise exception using errcode = 'P0001', message = 'PROMO_A_PRICE_CHANGED',
      detail = v_promo_changes::text;
  end if;

  -- R8 : v_subtotal est DÉJÀ remisé produit ; le résolveur de livraison le reçoit tel quel.
  if p_service_mode = 'delivery' and not v_new_engine then
$promo_a_new2$;
  if (length(v_def) - length(replace(v_def, v_old, ''))) <> length(v_old) then
    raise exception 'SCANYM_SCHEMA_DRIFT: PROMO-A create_order anchor 3 not unique';
  end if;
  v_def := replace(v_def, v_old, v_new);

  execute v_def;
end $promo_a_patch$;

do $promo_a_post$
begin
  if pg_get_function_result('public.create_order(text,text,jsonb,integer,jsonb,text,text,boolean)'::regprocedure)
     is distinct from 'TABLE(order_id uuid, order_number bigint, public_token uuid, subtotal numeric, delivery_fee numeric, total numeric)' then
    raise exception 'SCANYM_SCHEMA_DRIFT: create_order result shape changed';
  end if;
  if position('PROMO_A_PRICE_CHANGED' in pg_get_functiondef('public.create_order(text,text,jsonb,integer,jsonb,text,text,boolean)'::regprocedure)) = 0 then
    raise exception 'PROMO-A patch not applied';
  end if;
end $promo_a_post$;

comment on table public.product_promotion is
  'PROMO-A v1: percentage promotion on one product (1..90 %), per sale mode, [starts_at, ends_at). Writes only through merchant RPCs. Never alters menu_items.price.';
comment on column public.order_items.promotion_percentage is
  'PROMO-A R6 snapshot (spec name "percentage"). NULL = no promotion or order predates PROMO-A (never backfilled).';
