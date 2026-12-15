import { lazy, Suspense, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { DashboardLayout } from '@/components/DashboardLayout';
import { usePermissions } from '@/contexts/PermissionsContext';
import { cn } from '@/lib/utils';
import { Clock, Gauge, ClipboardList, Wallet, DollarSign, Loader2 } from 'lucide-react';
import { PontoConteudo } from './Ponto';

// "Meu Ponto" é a aba que todo mundo usa, então vem direto no pacote da página.
// As outras só interessam a gestor/RH, então cada uma só é baixada quando a pessoa clica nela
// (antes todas eram baixadas juntas, mesmo por quem nunca vê essas abas).
const PainelPontoConteudo = lazy(() => import('./PainelPonto').then((m) => ({ default: m.PainelPontoConteudo })));
const RelatorioPontoConteudo = lazy(() => import('./RelatorioPonto').then((m) => ({ default: m.RelatorioPontoConteudo })));
const BancoHorasConteudo = lazy(() => import('./BancoHoras').then((m) => ({ default: m.BancoHorasConteudo })));
const FolhaPagamentoConteudo = lazy(() => import('./FolhaPagamento').then((m) => ({ default: m.FolhaPagamentoConteudo })));

const CARREGANDO = (
  <div className="flex items-center justify-center py-20"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
);

const ABAS = [
  { id: 'ponto', label: 'Meu Ponto', icon: Clock, modulo: null as string | null, render: () => <PontoConteudo /> },
  { id: 'painel', label: 'Painel do Dia', icon: Gauge, modulo: 'funcionarios', render: () => <Suspense fallback={CARREGANDO}><PainelPontoConteudo /></Suspense> },
  { id: 'relatorio', label: 'Relatório', icon: ClipboardList, modulo: 'funcionarios', render: () => <Suspense fallback={CARREGANDO}><RelatorioPontoConteudo /></Suspense> },
  { id: 'banco', label: 'Banco de Horas', icon: Wallet, modulo: 'banco_horas', render: () => <Suspense fallback={CARREGANDO}><BancoHorasConteudo /></Suspense> },
  { id: 'folha', label: 'Folha de Pagamento', icon: DollarSign, modulo: 'folha_pagamento', render: () => <Suspense fallback={CARREGANDO}><FolhaPagamentoConteudo /></Suspense> },
] as const;

export default function PontoHub() {
  const { hasAccess } = usePermissions();
  const [params, setParams] = useSearchParams();
  const disponiveis = ABAS.filter((a) => !a.modulo || hasAccess(a.modulo));
  const pedida = params.get('aba');
  const [aba, setAba] = useState(disponiveis.some((a) => a.id === pedida) ? pedida! : 'ponto');
  const atual = disponiveis.find((a) => a.id === aba) || disponiveis[0];

  const mudar = (id: string) => {
    setAba(id);
    setParams(id === 'ponto' ? {} : { aba: id }, { replace: true });
  };

  return (
    <DashboardLayout>
      <div className="space-y-4">
        {disponiveis.length > 1 && (
          <div className="flex gap-1 overflow-x-auto pb-1 -mx-1 px-1 sm:mx-0 sm:px-0">
            {disponiveis.map((a) => (
              <button
                key={a.id}
                onClick={() => mudar(a.id)}
                className={cn(
                  'flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium transition-colors shrink-0',
                  atual.id === a.id ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted',
                )}
              >
                <a.icon className="h-4 w-4" />{a.label}
              </button>
            ))}
          </div>
        )}
        {atual.render()}
      </div>
    </DashboardLayout>
  );
}
