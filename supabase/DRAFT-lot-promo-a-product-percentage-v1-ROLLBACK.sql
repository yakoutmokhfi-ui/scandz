-- ============================================================================
-- DRAFT -- ROLLBACK du LOT PROMO-A v1
-- NON APPLIQUÉ. Restaure create_order à l'identique (md5 pré-PROMO-A), supprime
-- les objets PROMO-A. Fail-closed : refuse si une commande référence une
-- promotion (le snapshot R6 serait perdu) -- dans ce cas, désactiver les
-- promotions et traiter l'exception avec le CIO.
-- btree_gist n'est pas supprimée (extension partagée potentielle).
-- ============================================================================
do $promo_a_rb_pre$
declare v_n bigint := 0;
begin
  if exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='order_items' and column_name='promotion_id') then
    execute 'select count(*) from public.order_items where promotion_id is not null' into v_n;
    if v_n > 0 then
      raise exception 'PROMO_A_ROLLBACK_REFUSED: order lines reference promotions';
    end if;
  end if;
end $promo_a_rb_pre$;

-- Dépendances tierces : le rollback ne doit JAMAIS supprimer ni casser un objet qui n'est pas
-- PROMO-A (statistique étendue, index, vue, politique, déclencheur, fonction lisant les colonnes).
-- Fail-closed AVANT toute écriture : on refuse et on liste les objets à traiter par le CIO.
do $promo_a_rb_deps$
declare v_deps text;
begin
  if exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='order_items' and column_name='promotion_id') then
    select string_agg(distinct d, ', ') into v_deps from (
      -- objets suivis par le catalogue (statistiques, index, vues/règles, politiques, déclencheurs...)
      select pg_describe_object(dep.classid, dep.objid, dep.objsubid) as d
        from pg_depend dep
        join pg_attribute a on a.attrelid = dep.refobjid and a.attnum = dep.refobjsubid
       where dep.refobjid = 'public.order_items'::regclass
         and a.attname in ('promotion_id','reference_price','promotion_percentage')
         and dep.deptype in ('n','a')
         and not (dep.classid = 'pg_constraint'::regclass
                  and dep.objid in (select oid from pg_constraint
                                    where conrelid = 'public.order_items'::regclass
                                      and conname in ('order_items_promotion_fk','order_items_promotion_snapshot_chk')))
      union
      select 'statistics ' || se.stxname
        from pg_statistic_ext se
        join pg_attribute a on a.attrelid = se.stxrelid and a.attnum = any (se.stxkeys)
       where se.stxrelid = 'public.order_items'::regclass
         and a.attname in ('promotion_id','reference_price','promotion_percentage')
      union
      -- corps de fonctions (non suivis par pg_depend) hors fonctions PROMO-A et create_order
      select 'function ' || p.oid::regprocedure::text
        from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.prokind = 'f'
         and p.prosrc ~ '\m(promotion_id|reference_price|promotion_percentage)\M'
         and p.proname not in ('create_order','resolve_product_price','get_restaurant_public_promotions',
                               'promo_a_assert_merchant','create_product_promotion','set_product_promotion_active',
                               'end_product_promotion_now','delete_product_promotion','list_merchant_product_promotions',
                               'product_promotion_guard')
    ) x;
    if v_deps is not null then
      raise exception 'PROMO_A_ROLLBACK_REFUSED: non-PROMO-A objects depend on the PROMO-A columns (%)', v_deps;
    end if;
  end if;
end $promo_a_rb_deps$;

do $promo_a_rb_patch$
declare
  v_def text := replace(pg_get_functiondef('public.create_order(text,text,jsonb,integer,jsonb,text,text,boolean)'::regprocedure), chr(13)||chr(10), chr(10));
  v_old text;
  v_new text;
begin
  if position('PROMO_A_PRICE_CHANGED' in v_def) = 0 then
    return;  -- déjà restauré
  end if;

  v_old := $promo_a_rb_old2$  end loop;

  -- PROMO-A v1 (R7) : prix différent de celui vu par le client -> aucune
  -- commande (l'exception annule toute la transaction), lignes concernées en detail.
  if jsonb_array_length(v_promo_changes) > 0 then
    raise exception using errcode = 'P0001', message = 'PROMO_A_PRICE_CHANGED',
      detail = v_promo_changes::text;
  end if;

  -- R8 : v_subtotal est DÉJÀ remisé produit ; le résolveur de livraison le reçoit tel quel.
  if p_service_mode = 'delivery' and not v_new_engine then
$promo_a_rb_old2$;
  v_new := $promo_a_rb_new2$  end loop;

  if p_service_mode = 'delivery' and not v_new_engine then
$promo_a_rb_new2$;
  if (length(v_def) - length(replace(v_def, v_old, ''))) <> length(v_old) then
    raise exception 'PROMO_A_ROLLBACK_DRIFT: anchor 2 not unique';
  end if;
  v_def := replace(v_def, v_old, v_new);

  v_old := $promo_a_rb_old1$    -- PROMO-A v1 (R4/R5/R6/R7) : le prix vient UNIQUEMENT du serveur, à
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
$promo_a_rb_old1$;
  v_new := $promo_a_rb_new1$    insert into public.order_items (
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
$promo_a_rb_new1$;
  if (length(v_def) - length(replace(v_def, v_old, ''))) <> length(v_old) then
    raise exception 'PROMO_A_ROLLBACK_DRIFT: anchor 1 not unique';
  end if;
  v_def := replace(v_def, v_old, v_new);

  v_old := $promo_a_rb_old0$  v_expected_delivery_fee numeric;
  -- PROMO-A v1
  v_promo_at      timestamptz := clock_timestamp();
  v_price         record;
  v_promo_changes jsonb := '[]'::jsonb;
$promo_a_rb_old0$;
  v_new := $promo_a_rb_new0$  v_expected_delivery_fee numeric;
$promo_a_rb_new0$;
  if (length(v_def) - length(replace(v_def, v_old, ''))) <> length(v_old) then
    raise exception 'PROMO_A_ROLLBACK_DRIFT: anchor 0 not unique';
  end if;
  v_def := replace(v_def, v_old, v_new);
  execute v_def;
end $promo_a_rb_patch$;

drop function if exists public.list_merchant_product_promotions(uuid);
drop function if exists public.delete_product_promotion(uuid, uuid);
drop function if exists public.end_product_promotion_now(uuid, uuid);
drop function if exists public.set_product_promotion_active(uuid, uuid, boolean);
drop function if exists public.create_product_promotion(uuid, uuid, integer, timestamptz, timestamptz, text[]);
drop function if exists public.promo_a_assert_merchant(uuid);
drop function if exists public.get_restaurant_public_promotions(text);
drop function if exists public.resolve_product_price(uuid, uuid, text, timestamptz);

alter table public.order_items drop constraint if exists order_items_promotion_snapshot_chk;
alter table public.order_items drop constraint if exists order_items_promotion_fk;
alter table public.order_items drop column if exists promotion_percentage;
alter table public.order_items drop column if exists promotion_id;
alter table public.order_items drop column if exists reference_price;

drop table if exists public.product_promotion;
drop function if exists public.product_promotion_guard();
