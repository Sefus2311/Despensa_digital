-- ============================================================================
-- Despensa: guardar los textos normalizados en vez de recalcularlos
-- ============================================================================
-- get_home_pantry y count_home_pending_interpretation cruzan cada línea de
-- ticket con el diccionario comparando supermercado y texto normalizados.
-- Normalizaban las líneas y los supermercados en cada consulta: de los 60 ms
-- medidos (EXPLAIN ANALYZE, 897 líneas), unos 47 se iban en eso, y crecen con
-- cada ticket.
--
-- Esta migración:
--   1. añade receipt_items.normalized_raw_name y product_aliases.retailer_key,
--      columnas generadas con la misma normalize_product_text: Postgres las
--      rellena y las mantiene al día. No modifica ningún dato existente.
--   2. usa esas columnas (y receipts.store_key, que ya existía desde 0011) en
--      las dos funciones. El resto de su lógica no cambia, y create or replace
--      conserva la firma y los permisos;
--   3. comprueba, antes de confirmar, que cada Casa conserva los mismos productos
--      con la misma fecha de compra y el mismo recuento de pendientes. Si algo no
--      coincide, falla y se deshace todo.
-- ============================================================================

begin;

-- Huella del resultado con las funciones actuales, para el punto 3. Se guarda en
-- un ajuste de la transacción y no en tablas temporales: con ellas, el editor SQL
-- de Supabase daba «relation does not exist» después de haberla aplicado.
do $$
begin
  perform set_config('app.pantry_before', md5(coalesce((
        select string_agg(concat_ws('|', h.id, p.canonical_product_id, coalesce(p.purchase_date::text, '-')), ','
          order by h.id, p.canonical_product_id)
        from public.homes h cross join lateral public.get_home_pantry(h.id) p
      ), '')), true);
  perform set_config('app.pending_before', md5(coalesce((
        select string_agg(concat_ws('|', h.id, public.count_home_pending_interpretation(h.id)), ',' order by h.id)
        from public.homes h
      ), '')), true);
end;
$$;

-- ----------------------------------------------------------------------------
-- 1. Columnas generadas (mismo patrón que receipts.store_key)
-- ----------------------------------------------------------------------------
alter table public.receipt_items
  add column if not exists normalized_raw_name text
    generated always as (public.normalize_product_text(raw_name)) stored;

alter table public.product_aliases
  add column if not exists retailer_key text
    generated always as (public.normalize_product_text(retailer)) stored;

create index if not exists product_aliases_retailer_key_raw_name_idx
  on public.product_aliases (retailer_key, normalized_raw_name)
  where active and deleted_at is null;

-- ----------------------------------------------------------------------------
-- 2. Funciones: idénticas a 0026 y 0019, salvo las dos condiciones del cruce
-- ----------------------------------------------------------------------------
create or replace function public.get_home_pantry(p_home_id uuid)
returns table (
  canonical_product_id uuid,
  canonical_name text,
  category public.product_category,
  brand text,
  quantity numeric,
  package_quantity numeric,
  unit text,
  purchase_date date,
  raw_name text,
  catalog_name text,
  catalog_category public.product_category,
  catalog_brand text,
  purchase_quantity numeric,
  purchase_package_quantity numeric,
  purchase_unit text,
  receipt_id uuid,
  store_name text,
  stock_adjusted boolean
)
language sql
security invoker
set search_path = public
stable
as $$
  with latest as (
    select distinct on (cp.id)
      cp.id as canonical_product_id,
      cp.canonical_name,
      cp.category,
      rp.brand,
      ri.quantity,
      case
        when lower(rtrim(trim(coalesce(rp.package_unit, '')), '.')) in ('ud', 'uds', 'unidad', 'unidades')
          then rp.package_quantity
      end as package_quantity,
      coalesce(ri.unit, rp.package_unit, cp.default_unit) as unit,
      r.purchase_date,
      ri.raw_name,
      r.id as receipt_id,
      r.store_name
    from public.receipt_items ri
    join public.receipts r on r.id = ri.receipt_id
    join public.product_aliases pa
      on pa.active
     and pa.deleted_at is null
     and pa.retailer_key = r.store_key
     and pa.normalized_raw_name = ri.normalized_raw_name
    join public.retailer_products rp on rp.id = pa.retailer_product_id
    join public.canonical_products cp on cp.id = rp.canonical_product_id
    where r.home_id = p_home_id
      and r.status = 'reviewed'
      and ri.is_inventory_item
    order by cp.id, r.purchase_date desc nulls last, ri.created_at desc
  )
  select
    l.canonical_product_id,
    coalesce(e.display_name, l.canonical_name),
    coalesce(e.category, l.category),
    nullif(coalesce(e.brand, l.brand), ''),
    case when s.adjusted then e.stock_quantity else l.quantity end,
    case when s.adjusted then null else l.package_quantity end,
    case when s.adjusted then e.stock_unit else l.unit end,
    l.purchase_date,
    l.raw_name,
    l.canonical_name,
    l.category,
    l.brand,
    l.quantity,
    l.package_quantity,
    l.unit,
    l.receipt_id,
    l.store_name,
    s.adjusted
  from latest l
  left join public.pantry_item_edits e
    on e.home_id = p_home_id and e.canonical_product_id = l.canonical_product_id
  cross join lateral (
    select coalesce(e.stock_quantity is not null and e.stock_receipt_id = l.receipt_id, false) as adjusted
  ) s;
$$;

create or replace function public.count_home_pending_interpretation(p_home_id uuid)
returns integer
language sql
security invoker
set search_path = public
stable
as $$
  select count(*)::int
  from public.receipt_items ri
  join public.receipts r on r.id = ri.receipt_id
  where r.home_id = p_home_id
    and r.status = 'reviewed'
    and ri.is_inventory_item
    and not exists (
      select 1 from public.product_aliases pa
      where pa.active
        and pa.deleted_at is null
        and pa.retailer_key = r.store_key
        and pa.normalized_raw_name = ri.normalized_raw_name
    );
$$;

-- ----------------------------------------------------------------------------
-- 3. Comprobación: mismo resultado que antes, o se deshace todo
-- ----------------------------------------------------------------------------
do $$
begin
  if current_setting('app.pantry_before') is distinct from md5(coalesce((
        select string_agg(concat_ws('|', h.id, p.canonical_product_id, coalesce(p.purchase_date::text, '-')), ','
          order by h.id, p.canonical_product_id)
        from public.homes h cross join lateral public.get_home_pantry(h.id) p
      ), '')) then
    raise exception 'La despensa no coincide con la anterior: no se ha aplicado nada';
  end if;

  if current_setting('app.pending_before') is distinct from md5(coalesce((
        select string_agg(concat_ws('|', h.id, public.count_home_pending_interpretation(h.id)), ',' order by h.id)
        from public.homes h
      ), '')) then
    raise exception 'El recuento de pendientes no coincide con el anterior: no se ha aplicado nada';
  end if;
end;
$$;

commit;
