// Fuente «Overture Maps»: catálogo LOCAL de negocios de Ecuador con celular (tabla `catalogo_lugares`, migración 0019;
// se carga con scripts/catalogo). Gratis, sin clave y sin tope: buscar es una consulta a la base.
//
// La función SQL `catalogo_buscar` ya excluye lo que el dueño tiene como prospecto, lo que ya está en Connexo con ese
// celular y lo que ya se le entregó en otra corrida (`catalogo_vistos`): repetir una búsqueda trae negocios NUEVOS.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { norm } from '../rubros.ts';
import { cleanName, cleanUrl, instagramHandle, toE164EC } from '../normalize.ts';
import type { RawPlace } from './osm.ts';

/** Confianza mínima de Overture (0..1) para que un lugar salga en una búsqueda. */
export const OVERTURE_CONFIANZA_MIN = 0.5;
const RADIO_MIN = 500;
const RADIO_MAX = 50_000;
const MAX_POR_BUSQUEDA = 500;

/** Una fila de `catalogo_lugares` tal como la devuelve la función SQL. */
export interface LugarCatalogo {
  id: string;
  nombre: string;
  categoria: string | null;
  rubro: string;
  celular: string;
  web: string | null;
  facebook: string | null;
  instagram: string | null;
  email: string | null;
  direccion: string | null;
  localidad: string | null;
  lat: number;
  lng: number;
  confianza: number;
  fuente: string | null;
  release: string | null;
}

/**
 * Palabras clave de la consulta: separadas por coma, sin acentos ni mayúsculas, sin comodines de LIKE (% _ \),
 * de 3+ letras y hasta 8. Basta que UNA aparezca en el nombre o la categoría del negocio («veterin, mascota»).
 */
export function palabrasClave(consulta: string | null | undefined): string[] {
  const out = new Set<string>();
  for (const trozo of String(consulta ?? '').split(/[,;\n]/)) {
    const k = norm(trozo).replace(/[%_\\]/g, '').trim();
    if (k.length >= 3) out.add(k);
    if (out.size >= 8) break;
  }
  return [...out];
}

function explicarError(msg: string): string {
  if (/catalogo_buscar|catalogo_lugares|PGRST202|does not exist|Could not find the function/i.test(msg)) {
    return 'El catálogo de Overture aún no está instalado en la base (falta la migración 0019 y cargar los datos).';
  }
  return `Catálogo Overture: ${msg}`;
}

/** Busca en el catálogo alrededor de un punto. `rubros` = claves de rubro de KODA; `consulta` = palabras clave opcionales. */
export async function overtureSearch(opts: {
  admin: SupabaseClient;
  ownerId: string;
  lat: number;
  lng: number;
  radio: number;
  max: number;
  rubros?: string[] | null;
  consulta?: string | null;
  confianzaMin?: number;
}): Promise<RawPlace[]> {
  const { admin, ownerId, lat, lng } = opts;
  const rubros = (opts.rubros ?? []).filter((r) => typeof r === 'string' && r.trim() !== '');
  const palabras = palabrasClave(opts.consulta);
  if (!rubros.length && !palabras.length) {
    throw new Error('Con Overture elige al menos un rubro o escribe una palabra clave (así no se trae todo mezclado).');
  }

  const { data, error } = await admin.rpc('catalogo_buscar', {
    p_owner: ownerId,
    p_lat: lat,
    p_lng: lng,
    p_radio_m: Math.round(Math.min(Math.max(opts.radio || 15_000, RADIO_MIN), RADIO_MAX)),
    p_rubros: rubros,
    p_texto: palabras,
    p_conf_min: opts.confianzaMin ?? OVERTURE_CONFIANZA_MIN,
    p_max: Math.min(Math.max(Math.floor(opts.max || 60), 1), MAX_POR_BUSQUEDA),
  });
  if (error) throw new Error(explicarError(error.message));

  const lugares = (data ?? []) as LugarCatalogo[];
  if (lugares.length === 0) {
    // 0 resultados: ¿catálogo vacío o búsqueda agotada? Es útil distinguirlo.
    const { data: resumen } = await admin.rpc('catalogo_resumen');
    if (!resumen || (resumen as unknown[]).length === 0) {
      throw new Error('El catálogo de Overture está vacío: cárgalo con scripts/catalogo antes de buscar.');
    }
  }
  return lugares.map((l) => ({ external_id: `ovt:${l.id}`, payload: l as unknown as Record<string, unknown> }));
}

/** Centro de una ciudad según el propio catálogo (respaldo cuando no está en el gazetteer de osm.ts). */
export async function overtureCentro(admin: SupabaseClient, ciudad: string | null | undefined): Promise<{ lat: number; lng: number } | null> {
  if (!ciudad?.trim()) return null;
  const { data, error } = await admin.rpc('catalogo_centro', { p_ciudad: ciudad });
  if (error) return null;
  const f = ((data ?? []) as { lat: number; lng: number }[])[0];
  return f && Number.isFinite(Number(f.lat)) && Number.isFinite(Number(f.lng)) ? { lat: Number(f.lat), lng: Number(f.lng) } : null;
}

/** Marca como entregados los lugares de una corrida. Se llama DESPUÉS de guardar el crudo; un fallo aquí no tumba la búsqueda. */
export async function overtureMarcarVistos(admin: SupabaseClient, ownerId: string, runId: string | null, places: RawPlace[]): Promise<void> {
  const ids = places.map((p) => p.external_id.replace(/^ovt:/, ''));
  if (!ids.length) return;
  const { error } = await admin.rpc('catalogo_marcar_vistos', { p_owner: ownerId, p_ids: ids, p_run: runId });
  if (error) console.error('[overture] no se pudieron marcar los lugares como entregados', error.message);
}

// ── Parseo (raw_records → prospecto), lo usa koda-normalizer ────────────────
export interface NegocioParseado {
  external_id: string;
  google_place_id: string | null;
  nombre: string;
  categoria: string | null;
  descripcion: string | null;
  direccion: string | null;
  ciudad: string | null;
  lat: number | null;
  lng: number | null;
  website: string | null;
  instagram: string | null;
  facebook: string | null;
  telefono: string | null;
  whatsapp: string | null;
  email: string | null;
  google_maps_url: string | null;
  rating: number | null;
  reviews_count: number | null;
  cerrado: boolean;
}

/** Usuario de una URL de Facebook (`/nombre`, `/123456` o `/profile.php?id=123456`). */
function facebookHandle(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = v.match(/facebook\.com\/(?:profile\.php\?id=(\d+)|([^/?#]+))/i);
  const h = (m?.[1] ?? m?.[2] ?? '').replace(/^@/, '').trim();
  return h && !/^(pages|people|groups|public|sharer|share\.php)$/i.test(h) ? h : null;
}

export function parseOverture(payload: Record<string, unknown>, externalId: string): NegocioParseado | null {
  const nombre = typeof payload.nombre === 'string' ? cleanName(payload.nombre) : '';
  const celular = toE164EC(typeof payload.celular === 'string' ? payload.celular : null);
  if (!nombre || !celular) return null;   // sin celular no hay a quién escribirle
  const num = (v: unknown) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  const txt = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return {
    external_id: externalId,
    google_place_id: null,
    nombre,
    categoria: txt(payload.categoria),
    descripcion: null,
    direccion: txt(payload.direccion),
    // Las «localidades» de Overture son barrios y parroquias: la ciudad es la de la búsqueda (la pone el normalizer).
    ciudad: null,
    lat: num(payload.lat),
    lng: num(payload.lng),
    website: cleanUrl(txt(payload.web)),
    instagram: instagramHandle(txt(payload.instagram)),
    facebook: facebookHandle(payload.facebook),
    telefono: celular,
    whatsapp: celular,
    email: txt(payload.email),
    google_maps_url: null,
    rating: null,
    reviews_count: null,
    cerrado: false,
  };
}
