/**
 * Lê o texto de um arquivo do Word (.docx) no navegador, sem programa extra:
 * o .docx é um ZIP com o texto em "word/document.xml". Pega parágrafo por parágrafo
 * (inclusive os de dentro de tabelas), na ordem em que aparecem no documento.
 * O .doc antigo (Word 97-2003) não é ZIP e não dá para ler assim.
 */
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

export async function textoDoWord(bytes: ArrayBuffer): Promise<string> {
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file('word/document.xml')?.async('string');
  if (!xml) throw new Error('Arquivo do Word sem texto');
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const linhas: string[] = [];
  const paragrafos = doc.getElementsByTagNameNS(W, 'p');
  for (let i = 0; i < paragrafos.length; i++) {
    let linha = '';
    const andar = (n: Node) => {
      for (let k = 0; k < n.childNodes.length; k++) {
        const c = n.childNodes[k] as Element;
        if (c.namespaceURI === W) {
          if (c.localName === 't') linha += c.textContent ?? '';
          else if (c.localName === 'tab') linha += '\t';
          else if (c.localName === 'br' || c.localName === 'cr') linha += '\n';
          else if (c.localName === 'p') continue; // parágrafo dentro de parágrafo (caixa de texto) já entra na lista
          else andar(c);
        } else if (c.childNodes?.length) andar(c);
      }
    };
    andar(paragrafos[i]);
    linhas.push(linha);
  }
  return linhas.join('\n').replace(/\n{3,}/g, '\n\n');
}

export const MIME_DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
