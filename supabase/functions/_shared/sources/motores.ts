// Motores de búsqueda de KODA. Cada FUENTE (tabla `sources`) se ejecuta con un motor, que se decide por su nombre.
//
// Para AGREGAR un motor nuevo (p. ej. uno con clave propia):
//   1. una fila en `sources` con su nombre (migración o Configuración → Fuentes);
//   2. su adaptador en esta carpeta: devuelve `RawPlace[]` (external_id con prefijo propio + payload crudo);
//   3. un caso en `koda-collector` (junto a los demás) y su `parseXxx` en `koda-normalizer` (por prefijo de external_id);
//   4. una línea en `motorDe` (aquí) y en `src/lib/motores.ts` (el formulario de Búsquedas).
// El resto del pipeline (normalizer → scorer → Connexo) no cambia.
export type Motor = 'google' | 'overture' | 'osm';

export function motorDe(nombreFuente: string | null | undefined): Motor {
  const n = nombreFuente ?? '';
  if (/google/i.test(n)) return 'google';
  if (/overture/i.test(n)) return 'overture';
  return 'osm';
}
