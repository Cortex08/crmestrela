import { useState, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DashboardLayout } from '@/components/DashboardLayout';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { supabase } from '@/integrations/supabase/client';
import { FileText, Plus, Search, Calendar, MapPin, Users, Briefcase, Handshake, Archive, Eye, AlertTriangle, Clock, FolderOpen, Pencil, Trash2, FileStack, SlidersHorizontal, X, CheckSquare } from 'lucide-react';
import { toast } from 'sonner';
import { ContratoForm, ContratoCategoria, STATUS_CONTRATO_OPTIONS } from '@/components/forms/ContratoForm';
import { ImportarContratosLote } from '@/components/contratos/ImportarContratosLote';
import { ContractDocumentUpload } from '@/components/forms/ContractDocumentUpload';
import { usePermissions } from '@/contexts/PermissionsContext';
import { differenceInMonths, parseISO, isAfter, isBefore, addMonths } from 'date-fns';
import { useDebounce } from '@/hooks/useDebounce';
import { usePagination } from '@/hooks/usePagination';
import { PaginationControls } from '@/components/ui/pagination-controls';
import { ListSkeleton } from '@/components/ui/loading';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { openStoredFile, removePrivateFile } from '@/lib/storage';
import { formatCurrency, formatDateBR, friendlyError } from '@/lib/utils';

const categoriaLabel: Record<string, string> = { inquilino: 'Inquilino', proprietario: 'Proprietário', funcionario: 'Funcionário', parceria: 'Parceria' };
const categoriaIcon: Record<string, any> = { inquilino: Users, proprietario: Users, funcionario: Briefcase, parceria: Handshake };
const statusColor: Record<string, string> = { rascunho: 'bg-gray-500', ativo: 'bg-green-500', encerrado: 'bg-red-500' };
const statusContratoColor: Record<string, string> = {
  renovar: 'bg-yellow-500/20 text-yellow-700 border-yellow-500/40',
  verificar: 'bg-orange-500/20 text-orange-700 border-orange-500/40',
  em_contrato: 'bg-green-500/20 text-green-700 border-green-500/40',
  em_deposito: 'bg-blue-500/20 text-blue-700 border-blue-500/40',
  vai_sair: 'bg-purple-500/20 text-purple-700 border-purple-500/40',
  saiu_chave_devolvida: 'bg-gray-500/20 text-gray-700 border-gray-500/40',
  saiu_com_proprietario: 'bg-gray-500/20 text-gray-700 border-gray-500/40',
};
const statusContratoLabel = (s: string) => STATUS_CONTRATO_OPTIONS.find((o) => o.value === s)?.label || s;

const TIPO_LABEL: Record<string, string> = {
  locacao: 'Locação', administracao: 'Administração', intermediacao: 'Intermediação / venda', trabalho: 'Trabalho',
  prestacao_servicos: 'Prestação de serviços', parceria: 'Parceria', outro: 'Outro',
};
const FILTROS_INICIAIS = { origem: 'todos', tipo: 'todos', arquivo: 'todos', vencimento: 'todos', cliente: 'todos', bairro: 'todos', valorMin: '', valorMax: '', ordem: 'recentes' };

// bairro a partir do endereço: "Rua X, 15 - Jardim Varginha" / "Rua : X n° 30 Bairro: Jd São Judas Tadeu"
const ABREV: [RegExp, string][] = [[/^(jd|jard)\.?\s+/i, 'Jardim '], [/^pq\.?\s+/i, 'Parque '], [/^vl\.?\s+/i, 'Vila '], [/^res\.?\s+/i, 'Residencial '], [/^cj\.?\s+/i, 'Conjunto ']];
const capitalizar = (t: string) => t.toLowerCase().replace(/(^|\s)(\p{L})/gu, (_, a, b) => a + b.toUpperCase()).replace(/\s(Da|De|Do|Das|Dos|E)\s/g, (m) => m.toLowerCase());
const bairroDe = (endereco: string | null): string => {
  if (!endereco || /CNPJ|inscrit/i.test(endereco)) return '';
  let b = (endereco.match(/bairro\s*:?\s*(.+)$/i) || endereco.match(/\d+[A-Za-z]?\b[^-–]*\s[-–]\s*([^-–]+)$/) || [])[1] || '';
  b = b.replace(/[,/].*$/, '').replace(/\s*\b(CEP|Guarulhos|S[ãa]o Paulo|SP)\b.*$/i, '').replace(/[.\s]+$/, '').trim();
  if (b.length < 3 || /\d{3}/.test(b)) return '';
  for (const [r, v] of ABREV) b = b.replace(r, v);
  return capitalizar(b.replace(/\s+/g, ' '));
};
const chaveBairro = (b: string) => b.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const numero = (v: string) => { const n = Number(v.replace(/\./g, '').replace(',', '.')); return v.trim() && !Number.isNaN(n) ? n : null; };
const ehImportado = (c: any) => typeof c.observacoes === 'string' && c.observacoes.includes('[lote:');
const diasAte = (d: string | null) => (d ? Math.floor((parseISO(d).getTime() - Date.now()) / 86400000) : null);

const mesesRestantes = (dataFim: string | null) => {
  if (!dataFim) return null;
  const fim = parseISO(dataFim);
  return isBefore(fim, new Date()) ? 0 : differenceInMonths(fim, new Date());
};
const precisaNotificar = (dataInicio: string | null, prazo: number | null) =>
  !!dataInicio && !!prazo && isAfter(new Date(), addMonths(parseISO(dataInicio), prazo - 1));

const Contratos = () => {
  const { canCreate, canUpdate, canDelete } = usePermissions();
  const queryClient = useQueryClient();
  const [searchTerm, setSearchTerm] = useState('');
  const [loteOpen, setLoteOpen] = useState(false);
  const [activeTab, setActiveTab] = useState('todos');
  const [statusFilter, setStatusFilter] = useState('todos');
  const [newOpen, setNewOpen] = useState(false);
  const [newCategoria, setNewCategoria] = useState<ContratoCategoria>('inquilino');
  const [details, setDetails] = useState<any>(null);
  const [editing, setEditing] = useState<any>(null);
  const [archive, setArchive] = useState<{ open: boolean; id: string; archive: boolean }>({ open: false, id: '', archive: true });
  const [del, setDel] = useState<{ open: boolean; id: string }>({ open: false, id: '' });
  const [filtros, setFiltros] = useState(FILTROS_INICIAIS);
  const [mostrarFiltros, setMostrarFiltros] = useState(false);
  const [selecionados, setSelecionados] = useState<Set<string>>(new Set());
  const [massa, setMassa] = useState<null | 'excluir' | 'arquivar' | 'desarquivar'>(null);
  const [processando, setProcessando] = useState(false);
  const debounced = useDebounce(searchTerm, 300);
  const setFiltro = (k: keyof typeof FILTROS_INICIAIS, v: string) => setFiltros((f) => ({ ...f, [k]: v }));
  const filtrosAtivos = (Object.keys(FILTROS_INICIAIS) as (keyof typeof FILTROS_INICIAIS)[])
    .filter((k) => k !== 'ordem' && filtros[k] !== FILTROS_INICIAIS[k]).length + (statusFilter !== 'todos' ? 1 : 0);

  const { data: contracts = [], isLoading } = useQuery({
    queryKey: ['contracts'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('contracts')
        .select(`*,
          clients:clients!contracts_cliente_id_fkey(nome),
          employees(nome),
          proprietario_vinculado:clients!contracts_proprietario_vinculado_id_fkey(nome),
          inquilino_vinculado:clients!contracts_inquilino_vinculado_id_fkey(nome)`)
        .order('created_at', { ascending: false });
      if (error) throw error;
      return (data as any[]) || [];
    },
  });

  const { data: documentCounts = {} } = useQuery({
    queryKey: ['contract-doc-counts'],
    queryFn: async () => {
      const { data } = await supabase.from('documents').select('contrato_id').not('contrato_id', 'is', null);
      const counts: Record<string, number> = {};
      (data || []).forEach((d: any) => (counts[d.contrato_id] = (counts[d.contrato_id] || 0) + 1));
      return counts;
    },
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['contracts'] });
    queryClient.invalidateQueries({ queryKey: ['contract-doc-counts'] });
  };

  const inquilinosPorProprietario = useMemo(() => {
    const m: Record<string, number> = {};
    contracts.forEach((c: any) => {
      if (c.categoria === 'inquilino' && c.proprietario_vinculado_id) m[c.proprietario_vinculado_id] = (m[c.proprietario_vinculado_id] || 0) + 1;
    });
    return m;
  }, [contracts]);

  const clienteNome = (c: any) =>
    c.categoria === 'funcionario' ? c.employees?.nome || 'N/A' : c.categoria === 'parceria' ? c.parceria_nome || 'N/A' : c.clients?.nome || 'N/A';

  const filtered = useMemo(() => {
    const t = debounced.toLowerCase();
    const lista = contracts.filter((c: any) => {
      const matches = !t || [c.codigo, clienteNome(c), c.endereco_imovel, c.tipo, c.contato_vinculado, c.observacoes].some((x) => x?.toLowerCase().includes(t));
      if (!matches) return false;
      if (statusFilter !== 'todos' && c.status_contrato !== statusFilter) return false;
      if (activeTab === 'arquivados' ? !c.arquivado : c.arquivado) return false;
      if (!['todos', 'arquivados'].includes(activeTab) && c.categoria !== activeTab) return false;
      if (filtros.origem === 'importados' && !ehImportado(c)) return false;
      if (filtros.origem === 'manuais' && ehImportado(c)) return false;
      if (filtros.tipo !== 'todos' && c.tipo !== filtros.tipo) return false;
      const temArquivo = !!c.arquivo_url || (documentCounts[c.id] || 0) > 0;
      if (filtros.arquivo === 'com' && !temArquivo) return false;
      if (filtros.arquivo === 'sem' && temArquivo) return false;
      const semCliente = c.categoria === 'funcionario' ? !c.funcionario_id : c.categoria === 'parceria' ? !c.parceria_nome : !c.cliente_id;
      if (filtros.cliente === 'sem' && !semCliente) return false;
      if (filtros.cliente === 'com' && semCliente) return false;
      if (filtros.bairro !== 'todos') {
        const b = bairroDe(c.endereco_imovel);
        if (filtros.bairro === 'sem' ? !!b : chaveBairro(b) !== filtros.bairro) return false;
      }
      const vMin = numero(filtros.valorMin), vMax = numero(filtros.valorMax);
      if ((vMin !== null || vMax !== null) && !c.valor) return false;
      if (vMin !== null && Number(c.valor) < vMin) return false;
      if (vMax !== null && Number(c.valor) > vMax) return false;
      if (filtros.vencimento !== 'todos') {
        const d = diasAte(c.data_fim);
        if (filtros.vencimento === 'sem_data') { if (d !== null) return false; }
        else if (filtros.vencimento === 'vencidos') { if (d === null || d >= 0) return false; }
        else { const lim = Number(filtros.vencimento); if (d === null || d < 0 || d > lim) return false; }
      }
      return true;
    });
    const nome = (c: any) => clienteNome(c).toLowerCase();
    const ord: Record<string, (a: any, b: any) => number> = {
      recentes: () => 0,
      antigos: (a, b) => (a.created_at || '').localeCompare(b.created_at || ''),
      nome: (a, b) => nome(a).localeCompare(nome(b), 'pt-BR'),
      vencimento: (a, b) => (a.data_fim || '9999').localeCompare(b.data_fim || '9999'),
      valor: (a, b) => (b.valor || 0) - (a.valor || 0),
    };
    return filtros.ordem === 'recentes' ? lista : [...lista].sort(ord[filtros.ordem]);
  }, [contracts, debounced, statusFilter, activeTab, filtros, documentCounts]);

  // bairros que existem nos contratos (com quantos tem em cada), para o filtro de região
  const bairros = useMemo(() => {
    const m = new Map<string, { nome: string; n: number }>();
    let sem = 0;
    contracts.forEach((c: any) => {
      const b = bairroDe(c.endereco_imovel);
      if (!b) { sem++; return; }
      const k = chaveBairro(b);
      const x = m.get(k);
      if (x) x.n++; else m.set(k, { nome: b, n: 1 });
    });
    return { lista: [...m].sort((a, b) => a[1].nome.localeCompare(b[1].nome, 'pt-BR')), sem };
  }, [contracts]);

  const idsFiltrados = useMemo(() => filtered.map((c: any) => c.id), [filtered]);
  const selecionadosVisiveis = idsFiltrados.filter((id: string) => selecionados.has(id));
  const todosMarcados = idsFiltrados.length > 0 && selecionadosVisiveis.length === idsFiltrados.length;
  const alternar = (id: string) => setSelecionados((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const marcarTodos = () => setSelecionados(todosMarcados ? new Set() : new Set(idsFiltrados));
  const limparSelecao = () => setSelecionados(new Set());

  const executarMassa = async () => {
    const ids = selecionadosVisiveis;
    if (!ids.length || !massa) return;
    setProcessando(true);
    try {
      if (massa === 'excluir') {
        const { data: docs } = await supabase.from('documents').select('url').in('contrato_id', ids);
        const arquivos = contracts.filter((c: any) => ids.includes(c.id)).map((c: any) => c.arquivo_url).filter(Boolean);
        const { error } = await supabase.from('contracts').delete().in('id', ids);
        if (error) throw error;
        await Promise.all([...(docs || []).map((d: any) => removePrivateFile(d.url)), ...arquivos.map((u: string) => removePrivateFile(u))]);
        toast.success(`${ids.length} contrato(s) excluído(s)`);
      } else {
        const { error } = await supabase.from('contracts').update({ arquivado: massa === 'arquivar' }).in('id', ids);
        if (error) throw error;
        toast.success(`${ids.length} contrato(s) ${massa === 'arquivar' ? 'arquivado(s)' : 'desarquivado(s)'}`);
      }
      limparSelecao();
      refresh();
    } catch (e) {
      toast.error(friendlyError(e, 'Não deu para concluir a ação'));
    } finally {
      setProcessando(false);
      setMassa(null);
    }
  };

  const mudarStatusEmMassa = async (status: string) => {
    const ids = selecionadosVisiveis;
    if (!ids.length) return;
    const { error } = await supabase.from('contracts').update({ status_contrato: status }).in('id', ids);
    if (error) return toast.error(friendlyError(error, 'Erro ao mudar status'));
    toast.success(`Status de ${ids.length} contrato(s) alterado para "${statusContratoLabel(status)}"`);
    refresh();
  };

  const pg = usePagination({ data: filtered, itemsPerPage: 10 });
  const proximosVencimento = contracts.filter((c: any) => precisaNotificar(c.data_inicio, c.prazo_meses) && !c.arquivado && c.status === 'ativo').length;

  const confirmArchive = async () => {
    const { error } = await supabase.from('contracts').update({ arquivado: archive.archive }).eq('id', archive.id);
    if (error) toast.error(friendlyError(error, 'Erro ao arquivar contrato'));
    else {
      toast.success(archive.archive ? 'Contrato arquivado!' : 'Contrato desarquivado!');
      refresh();
    }
    setArchive({ open: false, id: '', archive: true });
  };

  const confirmDelete = async () => {
    const contract = contracts.find((c: any) => c.id === del.id);
    const { data: docs } = await supabase.from('documents').select('url').eq('contrato_id', del.id);
    const { error } = await supabase.from('contracts').delete().eq('id', del.id);
    if (error) toast.error(friendlyError(error, 'Erro ao excluir contrato'));
    else {
      // Limpa os arquivos guardados (documentos são apagados junto pelo banco)
      await Promise.all([...(docs || []).map((d: any) => removePrivateFile(d.url)), removePrivateFile(contract?.arquivo_url)]);
      toast.success('Contrato excluído com sucesso!');
      refresh();
    }
    setDel({ open: false, id: '' });
  };

  const openNew = () => {
    setNewCategoria(['inquilino', 'proprietario', 'funcionario', 'parceria'].includes(activeTab) ? (activeTab as ContratoCategoria) : 'inquilino');
    setNewOpen(true);
  };

  const tabs = [
    ['todos', 'Todos', FileText], ['inquilino', 'Inquilinos', Users], ['proprietario', 'Proprietários', Users],
    ['funcionario', 'Funcionários', Briefcase], ['parceria', 'Parcerias', Handshake], ['arquivados', 'Arquivados', Archive],
  ] as const;

  return (
    <DashboardLayout>
      <div className="space-y-6">
        <div className="flex flex-wrap gap-3 justify-between items-center">
          <div>
            <h1 className="text-3xl font-bold">Contratos</h1>
            <p className="text-muted-foreground">Gerencie todos os contratos da imobiliária</p>
          </div>
          {proximosVencimento > 0 && (
            <div className="flex items-center gap-2 p-3 bg-yellow-500/10 border border-yellow-500/30 rounded-lg">
              <AlertTriangle className="h-5 w-5 text-yellow-600" />
              <span className="text-sm text-yellow-700 font-medium">{proximosVencimento} contrato(s) próximo(s) do vencimento</span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap gap-4">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
            <Input placeholder="Buscar por código, cliente, endereço, contato..." value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} className="pl-9" />
          </div>
          <Button variant={mostrarFiltros || filtrosAtivos ? 'secondary' : 'outline'} onClick={() => setMostrarFiltros((v) => !v)}>
            <SlidersHorizontal className="mr-2 h-4 w-4" />Filtros{filtrosAtivos > 0 && <Badge className="ml-2 h-5 px-1.5">{filtrosAtivos}</Badge>}
          </Button>
          <Select value={filtros.ordem} onValueChange={(v) => setFiltro('ordem', v)}>
            <SelectTrigger className="w-full sm:w-52"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="recentes">Mais recentes primeiro</SelectItem>
              <SelectItem value="antigos">Mais antigos primeiro</SelectItem>
              <SelectItem value="nome">Nome (A a Z)</SelectItem>
              <SelectItem value="vencimento">Vencem primeiro</SelectItem>
              <SelectItem value="valor">Maior valor</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {mostrarFiltros && (
          <div className="grid gap-3 rounded-lg border p-3 sm:grid-cols-2 lg:grid-cols-3">
            {([
              ['Status', statusFilter, setStatusFilter, [['todos', 'Todos'], ...STATUS_CONTRATO_OPTIONS.map((o) => [o.value, o.label])]],
              ['Tipo de contrato', filtros.tipo, (v: string) => setFiltro('tipo', v), [['todos', 'Todos'], ...Object.entries(TIPO_LABEL)]],
              ['Vencimento', filtros.vencimento, (v: string) => setFiltro('vencimento', v), [['todos', 'Qualquer data'], ['vencidos', 'Já vencidos'], ['30', 'Vencem em até 30 dias'], ['60', 'Vencem em até 60 dias'], ['90', 'Vencem em até 90 dias'], ['sem_data', 'Sem data de fim']]],
              ['Arquivo do contrato', filtros.arquivo, (v: string) => setFiltro('arquivo', v), [['todos', 'Todos'], ['com', 'Com arquivo'], ['sem', 'Sem arquivo']]],
              ['Cliente', filtros.cliente, (v: string) => setFiltro('cliente', v), [['todos', 'Todos'], ['com', 'Com cliente'], ['sem', 'Sem cliente definido']]],
              ['Região (bairro)', filtros.bairro, (v: string) => setFiltro('bairro', v), [['todos', 'Todos os bairros'], ...bairros.lista.map(([k, x]) => [k, `${x.nome} (${x.n})`]), ['sem', `Sem bairro no endereço (${bairros.sem})`]]],
              ['Origem', filtros.origem, (v: string) => setFiltro('origem', v), [['todos', 'Todos'], ['importados', 'Importados (vários de uma vez)'], ['manuais', 'Cadastrados à mão']]],
            ] as [string, string, (v: string) => void, string[][]][]).map(([rotulo, valor, onChange, opcoes]) => (
              <div key={rotulo} className="space-y-1">
                <p className="text-xs font-medium text-muted-foreground">{rotulo}</p>
                <Select value={valor} onValueChange={onChange}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{opcoes.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            ))}
            <div className="space-y-1">
              <p className="text-xs font-medium text-muted-foreground">Valor (R$)</p>
              <div className="flex items-center gap-2">
                <Input inputMode="decimal" placeholder="De" value={filtros.valorMin} onChange={(e) => setFiltro('valorMin', e.target.value.replace(/[^\d.,]/g, ''))} />
                <span className="text-xs text-muted-foreground">até</span>
                <Input inputMode="decimal" placeholder="Até" value={filtros.valorMax} onChange={(e) => setFiltro('valorMax', e.target.value.replace(/[^\d.,]/g, ''))} />
              </div>
            </div>
            {filtrosAtivos > 0 && (
              <div className="flex items-end">
                <Button variant="ghost" size="sm" onClick={() => { setFiltros((f) => ({ ...FILTROS_INICIAIS, ordem: f.ordem })); setStatusFilter('todos'); }}>
                  <X className="mr-1 h-4 w-4" />Limpar filtros
                </Button>
              </div>
            )}
          </div>
        )}

        <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
          <TabsList className="w-full justify-start lg:grid lg:grid-cols-6">
            {tabs.map(([v, l, Icon]) => (
              <TabsTrigger key={v} value={v} className="flex items-center gap-2"><Icon className="h-4 w-4" />{l}</TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        <div className="space-y-4">
          {canCreate('contratos') && (
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" onClick={() => setLoteOpen(true)}><FileStack className="mr-2 h-4 w-4" />{activeTab === 'inquilino' ? 'Importar inquilinos (PDF)' : activeTab === 'proprietario' ? 'Importar proprietários (PDF)' : 'Importar vários (PDF)'}</Button>
              <Button onClick={openNew}><Plus className="mr-2 h-4 w-4" />Novo Contrato</Button>
            </div>
          )}

          {!isLoading && filtered.length > 0 && (canUpdate('contratos') || canDelete('contratos')) && (
            <div className={`sticky top-0 z-20 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 ${selecionadosVisiveis.length ? 'bg-primary/10 border-primary/40' : 'bg-card'}`}>
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <Checkbox checked={todosMarcados ? true : selecionadosVisiveis.length ? 'indeterminate' : false} onCheckedChange={marcarTodos} />
                {selecionadosVisiveis.length
                  ? <b>{selecionadosVisiveis.length} selecionado{selecionadosVisiveis.length === 1 ? '' : 's'}</b>
                  : <span className="text-muted-foreground">Selecionar todos ({filtered.length})</span>}
              </label>
              {selecionadosVisiveis.length > 0 && (
                <div className="ml-auto flex flex-wrap items-center gap-2">
                  {canUpdate('contratos') && (
                    <>
                      <Select value="" onValueChange={mudarStatusEmMassa}>
                        <SelectTrigger className="h-9 w-44"><SelectValue placeholder="Mudar status…" /></SelectTrigger>
                        <SelectContent>{STATUS_CONTRATO_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
                      </Select>
                      <Button size="sm" variant="outline" onClick={() => setMassa(activeTab === 'arquivados' ? 'desarquivar' : 'arquivar')}>
                        <Archive className="mr-2 h-4 w-4" />{activeTab === 'arquivados' ? 'Desarquivar' : 'Arquivar'}
                      </Button>
                    </>
                  )}
                  {canDelete('contratos') && (
                    <Button size="sm" variant="destructive" onClick={() => setMassa('excluir')}><Trash2 className="mr-2 h-4 w-4" />Excluir</Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={limparSelecao}><X className="h-4 w-4" /></Button>
                </div>
              )}
            </div>
          )}

          {isLoading ? (
            <ListSkeleton count={5} />
          ) : filtered.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center py-8">
                <FileText className="h-12 w-12 text-muted-foreground mb-4" />
                <p className="text-muted-foreground">Nenhum contrato encontrado</p>
              </CardContent>
            </Card>
          ) : (
            <>
              <div className="grid gap-4">
                {pg.paginatedData.map((c: any) => {
                  const meses = mesesRestantes(c.data_fim);
                  const notificar = precisaNotificar(c.data_inicio, c.prazo_meses);
                  const Icon = categoriaIcon[c.categoria] || FileText;
                  return (
                    <Card key={c.id} className={`hover:shadow-md transition-shadow ${selecionados.has(c.id) ? 'border-primary ring-1 ring-primary' : notificar ? 'border-yellow-500/50' : ''}`}>
                      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          {(canUpdate('contratos') || canDelete('contratos')) && (
                            <Checkbox checked={selecionados.has(c.id)} onCheckedChange={() => alternar(c.id)} aria-label="Selecionar contrato" className="mr-1" />
                          )}
                          <Icon className="h-4 w-4" />
                          <CardTitle className="text-base font-medium">{clienteNome(c)}</CardTitle>
                          <Badge variant="outline" className="text-xs">{categoriaLabel[c.categoria]}</Badge>
                          {c.status_contrato && <Badge variant="outline" className={statusContratoColor[c.status_contrato]}>{statusContratoLabel(c.status_contrato)}</Badge>}
                          {c.tipo && TIPO_LABEL[c.tipo] && <Badge variant="secondary" className="text-xs font-normal">{TIPO_LABEL[c.tipo]}</Badge>}
                          {ehImportado(c) && <Badge variant="outline" className="text-xs font-normal text-muted-foreground">Importado</Badge>}
                        </div>
                        <div className="flex items-center gap-2">
                          {meses !== null && (
                            <div className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-medium ${meses <= 1 ? 'bg-red-500/20 text-red-700' : meses <= 3 ? 'bg-yellow-500/20 text-yellow-700' : 'bg-green-500/20 text-green-700'}`}>
                              <Clock className="h-3 w-3" />
                              {meses} {meses === 1 ? 'mês' : 'meses'}
                            </div>
                          )}
                          <Badge className={`${statusColor[c.status] || 'bg-gray-500'} hover:${statusColor[c.status] || 'bg-gray-500'}`}>{c.status}</Badge>
                        </div>
                      </CardHeader>
                      <CardContent>
                        <div className="space-y-2">
                          {c.categoria === 'inquilino' && c.proprietario_vinculado && (
                            <div className="flex items-center text-sm bg-blue-500/10 p-2 rounded">
                              <Users className="mr-2 h-4 w-4 text-blue-600" />
                              <span className="font-medium text-blue-700">Proprietário:</span>
                              <span className="ml-2 text-blue-600">{c.proprietario_vinculado.nome}</span>
                            </div>
                          )}
                          {c.categoria === 'proprietario' && c.inquilino_vinculado && (
                            <div className="flex items-center text-sm bg-purple-500/10 p-2 rounded">
                              <Users className="mr-2 h-4 w-4 text-purple-600" />
                              <span className="font-medium text-purple-700">Inquilino:</span>
                              <span className="ml-2 text-purple-600">{c.inquilino_vinculado.nome}</span>
                            </div>
                          )}
                          {c.categoria === 'proprietario' && c.cliente_id && inquilinosPorProprietario[c.cliente_id] > 0 && (
                            <div className="flex items-center text-sm bg-green-500/10 p-2 rounded">
                              <Users className="mr-2 h-4 w-4 text-green-600" />
                              <span className="font-medium text-green-700">{inquilinosPorProprietario[c.cliente_id]} inquilino(s) vinculado(s)</span>
                            </div>
                          )}
                          {c.tipo_imovel && <div className="text-sm"><span className="font-medium">Tipo Imóvel:</span><span className="ml-2 text-muted-foreground capitalize">{c.tipo_imovel}</span></div>}
                          {c.contato_vinculado && <div className="text-sm"><span className="font-medium">Contato:</span><span className="ml-2 text-muted-foreground">{c.contato_vinculado}</span></div>}
                          {c.endereco_imovel && (
                            <div className="flex items-center text-sm">
                              <MapPin className="mr-2 h-4 w-4 text-muted-foreground" />
                              <span className="text-muted-foreground">{c.endereco_imovel}{c.numero_unidade && `, ${c.numero_unidade}`}</span>
                            </div>
                          )}
                          <div className="flex items-center justify-between text-sm pt-2 flex-wrap gap-2">
                            <div className="flex items-center gap-4 flex-wrap">
                              {c.data_inicio && <div className="flex items-center"><Calendar className="mr-2 h-4 w-4 text-muted-foreground" /><span className="text-muted-foreground">Início: {formatDateBR(c.data_inicio)}</span></div>}
                              {c.data_fim && <div className="flex items-center"><Calendar className="mr-2 h-4 w-4 text-muted-foreground" /><span className="text-muted-foreground">Encerramento: {formatDateBR(c.data_fim)}</span></div>}
                              {c.data_pagamento_acordado && <span className="text-xs text-muted-foreground">Pgto dia {c.data_pagamento_acordado}</span>}
                            </div>
                            {c.valor ? <span className="font-bold text-primary">{formatCurrency(c.valor)}</span> : null}
                          </div>
                          <div className="flex items-center gap-2 pt-2 flex-wrap">
                            <Button size="sm" onClick={() => setDetails(c)}><FolderOpen className="mr-2 h-4 w-4" />Documentos ({documentCounts[c.id] || 0})</Button>
                            {c.arquivo_url && <Button size="sm" variant="outline" onClick={() => openStoredFile(c.arquivo_url)}><Eye className="mr-2 h-4 w-4" />Ver Contrato</Button>}
                            {canUpdate('contratos') && (
                              <>
                                <Button size="sm" variant="outline" onClick={() => setEditing(c)}><Pencil className="mr-2 h-4 w-4" />Editar</Button>
                                <Button size="sm" variant="outline" onClick={() => setArchive({ open: true, id: c.id, archive: !c.arquivado })}>
                                  {!c.arquivado && <Archive className="mr-2 h-4 w-4" />}
                                  {c.arquivado ? 'Desarquivar' : 'Arquivar'}
                                </Button>
                              </>
                            )}
                            {canDelete('contratos') && (
                              <Button size="sm" variant="destructive" onClick={() => setDel({ open: true, id: c.id })}><Trash2 className="mr-2 h-4 w-4" />Excluir</Button>
                            )}
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
              <PaginationControls
                currentPage={pg.currentPage} totalPages={pg.totalPages} totalItems={pg.totalItems} startIndex={pg.startIndex} endIndex={pg.endIndex}
                itemsPerPage={pg.itemsPerPage} onPageChange={pg.goToPage} onItemsPerPageChange={pg.setItemsPerPage}
              />
            </>
          )}
        </div>

        <Dialog open={newOpen} onOpenChange={setNewOpen}>
          <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Novo Contrato - {categoriaLabel[newCategoria]}</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">Selecione a categoria do contrato:</p>
              <div className="grid grid-cols-2 gap-4">
                {(['inquilino', 'proprietario', 'funcionario', 'parceria'] as const).map((cat) => {
                  const Icon = categoriaIcon[cat];
                  return (
                    <Button key={cat} type="button" variant={newCategoria === cat ? 'default' : 'outline'} className="h-16 sm:h-20" onClick={() => setNewCategoria(cat)}>
                      <Icon className="mr-2 h-5 w-5" />{categoriaLabel[cat]}
                    </Button>
                  );
                })}
              </div>
              <ContratoForm key={newCategoria} categoria={newCategoria} onSuccess={() => { setNewOpen(false); refresh(); }} />
            </div>
          </DialogContent>
        </Dialog>

        <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
          <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
            <DialogHeader><DialogTitle>Editar Contrato - {editing?.codigo}</DialogTitle></DialogHeader>
            {editing && <ContratoForm categoria={editing.categoria} contratoId={editing.id} onSuccess={() => { setEditing(null); refresh(); }} />}
          </DialogContent>
        </Dialog>

        <Dialog open={!!details} onOpenChange={(o) => !o && setDetails(null)}>
          <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 pr-6"><FileText className="h-5 w-5" />Detalhes do Contrato - {details?.codigo}</DialogTitle>
            </DialogHeader>
            {details && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-4 text-sm">
                  <div><label className="text-muted-foreground block">Cliente</label><p className="font-medium">{clienteNome(details)}</p></div>
                  <div><label className="text-muted-foreground block">Categoria</label><Badge variant="outline">{categoriaLabel[details.categoria]}</Badge></div>
                  {details.endereco_imovel && <div className="col-span-2"><label className="text-muted-foreground block">Endereço</label><p className="font-medium">{details.endereco_imovel}{details.numero_unidade && `, ${details.numero_unidade}`}</p></div>}
                  {details.data_inicio && <div><label className="text-muted-foreground block">Data Início</label><p className="font-medium">{formatDateBR(details.data_inicio)}</p></div>}
                  {details.data_fim && <div><label className="text-muted-foreground block">Data Encerramento</label><p className="font-medium">{formatDateBR(details.data_fim)}</p></div>}
                  {details.valor ? <div><label className="text-muted-foreground block">Valor</label><p className="font-medium text-primary">{formatCurrency(details.valor)}</p></div> : null}
                  {details.status_contrato && <div><label className="text-muted-foreground block">Status</label><Badge variant="outline" className={statusContratoColor[details.status_contrato]}>{statusContratoLabel(details.status_contrato)}</Badge></div>}
                </div>
                <ContractDocumentUpload
                  contratoId={details.id}
                  clienteId={details.cliente_id}
                  endereco={details.endereco_imovel || undefined}
                  canEdit={canUpdate('contratos')}
                  onDocumentChange={() => queryClient.invalidateQueries({ queryKey: ['contract-doc-counts'] })}
                />
              </div>
            )}
          </DialogContent>
        </Dialog>

        <ConfirmDialog
          open={archive.open}
          onOpenChange={(open) => setArchive((a) => ({ ...a, open }))}
          onConfirm={confirmArchive}
          title={archive.archive ? 'Arquivar Contrato' : 'Desarquivar Contrato'}
          description={archive.archive ? 'Tem certeza que deseja arquivar este contrato? Ele será movido para a aba de arquivados.' : 'Tem certeza que deseja desarquivar este contrato?'}
          confirmText={archive.archive ? 'Arquivar' : 'Desarquivar'}
          variant="warning"
        />
        <ConfirmDialog
          open={del.open}
          onOpenChange={(open) => setDel((d) => ({ ...d, open }))}
          onConfirm={confirmDelete}
          title="Excluir Contrato"
          description="Tem certeza que deseja excluir este contrato? Todos os documentos vinculados também serão removidos. Esta ação não pode ser desfeita."
          confirmText="Excluir"
        />
        <ConfirmDialog
          open={!!massa}
          onOpenChange={(o) => !o && !processando && setMassa(null)}
          onConfirm={executarMassa}
          loading={processando}
          variant={massa === 'excluir' ? 'danger' : 'warning'}
          title={massa === 'excluir' ? `Excluir ${selecionadosVisiveis.length} contrato(s)` : massa === 'arquivar' ? `Arquivar ${selecionadosVisiveis.length} contrato(s)` : `Desarquivar ${selecionadosVisiveis.length} contrato(s)`}
          description={massa === 'excluir'
            ? 'Os contratos selecionados e todos os documentos e arquivos ligados a eles serão apagados para sempre. Os clientes não são apagados. Esta ação não pode ser desfeita.'
            : massa === 'arquivar' ? 'Os contratos selecionados vão para a aba Arquivados.' : 'Os contratos selecionados voltam para a lista principal.'}
          confirmText={massa === 'excluir' ? 'Excluir para sempre' : massa === 'arquivar' ? 'Arquivar' : 'Desarquivar'}
        />
      </div>
      <ImportarContratosLote open={loteOpen} onOpenChange={setLoteOpen} onConcluido={refresh}
          categoriaInicial={activeTab === 'inquilino' || activeTab === 'proprietario' ? activeTab : undefined} />
    </DashboardLayout>
  );
};

export default Contratos;
