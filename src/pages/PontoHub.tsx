import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { DashboardLayout } from '@/components/DashboardLayout';
import { usePermissions } from '@/contexts/PermissionsContext';
import { cn } from '@/lib/utils';
import { Clock, Gauge, ClipboardList, Wallet, DollarSign } from 'lucide-react';
import { PontoConteudo } from './Ponto';
import { PainelPontoConteudo } from './PainelPonto';
import { RelatorioPontoConteudo } from './RelatorioPonto';
import { BancoHorasConteudo } from './BancoHoras';
import { FolhaPagamentoConteudo } from './FolhaPagamento';

const ABAS = [
  { id: 'ponto', label: 'Meu Ponto', icon: Clock, modulo: null as string | null, render: () => <PontoConteudo /> },
  { id: 'painel', label: 'Painel do Dia', icon: Gauge, modulo: 'funcionarios', render: () => <PainelPontoConteudo /> },
  { id: 'relatorio', label: 'Relatório', icon: ClipboardList, modulo: 'funcionarios', render: () => <RelatorioPontoConteudo /> },
  { id: 'banco', label: 'Banco de Horas', icon: Wallet, modulo: 'banco_horas', render: () => <BancoHorasConteudo /> },
  { id: 'folha', label: 'Folha de Pagamento', icon: DollarSign, modulo: 'folha_pagamento', render: () => <FolhaPagamentoConteudo /> },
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
