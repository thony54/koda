import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Send } from 'lucide-react';
import { Button, Card } from '@/components/ui';
import { invokeConnexo } from '@/lib/data/connexo';
import { TARIFA_WA_MARKETING_USD } from '@/lib/data/gasto';
import { formatUSD } from '@/lib/format';

interface Ensayo { ok: boolean; candidatos: number; nombres: string[] }
interface Envio { ok: boolean; candidatos: number; enviados: number; fallidos: { nombre: string; motivo: string }[] }

/**
 * Probaron la demo y no recibieron el aviso de fin porque Meta tenía un pago pendiente. Se les puede mandar UNA vez.
 * Es de pago: se muestra a cuántos, el texto y el costo, y se pide confirmación. Sin candidatos no aparece nada.
 */
export function ReenvioFinPrueba() {
  const qc = useQueryClient();
  const [confirmar, setConfirmar] = useState(false);
  const ensayo = useQuery({
    queryKey: ['reenvio-fin'],
    queryFn: () => invokeConnexo<Ensayo>({ action: 'reenviar_fin' }),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const envio = useMutation({
    // El tope es la cantidad que se mostró: si mientras tanto hubiera más, Connexo no manda ninguno.
    mutationFn: (max: number) => invokeConnexo<Envio>({ action: 'reenviar_fin', enviar: true, max }),
    onSettled: () => { setConfirmar(false); void qc.invalidateQueries({ queryKey: ['reenvio-fin'] }); },
  });

  const n = ensayo.data?.candidatos ?? 0;
  if (!envio.data && !envio.isError && n === 0) return null;
  const costo = formatUSD(n * TARIFA_WA_MARKETING_USD);

  return (
    <Card className="mb-5" ember>
      <h2 className="card-title">Probaron la demo y no les llegó el aviso</h2>
      {envio.data && (
        <p className="mt-2 text-sm text-ink-primary">
          Meta aceptó {envio.data.enviados} de {envio.data.candidatos}. La entrega de cada uno se confirma en la Bandeja.
          {envio.data.fallidos.length > 0 && ` No salieron: ${envio.data.fallidos.map((f) => `${f.nombre} (${f.motivo})`).join('; ')}.`}
        </p>
      )}
      {envio.isError && <p className="mt-2 text-sm text-danger">{(envio.error as Error).message}</p>}
      {n > 0 && (
        <>
          <p className="mt-2 text-sm text-ink-secondary">
            {n} negocio{n === 1 ? '' : 's'}. Su aviso falló por el pago pendiente en Meta. Costo máximo estimado:{' '}
            <strong className="text-ink-primary">{costo}</strong> (Meta cobra solo lo entregado).
          </p>
          <blockquote className="mt-3 rounded-md border border-line-strong bg-veil/[0.04] p-3 text-sm text-ink-primary">
            «Hola [negocio], tu prueba de Connexo terminó y desactivamos tu perfil. Guardamos tus datos hasta el [fecha] por si quieres
            retomarlo: toca «Reactivar» y te ayudamos.» <span className="text-ink-muted">Botón: Reactivar</span>
          </blockquote>
          <details className="mt-2 text-xs text-ink-muted">
            <summary className="cursor-pointer">Ver a quiénes</summary>
            <p className="mt-2 leading-relaxed">{ensayo.data?.nombres.join(' · ')}</p>
          </details>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {confirmar ? (
              <>
                <Button onClick={() => envio.mutate(n)} disabled={envio.isPending}>
                  {envio.isPending ? 'Enviando…' : `Sí, enviar a ${n} (${costo})`}
                </Button>
                <Button variant="secondary" onClick={() => setConfirmar(false)} disabled={envio.isPending}>Cancelar</Button>
              </>
            ) : (
              <Button onClick={() => setConfirmar(true)}><Send className="h-4 w-4" /> Enviar a {n}</Button>
            )}
          </div>
        </>
      )}
    </Card>
  );
}
