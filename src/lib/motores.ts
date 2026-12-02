/**
 * Motores de búsqueda: cada fuente (tabla `sources`) se ejecuta con un motor que se decide por su nombre.
 * Mantener en sync con supabase/functions/_shared/sources/motores.ts (ahí está cómo agregar uno nuevo).
 */
export type Motor = 'google' | 'overture' | 'osm';

export function motorDe(nombreFuente: string | null | undefined): Motor {
  const n = nombreFuente ?? '';
  if (/google/i.test(n)) return 'google';
  if (/overture/i.test(n)) return 'overture';
  return 'osm';
}

/** Qué pide el formulario de Búsquedas según el motor. */
export const MOTOR_INFO: Record<Motor, { etiqueta: string; gratis: boolean; ayuda: string }> = {
  google: {
    etiqueta: 'Google Places',
    gratis: false,
    ayuda: 'Más datos (teléfono, reseñas, horarios). Cobra por búsqueda: 1.000 al mes gratis y luego se paga.',
  },
  overture: {
    etiqueta: 'Overture Maps',
    gratis: true,
    ayuda: 'Catálogo propio de Ecuador con celular, web y redes. Gratis y sin tope; cada búsqueda trae negocios que aún no tienes.',
  },
  osm: {
    etiqueta: 'OpenStreetMap',
    gratis: true,
    ayuda: 'Gratis, pero casi no trae teléfonos.',
  },
};
