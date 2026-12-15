import { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { format, startOfMonth, endOfMonth, parseISO, isToday, addMonths } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { DashboardLayout } from '@/components/DashboardLayout';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { usePermissions } from '@/contexts/PermissionsContext';
import { Clock, LogIn, LogOut, Coffee, Play, ChevronLeft, ChevronRight, Download, AlertCircle, CheckCircle2, Loader2, History, MapPin, ScanFace, ShieldAlert } from 'lucide-react';
import { cn, friendlyError } from '@/lib/utils';
import { STATUS_PONTO, statusPonto, fmtHora, fmtMin, intervalToMin } from '@/lib/rh';
import { downloadCSV } from '@/lib/csv';
import { FaceCapture } from '@/components/FaceCapture';
import { carregarFaceApi } from '@/lib/face';

const MEU = '__meu__';
type Campo = 'entrada' | 'saida_almoco' | 'retorno_almoco' | 'saida';

const ACOES: Record<Campo, { label: string; icon: any; color: string }> = {
  entrada: { label: 'Entrada', icon: LogIn, color: 'from-green-500 to-green-600' },
  saida_almoco: { label: 'Almoço', icon: Coffee, color: 'from-orange-500 to-orange-600' },
  retorno_almoco: { label: 'Retorno', icon: Play, color: 'from-blue-500 to-blue-600' },
  saida: { label: 'Saída', icon: LogOut, color: 'from-red-500 to-red-600' },
};
const ORDEM: Campo[] = ['entrada', 'saida_almoco', 'retorno_almoco', 'saida'];
const CORES_STEP: Record<Campo, string> = {
  entrada: 'bg-green-100 text-green-600 dark:bg-green-900/50',
  saida_almoco: 'bg-orange-100 text-orange-600 dark:bg-orange-900/50',
  retorno_almoco: 'bg-blue-100 text-blue-600 dark:bg-blue-900/50',
  saida: 'bg-red-100 text-red-600 dark:bg-red-900/50',
};

function PontoConteudo() {
  const { user } = useAuth();
  const { canRead, canUpdate } = usePermissions();
  const gestor = canRead('funcionarios');
  const qc = useQueryClient();
  const [agora, setAgora] = useState(new Date());
  const [mes, setMes] = useState(new Date());
  const [sel, setSel] = useState(MEU);
  const [showHist, setShowHist] = useState(false);
  const [just, setJust] = useState<any>(null);
  const [justTxt, setJustTxt] = useState('');
  const [cadastroOpen, setCadastroOpen] = useState(false);

  useEffect(() => { const t = setInterval(() => setAgora(new Date()), 1000); return () => clearInterval(t); }, []);

  const { data: meuFunc, isLoading: loadingFunc } = useQuery({
    queryKey: ['current-employee', user?.id],
    enabled: !!user?.id,
    queryFn: async () => {
      const { data, error } = await supabase.from('employees').select('id, nome, cargo, status').eq('user_id', user!.id).eq('status', 'ativo').maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  const { data: funcs = [] } = useQuery({
    queryKey: ['employees-ponto'],
    enabled: gestor,
    queryFn: async () => {
      const { data, error } = await supabase.from('employees').select('id, nome').eq('status', 'ativo').order('nome');
      if (error) throw error;
      return data || [];
    },
  });

  const { data: saldoBanco } = useQuery({
    queryKey: ['meu-saldo-banco-horas', meuFunc?.id],
    enabled: !!meuFunc?.id,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('meu_saldo_banco_horas');
      if (error) throw error;
      return data as { saldo_atual: number; ultima_atualizacao: string | null } | null;
    },
  });

  const { data: rostos = [] } = useQuery({
    queryKey: ['rostos-cadastrados'],
    enabled: !!meuFunc?.id,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('rostos_cadastrados');
      if (error) throw error;
      return (data || []) as { employee_id: string }[];
    },
  });
  const meuRosto = !!meuFunc?.id && rostos.some((r) => r.employee_id === meuFunc.id);

  // só baixa e aquece o reconhecimento facial para quem ainda não tem rosto cadastrado (vai precisar dele logo ali, no botão "Cadastrar");
  // quem já tem rosto não usa mais isso aqui (o ponto agora só é batido no quiosque), então não baixa os modelos à toa
  useEffect(() => {
    if (sel !== MEU || !meuFunc || meuRosto) return;
    const t = setTimeout(() => { carregarFaceApi().catch(() => {}); }, 800);
    return () => clearTimeout(t);
  }, [sel, meuFunc, meuRosto]);

  const proprio = sel === MEU;
  const empId = proprio ? meuFunc?.id : sel;

  const { data: hoje, isLoading: loadingHoje } = useQuery({
    queryKey: ['ponto-hoje', empId],
    enabled: !!empId,
    refetchInterval: 30000,
    queryFn: async () => {
      const { data, error } = await supabase.from('time_records').select('*').eq('employee_id', empId!).eq('data', format(new Date(), 'yyyy-MM-dd')).maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  const { data: registros = [], isLoading: loadingMes } = useQuery({
    queryKey: ['ponto-mes', empId, format(mes, 'yyyy-MM')],
    enabled: !!empId && showHist,
    queryFn: async () => {
      const { data, error } = await supabase.from('time_records').select('*').eq('employee_id', empId!)
        .gte('data', format(startOfMonth(mes), 'yyyy-MM-dd')).lte('data', format(endOfMonth(mes), 'yyyy-MM-dd')).order('data', { ascending: false });
      if (error) throw error;
      return data || [];
    },
  });

  const justificar = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('justificar_ponto', { _record_id: just.id, _texto: justTxt });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['ponto-mes'] });
      toast.success('Justificativa registrada!');
      setJust(null);
    },
    onError: (e) => toast.error(friendlyError(e, 'Erro ao justificar')),
  });

  const proxima = ORDEM.find((c) => !hoje?.[c]) || null;
  const totalMes = registros.reduce((s: number, r: any) => s + intervalToMin(r.horas_trabalhadas), 0);
  const extrasMes = registros.reduce((s: number, r: any) => s + intervalToMin(r.horas_extras), 0);

  const exportar = () => {
    if (!registros.length) return toast.error('Nenhum registro para exportar');
    downloadCSV(`ponto-${format(mes, 'yyyy-MM')}`, ['Data', 'Entrada', 'Saída Almoço', 'Retorno Almoço', 'Saída', 'Horas', 'Extras', 'Status', 'Justificativa'],
      registros.map((r: any) => [format(parseISO(r.data), 'dd/MM/yyyy'), fmtHora(r.entrada), fmtHora(r.saida_almoco), fmtHora(r.retorno_almoco), fmtHora(r.saida),
        fmtMin(intervalToMin(r.horas_trabalhadas)), fmtMin(intervalToMin(r.horas_extras)), STATUS_PONTO[statusPonto(r)]?.[0], r.justificativa]));
  };

  if (loadingFunc) {
    return <div className="flex items-center justify-center h-[60vh]"><Loader2 className="h-8 w-8 animate-spin text-muted-foreground" /></div>;
  }

  const semVinculo = (
    <Card className="border-yellow-300 bg-yellow-50/60 dark:bg-yellow-950/20">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base"><AlertCircle className="h-5 w-5 text-yellow-600" />Seu usuário ainda não está vinculado a um funcionário</CardTitle>
        <CardDescription>
          Sem esse vínculo o sistema não sabe quem é você para registrar o ponto.{' '}
          {gestor ? 'Abra Funcionários, edite o cadastro da pessoa e escolha o usuário em "Acesso ao Sistema".' : 'Peça ao administrador ou ao RH para vincular seu usuário ao seu cadastro de funcionário.'}
        </CardDescription>
      </CardHeader>
    </Card>
  );

  if (!meuFunc && !gestor) {
    return <div className="max-w-2xl mx-auto py-6">{semVinculo}</div>;
  }

  const nomeVisto = proprio ? meuFunc?.nome || 'Meu Ponto' : funcs.find((e: any) => e.id === sel)?.nome || 'Funcionário';

  return (
    <>
      <div className="max-w-2xl mx-auto space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h1 className="text-xl font-bold leading-tight">Ponto</h1>
            <p className="text-sm text-muted-foreground">{nomeVisto}</p>
          </div>
          <div className="flex items-center gap-2">
            {gestor && funcs.length > 0 && (
              <Select value={sel} onValueChange={setSel}>
                <SelectTrigger className="w-[180px]"><SelectValue placeholder="Funcionário" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={MEU}>👤 Meu Ponto</SelectItem>
                  {funcs.map((e: any) => <SelectItem key={e.id} value={e.id}>{e.nome}</SelectItem>)}
                </SelectContent>
              </Select>
            )}
            <Button variant={showHist ? 'default' : 'outline'} size="icon" onClick={() => setShowHist(!showHist)} title="Histórico"><History className="h-4 w-4" /></Button>
          </div>
        </div>

        {!meuFunc && proprio && semVinculo}

        {proprio && meuFunc && (!meuRosto || (saldoBanco && Number(saldoBanco.saldo_atual) !== 0)) && (
          <div className="grid gap-2 md:grid-cols-2">
            {!meuRosto && (
              <div className="flex items-center justify-between gap-2 flex-wrap rounded-lg border border-amber-300 bg-amber-50/60 dark:bg-amber-950/20 px-3 py-2 text-xs sm:text-sm">
                <span className="flex items-center gap-1.5"><ShieldAlert className="h-3.5 w-3.5 text-amber-600 shrink-0" />Rosto não cadastrado</span>
                <Button size="sm" className="h-7 text-xs" onClick={() => setCadastroOpen(true)}><ScanFace className="h-3.5 w-3.5 mr-1" />Cadastrar</Button>
              </div>
            )}
            {saldoBanco && Number(saldoBanco.saldo_atual) !== 0 && (
              <div className={cn('flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs sm:text-sm',
                Number(saldoBanco.saldo_atual) < 0 ? 'border-red-300 bg-red-50/60 dark:bg-red-950/20' : 'border-green-300 bg-green-50/60 dark:bg-green-950/20')}>
                <Clock className="h-3.5 w-3.5 shrink-0" />
                {Number(saldoBanco.saldo_atual) < 0
                  ? <>Devendo <strong className="text-red-700 dark:text-red-400">{fmtMin(Math.abs(Number(saldoBanco.saldo_atual)) * 60)}</strong> no banco de horas</>
                  : <><strong className="text-green-700 dark:text-green-400">{fmtMin(Number(saldoBanco.saldo_atual) * 60)}</strong> a compensar no banco de horas</>}
              </div>
            )}
          </div>
        )}

        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-b bg-gradient-to-br from-primary/10 via-primary/5 to-background">
            <div>
              <div className="text-3xl font-mono font-bold tracking-tight text-primary">
                {format(agora, 'HH:mm')}<span className="text-base text-primary/60">{format(agora, ':ss')}</span>
              </div>
              <div className="text-xs text-muted-foreground capitalize">{format(agora, "EEEE, dd 'de' MMMM", { locale: ptBR })}</div>
            </div>
            {proprio && meuFunc && (
              !proxima ? (
                <span className="flex items-center gap-1.5 text-sm font-medium text-green-600"><CheckCircle2 className="h-5 w-5" />Jornada completa</span>
              ) : (() => {
                const I = ACOES[proxima].icon;
                return <span className="flex items-center gap-1.5 text-sm font-medium"><I className="h-4 w-4 text-muted-foreground" />Falta bater: <strong>{ACOES[proxima].label}</strong></span>;
              })()
            )}
            {!proprio && <span className="text-sm text-muted-foreground">Selecione "Meu Ponto" para ver os horários</span>}
          </div>
          {empId && (
            <CardContent className="p-4">
              {loadingHoje ? <div className="flex justify-center py-2"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div> : (
                <div className="flex justify-between">
                  {ORDEM.map((c, i) => {
                    const I = ACOES[c].icon;
                    const feito = !!hoje?.[c];
                    const next = !feito && ORDEM.slice(0, i).every((x) => !!hoje?.[x]);
                    return (
                      <div key={c} className="flex flex-col items-center text-center flex-1">
                        <div className={cn('w-10 h-10 rounded-full flex items-center justify-center mb-1', feito ? CORES_STEP[c] : next ? 'bg-primary/10 text-primary ring-2 ring-primary ring-offset-2' : 'bg-muted text-muted-foreground')}>
                          <I className="h-4 w-4" />
                        </div>
                        <span className="text-xs font-medium text-muted-foreground">{ACOES[c].label}</span>
                        <span className={cn('text-sm font-mono font-bold', feito ? 'text-foreground' : 'text-muted-foreground/50')}>{fmtHora(hoje?.[c])}</span>
                        {feito && hoje?.verificacao_facial?.[c]?.status === 'verificado' && <span className="text-[10px] text-green-600">rosto ✓</span>}
                        {feito && hoje?.verificacao_facial?.[c]?.status === 'nao_confere' && <span className="text-[10px] text-red-600">rosto não confere</span>}
                      </div>
                    );
                  })}
                </div>
              )}
              {(hoje?.horas_trabalhadas || hoje?.localizacao_entrada) && (
                <div className="mt-3 pt-3 border-t flex items-center justify-between text-sm flex-wrap gap-1">
                  {hoje?.horas_trabalhadas ? (
                    <>
                      <span className="text-muted-foreground">Horas trabalhadas hoje</span>
                      <span className="font-bold font-mono">{fmtMin(intervalToMin(hoje.horas_trabalhadas))}</span>
                    </>
                  ) : <span />}
                  {hoje?.localizacao_entrada && (
                    <a className="text-xs text-muted-foreground inline-flex items-center gap-1 hover:underline" target="_blank" rel="noreferrer"
                      href={`https://www.google.com/maps?q=${encodeURIComponent(hoje.localizacao_entrada)}`}><MapPin className="h-3 w-3" />Local da entrada</a>
                  )}
                </div>
              )}
            </CardContent>
          )}
        </Card>

        <p className="text-xs text-muted-foreground text-center px-2">
          O ponto é batido no aparelho da imobiliária (o quiosque, com reconhecimento facial), não por aqui.
        </p>

        {showHist && empId && (
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <CardTitle className="text-base font-medium flex items-center gap-2"><History className="h-4 w-4" />Histórico</CardTitle>
                <div className="flex items-center gap-1">
                  <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => setMes((m) => addMonths(m, -1))}><ChevronLeft className="h-4 w-4" /></Button>
                  <span className="text-sm font-medium min-w-[100px] text-center capitalize">{format(mes, 'MMM yyyy', { locale: ptBR })}</span>
                  <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => setMes((m) => addMonths(m, 1))}><ChevronRight className="h-4 w-4" /></Button>
                  <Button variant="outline" size="sm" className="ml-2" onClick={exportar}><Download className="h-3 w-3 mr-1" />CSV</Button>
                </div>
              </div>
              {registros.length > 0 && (
                <p className="text-xs text-muted-foreground pt-1">
                  <Clock className="h-3 w-3 inline mr-1" />Total no mês: <strong>{fmtMin(totalMes)}</strong> · Extras: <strong>{fmtMin(extrasMes)}</strong> · {registros.length} dia(s)
                </p>
              )}
            </CardHeader>
            <CardContent>
              {loadingMes ? <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
                : registros.length === 0 ? <div className="text-center py-8 text-muted-foreground">Nenhum registro neste mês</div> : (
                  <div className="max-h-[420px] overflow-y-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Data</TableHead><TableHead className="text-center">Entrada</TableHead>
                          <TableHead className="text-center hidden sm:table-cell">Almoço</TableHead><TableHead className="text-center">Saída</TableHead>
                          <TableHead className="text-center">Horas</TableHead><TableHead>Status</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {registros.map((r: any) => {
                          const st = statusPonto(r);
                          const podeJust = st === 'incompleto' && (proprio || canUpdate('funcionarios'));
                          return (
                            <TableRow key={r.id} className={isToday(parseISO(r.data)) ? 'bg-primary/5' : ''}>
                              <TableCell>
                                <div className="flex flex-col"><span className="font-medium">{format(parseISO(r.data), 'dd/MM')}</span>
                                  <span className="text-xs text-muted-foreground capitalize">{format(parseISO(r.data), 'EEE', { locale: ptBR })}</span></div>
                              </TableCell>
                              <TableCell className="text-center font-mono text-sm">{fmtHora(r.entrada)}</TableCell>
                              <TableCell className="text-center font-mono text-sm hidden sm:table-cell">{r.saida_almoco ? `${fmtHora(r.saida_almoco)}-${fmtHora(r.retorno_almoco)}` : '--'}</TableCell>
                              <TableCell className="text-center font-mono text-sm">{fmtHora(r.saida)}</TableCell>
                              <TableCell className="text-center font-mono text-sm font-medium">{r.horas_trabalhadas ? fmtMin(intervalToMin(r.horas_trabalhadas)) : '--'}</TableCell>
                              <TableCell>
                                <Badge className={cn('text-xs', STATUS_PONTO[st]?.[1], podeJust && 'cursor-pointer')} title={r.justificativa || (podeJust ? 'Clique para justificar' : '')}
                                  onClick={() => { if (podeJust) { setJust(r); setJustTxt(''); } }}>
                                  {STATUS_PONTO[st]?.[0] || st}
                                </Badge>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                )}
            </CardContent>
          </Card>
        )}
      </div>

      <FaceCapture
        open={cadastroOpen}
        onOpenChange={setCadastroOpen}
        titulo="Cadastrar meu rosto"
        descricao="Faça em um lugar claro, de frente para a câmera, sem óculos escuros ou boné."
        onRosto={async (d) => {
          const { error } = await supabase.rpc('cadastrar_rosto', { _employee_id: meuFunc!.id, _descriptor: d });
          if (error) throw new Error(friendlyError(error, 'Erro ao cadastrar o rosto'));
          toast.success('Rosto cadastrado! Agora é só olhar para a câmera ao bater o ponto.');
          qc.invalidateQueries({ queryKey: ['rostos-cadastrados'] });
          setCadastroOpen(false);
        }}
      />

      <Dialog open={!!just} onOpenChange={(o) => !o && setJust(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Justificar registro incompleto</DialogTitle></DialogHeader>
          <div className="space-y-4 py-2">
            <p className="text-sm text-muted-foreground">Data: {just && format(parseISO(just.data), "dd 'de' MMMM 'de' yyyy", { locale: ptBR })}</p>
            <Textarea placeholder="Descreva o motivo da falta ou registro incompleto..." value={justTxt} onChange={(e) => setJustTxt(e.target.value)} rows={4} maxLength={1000} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setJust(null)}>Cancelar</Button>
            <Button onClick={() => justificar.mutate()} disabled={justTxt.trim().length < 3 || justificar.isPending}>
              {justificar.isPending && <Loader2 className="h-4 w-4 animate-spin mr-2" />}Salvar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export default function Ponto() {
  return <DashboardLayout><PontoConteudo /></DashboardLayout>;
}

export { PontoConteudo };
