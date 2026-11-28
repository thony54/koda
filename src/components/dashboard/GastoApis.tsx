import { AlertTriangle, CheckCircle2, ExternalLink, HelpCircle, Info, Wallet } from 'lucide-react';
import { Card } from '@/components/ui';
import { useAnotarPagoMeta, useGastoMes, useMetaCuenta, usePagoMeta } from '@/hooks/useGasto';
import { GOOGLE_GRATIS_MES, mesEcuador, porPagarMeta, type GastoWhatsapp, type MetaCuenta } from '@/lib/data/gasto';
import { formatUSD } from '@/lib/format';

type CostoMeta = Extract<MetaCuenta, { disponible: true }>['costo'] | null;

const BILLING_HUB_META = 'https://business.facebook.com/billing_hub/payment_activity';
const FACTURACION_GOOGLE = 'https://console.cloud.google.com/billing';

const entero = new Intl.NumberFormat('es-EC');
const tarifaTxt = (t: number) => t.toLocaleString('es-EC', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const horaTxt = (iso: string) => new Date(iso).toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit' });

function Enlace({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 font-medium text-accent-text hover:underline"
    >
      {children}
      <ExternalLink className="h-3 w-3" />
    </a>
  );
}

const TONOS = {
  bien: { caja: 'border-success/35 bg-success/10 text-success', Icono: CheckCircle2 },
  alerta: { caja: 'border-warning/35 bg-warning/10 text-warning', Icono: AlertTriangle },
  mal: { caja: 'border-danger/40 bg-danger/10 text-danger', Icono: AlertTriangle },
  neutro: { caja: 'border-line-strong bg-veil/[0.04] text-ink-secondary', Icono: Info },
} as const;

function Aviso({ tono, children }: { tono: keyof typeof TONOS; children: React.ReactNode }) {
  const { caja, Icono } = TONOS[tono];
  return (
    <div className={`mt-3 flex items-start gap-2 rounded-md border p-3 text-xs ${caja}`}>
      <Icono className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <div className="min-w-0 space-y-1">{children}</div>
    </div>
  );
}

// 138024 y 138025 hablan de llamadas por SIP, que Connexo no usa: no afectan a los mensajes.
const SOLO_DE_LLAMADAS = new Set([138024, 138025]);
// Meta responde en inglés; se traducen los avisos ya vistos en la cuenta y el resto sale tal cual.
const PROBLEMA_EN_CASTELLANO: Record<number, string> = {
  141010: 'Meta todavía no ha verificado tu empresa. Se resuelve en la configuración del negocio, en Meta.',
};
const avisoEnCastellano = (a: string) =>
  /display name has not been approved/i.test(a)
    ? 'Meta todavía no aprueba el nombre visible del número; el límite de mensajes sube cuando lo apruebe.'
    : a;

/** Si hoy Meta deja enviar. Sale de Meta; nunca se deduce de envíos viejos. */
function EstadoCuenta({ cuenta, fallo }: { cuenta: MetaCuenta | undefined; fallo: boolean }) {
  if (!cuenta) {
    return <Aviso tono="neutro">{fallo ? 'No pude consultar a Meta ahora. Se reintenta solo.' : 'Preguntando a Meta…'}</Aviso>;
  }
  if (!cuenta.disponible) {
    return (
      <Aviso tono="neutro">
        <p>
          {cuenta.motivo === 'falta_actualizar_connexo'
            ? 'El estado y el costo reales todavía no llegan desde Meta: falta actualizar Connexo. Mientras, ves el estimado de KODA.'
            : cuenta.motivo === 'sin_puente'
              ? 'El puente con Connexo no está configurado, así que no puedo consultar a Meta.'
              : 'No pude consultar a Meta ahora. Se reintenta solo; mientras, ves el estimado de KODA.'}
        </p>
        {cuenta.motivo === 'error' && cuenta.detalle && <p className="break-words opacity-75">{cuenta.detalle}</p>}
      </Aviso>
    );
  }
  const e = cuenta.estado;
  if (!e) {
    return (
      <Aviso tono="neutro">
        <p>Meta no respondió el estado de la cuenta. Se reintenta solo.</p>
        {cuenta.errores.map((x) => <p key={x} className="break-words opacity-75">{x}</p>)}
      </Aviso>
    );
  }
  const hora = <p className="opacity-75">Consultado a Meta: {horaTxt(cuenta.consultado_at)}</p>;
  const bloqueada = e.puede_enviar === 'BLOCKED';
  const deMensajes = e.problemas.filter((p) => p.codigo === null || !SOLO_DE_LLAMADAS.has(p.codigo));
  // Si está bloqueada nunca se esconde el motivo, aunque fuera uno de los de llamadas.
  const problemas = bloqueada && !deMensajes.length ? e.problemas : deMensajes;
  const avisos = bloqueada ? [] : e.avisos.map(avisoEnCastellano);
  // «Limitada» solo por las llamadas = para los mensajes está libre.
  if (e.puede_enviar === 'AVAILABLE' || (e.puede_enviar === 'LIMITED' && !problemas.length && !avisos.length)) {
    return (
      <Aviso tono="bien">
        <p><strong>Meta no reporta ningún bloqueo:</strong> la cuenta puede enviar.</p>
        {hora}
      </Aviso>
    );
  }
  return (
    <Aviso tono={bloqueada ? 'mal' : 'alerta'}>
      <p><strong>{bloqueada ? 'Meta tiene la cuenta bloqueada para enviar.' : 'Meta permite enviar, pero con límites:'}</strong></p>
      {problemas.map((p, i) => (
        <p key={`${p.codigo}-${i}`} className="break-words">
          {(p.codigo !== null && PROBLEMA_EN_CASTELLANO[p.codigo]) || `${p.descripcion}${p.solucion ? ` ${p.solucion}` : ''}`}
          {p.codigo ? ` (Meta ${p.codigo})` : ''}
        </p>
      ))}
      {avisos.map((a) => <p key={a} className="break-words">{a}</p>)}
      {hora}
    </Aviso>
  );
}

const diaHora = (iso: string) =>
  new Date(iso).toLocaleString('es-EC', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * La cifra grande de Meta. Sin pago anotado: lo consumido en el mes. Con pago anotado: lo que queda por pagar,
 * que solo sube con consumo nuevo. Así no se lee como deuda algo que ya se pagó.
 */
function CifraMeta({ wa, costo }: { wa: GastoWhatsapp; costo: CostoMeta }) {
  const pago = usePagoMeta();
  const anotar = useAnotarPagoMeta();
  const consumo = costo ? costo.total : wa.estimado;
  const enDolares = !costo || costo.moneda === 'USD';
  const dinero = (x: number) => (enDolares ? formatUSD(x) : `${x.toFixed(2)} ${costo?.moneda}`);
  const { vigente, pendiente } = porPagarMeta(consumo, pago.data);
  const detalle = costo
    ? `cifra de Meta (aproximada): ${entero.format(costo.cobrados)} mensajes cobrados y ${entero.format(costo.gratis)} sin costo`
    : `estimado de KODA: ${entero.format(wa.entregados + wa.porConfirmar)} saludos entregados × US$${tarifaTxt(wa.tarifa)}`;
  // Solo se puede anotar con la cifra de Meta delante y sabiendo ya qué había anotado.
  const puedeAnotar = Boolean(costo) && pago.isSuccess && (!vigente || pendiente > 0);

  return (
    <>
      <p className="eyebrow">Meta · WhatsApp · {vigente ? 'por pagar (estimado)' : 'consumo del mes'}</p>
      <p className="num mt-3 text-[30px] font-semibold leading-none text-ink-primary">
        {!costo && !vigente ? '≈ ' : ''}{dinero(vigente ? pendiente : consumo)}
      </p>
      {vigente ? (
        <>
          <p className="mt-2 text-xs font-medium text-ink-primary">
            {pendiente === 0 ? 'Nada nuevo desde tu último pago.' : 'Consumo nuevo desde tu último pago.'}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-x-2 text-xs text-success">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span>Pagado {dinero(vigente.cubierto)} · lo anotaste el {diaHora(vigente.fecha)}</span>
            <button type="button" className="text-ink-muted underline hover:text-ink-primary" disabled={anotar.isPending} onClick={() => anotar.mutate(null)}>
              Deshacer
            </button>
          </div>
          <p className="mt-2 text-xs text-ink-muted">Consumido en el mes: {dinero(consumo)} · {detalle}.</p>
        </>
      ) : (
        <>
          <p className="mt-2 text-xs font-medium text-ink-primary">Es lo consumido en el mes, no lo que debes.</p>
          <p className="mt-1 text-xs text-ink-muted">{detalle.charAt(0).toUpperCase() + detalle.slice(1)}.</p>
        </>
      )}
      {puedeAnotar && (
        <button
          type="button"
          className="glass-button mt-3 inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-60"
          disabled={anotar.isPending}
          onClick={() => anotar.mutate({ mes: mesEcuador(), cubierto: consumo, fecha: new Date().toISOString() })}
        >
          <CheckCircle2 className="h-3.5 w-3.5" />
          {anotar.isPending ? 'Guardando…' : 'Meta me marca saldo $0: anotar como pagado'}
        </button>
      )}
      {anotar.isError && <p className="mt-2 text-xs text-danger">No pude guardarlo. Inténtalo otra vez.</p>}
      {pago.isError && <p className="mt-2 text-xs text-danger">No pude leer tu último pago anotado.</p>}
    </>
  );
}

/**
 * «Gasto del mes»: Meta (WhatsApp) y Google Places. El consumo y el estado de la cuenta llegan solos desde
 * Meta; el saldo y los pagos no los comparte con ninguna aplicación (solo su Billing Hub), por eso el
 * propietario anota con un clic cuando Meta marca $0.
 */
export function GastoApis() {
  const { data, isLoading, isError } = useGastoMes();
  const meta = useMetaCuenta();
  const wa = data?.whatsapp ?? null;
  const g = data?.google;
  const cuenta = meta.data;
  const costo = cuenta?.disponible ? cuenta.costo : null;
  const bloqueada = cuenta?.disponible === true && cuenta.estado?.puede_enviar === 'BLOCKED';

  return (
    <Card className="mb-5" ember={Boolean(wa && bloqueada)}>
      <div className="mb-4 flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-line-strong bg-surface-elevated text-accent-text">
            <Wallet className="h-[18px] w-[18px]" />
          </span>
          <div className="min-w-0">
            <h2 className="card-title">Gasto del mes{data ? ` · ${data.mes}` : ''}</h2>
            <p className="mt-0.5 text-xs text-ink-muted">
              {wa ? 'Se actualiza solo: KODA cada 30 segundos y Meta cada 5 minutos o al volver a esta pestaña.' : 'Se actualiza solo cada 30 segundos.'}
            </p>
          </div>
        </div>
        <span className="eyebrow flex shrink-0 items-center gap-1.5">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-success" />
          En vivo
        </span>
      </div>

      {isLoading && <p className="py-6 text-center text-sm text-ink-muted">Calculando…</p>}
      {isError && <p className="py-6 text-center text-sm text-danger">No pude calcular el gasto ahora. Se reintenta solo.</p>}

      {data && g && (
        <div className={`grid grid-cols-1 gap-4 ${wa ? 'md:grid-cols-2' : ''}`}>
          {wa && (
            <div className="rounded-lg border border-line-strong bg-surface-elevated/50 p-4">
              <CifraMeta wa={wa} costo={costo} />

              <EstadoCuenta cuenta={cuenta} fallo={meta.isError} />

              <ul className="mt-3 space-y-1 text-xs text-ink-muted">
                {!costo && wa.porConfirmar > 0 && (
                  <li>{entero.format(wa.porConfirmar)} salieron y Meta aún no confirmó si llegaron (se cuentan igual).</li>
                )}
                {!costo && wa.noSalieron > 0 && <li>{entero.format(wa.noSalieron)} no salieron: Meta no los cobra.</li>}
                {wa.frenadosPorPago > 0 && (
                  <li>
                    {entero.format(wa.frenadosPorPago)} saludo{wa.frenadosPorPago === 1 ? ' quedó' : 's quedaron'} sin salir porque en ese
                    momento había un pago pendiente. Es un registro de entonces, no una deuda de hoy, y no se reenvían solos.
                  </li>
                )}
                <li>Respuestas dentro de las 24 h desde que el cliente te escribe: Meta regala 1.000 al mes y después las cobra.</li>
              </ul>

              <div className="mt-4 border-t border-line pt-3">
                <a
                  href={BILLING_HUB_META}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="glass-button inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold"
                >
                  Ver saldo y pagar en Meta
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
                <p className="mt-2 text-xs text-ink-muted">
                  Tu saldo real solo se ve ahí: Meta no le comparte a KODA tus pagos. Si marca $0, anótalo arriba. Elige la cuenta de
                  WhatsApp, no la de anuncios.
                </p>
              </div>
            </div>
          )}

          <div className="rounded-lg border border-line-strong bg-surface-elevated/50 p-4">
            <p className="eyebrow">Google Places</p>
            <p className="num mt-3 text-[30px] font-semibold leading-none text-ink-primary">{formatUSD(g.aPagar)}</p>
            <p className="mt-2 text-xs text-ink-secondary">
              {entero.format(g.busquedas)} búsquedas este mes · las primeras {entero.format(GOOGLE_GRATIS_MES)} son gratis
            </p>
            <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-veil/[0.07]">
              <div
                className="h-full rounded-full bg-accent"
                style={{ width: `${Math.min(100, (g.busquedas / GOOGLE_GRATIS_MES) * 100)}%` }}
              />
            </div>
            <p className="mt-3 text-xs text-ink-muted">
              {g.aPagar === 0
                ? `Google no te cobra nada mientras estés dentro del cupo gratis (sin él serían ${formatUSD(g.sinGratis)}).`
                : `Pasaste el cupo gratis: Google cobra cada búsqueda extra.`}
            </p>
          </div>
        </div>
      )}

      <details className="group mt-4 text-sm">
        <summary className="flex cursor-pointer list-none items-center gap-2 text-ink-secondary hover:text-ink-primary">
          <HelpCircle className="h-4 w-4" />
          <span>¿Cómo y cuándo se paga?</span>
        </summary>
        <div className="mt-3 space-y-3 text-xs leading-relaxed text-ink-secondary">
          {wa && (
            <p>
              <strong className="text-ink-primary">Meta (WhatsApp)</strong> cobra después, no por adelantado: va sumando cada mensaje cobrable
              y lo carga al método de pago del Billing Hub cuando llegas a su umbral de facturación o en su fecha de cobro del mes.
              Si ese cobro falla o queda saldo sin pagar, Meta frena los envíos (error 131042).
              Entra a <Enlace href={BILLING_HUB_META}>Billing Hub</Enlace>, elige tu cuenta de WhatsApp y usa «Pagar ahora» si hay saldo.
              Conviene revisarlo antes de cada oleada.
            </p>
          )}
          <p>
            <strong className="text-ink-primary">Google Places</strong> te cobra a fin de mes en tu cuenta de Google Cloud, y solo lo que pase de
            las {entero.format(GOOGLE_GRATIS_MES)} búsquedas gratis. Se paga solo con la tarjeta registrada; lo revisas en{' '}
            <Enlace href={FACTURACION_GOOGLE}>Facturación de Google Cloud</Enlace>.
          </p>
          <p className="text-ink-muted">
            Las cifras de aquí son lo consumido, de forma aproximada; el monto exacto que cada empresa te cobra es el que ves en su propio
            panel de facturación.
          </p>
        </div>
      </details>
    </Card>
  );
}
