/**
 * Gasto del mes en APIs de pago: Google Places (búsquedas) y WhatsApp de Meta (saludos).
 *
 * Son cifras de CONSUMO del mes, no de deuda. Meta no ofrece ninguna API para leer el saldo ni los pagos
 * (eso solo está en su «Billing Hub»); sí publica el costo aproximado y si la cuenta puede enviar, que llegan
 * por Connexo (`getMetaCuenta`). Mientras no lleguen, KODA estima con lo que guarda. Google factura aparte.
 * Las tarifas son constantes de aquí abajo: si Meta o Google cambian sus precios, se corrigen en este archivo.
 */
import { db, supabase } from '@/lib/supabase';
import { byOwner } from '@/lib/scope';
import { invokeConnexo } from '@/lib/data/connexo';

/** Meta · «Resto de Latinoamérica» (Ecuador) · mensaje de marketing ENTREGADO, tarifa vigente desde el 1-oct-2026. */
export const TARIFA_WA_MARKETING_USD = 0.074;

/** Google · Places API (New) · Text Search Enterprise (los datos de contacto y calificación que pide KODA). */
export const GOOGLE_PRECIO_USD = 0.035;
/** Google regala las primeras 1.000 búsquedas de este tipo cada mes. */
export const GOOGLE_GRATIS_MES = 1000;

export interface GastoGoogle {
  busquedas: number;
  /** Lo que sumaría sin el cupo gratis (la cifra con la que KODA controla el tope mensual). */
  sinGratis: number;
  gratisRestantes: number;
  /** Lo que Google cobraría de verdad: solo lo que pase del cupo gratis. */
  aPagar: number;
}

export interface GastoWhatsapp {
  /** Saludos que Meta confirmó como entregados (o leídos). */
  entregados: number;
  /** Salieron pero Meta aún no avisó si llegaron: se cuentan, porque casi todos llegan. */
  porConfirmar: number;
  /** No salieron (sin WhatsApp, experimento de Meta, frecuencia…): Meta no los cobra. */
  noSalieron: number;
  /**
   * Saludos que quedaron sin salir porque, EN ESE MOMENTO, Meta tenía un pago pendiente (131042). Es historia:
   * no dice si hoy se debe algo (eso solo lo sabe Meta) y no se reenvían solos.
   */
  frenadosPorPago: number;
  tarifa: number;
  estimado: number;
}

export interface GastoMes {
  mes: string;
  google: GastoGoogle;
  /** null si el usuario no ve WhatsApp (solo el propietario manda saludos por Meta). */
  whatsapp: GastoWhatsapp | null;
  /** Lo que se espera pagar este mes entre ambos. */
  total: number;
}

function inicioDeMes(): Date {
  const ahora = new Date();
  return new Date(ahora.getFullYear(), ahora.getMonth(), 1);
}

async function gastoGoogle(desde: string): Promise<GastoGoogle> {
  const { data, error } = await byOwner(
    db.from('job_runs').select('costo_estimado').gte('started_at', desde).gt('costo_estimado', 0),
  );
  if (error) throw error;
  const filas = (data ?? []) as { costo_estimado: number | string | null }[];
  const busquedas = filas.length;
  const sinGratis = filas.reduce((a, r) => a + Number(r.costo_estimado ?? 0), 0);
  return {
    busquedas,
    sinGratis,
    gratisRestantes: Math.max(0, GOOGLE_GRATIS_MES - busquedas),
    aPagar: Math.max(0, busquedas - GOOGLE_GRATIS_MES) * GOOGLE_PRECIO_USD,
  };
}

async function gastoWhatsapp(desde: string): Promise<GastoWhatsapp> {
  const saludos = (estados: string[]) =>
    db.from('wa_mensajes')
      .select('id', { count: 'exact', head: true })
      .eq('direccion', 'saliente').eq('tipo', 'template').in('estado', estados)
      .gte('ts', desde);
  const [ent, pend, fall, bloq] = await Promise.all([
    saludos(['entregado', 'leido']),
    saludos(['enviado']),
    saludos(['fallido']),
    db.from('connexo_envios')
      .select('id', { count: 'exact', head: true })
      .eq('estado', 'aprobado').ilike('detalle', '%131042%'),
  ]);
  for (const r of [ent, pend, fall, bloq]) if (r.error) throw r.error;
  const entregados = ent.count ?? 0;
  const porConfirmar = pend.count ?? 0;
  return {
    entregados,
    porConfirmar,
    noSalieron: fall.count ?? 0,
    frenadosPorPago: bloq.count ?? 0,
    tarifa: TARIFA_WA_MARKETING_USD,
    estimado: (entregados + porConfirmar) * TARIFA_WA_MARKETING_USD,
  };
}

export interface MetaProblema {
  /** Dónde está el problema: número, cuenta de WhatsApp, negocio o app. */
  nodo: string;
  codigo: number | null;
  descripcion: string;
  solucion: string;
}

export type MetaCuenta =
  | {
      disponible: true;
      /** null si Meta no respondió esa parte. */
      estado: { puede_enviar: string; problemas: MetaProblema[]; avisos: string[] } | null;
      /** Consumo del mes según Meta (aproximado). null si Meta no respondió esa parte. */
      costo: { moneda: string; total: number; cobrados: number; gratis: number } | null;
      errores: string[];
      consultado_at: string;
    }
  | { disponible: false; motivo: 'sin_puente' | 'falta_actualizar_connexo' | 'error'; detalle?: string };

/** Lo que Meta dice hoy de la cuenta de WhatsApp (solo el propietario; pasa por Connexo, que guarda el acceso a Meta). */
export function getMetaCuenta(): Promise<MetaCuenta> {
  return invokeConnexo<MetaCuenta>({ action: 'meta_cuenta' });
}

/**
 * «Meta me marca saldo $0». Como Meta no comparte pagos por API, lo confirma el propietario y KODA recuerda
 * cuánto consumo quedó pagado; desde ahí «por pagar» solo sube con lo nuevo. Vive en los datos de su cuenta.
 */
export interface PagoMeta {
  /** 'AAAA-MM' en hora de Ecuador: el consumo de Meta se cuenta por mes. */
  mes: string;
  /** Consumo del mes según Meta que estaba cubierto al anotarlo. */
  cubierto: number;
  fecha: string;
}

export const mesEcuador = (d = new Date()) => new Date(d.getTime() - 5 * 3_600_000).toISOString().slice(0, 7);

/** Lo consumido que todavía no está cubierto por el último pago anotado de este mes. */
export function porPagarMeta(consumo: number, pago: PagoMeta | null | undefined, mes = mesEcuador()) {
  const vigente = pago && pago.mes === mes ? pago : null;
  const resto = consumo - (vigente?.cubierto ?? 0);
  return { vigente, pendiente: resto < 0.005 ? 0 : resto };
}

export async function getPagoMeta(): Promise<PagoMeta | null> {
  const { data, error } = await supabase.auth.getUser();
  if (error) throw error;
  const p = data.user?.user_metadata?.meta_pago as Partial<PagoMeta> | null | undefined;
  return p && typeof p.mes === 'string' && typeof p.cubierto === 'number' && typeof p.fecha === 'string' ? (p as PagoMeta) : null;
}

export async function guardarPagoMeta(pago: PagoMeta | null): Promise<PagoMeta | null> {
  const { error } = await supabase.auth.updateUser({ data: { meta_pago: pago } });
  if (error) throw error;
  return pago;
}

export async function getGastoMes(opts: { whatsapp: boolean }): Promise<GastoMes> {
  const inicio = inicioDeMes();
  const desde = inicio.toISOString();
  const mes = inicio.toLocaleDateString('es-EC', { month: 'long', year: 'numeric' });
  const [google, whatsapp] = await Promise.all([
    gastoGoogle(desde),
    opts.whatsapp ? gastoWhatsapp(desde) : Promise.resolve(null),
  ]);
  return {
    mes: mes.charAt(0).toUpperCase() + mes.slice(1),
    google,
    whatsapp,
    total: google.aPagar + (whatsapp?.estimado ?? 0),
  };
}
