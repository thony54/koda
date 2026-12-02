-- ============================================================================
-- KODA · 0019_catalogo_overture.sql
-- Motor «Overture Maps»: un catálogo local de negocios de Ecuador con celular.
--
-- POR QUÉ: Google Places cobra por búsqueda y OSM casi no trae teléfonos. Overture Maps (Overture
-- Maps Foundation, datos abiertos, licencia CDLA Permissive 2.0) publica cada mes millones de
-- lugares con teléfono, web y redes. Para Ecuador son ~255 mil, ~183 mil con celular. Se descargan
-- UNA vez (scripts/catalogo) y desde ahí las búsquedas son consultas a esta tabla: gratis, sin clave,
-- sin tope y en milisegundos.
--
-- LO QUE HACE:
--   catalogo_lugares   los negocios (id de Overture, rubro de KODA, celular +5939…, web, redes, lat/lng).
--                      Solo lo leen las Edge Functions (RLS activa y sin políticas).
--   catalogo_vistos    qué lugares ya se le entregaron a cada dueño: cada búsqueda trae lugares NUEVOS,
--                      así repetir la misma búsqueda sigue dando candidatos frescos (no los mismos 60).
--   catalogo_buscar    busca por círculo + rubros + palabras clave y EXCLUYE lo que el dueño ya tiene
--                      como prospecto, lo que ya está en Connexo (mismo celular) y lo ya visto.
--   catalogo_centro    centro de una ciudad según el propio catálogo (respaldo cuando no está en el
--                      gazetteer de osm.ts y Nominatim falla desde la nube).
--   catalogo_resumen   cuántos lugares hay por rubro (para mostrarlo en el formulario de Búsquedas).
--
-- NO borrar ni vaciar `catalogo_lugares` al refrescar el catálogo: se actualiza con upsert (mismo id).
-- Aplicar con (NUNCA `db push`):  npx supabase db query --linked -f supabase/migrations/0019_catalogo_overture.sql
-- Requiere 0006 (owner_id), 0012 (connexo_envios) y 0015 (koda_celular_ec). Idempotente.
-- ============================================================================

do $$ begin
  if not exists (select 1 from pg_proc where proname = 'koda_celular_ec') then
    raise exception 'Aplica antes 0015 (koda_celular_ec).';
  end if;
end $$;

-- ── 1) El catálogo ──────────────────────────────────────────────────────────
create table if not exists public.catalogo_lugares (
  id         uuid primary key,                 -- id GERS de Overture (estable entre releases)
  nombre     text not null,
  categoria  text,                             -- taxonomy.primary de Overture (p. ej. dental_clinic)
  rubro      text not null,                    -- grupo de KODA (rubroDe): restaurantes, salud, belleza…
  celular    text not null,                    -- +5939XXXXXXXX (uno por lugar; único en toda la tabla)
  web        text,
  facebook   text,
  instagram  text,
  email      text,
  direccion  text,
  localidad  text,                             -- barrio/parroquia/ciudad según Overture
  lat        double precision not null,
  lng        double precision not null,
  confianza  real not null default 0,          -- 0..1: probabilidad de que el lugar exista (Overture)
  fuente     text,                             -- meta | Microsoft | Foursquare …
  busqueda   text not null,                    -- nombre + categoría, minúsculas y sin acentos (palabras clave)
  release    text,                             -- release de Overture de donde salió (p. ej. 2026-10-21.0)
  cargado_at timestamptz not null default now()
);

create unique index if not exists catalogo_lugares_celular_key on public.catalogo_lugares (celular);
create index if not exists catalogo_lugares_geo_idx on public.catalogo_lugares (rubro, lat, lng);

alter table public.catalogo_lugares enable row level security;   -- sin políticas: solo service_role

-- ── 2) Lo ya entregado a cada dueño ─────────────────────────────────────────
-- Sin FK a catalogo_lugares a propósito: si el catálogo se recarga, lo visto se conserva.
create table if not exists public.catalogo_vistos (
  owner_id uuid not null references public.profiles(id) on delete cascade,
  lugar_id uuid not null,
  run_id   uuid references public.job_runs(id) on delete set null,
  visto_at timestamptz not null default now(),
  primary key (owner_id, lugar_id)
);
alter table public.catalogo_vistos enable row level security;    -- sin políticas: solo service_role

-- ── 3) Búsqueda ─────────────────────────────────────────────────────────────
-- p_rubros  claves de rubro (restaurantes, salud…); vacío = todos.
-- p_texto   palabras clave ya normalizadas (minúsculas, sin acentos, sin % _); basta que coincida UNA con
--           el nombre o la categoría. Vacío = sin filtro.
-- Orden: primero los que NO tienen web (lo que más le sirve a Connexo), luego los de más confianza.
create or replace function public.catalogo_buscar(
  p_owner uuid, p_lat double precision, p_lng double precision, p_radio_m integer,
  p_rubros text[], p_texto text[], p_conf_min real, p_max integer
) returns setof public.catalogo_lugares
language sql stable security definer set search_path = public as $$
  select c.*
    from public.catalogo_lugares c
   where c.lat between p_lat - (p_radio_m / 111320.0) and p_lat + (p_radio_m / 111320.0)
     and c.lng between p_lng - (p_radio_m / (111320.0 * greatest(cos(radians(p_lat)), 0.01)))
                   and p_lng + (p_radio_m / (111320.0 * greatest(cos(radians(p_lat)), 0.01)))
     and 2 * 6371000 * asin(sqrt(
           power(sin(radians(c.lat - p_lat) / 2), 2)
           + cos(radians(p_lat)) * cos(radians(c.lat)) * power(sin(radians(c.lng - p_lng) / 2), 2)
         )) <= p_radio_m
     and c.confianza >= coalesce(p_conf_min, 0)
     and (coalesce(cardinality(p_rubros), 0) = 0 or c.rubro = any (p_rubros))
     and (coalesce(cardinality(p_texto), 0) = 0
          or exists (select 1 from unnest(p_texto) t where c.busqueda like '%' || t || '%'))
     -- Ya es prospecto de este dueño (mismo celular), ya se le envió o ya se le entregó antes.
     and not exists (select 1 from public.prospects p
                      where p.owner_id = p_owner and public.koda_celular_ec(p.whatsapp) = c.celular)
     and not exists (select 1 from public.connexo_envios e
                      where e.owner_id = p_owner and e.whatsapp = c.celular)
     and not exists (select 1 from public.catalogo_vistos v
                      where v.owner_id = p_owner and v.lugar_id = c.id)
   order by (c.web is null) desc, c.confianza desc, c.id
   limit greatest(1, least(coalesce(p_max, 60), 500));
$$;

-- Marca lugares como entregados (se llama DESPUÉS de guardar el crudo: si algo falla antes, no se pierden).
create or replace function public.catalogo_marcar_vistos(p_owner uuid, p_ids uuid[], p_run uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  insert into public.catalogo_vistos (owner_id, lugar_id, run_id)
  select p_owner, x, p_run from unnest(p_ids) x where x is not null
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

-- ── 4) Centro de una ciudad según el catálogo ───────────────────────────────
-- Exacta primero («Cuenca»); si no, por parte del nombre («Ibarra» → «San Miguel de Ibarra»).
-- Mediana (no promedio) para que unos pocos puntos mal ubicados no corran el centro.
create or replace function public.catalogo_centro(p_ciudad text)
returns table (lat double precision, lng double precision, n bigint)
language plpgsql stable security definer set search_path = public as $$
declare q text := lower(public.immutable_unaccent(btrim(coalesce(p_ciudad, ''))));
begin
  if q = '' then return; end if;
  return query
    select percentile_cont(0.5) within group (order by c.lat), percentile_cont(0.5) within group (order by c.lng), count(*)
      from public.catalogo_lugares c
     where lower(public.immutable_unaccent(c.localidad)) = q
    having count(*) >= 5;
  if found then return; end if;
  return query
    select percentile_cont(0.5) within group (order by c.lat), percentile_cont(0.5) within group (order by c.lng), count(*)
      from public.catalogo_lugares c
     where lower(public.immutable_unaccent(c.localidad)) like '%' || replace(replace(q, '%', ''), '_', '') || '%'
    having count(*) >= 5;
end $$;

-- ── 5) Resumen por rubro (lo puede leer cualquier usuario con sesión) ───────
create or replace function public.catalogo_resumen()
returns table (rubro text, n bigint, release text)
language sql stable security definer set search_path = public as $$
  select c.rubro, count(*), max(c.release) from public.catalogo_lugares c group by c.rubro order by 2 desc;
$$;

-- Solo las funciones (service_role) usan el catálogo; el resumen también lo ve el navegador.
revoke all on function public.catalogo_buscar(uuid, double precision, double precision, integer, text[], text[], real, integer) from public, anon, authenticated;
revoke all on function public.catalogo_marcar_vistos(uuid, uuid[], uuid) from public, anon, authenticated;
revoke all on function public.catalogo_centro(text) from public, anon, authenticated;
revoke all on function public.catalogo_resumen() from public, anon;
grant execute on function public.catalogo_buscar(uuid, double precision, double precision, integer, text[], text[], real, integer) to service_role;
grant execute on function public.catalogo_marcar_vistos(uuid, uuid[], uuid) to service_role;
grant execute on function public.catalogo_centro(text) to service_role;
grant execute on function public.catalogo_resumen() to authenticated, service_role;

-- ── 6) La fuente ────────────────────────────────────────────────────────────
insert into public.sources (nombre, tipo, activo, config) values
  ('Overture Maps', 'api', true,
   '{"gratis": true, "licencia": "CDLA-Permissive-2.0", "nota": "Catalogo local de Ecuador con celular; ver scripts/catalogo"}'::jsonb)
on conflict (nombre) do nothing;
