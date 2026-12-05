import { useEffect, useMemo, useRef, useState } from 'react';
import { addMonths, format, parseISO } from 'date-fns';
import { toast } from 'sonner';
import {
  AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, FileStack, FileText, Loader2, Merge, Scissors, Trash2, Upload, UserCheck, UserPlus, FolderOpen,
} from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { uploadPrivateFile } from '@/lib/storage';
import { cn, friendlyError } from '@/lib/utils';
import { textoDoWord, MIME_DOCX } from '@/lib/lerWord';
import { agrupar, chaveNome, classificar, pareceContrato, DOCUMENTO_NAO_CONTRATO, palavras, parecido, semAcento, extrairDados, montarGrupo, type Categoria, type Grupo, type Pagina } from '@/lib/contratosLote';

/**
 * "Importar vários contratos": a pessoa joga um ou mais PDFs com vários contratos dentro.
 * O CRM lê o texto de cada página, separa os contratos, diz se é de INQUILINO ou de PROPRIETÁRIO
 * e puxa nome, endereço, valor, início e prazo. Tudo aparece para conferir antes de salvar.
 * Ao salvar, cada contrato vira um PDF separado, ligado ao cliente (achado pelo nome ou cadastrado
 * na hora, só com o nome), na aba certa de Contratos.
 */

type Etapa = 'escolher' | 'lendo' | 'revisar' | 'salvando' | 'pronto';

/** pasta: caminho da pasta dentro do ZIP ('' para PDF solto); fotos: documento montado com as fotos da pasta */
/** textoDoWord: PDF escaneado (sem texto) cujos dados foram lidos do Word do mesmo contrato */
interface Arquivo { nome: string; pasta: string; bytes: ArrayBuffer; hash: string; paginas: number; fotos?: boolean; word?: boolean; texto?: string; textoDoWord?: boolean }
interface Entrada { nome: string; pasta: string; bytes: ArrayBuffer; tipo: 'pdf' | 'imagem' | 'word' }
/** arquivo que não entrou: Word (com ou sem PDF igual na pasta), senha, defeito... */
interface Ignorado { caminho: string; tipo: 'word' | 'senha' | 'defeito' | 'foto' | 'outro'; temPdf?: boolean }
type Modo = 'proprietarios' | 'inquilinos' | 'misturado';
interface Item extends Grupo {
  id: string;
  ignorar: boolean;
  jaImportado: boolean;
  thumb?: string;
  /** proprietário da pasta (para ligar os contratos de inquilino da mesma pasta) */
  donoPasta?: string;
  /** o mesmo contrato apareceu antes (ex.: "X.docx.pdf" e "X.pdf"): vem desmarcado */
  duplicadoDe?: string;
  /** por que ficou de fora (não é contrato, fotos, contrato de inquilino...): vem desmarcado */
  fora?: string;
}
interface Cliente { id: string; nome: string; tipo: string }

const rotulo: Record<Categoria, string> = { inquilino: 'Inquilino', proprietario: 'Proprietário' };
const brl = (n: number | null) => (n == null ? '' : n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const numBR = (s: string) => {
  const n = Number(s.replace(/[^\d,.-]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
  return Number.isFinite(n) && s.trim() ? n : null;
};
const faixa = (g: Grupo) => {
  const a = g.paginas[0].pagina + 1, b = g.paginas[g.paginas.length - 1].pagina + 1;
  return a === b ? `pág. ${a}` : `págs. ${a}–${b}`;
};
const marca = (arq: Arquivo, g: Grupo) => `[lote:${arq.hash}:p${g.paginas[0].pagina + 1}-${g.paginas[g.paginas.length - 1].pagina + 1}]`;

// pdf.js só é carregado quando a pessoa abre esta janela (não pesa no resto do CRM)
const carregarPdfjs = async () => {
  const pdfjs = await import('pdfjs-dist');
  const worker = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  pdfjs.GlobalWorkerOptions.workerSrc = worker;
  return pdfjs;
};

const ordem = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' }).compare;
const ultimaPasta = (p: string) => p.split('/').filter(Boolean).pop() || '';
const ehImagem = (n: string) => /\.(jpe?g|png)$/i.test(n);
const ehPdf = (n: string) => /\.pdf$/i.test(n);
const lixo = (n: string) => /(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db|desktop\.ini)(\/|$)|(^|\/)\._/i.test(n);
// nome de pasta que parece nome de pessoa ("JOSE CARLOS PEREIRA", "Maria da Silva - contratos")
const capitaliza = (s: string) => s.toLowerCase().replace(/(^|\s)(\p{L})/gu, (_, a, b) => a + b.toUpperCase()).replace(/\s(Da|De|Do|Das|Dos|E)\s/g, (m) => m.toLowerCase());
const nomeDaPasta = (p: string) => {
  const n = ultimaPasta(p).replace(/[_]+/g, ' ').replace(/\s*[-–(].*$/, '').replace(/\b(contratos?|propriet[aá]ri[oa]|docs?|documentos?)\b/gi, '').replace(/\s+/g, ' ').trim();
  return /^[\p{L}' ]+$/u.test(n) && n.split(' ').length >= 2 ? capitaliza(n) : '';
};

/**
 * Pastas de proprietário: o contrato de proprietário da pasta (ou o nome da pasta, se parecer nome de
 * pessoa) vira o "dono" dela, e os contratos de inquilino dessa pasta (e das subpastas) ficam ligados a ele.
 */
const prefixos = (p: string) => { const s = p.split('/').filter(Boolean); return s.map((_, i) => s.slice(0, i + 1).join('/')); };
const ligarPelaPasta = (lista: Item[], arqs: Arquivo[]): Item[] => {
  const pastaDe = (it: Item) => arqs[it.paginas[0].arquivo]?.pasta || '';
  const donos = new Map<string, string>();
  for (const it of lista) {
    const pasta = pastaDe(it);
    if (pasta && it.categoria === 'proprietario' && it.dados.nome && !donos.has(pasta)) donos.set(pasta, it.dados.nome);
  }
  const donoDe = (pasta: string) => {
    const ps = prefixos(pasta);
    for (const x of [...ps].reverse()) if (donos.has(x)) return donos.get(x)!; // contrato de proprietário na pasta ou acima
    for (const x of ps) { const n = nomeDaPasta(x); if (n) return n; } // senão, a pasta mais de fora com nome de pessoa
    return '';
  };
  return lista.map((it) => {
    const dono = donoDe(pastaDe(it));
    if (!dono) return it;
    if (it.categoria === 'proprietario' && !it.dados.nome) return { ...it, dados: { ...it.dados, nome: dono }, motivo: `${it.motivo} · nome pela pasta` };
    // contrato de inquilino guardado na pasta do proprietário: a pasta diz de quem é o imóvel
    if (it.categoria === 'inquilino') return { ...it, donoPasta: dono, dados: { ...it.dados, outraParte: dono } };
    return it;
  });
};

// "ALEX OLIVEIRA SANTOS ASSINADO.docx.pdf" e "ALEX OLIVEIRA SANTOS ASSINADO.pdf" têm o mesmo nome-base
const nomeBase = (n: string) => n.toLowerCase().replace(/(\.(pdf|docx?|odt|jpe?g|png))+$/g, '').replace(/[\s_-]+/g, ' ').trim();
const ehDocx = (n: string) => /\.docx$/i.test(n);
// Word antigo (.doc 97-2003), LibreOffice e RTF: não dá para ler aqui
const ehWord = (n: string) => /\.(doc|odt|rtf)$/i.test(n);
// impressão digital do texto, para achar o mesmo contrato salvo duas vezes
const digital = (g: Grupo) => g.paginas.map((p) => p.texto).join(' ').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4000);

/** modo "só proprietários": o contrato é do proprietário; nome pelo texto (LOCADOR/PROPRIETÁRIO) ou pela pasta */
const paraProprietario = (g: Grupo, arq: Arquivo): Grupo => {
  const texto = g.paginas.map((p) => p.texto).join('\n');
  const dados = extrairDados(texto, 'proprietario');
  const pastaNome = capitaliza(ultimaPasta(arq.pasta).replace(/[_]+/g, ' ').replace(/\s*[-–(].*$/, '').trim());
  // nome da pasta só vale se parecer nome de gente: só letras (sem número) e sem palavras de organização
  const pastaEhNome = /^[\p{L}' ]{3,}$/u.test(pastaNome) && !/propriet|contrat|document|scan|digitaliz|arquiv|pasta|foto|novo|nova|antig|backup|pdf|word|imove|inquilin|assinad/i.test(pastaNome);
  const nome = dados.nome || nomeDaPasta(arq.pasta) || (pastaEhNome ? pastaNome : '');
  const { categoria: tipoTexto } = g.semTexto ? { categoria: null } : classificar(texto);
  return {
    ...g, categoria: 'proprietario', dados: { ...dados, nome },
    motivo: g.semTexto ? 'Escaneado: confira o nome' : tipoTexto === 'inquilino' ? 'Contrato de locação com o proprietário' : 'Contrato de administração',
  };
};

/** modo "só inquilinos": cada arquivo é um contrato de inquilino; nome pelo LOCATÁRIO, proprietário pelo LOCADOR ou pela pasta */
const paraInquilino = (g: Grupo): Grupo => {
  const texto = g.paginas.map((p) => p.texto).join('\n');
  const dados = extrairDados(texto, 'inquilino');
  return { ...g, categoria: 'inquilino', dados, motivo: g.semTexto ? 'Escaneado: confira o nome' : 'Contrato de locação' };
};

const sha = async (buf: ArrayBuffer) => {
  const h = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(h)).slice(0, 6).map((b) => b.toString(16).padStart(2, '0')).join('');
};

export const ImportarContratosLote = ({ open, onOpenChange, onConcluido, categoriaInicial }: { open: boolean; onOpenChange: (o: boolean) => void; onConcluido?: () => void; categoriaInicial?: 'inquilino' | 'proprietario' }) => {
  const { user } = useAuth();
  const [etapa, setEtapa] = useState<Etapa>('escolher');
  const [arquivos, setArquivos] = useState<Arquivo[]>([]);
  const [itens, setItens] = useState<Item[]>([]);
  const [progresso, setProgresso] = useState({ feito: 0, total: 0, texto: '' });
  const [clientes, setClientes] = useState<Cliente[]>([]);
  const [aberto, setAberto] = useState<string | null>(null);
  const [miniPaginas, setMiniPaginas] = useState<Record<string, string>>({});
  const [resultado, setResultado] = useState<{ ok: number; erros: string[]; clientesNovos: number }>({ ok: 0, erros: [], clientesNovos: 0 });
  const [arrastando, setArrastando] = useState(false);
  const [ignorados, setIgnorados] = useState<Ignorado[]>([]);
  const [editando, setEditando] = useState<string | null>(null);
  const [modo, setModo] = useState<Modo>('proprietarios');
  const pdfs = useRef<any[]>([]); // documentos pdf.js abertos (para desenhar as páginas)
  const entrada = useRef<HTMLInputElement>(null);

  // abriu pela aba Inquilinos / Proprietários: já começa no modo certo
  useEffect(() => {
    if (open && categoriaInicial) setModo(categoriaInicial === 'inquilino' ? 'inquilinos' : 'proprietarios');
  }, [open, categoriaInicial]);

  useEffect(() => {
    if (open) return;
    // fechou: limpa tudo (o que já foi salvo continua salvo)
    setEtapa('escolher'); setArquivos([]); setItens([]); setAberto(null); setMiniPaginas({});
    pdfs.current.forEach((d) => d?.destroy?.()); pdfs.current = [];
  }, [open]);

  // ---------------------------------------------------------------- 1. ler os PDFs
  const ler = async (files: File[]) => {
    if (!files.length) return;
    setEtapa('lendo');
    setProgresso({ feito: 0, total: 0, texto: 'Abrindo os arquivos' });
    const ignorados: Ignorado[] = [];
    try {
      // 1) junta tudo o que veio: PDFs soltos e o conteúdo dos ZIPs (entrando em todas as pastas)
      const entradas: Entrada[] = [];
      for (const f of files) {
        if (/\.zip$/i.test(f.name) || f.type.includes('zip')) {
          const JSZip = (await import('jszip')).default;
          const zip = await JSZip.loadAsync(await f.arrayBuffer());
          const nomes = Object.keys(zip.files).filter((n) => !zip.files[n].dir && !lixo(n));
          for (const n of nomes) {
            const pasta = n.includes('/') ? n.slice(0, n.lastIndexOf('/')) : '';
            const nome = n.slice(n.lastIndexOf('/') + 1);
            if (ehPdf(nome) || ehImagem(nome) || ehDocx(nome)) {
              entradas.push({ nome, pasta, bytes: await zip.files[n].async('arraybuffer'), tipo: ehPdf(nome) ? 'pdf' : ehDocx(nome) ? 'word' : 'imagem' });
              setProgresso({ feito: entradas.length, total: nomes.length, texto: `Abrindo ${f.name}` });
            } else ignorados.push({ caminho: n, tipo: ehWord(nome) ? 'word' : 'outro' });
          }
        } else if (ehPdf(f.name) || f.type === 'application/pdf') {
          entradas.push({ nome: f.name, pasta: '', bytes: await f.arrayBuffer(), tipo: 'pdf' });
        } else if (ehDocx(f.name)) {
          entradas.push({ nome: f.name, pasta: '', bytes: await f.arrayBuffer(), tipo: 'word' });
        } else if (ehImagem(f.name)) {
          entradas.push({ nome: f.name, pasta: '', bytes: await f.arrayBuffer(), tipo: 'imagem' });
        } else ignorados.push({ caminho: f.name, tipo: ehWord(f.name) ? 'word' : 'outro' });
      }
      entradas.sort((x, y) => ordem(x.pasta, y.pasta) || ordem(x.nome, y.nome));

      // 2) fotos de contrato: as de cada pasta viram um documento só (páginas na ordem dos nomes)
      const docs: { nome: string; pasta: string; bytes: ArrayBuffer; hash: string; fotos?: boolean; word?: boolean; texto?: string }[] = [];
      const fotosPorPasta = new Map<string, Entrada[]>();
      // Word que tem o PDF dele na mesma pasta fica de fora (o PDF costuma ser o assinado); os outros são lidos
      const pdfsPorPasta = new Set(entradas.filter((e) => e.tipo === 'pdf').map((e) => `${e.pasta}|${nomeBase(e.nome)}`));
      const textoWordPorNome = new Map<string, string>();
      for (const e of entradas) {
        if (e.tipo === 'pdf') docs.push({ nome: e.nome, pasta: e.pasta, bytes: e.bytes, hash: await sha(e.bytes) });
        else if (e.tipo === 'word') {
          const caminho = `${e.pasta ? e.pasta + '/' : ''}${e.nome}`;
          if (pdfsPorPasta.has(`${e.pasta}|${nomeBase(e.nome)}`)) {
            ignorados.push({ caminho, tipo: 'word', temPdf: true });
            // guarda o texto: se o PDF for escaneado, os dados saem do Word
            try { textoWordPorNome.set(`${e.pasta}|${nomeBase(e.nome)}`, await textoDoWord(e.bytes)); } catch { /* sem texto */ }
            continue;
          }
          try {
            docs.push({ nome: e.nome, pasta: e.pasta, bytes: e.bytes, hash: await sha(e.bytes), word: true, texto: await textoDoWord(e.bytes) });
          } catch { ignorados.push({ caminho, tipo: 'defeito' }); }
        } else fotosPorPasta.set(e.pasta, [...(fotosPorPasta.get(e.pasta) || []), e]);
      }
      if (fotosPorPasta.size) {
        const { PDFDocument } = await import('pdf-lib');
        for (const [pasta, fotos] of fotosPorPasta) {
          const pdf = await PDFDocument.create();
          const bytesJuntos: Uint8Array[] = [];
          for (const ft of fotos) {
            try {
              const img = /\.png$/i.test(ft.nome) ? await pdf.embedPng(ft.bytes) : await pdf.embedJpg(ft.bytes);
              const esc = Math.min(1, 1240 / Math.max(img.width, img.height));
              const pg = pdf.addPage([img.width * esc, img.height * esc]);
              pg.drawImage(img, { x: 0, y: 0, width: img.width * esc, height: img.height * esc });
              bytesJuntos.push(new Uint8Array(ft.bytes));
            } catch { ignorados.push({ caminho: `${pasta ? pasta + '/' : ''}${ft.nome}`, tipo: 'foto' }); }
          }
          if (!pdf.getPageCount()) continue;
          const tudo = new Uint8Array(bytesJuntos.reduce((t, b) => t + b.length, 0));
          bytesJuntos.reduce((o, b) => { tudo.set(b, o); return o + b.length; }, 0);
          const saida = await pdf.save();
          docs.push({ nome: `Fotos (${fotos.length})`, pasta, bytes: saida.buffer.slice(saida.byteOffset, saida.byteOffset + saida.byteLength) as ArrayBuffer, hash: await sha(tudo.buffer), fotos: true });
        }
        docs.sort((x, y) => ordem(x.pasta, y.pasta) || ordem(x.nome, y.nome));
      }
      if (!docs.length) {
        toast.error(ignorados.length ? 'Não achei PDF nem foto de contrato nesses arquivos' : 'Escolha arquivos PDF ou ZIP');
        setEtapa('escolher');
        return;
      }

      // 3) abre cada PDF e lê o texto de cada página
      const pdfjs = await carregarPdfjs();
      const arqs: Arquivo[] = [];
      const paginas: Pagina[] = [];
      const abertos: any[] = [];
      for (const d of docs) {
        if (d.word) { abertos.push(null); arqs.push({ ...d, paginas: 1 }); continue; }
        try {
          const doc = await pdfjs.getDocument({ data: d.bytes.slice(0), isEvalSupported: false }).promise;
          abertos.push(doc);
          arqs.push({ ...d, paginas: doc.numPages });
        } catch (e: any) {
          ignorados.push({ caminho: `${d.pasta ? d.pasta + '/' : ''}${d.nome}`, tipo: /password/i.test(String(e?.message)) ? 'senha' : 'defeito' });
        }
      }
      const total = arqs.reduce((t, a) => t + a.paginas, 0);
      let feito = 0;
      for (let a = 0; a < abertos.length; a++) {
        if (arqs[a].word) { paginas.push({ arquivo: a, pagina: 0, texto: arqs[a].texto || '' }); feito++; continue; }
        for (let i = 1; i <= abertos[a].numPages; i++) {
          let texto = '';
          if (!arqs[a].fotos) {
            const c = await (await abertos[a].getPage(i)).getTextContent();
            for (const it of c.items as any[]) texto += (it.str ?? '') + (it.hasEOL ? '\n' : ' ');
          }
          paginas.push({ arquivo: a, pagina: i - 1, texto });
          feito++;
          if (feito % 3 === 0 || feito === total) setProgresso({ feito, total, texto: `Lendo ${arqs[a].pasta ? arqs[a].pasta + '/' : ''}${arqs[a].nome}` });
        }
      }
      // um Word que já tem o PDF dele na mesma pasta não faz falta; só avisamos dos que existem só em Word
      // PDF escaneado (sem texto) com o Word do mesmo contrato na pasta: lê os dados do Word, guarda o PDF
      for (let a = 0; a < arqs.length; a++) {
        if (arqs[a].word || arqs[a].fotos) continue;
        const pgs = paginas.filter((x) => x.arquivo === a);
        const tw = textoWordPorNome.get(`${arqs[a].pasta}|${nomeBase(arqs[a].nome)}`);
        if (tw && pgs.map((x) => x.texto).join('').replace(/\s/g, '').length < 80) { pgs[0].texto = tw; arqs[a].textoDoWord = true; }
      }
      for (const ig of ignorados) {
        if (ig.tipo !== 'word' || ig.temPdf) continue;
        const pasta = ig.caminho.includes('/') ? ig.caminho.slice(0, ig.caminho.lastIndexOf('/')) : '';
        ig.temPdf = pdfsPorPasta.has(`${pasta}|${nomeBase(ig.caminho.slice(ig.caminho.lastIndexOf('/') + 1))}`);
      }
      setIgnorados(ignorados);
      pdfs.current = abertos;
      setArquivos(arqs);

      // só proprietários: cada arquivo é um contrato do proprietário (sem tentar separar nem classificar)
      const grupos = modo === 'proprietarios'
        ? arqs.map((_, a) => paraProprietario(montarGrupo(paginas.filter((p) => p.arquivo === a)), arqs[a]))
        : modo === 'inquilinos'
          ? arqs.map((_, a) => paraInquilino(montarGrupo(paginas.filter((p) => p.arquivo === a))))
          : agrupar(paginas);
      // já importados antes (mesmo arquivo e mesmas páginas): ficam desmarcados
      const marcas = grupos.map((g) => marca(arqs[g.paginas[0].arquivo], g));
      const jaTem = new Set<string>();
      const { data: existentes } = await supabase.from('contracts').select('observacoes').ilike('observacoes', '%[lote:%').limit(20000);
      (existentes || []).forEach((c: any) => marcas.forEach((m) => { if (c.observacoes?.includes(m)) jaTem.add(m); }));

      // 1) o que não é contrato fica de fora (desmarcado, numa lista à parte)
      const textoDe = (g: Grupo) => g.paginas.map((p) => p.texto).join('\n');
      const foraDe = (g: Grupo, arq: Arquivo): string | undefined => {
        const doc = arq.nome.match(DOCUMENTO_NAO_CONTRATO);
        if (doc) return `não é contrato (${doc[0].toLowerCase()})`;
        if (modo === 'proprietarios' && /(^|\/)[^/]*inquilin/i.test(semAcento(arq.pasta))) return 'contrato de inquilino (pasta "Inquilinos"): fica para a importação de inquilinos';
        if (modo === 'inquilinos' && !g.semTexto && classificar(textoDe(g)).categoria === 'proprietario') return 'contrato de proprietário (administração): fica para a importação de proprietários';
        if (arq.fotos && !arq.textoDoWord) return 'fotos: não dá para confirmar que é contrato';
        if (g.semTexto) return /contrat|assinad|loca[çc]|propriet|inquilin/i.test(arq.nome) ? undefined : 'escaneado sem texto e sem "contrato" no nome';
        if (!pareceContrato(textoDe(g))) return 'não parece contrato (não tem cláusulas nem as partes)';
        return undefined;
      };
      const lista: Item[] = grupos.map((g, k) => {
        const arq = arqs[g.paginas[0].arquivo];
        const ja = jaTem.has(marcas[k]);
        const fora = foraDe(g, arq);
        return { ...g, id: `g${k}-${Date.now()}`, ignorar: ja || !!fora, jaImportado: ja, fora };
      });

      // 2) versões do mesmo contrato (Word, PDF exportado, PDF assinado...): fica uma, a melhor
      //    mesmo dono, mesmo imóvel (ou sem endereço) e texto quase igual (ou mesmo nome de arquivo)
      const nota = (it: Item) => {
        const a = arqs[it.paginas[0].arquivo]; const n = a.nome.toLowerCase();
        return (a.word ? 0 : /\.docx?[._ ]?pdf$|\.docx_/.test(n) ? 1 : 3) + (/assinad/.test(n) ? 2 : 0) + (/todas as partes|\bok\b/.test(n) ? 1 : 0)
          + (it.dados.valor ? 0.5 : 0) + (it.dados.endereco ? 0.5 : 0);
      };
      const ruaDe = (e: string) => semAcento(e).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 24);
      const vivos = lista.filter((it) => !it.fora && !it.jaImportado);
      const pal = new Map(vivos.map((it) => [it.id, palavras(textoDe(it))]));
      const usado = new Set<string>();
      for (const it of vivos) {
        if (usado.has(it.id)) continue;
        const arqA = arqs[it.paginas[0].arquivo];
        const grupo = [it];
        for (const ot of vivos) {
          if (ot === it || usado.has(ot.id) || grupo.includes(ot)) continue;
          const arqB = arqs[ot.paginas[0].arquivo];
          const donoA = chaveNome(it.dados.nome), donoB = chaveNome(ot.dados.nome);
          const mesmoDono = donoA ? donoA === donoB : arqA.pasta === arqB.pasta;
          const ra = ruaDe(it.dados.endereco), rb = ruaDe(ot.dados.endereco);
          const mesmoImovel = !ra || !rb || ra === rb;
          const mesmoNome = arqA.pasta === arqB.pasta && nomeBase(arqA.nome) === nomeBase(arqB.nome);
          if (mesmoDono && mesmoImovel && (mesmoNome || parecido(pal.get(it.id)!, pal.get(ot.id)!) >= 0.6)) grupo.push(ot);
        }
        if (grupo.length < 2) continue;
        const melhor = [...grupo].sort((x, y) => nota(y) - nota(x))[0];
        const nomeMelhor = arqs[melhor.paginas[0].arquivo].nome;
        for (const g of grupo) {
          usado.add(g.id);
          if (g !== melhor) { g.duplicadoDe = nomeMelhor; g.ignorar = true; }
        }
      }
      setItens(modo === 'proprietarios' ? lista
        : modo === 'inquilinos'
          // o LOCADOR escrito no contrato vale mais que o nome da pasta
          ? ligarPelaPasta(lista, arqs).map((it, k) => (lista[k].dados.outraParte ? { ...it, donoPasta: undefined, dados: { ...it.dados, outraParte: lista[k].dados.outraParte } } : it))
          : ligarPelaPasta(lista, arqs));
      const { data: cls } = await supabase.from('clients').select('id, nome, tipo').in('tipo', ['inquilino', 'proprietario']).limit(5000);
      setClientes((cls || []) as Cliente[]);
      setEtapa('revisar');
    } catch (e: any) {
      console.error(e);
      toast.error(/password/i.test(String(e?.message)) ? 'Esse PDF tem senha. Tire a senha e tente de novo.' : 'Não foi possível ler esse PDF');
      setEtapa('escolher');
    }
  };

  // miniatura da 1ª página de cada contrato (desenhada aos poucos, depois que a lista aparece)
  const desenhar = async (arquivo: number, pagina: number, largura: number) => {
    const doc = pdfs.current[arquivo];
    if (!doc) return ''; // Word: não tem página para desenhar
    const pg = await doc.getPage(pagina + 1);
    const vp1 = pg.getViewport({ scale: 1 });
    const vp = pg.getViewport({ scale: largura / vp1.width });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    await pg.render({ canvasContext: c.getContext('2d')!, viewport: vp }).promise;
    return c.toDataURL('image/jpeg', 0.7);
  };
  useEffect(() => {
    if (etapa !== 'revisar') return;
    let vivo = true;
    (async () => {
      // só a do contrato aberto para editar (com dezenas de contratos, desenhar todas pesava nos PCs fracos)
      for (const it of itens.filter((x) => x.id === editando)) {
        if (!vivo) return;
        if (it.thumb) continue;
        const p = it.paginas[0];
        const t = await desenhar(p.arquivo, p.pagina, 140).catch(() => '');
        if (vivo && t) setItens((lst) => lst.map((x) => (x.id === it.id ? { ...x, thumb: t } : x)));
      }
    })();
    return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [etapa, editando, itens.map((i) => i.id).join()]);

  // páginas de um contrato aberto ("Ver páginas")
  useEffect(() => {
    const it = itens.find((x) => x.id === aberto);
    if (!it) return;
    let vivo = true;
    (async () => {
      for (const p of it.paginas) {
        const k = `${p.arquivo}:${p.pagina}`;
        if (miniPaginas[k] || !vivo) continue;
        const t = await desenhar(p.arquivo, p.pagina, 110).catch(() => '');
        if (vivo && t) setMiniPaginas((m) => ({ ...m, [k]: t }));
      }
    })();
    return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aberto]);

  // ---------------------------------------------------------------- 2. ajustes na revisão
  // trocar o tipo (ex.: contrato escaneado marcado à mão como inquilino) refaz a ligação com o proprietário da pasta
  const mudar = (id: string, patch: Partial<Item>) => setItens((l) => {
    const nova = l.map((x) => (x.id === id ? { ...x, ...patch, ...(patch.categoria ? { donoPasta: undefined } : {}) } : x));
    return patch.categoria ? ligarPelaPasta(nova, arquivos) : nova;
  });
  const mudarDados = (id: string, patch: Partial<Grupo['dados']>) => setItens((l) => l.map((x) => (x.id === id ? { ...x, dados: { ...x.dados, ...patch } } : x)));
  const refazer = (paginas: Pagina[], base: Partial<Item> = {}): Item => ({ ...montarGrupo(paginas), id: `g${Math.random().toString(36).slice(2)}`, ignorar: false, jaImportado: false, ...base });

  /** junta este contrato ao de cima (as páginas eram do mesmo contrato) */
  const juntarComAnterior = (idx: number) => setItens((l) => {
    const a = l[idx - 1], b = l[idx];
    if (!a || !b || a.paginas[0].arquivo !== b.paginas[0].arquivo) return l;
    const novo = refazer([...a.paginas, ...b.paginas], { categoria: a.categoria ?? undefined });
    return ligarPelaPasta([...l.slice(0, idx - 1), { ...novo, categoria: a.categoria ?? novo.categoria }, ...l.slice(idx + 1)], arquivos);
  });
  /** começa outro contrato a partir desta página */
  const dividirEm = (idx: number, pos: number) => setItens((l) => {
    const it = l[idx];
    if (!it || pos <= 0 || pos >= it.paginas.length) return l;
    const a = refazer(it.paginas.slice(0, pos)), b = refazer(it.paginas.slice(pos));
    setAberto(null);
    return ligarPelaPasta([...l.slice(0, idx), a, b, ...l.slice(idx + 1)], arquivos);
  });

  const acharCliente = (nome: string, tipo: Categoria | null) => {
    const k = chaveNome(nome);
    if (!k || !tipo) return null;
    return clientes.find((c) => c.tipo === tipo && chaveNome(c.nome) === k) || null;
  };

  const validos = itens.filter((i) => !i.ignorar);
  // fora da lista principal: o que não é contrato e as versões repetidas (ficam na seção "Não vão ser importados")
  const escondido = (i: Item) => i.ignorar && !!(i.fora || i.duplicadoDe);
  const deFora = itens.filter(escondido);
  // só o tipo (inquilino/proprietário) é obrigatório; sem nome o contrato é salvo assim mesmo, para completar depois
  const pendentes = validos.filter((i) => !i.categoria);
  const semNome = validos.filter((i) => i.categoria && !i.dados.nome.trim());
  const contagem = useMemo(() => ({
    inq: validos.filter((i) => i.categoria === 'inquilino').length,
    prop: validos.filter((i) => i.categoria === 'proprietario').length,
  }), [validos]);

  // ---------------------------------------------------------------- 3. salvar
  const salvar = async () => {
    if (pendentes.length) return toast.error(`${pendentes.length} contrato(s) sem tipo: escolha Inquilino ou Proprietário (ou desmarque)`);
    setEtapa('salvando');
    const { PDFDocument } = await import('pdf-lib');
    const fontes = new Map<number, any>();
    const cache = [...clientes];
    let ok = 0, novos = 0;
    const erros: string[] = [];
    // proprietários primeiro: assim o inquilino da mesma pasta já acha o proprietário (mesmo que cadastrado agora)
    const fila = [...validos].sort((a, b) => (a.categoria === 'proprietario' ? 0 : 1) - (b.categoria === 'proprietario' ? 0 : 1));
    for (let k = 0; k < fila.length; k++) {
      const it = fila[k];
      const arq = arquivos[it.paginas[0].arquivo];
      const cat = it.categoria as Categoria;
      setProgresso({ feito: k, total: validos.length, texto: `Salvando ${it.dados.nome || arq.nome}` });
      try {
        let caminho: string;
        if (arq.word) {
          // Word: guarda o próprio arquivo (sem converter, para não perder a formatação)
          caminho = await uploadPrivateFile(new File([arq.bytes], arq.nome, { type: MIME_DOCX }), `contratos/${cat}`);
        } else {
        // PDF só com as páginas deste contrato
        if (!fontes.has(it.paginas[0].arquivo)) fontes.set(it.paginas[0].arquivo, await PDFDocument.load(arq.bytes, { ignoreEncryption: true }));
        const origem = fontes.get(it.paginas[0].arquivo);
        const novoPdf = await PDFDocument.create();
        const copiadas = await novoPdf.copyPages(origem, it.paginas.map((p) => p.pagina));
        copiadas.forEach((p: any) => novoPdf.addPage(p));
        const bytes = await novoPdf.save();
        const nomeArq = `contrato-${cat}-${chaveNome(it.dados.nome).toLowerCase().replace(/ /g, '-').slice(0, 40) || 'sem-nome'}.pdf`;
        caminho = await uploadPrivateFile(new File([bytes], nomeArq, { type: 'application/pdf' }), `contratos/${cat}`);
        }

        // cliente: acha pelo nome (mesmo tipo) ou cadastra só com o nome
        const chave = chaveNome(it.dados.nome);
        let cli: Cliente | null | undefined = chave ? cache.find((c) => c.tipo === cat && chaveNome(c.nome) === chave) : null;
        if (!cli && chave) {
          const { data, error } = await supabase.from('clients').insert({
            nome: it.dados.nome.trim(), tipo: cat, whatsapp: '', cpf_cnpj: it.dados.cpf || null,
            endereco_imovel: cat === 'inquilino' ? it.dados.endereco || null : null,
            observacoes: 'Cadastrado pela importação de contratos (PDF). Completar WhatsApp e demais dados.',
          }).select('id, nome, tipo').single();
          if (error) throw error;
          cli = data as Cliente; cache.push(cli); novos++;
        }
        const outro = it.dados.outraParte ? cache.find((c) => c.tipo === (cat === 'inquilino' ? 'proprietario' : 'inquilino') && chaveNome(c.nome) === chaveNome(it.dados.outraParte)) : null;

        const inicio = it.dados.dataInicio || null;
        const fim = inicio && it.dados.prazoMeses ? format(addMonths(parseISO(inicio), it.dados.prazoMeses), 'yyyy-MM-dd') : null;
        const codigo = `${cat.slice(0, 3).toUpperCase()}-${format(new Date(), 'yyMMdd')}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
        const obs = [
          `Importado em lote de "${arq.nome}" (${faixa(it)}). ${marca(arq, it)}`,
          !cli ? `Sem nome do ${cat === 'inquilino' ? 'inquilino' : 'proprietário'}: completar (arquivo "${arq.nome}").` : '',
          it.dados.outraParte && !outro ? `${cat === 'inquilino' ? 'Proprietário' : 'Outra parte'}${it.donoPasta ? ' (pela pasta)' : ' no contrato'}: ${it.dados.outraParte}` : '',
          arq.pasta ? `Pasta: ${arq.pasta}` : '',
        ].filter(Boolean).join('\n');
        const { data: contrato, error: e2 } = await supabase.from('contracts').insert({
          codigo, categoria: cat, pasta: cat,
          tipo: cat === 'inquilino' || /loca[çc][ãa]o/i.test(it.motivo) ? 'locacao' : /intermedia/i.test(it.motivo) ? 'intermediacao' : 'administracao',
          status: 'ativo', status_contrato: 'em_contrato',
          cliente_id: cli?.id ?? null,
          proprietario_vinculado_id: cat === 'inquilino' ? outro?.id ?? null : null,
          inquilino_vinculado_id: cat === 'proprietario' ? outro?.id ?? null : null,
          endereco_imovel: it.dados.endereco || null,
          data_inicio: inicio, data_fim: fim, prazo_meses: it.dados.prazoMeses || null,
          data_pagamento_acordado: it.dados.diaPagamento, valor: it.dados.valor,
          arquivo_url: caminho, observacoes: obs, responsavel_cadastro_id: user?.id ?? null,
        }).select('id').single();
        if (e2) throw e2;
        await supabase.from('documents').insert({
          nome: `Contrato ${codigo} – ${it.dados.nome || arq.nome}`, tipo: 'contrato_assinado', categoria: 'contratos', status: 'ativo', pasta: 'contratos',
          cliente_id: cli?.id ?? null, contrato_id: contrato.id, endereco: it.dados.endereco || null, url: caminho,
        });
        ok++;
      } catch (e) {
        erros.push(`${it.dados.nome || 'Sem nome'} (${arq.nome}, ${faixa(it)}): ${friendlyError(e, 'erro ao salvar')}`);
      }
    }
    setProgresso({ feito: validos.length, total: validos.length, texto: '' });
    setResultado({ ok, erros, clientesNovos: novos });
    setEtapa('pronto');
    if (ok) onConcluido?.();
  };

  // ---------------------------------------------------------------- tela
  const pct = progresso.total ? Math.round((progresso.feito / progresso.total) * 100) : 0;
  return (
    <Dialog open={open} onOpenChange={(o) => { if (etapa === 'salvando' || etapa === 'lendo') return; onOpenChange(o); }}>
      <DialogContent className="max-w-4xl max-h-[92vh] overflow-y-auto [&>*]:min-w-0">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><FileStack className="h-5 w-5" />Importar vários contratos</DialogTitle>
          <DialogDescription>
            {modo !== 'misturado' && etapa !== 'escolher'
              ? `Contratos de ${modo === 'inquilinos' ? 'inquilino' : 'proprietário'} separados e prontos para salvar.`
              : 'Envie PDFs ou um ZIP com pastas. Você confere tudo antes de salvar.'}
          </DialogDescription>
        </DialogHeader>

        {etapa === 'escolher' && (
          <div className="space-y-3">
          <div>
            <p className="mb-1.5 text-sm font-medium">O que tem nesses arquivos?</p>
            <div role="radiogroup" className="grid gap-2 sm:grid-cols-3">
              {([
                ['inquilinos', 'Só contratos de inquilino', 'Cada arquivo é um contrato de locação. O nome sai do LOCATÁRIO e o proprietário do LOCADOR ou da pasta.'],
                ['proprietarios', 'Só contratos de proprietário', 'Cada arquivo é um contrato. Entra tudo como proprietário, com o nome pelo contrato ou pela pasta.'],
                ['misturado', 'Inquilinos e proprietários misturados', 'O CRM separa os contratos dentro dos PDFs e diz de quem é cada um.'],
              ] as const).map(([v, t, d]) => (
                <button key={v} type="button" role="radio" aria-checked={modo === v} onClick={() => setModo(v)}
                  className={cn('rounded-xl border p-3 text-left transition-colors', modo === v ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'hover:bg-muted/50')}>
                  <p className="text-sm font-semibold">{t}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{d}</p>
                </button>
              ))}
            </div>
          </div>
          <label
            className={cn('block cursor-pointer rounded-xl border-2 border-dashed p-10 text-center transition-colors hover:border-primary/50', arrastando && 'border-primary bg-primary/5')}
            onDragOver={(e) => { e.preventDefault(); setArrastando(true); }}
            onDragLeave={() => setArrastando(false)}
            onDrop={(e) => { e.preventDefault(); setArrastando(false); ler(Array.from(e.dataTransfer.files)); }}
          >
            <Upload className="mx-auto mb-3 h-10 w-10 text-muted-foreground" />
            <p className="font-medium">{arrastando ? 'Solte os arquivos aqui' : 'Clique ou arraste os PDFs, Words ou o ZIP para cá'}</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Pode mandar vários arquivos (PDF, Word .docx, fotos) ou um ZIP com pastas: o CRM entra em todas as pastas.
            </p>
            <input ref={entrada} type="file" accept="application/pdf,.pdf,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.zip,application/zip,application/x-zip-compressed,image/jpeg,image/png" multiple className="hidden"
              onChange={(e) => { const f = Array.from(e.target.files || []); e.target.value = ''; ler(f); }} />
          </label>
          </div>
        )}

        {(etapa === 'lendo' || etapa === 'salvando') && (
          <div className="space-y-3 py-8 text-center">
            <Loader2 className="mx-auto h-8 w-8 animate-spin text-primary" />
            <p className="font-medium">{etapa === 'lendo' ? 'Lendo os contratos…' : 'Salvando os contratos…'}</p>
            <div className="mx-auto h-2 max-w-md overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><div className="h-full bg-primary transition-[width]" style={{ width: `${pct}%` }} /></div>
            <p className="truncate text-sm text-muted-foreground">
              {progresso.texto} {progresso.total ? `(${progresso.feito} de ${progresso.total}${etapa === 'lendo' ? ' páginas' : ''})` : ''}
            </p>
          </div>
        )}

        {etapa === 'revisar' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 p-3 text-sm">
              <b>{validos.length} contrato{validos.length === 1 ? '' : 's'} para importar</b>
              <span className="text-muted-foreground">de {arquivos.length} arquivo{arquivos.length === 1 ? '' : 's'} lido{arquivos.length === 1 ? '' : 's'}:</span>
              {modo !== 'proprietarios' && <span className="rounded-full bg-blue-500/10 px-2 py-0.5 text-blue-700 dark:text-blue-300">{contagem.inq} de inquilino</span>}
              {modo !== 'inquilinos' && <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-amber-800 dark:text-amber-300">{contagem.prop} de proprietário</span>}
              {deFora.length > 0 && <span className="rounded-full bg-muted px-2 py-0.5">{deFora.length} {deFora.length === 1 ? 'ficou' : 'ficaram'} de fora</span>}
              {pendentes.length > 0 && <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-destructive">{pendentes.length} sem tipo</span>}
              {semNome.length > 0 && <span className="rounded-full bg-muted px-2 py-0.5">{semNome.length} sem nome (salvos assim mesmo)</span>}
            </div>
            {ignorados.length > 0 && (() => {
              const soWord = ignorados.filter((x) => x.tipo === 'word' && !x.temPdf);
              const wordComPdf = ignorados.filter((x) => x.tipo === 'word' && x.temPdf);
              const outros = ignorados.filter((x) => x.tipo !== 'word');
              const motivoOutro = { senha: 'PDF com senha', defeito: 'arquivo com defeito', foto: 'foto que não abriu', outro: 'tipo de arquivo que o CRM não lê', word: '' };
              return (
                <div className="space-y-1.5 rounded-lg border p-3 text-xs">
                  <p className="font-medium">Arquivos que ficaram de fora ({ignorados.length})</p>
                  {wordComPdf.length > 0 && (
                    <p className="text-muted-foreground">✓ {wordComPdf.length} arquivo{wordComPdf.length === 1 ? '' : 's'} do Word que já {wordComPdf.length === 1 ? 'tem' : 'têm'} o PDF na mesma pasta: usamos o PDF (costuma ser o assinado).</p>
                  )}
                  {soWord.length > 0 && (
                    <details open={soWord.length <= 5}>
                      <summary className="cursor-pointer text-amber-800 dark:text-amber-300">
                        {soWord.length} arquivo{soWord.length === 1 ? '' : 's'} em formato antigo do Word (.doc) ou outro editor: abra, salve como .docx ou PDF e importe de novo.
                      </summary>
                      <ul className="mt-1 max-h-32 list-disc overflow-y-auto pl-5">{soWord.map((x) => <li key={x.caminho}>{x.caminho}</li>)}</ul>
                    </details>
                  )}
                  {outros.length > 0 && (
                    <details>
                      <summary className="cursor-pointer text-muted-foreground">{outros.length} outro{outros.length === 1 ? '' : 's'} (ver quais)</summary>
                      <ul className="mt-1 max-h-32 list-disc overflow-y-auto pl-5">{outros.map((x) => <li key={x.caminho}>{x.caminho} — {motivoOutro[x.tipo]}</li>)}</ul>
                    </details>
                  )}
                </div>
              );
            })()}
            <p className="text-xs text-muted-foreground">
              {modo !== 'misturado'
                ? 'Já está tudo separado e pronto para salvar. Clique em um contrato só se quiser corrigir algo.'
                : 'Confira cada um. Se o CRM juntou dois contratos, abra "Ver páginas" e use "Começa outro contrato aqui". Se separou um contrato em dois, use "Juntar com o de cima".'}
            </p>

            {deFora.length > 0 && (() => {
              const grupos = new Map<string, Item[]>();
              for (const it of deFora) {
                const k = it.duplicadoDe ? 'Versões repetidas do mesmo contrato (ficou a assinada)'
                  : /contrato de inquilino/.test(it.fora!) ? 'Contratos de inquilino'
                  : /contrato de propriet/.test(it.fora!) ? 'Contratos de proprietário'
                  : /fotos/.test(it.fora!) ? 'Fotos (documentos)'
                  : 'Não são contratos (comprovantes, contas, documentos)';
                grupos.set(k, [...(grupos.get(k) || []), it]);
              }
              return (
                <details className="rounded-lg border p-3 text-xs">
                  <summary className="cursor-pointer font-medium">
                    Não vão ser importados ({deFora.length}): {[...grupos].map(([k, v]) => `${v.length} ${k.split(' (')[0].toLowerCase()}`).join(' · ')}
                  </summary>
                  <p className="mt-2 text-muted-foreground">Se algum for contrato de verdade, marque para incluir.</p>
                  {[...grupos].map(([k, v]) => (
                    <div key={k} className="mt-2">
                      <p className="font-semibold">{k} ({v.length})</p>
                      <ul className="mt-1 space-y-0.5">
                        {v.map((it) => {
                          const a = arquivos[it.paginas[0].arquivo];
                          return (
                            <li key={it.id}>
                              <label className="flex cursor-pointer items-start gap-2">
                                <input type="checkbox" className="mt-0.5 h-3.5 w-3.5" checked={false}
                                  onChange={() => mudar(it.id, { ignorar: false, fora: undefined, duplicadoDe: undefined })} />
                                <span className="min-w-0">
                                  <span className="break-all">{a?.pasta ? `${a.pasta}/` : ''}<b>{a?.nome}</b></span>
                                  <span className="text-muted-foreground"> — {it.duplicadoDe ? `mesmo contrato de "${it.duplicadoDe}"` : it.fora}</span>
                                </span>
                              </label>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ))}
                </details>
              );
            })()}

            <ul className="space-y-2">
              {itens.map((it, idx) => {
                const cliente = acharCliente(it.dados.nome, it.categoria);
                const arq = arquivos[it.paginas[0].arquivo];
                const falta = !it.ignorar && !it.categoria;
                if (escondido(it)) return null;
                const pasta = arq?.pasta || '';
                const anteriorVisivel = itens.slice(0, idx).reverse().find((x) => !escondido(x));
                const pastaAnterior = anteriorVisivel ? arquivos[anteriorVisivel.paginas[0].arquivo]?.pasta || '' : null;
                return (
                  <li key={it.id} className="list-none space-y-2">
                  {pasta && pasta !== pastaAnterior && (
                    <p className="flex items-center gap-1.5 pt-2 text-sm font-semibold"><FolderOpen className="h-4 w-4 text-amber-600" />{pasta}</p>
                  )}
                  {it.duplicadoDe && it.ignorar ? (
                    <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground">
                      <input type="checkbox" checked={false} onChange={() => mudar(it.id, { ignorar: false })} className="h-4 w-4" />
                      <span className="truncate">Repetido, não vai ser importado: <b>{arq?.nome}</b> (mesmo contrato de "{it.duplicadoDe}")</span>
                    </label>
                  ) : editando !== it.id ? (
                    <div className={cn('flex items-center gap-3 rounded-lg border px-3 py-2 text-sm', it.ignorar && 'opacity-50', falta && 'border-destructive/50')}>
                      <input type="checkbox" checked={!it.ignorar} onChange={(e) => mudar(it.id, { ignorar: !e.target.checked })} className="h-4 w-4 shrink-0" aria-label="Importar este contrato" />
                      <button type="button" onClick={() => setEditando(it.id)} className="grid min-w-0 flex-1 grid-cols-1 gap-x-3 text-left sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1.4fr)_auto]">
                        <span className={cn('truncate font-medium', !it.dados.nome && 'italic text-muted-foreground')}>
                          {it.dados.nome || 'Sem nome'}
                          {modo === 'misturado' && <span className="ml-1.5 text-xs font-normal text-muted-foreground">· {it.categoria ? rotulo[it.categoria] : 'sem tipo'}</span>}
                        </span>
                        <span className="truncate text-muted-foreground">{it.dados.endereco || '—'}</span>
                        <span className="whitespace-nowrap text-muted-foreground">{it.dados.valor ? `R$ ${brl(it.dados.valor)}` : ''}</span>
                        <span className="truncate text-[11px] text-muted-foreground sm:col-span-3">
                          {arq?.nome}{arq?.word ? ' (Word)' : ''}{arq?.textoDoWord ? ' · dados lidos do Word' : ''}{it.semTexto ? ' · escaneado' : ''}{it.jaImportado ? ' · já importado antes' : ''}
                        </span>
                      </button>
                      <Button type="button" size="sm" variant="ghost" className="h-7 shrink-0 px-2 text-xs" onClick={() => setEditando(it.id)}>Editar</Button>
                    </div>
                  ) : (
                  <div className={cn('rounded-xl border border-primary/40 p-3', it.ignorar && 'opacity-50', falta && 'border-destructive/50')}>
                    <div className="flex gap-3">
                      <div className="hidden w-[84px] shrink-0 sm:block">
                        <div className="aspect-[3/4] overflow-hidden rounded-md border bg-muted">
                          {it.thumb ? <img src={it.thumb} alt="" className="h-full w-full object-cover object-top" /> : <FileText className="m-auto mt-8 h-6 w-6 text-muted-foreground" />}
                        </div>
                      </div>
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <label className="flex items-center gap-2 text-sm font-semibold">
                            <input type="checkbox" checked={!it.ignorar} onChange={(e) => mudar(it.id, { ignorar: !e.target.checked })} className="h-4 w-4" />
                            Contrato {idx + 1}
                          </label>
                          <span className="truncate text-xs text-muted-foreground">{arq?.nome}{arq?.word ? '' : ` · ${faixa(it)}`}</span>
                          {arq?.word && <span className="rounded bg-blue-500/10 px-1.5 py-0.5 text-[11px] text-blue-700 dark:text-blue-300">Word</span>}
                          {arq?.textoDoWord && <span className="rounded bg-blue-500/10 px-1.5 py-0.5 text-[11px] text-blue-700 dark:text-blue-300">PDF escaneado: dados lidos do Word</span>}
                          {it.jaImportado && <span className="rounded bg-muted px-1.5 py-0.5 text-[11px]">já importado antes</span>}
                          {it.duplicadoDe && <span className="rounded bg-muted px-1.5 py-0.5 text-[11px]">repetido: mesmo contrato de "{it.duplicadoDe}"</span>}
                          {it.semTexto && <span className="flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] text-amber-800 dark:text-amber-300"><AlertTriangle className="h-3 w-3" />escaneado, preencha à mão</span>}
                        </div>

                        {modo === 'misturado' && <div className="flex flex-wrap items-center gap-2">
                          <div role="radiogroup" aria-label="Tipo do contrato" className="inline-grid grid-cols-2 gap-1 rounded-lg border bg-muted/40 p-1">
                            {(['inquilino', 'proprietario'] as Categoria[]).map((c) => (
                              <button key={c} type="button" role="radio" aria-checked={it.categoria === c}
                                onClick={() => mudar(it.id, { categoria: c })}
                                className={cn('rounded-md px-3 py-1 text-xs font-medium', it.categoria === c ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
                                {rotulo[c]}
                              </button>
                            ))}
                          </div>
                          <span className="text-[11px] text-muted-foreground">{it.motivo}</span>
                        </div>}

                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <div className="space-y-1">
                            <Label className="text-xs">{it.categoria === 'proprietario' ? 'Proprietário' : 'Inquilino'}</Label>
                            <Input value={it.dados.nome} onChange={(e) => mudarDados(it.id, { nome: e.target.value })} placeholder="Nome completo" className="h-9" />
                            {it.dados.nome.trim() && it.categoria && (
                              <p className={cn('flex items-center gap-1 text-[11px]', cliente ? 'text-green-700 dark:text-green-400' : 'text-muted-foreground')}>
                                {cliente ? <><UserCheck className="h-3 w-3" />Já cadastrado em Clientes</> : <><UserPlus className="h-3 w-3" />Vai ser cadastrado como {rotulo[it.categoria].toLowerCase()} (sem WhatsApp)</>}
                              </p>
                            )}
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs">Endereço do imóvel</Label>
                            <Input value={it.dados.endereco} onChange={(e) => mudarDados(it.id, { endereco: e.target.value })} className="h-9" />
                          </div>
                        </div>
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                          <div className="space-y-1">
                            <Label className="text-xs">Valor (R$)</Label>
                            <Input defaultValue={brl(it.dados.valor)} onBlur={(e) => mudarDados(it.id, { valor: numBR(e.target.value) })} inputMode="decimal" className="h-9" />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs">Início</Label>
                            <Input type="date" value={it.dados.dataInicio} onChange={(e) => mudarDados(it.id, { dataInicio: e.target.value })} className="h-9" />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs">Prazo (meses)</Label>
                            <Input type="number" min={1} value={it.dados.prazoMeses ?? ''} onChange={(e) => mudarDados(it.id, { prazoMeses: e.target.value ? Number(e.target.value) : null })} className="h-9" />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs">Dia do pagamento</Label>
                            <Input type="number" min={1} max={31} value={it.dados.diaPagamento ?? ''} onChange={(e) => mudarDados(it.id, { diaPagamento: e.target.value ? Number(e.target.value) : null })} className="h-9" />
                          </div>
                        </div>
                        {it.dados.outraParte && (
                          <p className="text-[11px] text-muted-foreground">
                            {it.categoria === 'inquilino' ? 'Proprietário' : 'Outra parte'}{it.donoPasta ? ' (pela pasta)' : ' no contrato'}: <b>{it.dados.outraParte}</b>
                          </p>
                        )}

                        <div className="flex flex-wrap gap-1">
                          <Button type="button" size="sm" className="h-7 px-3 text-xs" onClick={() => { setEditando(null); setAberto(null); }}>Pronto</Button>
                          {!arq?.word && <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setAberto(aberto === it.id ? null : it.id)}>
                            {aberto === it.id ? <ChevronUp className="mr-1 h-3.5 w-3.5" /> : <ChevronDown className="mr-1 h-3.5 w-3.5" />}Ver páginas ({it.paginas.length})
                          </Button>}
                          {idx > 0 && itens[idx - 1].paginas[0].arquivo === it.paginas[0].arquivo && (
                            <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => juntarComAnterior(idx)}>
                              <Merge className="mr-1 h-3.5 w-3.5" />Juntar com o de cima
                            </Button>
                          )}
                        </div>

                        {aberto === it.id && (
                          <div className="flex gap-2 overflow-x-auto pb-1">
                            {it.paginas.map((p, pos) => {
                              const src = miniPaginas[`${p.arquivo}:${p.pagina}`];
                              return (
                                <div key={p.pagina} className="w-[96px] shrink-0 space-y-1">
                                  <div className="aspect-[3/4] overflow-hidden rounded border bg-muted">
                                    {src ? <img src={src} alt={`Página ${p.pagina + 1}`} className="h-full w-full object-cover object-top" /> : <Loader2 className="m-auto mt-8 h-4 w-4 animate-spin text-muted-foreground" />}
                                  </div>
                                  <p className="text-center text-[10px] text-muted-foreground">pág. {p.pagina + 1}</p>
                                  {pos > 0 && (
                                    <Button type="button" size="sm" variant="outline" className="h-auto w-full whitespace-normal px-1 py-1 text-[10px] leading-tight" onClick={() => dividirEm(idx, pos)}>
                                      <Scissors className="mr-1 h-3 w-3 shrink-0" />Começa outro contrato aqui
                                    </Button>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                  )}
                  </li>
                );
              })}
            </ul>

            <div className="sticky -bottom-6 -mx-6 -mb-6 flex flex-wrap items-center justify-between gap-2 border-t bg-background px-6 py-3">
              <Button type="button" variant="ghost" onClick={() => { setEtapa('escolher'); setItens([]); }}>
                <Trash2 className="mr-1 h-4 w-4" />Trocar arquivos
              </Button>
              <Button type="button" onClick={salvar} disabled={!validos.length}>
                Salvar {validos.length} contrato{validos.length === 1 ? '' : 's'}
              </Button>
            </div>
          </div>
        )}

        {etapa === 'pronto' && (
          <div className="space-y-4 py-4">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="h-6 w-6 shrink-0 text-green-600" />
              <div>
                <p className="font-semibold">{resultado.ok} contrato{resultado.ok === 1 ? '' : 's'} importado{resultado.ok === 1 ? '' : 's'}</p>
                <p className="text-sm text-muted-foreground">
                  Já estão nas abas Inquilino e Proprietário, cada um com o seu PDF.
                  {resultado.clientesNovos > 0 && ` ${resultado.clientesNovos} cliente${resultado.clientesNovos === 1 ? '' : 's'} novo${resultado.clientesNovos === 1 ? '' : 's'} cadastrado${resultado.clientesNovos === 1 ? '' : 's'} só com o nome: complete o WhatsApp em Clientes.`}
                </p>
              </div>
            </div>
            {resultado.erros.length > 0 && (
              <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
                <p className="mb-1 font-semibold text-destructive">{resultado.erros.length} não foram salvos:</p>
                <ul className="list-disc space-y-0.5 pl-5 text-xs">{resultado.erros.map((e) => <li key={e}>{e}</li>)}</ul>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => { setEtapa('escolher'); setItens([]); setArquivos([]); }}>Importar mais</Button>
              <Button type="button" onClick={() => onOpenChange(false)}>Concluir</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};
