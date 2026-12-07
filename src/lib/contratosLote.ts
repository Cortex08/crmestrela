/**
 * Importação de vários contratos de uma vez (um ou mais PDFs com vários contratos dentro).
 *
 * Aqui fica só a "inteligência" de leitura do texto, sem tela e sem banco:
 *   - onde começa cada contrato (pela página);
 *   - se é contrato de INQUILINO (locação: locador x locatário) ou de PROPRIETÁRIO
 *     (administração/intermediação: proprietário x imobiliária);
 *   - os dados que dá para puxar do texto (nome, endereço, valor, início, prazo, dia de pagamento).
 * Tudo é uma sugestão: a tela de revisão deixa a pessoa corrigir antes de salvar.
 */

export type Categoria = 'inquilino' | 'proprietario';

export interface Pagina {
  arquivo: number; // índice do arquivo enviado
  pagina: number; // 0-based dentro do arquivo
  texto: string;
}

export interface DadosContrato {
  nome: string;
  outraParte: string; // inquilino: o locador (proprietário); proprietário: o inquilino, se aparecer
  cpf: string;
  endereco: string;
  valor: number | null;
  dataInicio: string; // yyyy-mm-dd
  prazoMeses: number | null;
  diaPagamento: number | null;
}

export interface Grupo {
  paginas: Pagina[];
  categoria: Categoria | null;
  motivo: string; // por que foi classificado assim (mostrado na revisão)
  dados: DadosContrato;
  semTexto: boolean; // PDF escaneado (imagem): não dá para ler, a pessoa preenche
}

// ---------------------------------------------------------------- utilidades
export const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');
const norm = (s: string) => semAcento(s).toUpperCase().replace(/\s+/g, ' ');
const limparNome = (s: string) =>
  s.replace(/\s+/g, ' ').replace(/^[\s:–\-"“]+|[\s,;.\-–"”]+$/g, '').trim()
    // nomes vêm muitas vezes em caixa alta: deixa "Maria da Silva"
    .toLowerCase().replace(/(^|\s)(\p{L})/gu, (_, a, b) => a + b.toUpperCase())
    .replace(/\s(Da|De|Do|Das|Dos|E)\s/g, (m) => m.toLowerCase());

const MESES: Record<string, number> = {
  JANEIRO: 1, FEVEREIRO: 2, MARCO: 3, ABRIL: 4, MAIO: 5, JUNHO: 6, JULHO: 7, AGOSTO: 8, SETEMBRO: 9, OUTUBRO: 10, NOVEMBRO: 11, DEZEMBRO: 12,
};
const NUM_EXTENSO: Record<string, number> = {
  UM: 1, DOIS: 2, TRES: 3, QUATRO: 4, CINCO: 5, SEIS: 6, SETE: 7, OITO: 8, NOVE: 9, DEZ: 10, ONZE: 11, DOZE: 12,
  DEZOITO: 18, VINTE: 20, 'VINTE E QUATRO': 24, TRINTA: 30, 'TRINTA E SEIS': 36, 'QUARENTA E OITO': 48, SESSENTA: 60,
};

const dataISO = (d: number, m: number, a: number) => {
  if (a < 100) a += 2000;
  if (!d || !m || m > 12 || d > 31 || a < 1990 || a > 2100) return '';
  return `${a}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

const valorBR = (s: string) => {
  const n = Number(s.replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
};

// ---------------------------------------------------------------- início de contrato
const TITULO = /(CONTRATO|INSTRUMENTO)\s+(PARTICULAR\s+)?(DE\s+)?(LOCACAO|ADMINISTRACAO|PRESTACAO\s+DE\s+SERVICOS?\s+DE\s+ADMINISTRACAO|INTERMEDIACAO|CAPTACAO|AUTORIZACAO)|CONTRATO\s+DE\s+ARRENDAMENTO|TERMO\s+DE\s+ADMINISTRACAO/;
// qualificação das partes: "LOCADOR: Fulano", "PROPRIETÁRIO(A) - Fulano", "Pelo presente instrumento"...
// (a linha de assinatura "____ LOCADOR ____ LOCATÁRIO" não conta: não tem dois-pontos nem nome depois)
const QUALIFICACAO = /(LOCADOR|LOCATARI|PROPRIETARI|CONTRATANTE|CONTRATAD|OUTORGANTE)[A-Z]*\s*(\([A-Z]+\))?\s*[:\-–]\s*[A-Z]{2}|PELO PRESENTE INSTRUMENTO|DE UM LADO|AS PARTES ABAIXO|QUALIFICACAO DAS PARTES/;
const PRIMEIRA = /(CLAUSULA\s+(PRIMEIRA|1A|1\.?\s|I\s*[-–:.])|DO OBJETO)/;

/** Pontua se esta página parece a primeira página de um contrato */
export const pareceInicio = (texto: string): boolean => {
  const t = norm(texto);
  if (t.length < 40) return false;
  const topo = t.slice(0, 700);
  if (!TITULO.test(topo)) return false;
  // o título sozinho pode ser um cabeçalho repetido em toda página: exige a qualificação das partes
  // ou a primeira cláusula na mesma página
  return QUALIFICACAO.test(t.slice(0, 2500)) || PRIMEIRA.test(t);
};

// ---------------------------------------------------------------- classificação
export const classificar = (texto: string): { categoria: Categoria | null; motivo: string } => {
  const t = norm(texto);
  const topo = t.slice(0, 900);
  const conta = (re: RegExp) => (t.match(re) || []).length;

  if (/(CONTRATO|INSTRUMENTO)\s+(PARTICULAR\s+)?(DE\s+)?LOCACAO|CONTRATO\s+DE\s+ARRENDAMENTO/.test(topo))
    return { categoria: 'inquilino', motivo: 'Título: contrato de locação' };
  const tit = topo.match(/(CONTRATO|INSTRUMENTO|TERMO)\s+(PARTICULAR\s+)?(DE\s+)?(ADMINISTRACAO|PRESTACAO\s+DE\s+SERVICOS?\s+DE\s+ADMINISTRACAO|INTERMEDIACAO|CAPTACAO|AUTORIZACAO)/);
  if (tit) {
    const qual = /INTERMEDIACAO/.test(tit[0]) ? 'intermediação' : /CAPTACAO/.test(tit[0]) ? 'captação' : /AUTORIZACAO/.test(tit[0]) ? 'autorização' : 'administração';
    return { categoria: 'proprietario', motivo: `Título: contrato de ${qual}` };
  }

  const loc = conta(/LOCATARI[OA]|INQUILIN[OA]|FIADOR/g);
  const adm = conta(/ADMINISTRACAO|ADMINISTRADORA|MANDAT|REPASSE|TAXA DE ADMINISTRACAO|OUTORGANTE/g);
  if (loc >= 2 && loc > adm) return { categoria: 'inquilino', motivo: `Fala de locatário/fiador (${loc}x)` };
  if (adm >= 2 && adm >= loc) return { categoria: 'proprietario', motivo: `Fala de administração/repasse (${adm}x)` };
  return { categoria: null, motivo: 'Não deu para identificar pelo texto' };
};

// ---------------------------------------------------------------- dados
const FIM_NOME = '(?=,|\\s+(?:brasileir|portador|inscrit|residente|domiciliad|solteir|casad|divorciad|viuv|maior|RG|R\\.G|CPF|C\\.P\\.F|CNPJ|nacionalidade|estado civil|profiss)|\\n|$)';
// texto que vem depois de "LOCADOR:" mas não é nome de pessoa ("representado pela administradora...")
const NAO_E_NOME = /\b(representad|administrador|imobili[aá]ri|estrela de davi|ltda|eireli|me\b|s\/?a\b|conforme|procura[cç]|abaixo|qualificad|assinad|identificad|denominad|neste ato|empresa)/i;
export const pareceNomeDePessoa = (n: string) => !!n && n.split(/\s+/).length >= 2 && !NAO_E_NOME.test(n);
const soPessoa = (n: string) => (pareceNomeDePessoa(n) ? n : '');

const nomeDepoisDoRotulo = (t: string, rotulos: string) => {
  const re = new RegExp(`(?:${rotulos})\\s*(?:\\(A\\)|\\(ES\\)|\\(S\\))?\\s*[:\\-–]\\s*(?:Sr\\.?\\s*|Sra\\.?\\s*)?([A-Za-zÀ-ÿ'.\\s]{5,90}?)${FIM_NOME}`, 'i');
  const m = t.match(re);
  return m ? soPessoa(limparNome(m[1])) : '';
};
// "FULANO DE TAL, brasileiro, ..., doravante denominado LOCATÁRIO": pega o nome mais próximo ANTES do rótulo
const nomeAntesDoRotulo = (t: string, rotulos: string) => {
  const re = new RegExp(`(?:doravante|daqui por diante|simplesmente)[\\s\\S]{0,60}?(?:${rotulos})`, 'gi');
  for (const m of t.matchAll(re)) {
    const janela = t.slice(Math.max(0, (m.index ?? 0) - 450), m.index);
    const nomes = [...janela.matchAll(/([A-ZÀ-Ú][A-ZÀ-Ú'.]+(?:\s+[A-ZÀ-Ú'.]+){1,7})\s*,/g)];
    const n = nomes.length ? soPessoa(limparNome(nomes[nomes.length - 1][1])) : '';
    if (n) return n;
  }
  return '';
};

const ROT_INQ = 'LOCAT[ÁA]RI[OA]S?|INQUILIN[OA]S?';
const ROT_LOCADOR = 'LOCADOR(?:A|ES)?|PROPRIET[ÁA]RI[OA]S?';
const ROT_PROP = 'PROPRIET[ÁA]RI[OA]S?|CONTRATANTES?|OUTORGANTES?|LOCADOR(?:A|ES)?';

export const extrairDados = (texto: string, categoria: Categoria | null): DadosContrato => {
  const t = texto.replace(/\r/g, '');
  const T = norm(t);

  const inq = nomeDepoisDoRotulo(t, ROT_INQ) || nomeAntesDoRotulo(t, 'LOCAT[ÁA]RI|INQUILIN');
  const locador = nomeDepoisDoRotulo(t, ROT_LOCADOR) || nomeAntesDoRotulo(t, 'LOCADOR|PROPRIET');
  const prop = nomeDepoisDoRotulo(t, ROT_PROP) || nomeAntesDoRotulo(t, 'PROPRIET|CONTRATANTE|OUTORGANTE|LOCADOR');

  const nome = categoria === 'proprietario' ? prop : categoria === 'inquilino' ? inq : inq || prop;
  const outraParte = categoria === 'inquilino' ? locador : categoria === 'proprietario' ? (inq || '') : '';

  // CPF da pessoa principal: o primeiro CPF depois do nome dela
  let cpf = '';
  if (nome) {
    const i = norm(t).indexOf(norm(nome).slice(0, 12));
    const depois = i >= 0 ? t.slice(i, i + 700) : t;
    cpf = (depois.match(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/) || [''])[0];
  }

  // endereço do imóvel: "situado à Rua X, nº 87, Bairro" / "imóvel localizado na Avenida ..."
  const corrido = t.replace(/\s+/g, ' ');
  // o endereço da imobiliária ("Rua X, 33, inscrita no CNPJ...") não é o do imóvel
  const daEmpresa = (e: string) => /CNPJ|inscrit|neste ato|represent/i.test(e);
  const end = [...corrido.matchAll(new RegExp(/(?:situad[oa]|localizad[oa]|sito|sita|imóvel\s+(?:da|na|à|a))\s*(?:na|no|à|a|em)?\s*((?:Rua|R\.|Avenida|Av\.?|Estrada|Travessa|Alameda|Praça|Viela|Largo)\s+[^\n;]{3,120}?)(?=\s*(?:,?\s*[-–]?\s*CEP|;|(?<!\b(?:Jd|Jard|Vl|Pq|Av|R|Res|Cj|Lt|Qd|N|Nº|Sta|Sto|Dr|Prof|Est|Tv|Al))\.\s|$|,?\s*(?:S[ãa]o Paulo|SP)\b|\s+CL[ÁA]USULA))/i.source, 'gi')), ...corrido.matchAll(new RegExp(/((?:Rua|Avenida|Av\.|Estrada|Travessa|Alameda)\s+[A-ZÀ-Úa-zà-ú' ]{3,60},?\s*(?:n[ºo°.]*\s*)?\d{1,5}[^\n;]{0,60})/.source, 'g'))]
    .find((m) => !daEmpresa(m[1]));
  const endereco = end ? end[1].replace(/\s+/g, ' ').replace(/[,.\s]+$/, '').trim() : '';

  // valor do aluguel (ou da taxa, no de administração): o primeiro R$ perto de "aluguel"/"valor mensal"
  let valor: number | null = null;
  const perto = T.match(/(?:ALUGUEL|ALUGUER|VALOR\s+MENSAL|MENSALIDADE|LOCACAO\s+MENSAL)[^R]{0,120}R\$\s*([\d.]+,\d{2}|[\d.]+)/);
  if (perto) valor = valorBR(perto[1]);
  if (valor === null) { const q = T.match(/R\$\s*([\d.]+,\d{2})/); if (q) valor = valorBR(q[1]); }

  // início: "início em 01/12/2025" / "a partir de 1º de dezembro de 2025"
  let dataInicio = '';
  const ini = T.match(/(?:INICIO|INICIANDO|INICIAR|A PARTIR DE|COMECA|VIGENCIA)[^0-9]{0,40}(\d{1,2})[º°O]?\s*[/.-]\s*(\d{1,2})\s*[/.-]\s*(\d{2,4})/)
    || T.match(/(?:INICIO|INICIANDO|INICIAR|A PARTIR DE|COMECA|VIGENCIA)[^0-9]{0,40}(\d{1,2})[º°O]?\s+DE\s+([A-Z]+)\s+DE\s+(\d{4})/);
  if (ini) {
    const mes = /^\d+$/.test(ini[2]) ? Number(ini[2]) : MESES[ini[2]] || 0;
    dataInicio = dataISO(Number(ini[1]), mes, Number(ini[3]));
  }

  // prazo: "prazo de 30 (trinta) meses" / "pelo prazo de doze meses"
  let prazoMeses: number | null = null;
  const pz = T.match(/PRAZO\s+(?:E\s+)?(?:DE\s+|DETERMINADO\s+DE\s+)?(?:VIGENCIA\s+DE\s+|LOCACAO\s+(?:E\s+)?DE\s+)?(\d{1,3})\s*(?:\([^)]*\))?\s*MESES/)
    || T.match(/(\d{1,3})\s*\([A-Z ]+\)\s*MESES/);
  if (pz) prazoMeses = Number(pz[1]);
  else {
    const ext = T.match(/PRAZO\s+(?:E\s+)?(?:DE\s+)?(?:VIGENCIA\s+DE\s+)?([A-Z ]{2,20}?)\s+MESES/);
    if (ext && NUM_EXTENSO[ext[1].trim()]) prazoMeses = NUM_EXTENSO[ext[1].trim()];
  }
  if (prazoMeses !== null && (prazoMeses < 1 || prazoMeses > 360)) prazoMeses = null;

  // dia de pagamento: "todo dia 10" / "até o dia 05 de cada mês"
  let diaPagamento: number | null = null;
  const dp = T.match(/(?:TODO\s+DIA|ATE\s+O\s+DIA|NO\s+DIA|VENCIMENTO\s+(?:NO\s+|TODO\s+)?(?:DIA\s+)?)\s*(\d{1,2})\b[^.]{0,40}(?:DE\s+CADA\s+MES|MENSAL|DO\s+MES)?/);
  if (dp) { const d = Number(dp[1]); if (d >= 1 && d <= 31) diaPagamento = d; }

  return { nome, outraParte, cpf, endereco, valor, dataInicio, prazoMeses, diaPagamento };
};

// ---------------------------------------------------------------- agrupar páginas em contratos
export const agrupar = (paginas: Pagina[]): Grupo[] => {
  const grupos: Pagina[][] = [];
  for (const p of paginas) {
    const atual = grupos[grupos.length - 1];
    const novoArquivo = !atual || atual[0].arquivo !== p.arquivo;
    if (novoArquivo || pareceInicio(p.texto)) grupos.push([p]);
    else atual.push(p);
  }
  return grupos.map(montarGrupo);
};

export const montarGrupo = (paginas: Pagina[]): Grupo => {
  const texto = paginas.map((p) => p.texto).join('\n');
  const semTexto = texto.replace(/\s/g, '').length < 80;
  const { categoria, motivo } = semTexto ? { categoria: null, motivo: 'PDF escaneado (imagem): escolha o tipo' } : classificar(texto);
  return { paginas, categoria, motivo, dados: extrairDados(texto, categoria), semTexto };
};

/** chave para comparar nomes ("MARIA  DA SILVA" == "Maria da Silva") */
export const chaveNome = (s: string) => semAcento(s).toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------- é contrato?
/**
 * O texto tem cara de contrato? (cláusulas, ou as partes de um contrato de locação/administração).
 * Comprovante de endereço, conta de água/luz, RG e recibo não passam.
 */
export const pareceContrato = (texto: string) => {
  const t = norm(texto);
  if (t.replace(/\s/g, '').length < 300) return false;
  if (/CLAUSULA/.test(t)) return true;
  const partes = /(LOCADOR|PROPRIETARI|CONTRATANTE|OUTORGANTE)/.test(t) && /(LOCATARI|CONTRATAD|ADMINISTRADORA|OUTORGAD|INQUILIN)/.test(t);
  return partes && /(CONTRATO|INSTRUMENTO PARTICULAR|TERMO DE)/.test(t);
};

/** nome de arquivo que é claramente outro documento (não contrato) */
export const DOCUMENTO_NAO_CONTRATO = /(comprovante|\bconta\b|sabesp|\benel\b|\bluz\b|\bagua\b|água|identidade|\brg\b|\bcpf\b|\bcnh\b|certid|boleto|recibo|extrato|holerite|iptu|matr[ií]cula|escritura|procura[çc][ãa]o|\bdoc-\d{6,}|whatsapp image|img[-_]\d|screenshot|captura de tela|vistoria|laudo)/i;

/** palavras do texto, para comparar se dois arquivos são o mesmo contrato */
export const palavras = (texto: string) => new Set(norm(texto).split(/[^A-Z0-9]+/).filter((w) => w.length >= 4));
export const parecido = (a: Set<string>, b: Set<string>) => {
  if (!a.size || !b.size) return 0;
  let comum = 0;
  for (const w of a) if (b.has(w)) comum++;
  return comum / (a.size + b.size - comum);
};
