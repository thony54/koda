/** Resumen del catálogo Overture (función SQL `catalogo_resumen`, migración 0019). */
import { db } from '@/lib/supabase';

export interface CatalogoResumen {
  total: number;
  release: string | null;
  porRubro: Record<string, number>;
}

/** null = el catálogo no está instalado (la función no existe todavía). */
export async function getCatalogoResumen(): Promise<CatalogoResumen | null> {
  const { data, error } = await db.rpc('catalogo_resumen');
  if (error) return null;
  const filas = (data ?? []) as { rubro: string; n: number | string; release: string | null }[];
  const porRubro: Record<string, number> = {};
  let total = 0;
  let release: string | null = null;
  for (const f of filas) {
    const n = Number(f.n) || 0;
    porRubro[f.rubro] = n;
    total += n;
    if (f.release && (!release || f.release > release)) release = f.release;
  }
  return { total, release, porRubro };
}
