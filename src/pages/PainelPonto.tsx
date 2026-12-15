import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { format, parseISO, differenceInMinutes, subDays } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { DashboardLayout } from '@/components/DashboardLayout';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { DEPARTAMENTOS, DEPARTAMENTO_CORES, fmtMin } from '@/lib/rh';
import { cn } from '@/lib/utils';
import { Loader2, MapPin, Clock, AlertTriangle, CheckCircle2, Coffee, LogIn, LogOut, Moon, RefreshCw, History } from 'lucide-react';

// a UI de Funcionários guarda domingo como 7 (Seg=1 ... Dom=7); o dia da semana do JS usa Dom=0
const diaStorage = (d: Date) => { const n = d.getDay(); return n === 0 ? 7 : n; };

const hojeStr = () => format(new Date(), 'yyyy-MM-dd');

type Situacao = 'folga' | 'sem_horario' | 'atrasado_sem_registro' | 'atrasado' | 'trabalhando' | 'almoco' | 'esqueceu_saida' | 'completo' | 'aguardando';

const SITUACAO: Record<Situacao, [string, string, any]> = {
  folga: ['Folga hoje', 'bg-muted text-muted-foreground', Moon],
  sem_horario: ['Sem horário definido', 'bg-muted text-muted-foreground', Clock],
  atrasado_sem_registro: ['Atrasado, ainda não chegou', 'bg-red-100 text-red-800 dark:bg-red-900/50 dark:text-red-300', AlertTriangle],
  atrasado: ['Chegou atrasado', 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300', AlertTriangle],
  trabalhando: ['Trabalhando', 'bg-green-100 text-green-800 dark:bg-green-900/50 dark:text-green-300', LogIn],
  almoco: ['No almoço', 'bg-orange-100 text-orange-800 dark:bg-orange-900/50 dark:text-orange-300', Coffee],
  esqueceu_saida: ['Esqueceu de bater a saída', 'bg-red-100 text-red-800 dark:bg-red-900/50 dark:text-red-300', AlertTriangle],
  completo: ['Já saiu', 'bg-blue-100 text-blue-800 dark:bg-blue-900/50 dark:text-blue-300', LogOut],
  aguardando: ['Ainda não chegou', 'bg-muted text-muted-foreground', Clock],
};

// junta um horário "HH:mm:ss" (coluna time do Postgres) com a data de hoje
const horarioHoje = (hhmmss: string) => {
  const [h, m] = hhmmss.split(':').map(Number);
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d;
};

function PainelPontoConteudo() {
  const [agora, setAgora] = useState(new Date());
  useEffect(() => { const t = setInterval(() => setAgora(new Date()), 30000); return () => clearInterval(t); }, []);

  const { data: funcs = [], isLoading: loadingFuncs, refetch: refetchFuncs, isFetching: ff } = useQuery({
    queryKey: ['painel-ponto-funcs'],
    queryFn: async () => {
      const { data, error } = await supabase.from('employees')
        .select('id, nome, departamento, cargo, hr_entrada, hr_saida_almoco, hr_retorno_almoco, hr_saida, dias_trabalho, tolerancia_min')
        .eq('status', 'ativo').order('nome');
      if (error) throw error;
      return data || [];
    },
    refetchInterval: 60000,
  });

  const { data: registros = [], isLoading: loadingRegs, refetch: refetchRegs, isFetching: fr } = useQuery({
    queryKey: ['painel-ponto-hoje', hojeStr()],
    queryFn: async () => {
      const { data, error } = await supabase.from('time_records').select('*').eq('data', hojeStr());
      if (error) throw error;
      return data || [];
    },
    refetchInterval: 30000,
  });

  const { data: esquecidos = [] } = useQuery({
    queryKey: ['painel-ponto-esquecidos'],
    queryFn: async () => {
      const { data, error } = await supabase.from('time_records').select('id, employee_id, data, entrada')
        .is('saida', null).not('entrada', 'is', null).lt('data', hojeStr()).gte('data', format(subDays(new Date(), 14), 'yyyy-MM-dd'))
        .order('data', { ascending: false });
      if (error) throw error;
      return data || [];
    },
  });

  const linhas = useMemo(() => {
    const porEmp = new Map(registros.map((r: any) => [r.employee_id, r]));
    const dowHoje = diaStorage(agora);
    return funcs.map((f: any) => {
      const r: any = porEmp.get(f.id);
      const folga = Array.isArray(f.dias_trabalho) && f.dias_trabalho.length > 0 && !f.dias_trabalho.includes(dowHoje);
      let situacao: Situacao = 'aguardando';
      let minAtraso = 0;

      if (folga) situacao = 'folga';
      else if (!f.hr_entrada) situacao = 'sem_horario';
      else {
        const limite = new Date(horarioHoje(f.hr_entrada).getTime() + (f.tolerancia_min ?? 10) * 60000);
        if (r?.saida) situacao = 'completo';
        else if (r?.saida_almoco && !r?.retorno_almoco) situacao = 'almoco';
        else if (r?.entrada) {
          const entrada = parseISO(r.entrada);
          const esperado = horarioHoje(f.hr_entrada);
          if (entrada > limite) { situacao = 'atrasado'; minAtraso = differenceInMinutes(entrada, esperado); }
          else situacao = 'trabalhando';
          // passou muito da hora de saída e ainda não bateu
          if (f.hr_saida && agora > new Date(horarioHoje(f.hr_saida).getTime() + 90 * 60000) && !r?.saida) situacao = 'esqueceu_saida';
        } else {
          situacao = agora > limite ? 'atrasado_sem_registro' : 'aguardando';
        }
      }
      return { f, r, situacao, minAtraso };
    });
  }, [funcs, registros, agora]);

  const ORDEM: Situacao[] = ['atrasado_sem_registro', 'atrasado', 'esqueceu_saida', 'trabalhando', 'almoco', 'aguardando', 'completo', 'sem_horario', 'folga'];
  const ordenadas = [...linhas].sort((a, b) => ORDEM.indexOf(a.situacao) - ORDEM.indexOf(b.situacao) || a.f.nome.localeCompare(b.f.nome, 'pt-BR'));

  const resumo = {
    trabalhando: linhas.filter((l) => l.situacao === 'trabalhando').length,
    almoco: linhas.filter((l) => l.situacao === 'almoco').length,
    atrasados: linhas.filter((l) => l.situacao === 'atrasado' || l.situacao === 'atrasado_sem_registro').length,
    alertas: linhas.filter((l) => l.situacao === 'esqueceu_saida').length,
    completos: linhas.filter((l) => l.situacao === 'completo').length,
  };

  const loading = loadingFuncs || loadingRegs;
  const atualizando = ff || fr;

  return (
    <>
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h1 className="text-2xl font-bold">Painel do Dia</h1>
            <p className="text-sm text-muted-foreground capitalize">{format(agora, "EEEE, dd 'de' MMMM", { locale: ptBR })} · atualiza sozinho</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => { refetchFuncs(); refetchRegs(); }} disabled={atualizando}>
            {atualizando ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <RefreshCw className="h-4 w-4 mr-1" />}Atualizar
          </Button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          {[
            ['Trabalhando', resumo.trabalhando, 'text-green-600'],
            ['No almoço', resumo.almoco, 'text-orange-600'],
            ['Atrasados', resumo.atrasados, 'text-red-600'],
            ['Esqueceram a saída', resumo.alertas, 'text-red-600'],
            ['Já saíram', resumo.completos, 'text-blue-600'],
          ].map(([label, val, cor]: any) => (
            <Card key={label}><CardContent className="p-3 text-center">
              <div className={cn('text-2xl font-bold', cor)}>{val}</div>
              <div className="text-xs text-muted-foreground mt-0.5">{label}</div>
            </CardContent></Card>
          ))}
        </div>

        {loading ? <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div> : (
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base font-medium">Equipe agora</CardTitle></CardHeader>
            <CardContent className="space-y-2">
              {ordenadas.length === 0 && <p className="text-sm text-muted-foreground text-center py-6">Nenhum funcionário ativo</p>}
              {ordenadas.map(({ f, r, situacao, minAtraso }) => {
                const [label, cor, Icone] = SITUACAO[situacao];
                return (
                  <div key={f.id} className="flex items-center justify-between gap-3 rounded-lg border p-3 flex-wrap">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className={cn('w-9 h-9 rounded-full flex items-center justify-center shrink-0', cor)}><Icone className="h-4 w-4" /></div>
                      <div className="min-w-0">
                        <p className="font-medium truncate">{f.nome}</p>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <Badge variant="outline" className={cn('text-[10px] px-1.5 py-0', DEPARTAMENTO_CORES[f.departamento])}>{DEPARTAMENTOS[f.departamento] || f.departamento}</Badge>
                          {f.hr_entrada && <span className="text-xs text-muted-foreground">previsto {f.hr_entrada.slice(0, 5)}–{f.hr_saida?.slice(0, 5) || '--'}</span>}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap justify-end">
                      {r?.entrada && <span className="text-xs font-mono text-muted-foreground">entrou {format(parseISO(r.entrada), 'HH:mm')}</span>}
                      {minAtraso > 0 && <span className="text-xs font-semibold text-red-600">{fmtMin(minAtraso)} de atraso</span>}
                      {r?.localizacao_entrada && (
                        <a href={`https://www.google.com/maps?q=${encodeURIComponent(r.localizacao_entrada)}`} target="_blank" rel="noreferrer" className="text-muted-foreground hover:text-primary">
                          <MapPin className="h-3.5 w-3.5" />
                        </a>
                      )}
                      <Badge className={cn('text-xs', cor)}>{label}</Badge>
                    </div>
                  </div>
                );
              })}
            </CardContent>
          </Card>
        )}

        {esquecidos.length > 0 && (
          <Card className="border-red-300 bg-red-50/60 dark:bg-red-950/20">
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-medium flex items-center gap-2 text-red-700 dark:text-red-400">
                <AlertTriangle className="h-4 w-4" />Registros de dias anteriores sem saída batida ({esquecidos.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-1.5">
              {esquecidos.slice(0, 10).map((r: any) => {
                const f = funcs.find((e: any) => e.id === r.employee_id);
                return (
                  <div key={r.id} className="flex items-center justify-between text-sm">
                    <span>{f?.nome || 'Funcionário'} — {format(parseISO(r.data), 'dd/MM/yyyy')}</span>
                    <span className="text-xs text-muted-foreground">entrou {format(parseISO(r.entrada), 'HH:mm')}, sem saída</span>
                  </div>
                );
              })}
              <Link to="/relatorio-ponto" className="inline-flex items-center gap-1 text-sm text-primary hover:underline pt-2">
                <History className="h-3.5 w-3.5" />Corrigir no Relatório de Ponto
              </Link>
            </CardContent>
          </Card>
        )}
      </div>
    </>
  );
}

export default function PainelPonto() {
  return <DashboardLayout><PainelPontoConteudo /></DashboardLayout>;
}

export { PainelPontoConteudo };
