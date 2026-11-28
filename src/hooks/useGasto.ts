import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getGastoMes, getMetaCuenta, getPagoMeta, guardarPagoMeta } from '@/lib/data/gasto';
import { useAuth } from '@/hooks/useAuth';
import { useScopeStore } from '@/store/scopeStore';

/** WhatsApp solo se muestra al propietario viendo su propia cuenta (los saludos salen por su número). */
function useVeWhatsapp() {
  const { profile, isOwner } = useAuth();
  const scopeOwner = useScopeStore((s) => s.ownerId);
  return { profile, scopeOwner, conWhatsapp: isOwner && (!scopeOwner || scopeOwner === profile?.id) };
}

/** Gasto del mes en vivo: se vuelve a calcular cada 30 s y al volver a la pestaña. */
export function useGastoMes() {
  const { profile, scopeOwner, conWhatsapp } = useVeWhatsapp();
  return useQuery({
    queryKey: ['gasto-mes', scopeOwner ?? 'yo', conWhatsapp],
    queryFn: () => getGastoMes({ whatsapp: conWhatsapp }),
    enabled: Boolean(profile?.id),
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  });
}

/** El último «Meta me marca $0» que anotó el propietario. */
export function usePagoMeta() {
  const { profile, conWhatsapp } = useVeWhatsapp();
  return useQuery({
    queryKey: ['meta-pago', profile?.id],
    queryFn: getPagoMeta,
    enabled: Boolean(profile?.id) && conWhatsapp,
    refetchOnWindowFocus: true,
  });
}

export function useAnotarPagoMeta() {
  const { profile } = useVeWhatsapp();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: guardarPagoMeta,
    onSuccess: (pago) => qc.setQueryData(['meta-pago', profile?.id], pago),
  });
}

/**
 * Lo que dice Meta (consumo del mes y si deja enviar): se pide solo, cada 5 min y al volver a la pestaña
 * (p. ej. después de pagar). No se pide cada 30 s porque son consultas a Meta.
 */
export function useMetaCuenta() {
  const { profile, conWhatsapp } = useVeWhatsapp();
  return useQuery({
    queryKey: ['meta-cuenta', profile?.id],
    queryFn: getMetaCuenta,
    enabled: Boolean(profile?.id) && conWhatsapp,
    refetchInterval: 5 * 60_000,
    refetchOnWindowFocus: 'always',
    staleTime: 60_000,
    retry: 1,
  });
}
