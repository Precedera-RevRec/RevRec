import mammoth from 'mammoth';
import type { DocumentText, TextSegment } from './types';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decode(s: string): string {
  return s
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    });
}

// "3.2", "3.2.1", "12.", "§ 4", "Section 5.1", "Article IV", "(a)" at the start of a paragraph.
const PARA_NUMBER = /^\s*((?:Section|Article|Clause)\s+[0-9IVXLC]+(?:\.[0-9]+)*|§\s*[0-9]+(?:\.[0-9]+)*|[0-9]+(?:\.[0-9]+)+\.?|[0-9]+\.)(?=\s|$)/i;

interface Block {
  tag: string;
  text: string;
}

/** Splits mammoth's HTML into block-level elements, innermost first for nested tables. */
export function htmlBlocks(html: string): Block[] {
  const blocks: Block[] = [];
  const re = /<(h[1-6]|p|li)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const text = decode(m[2] ?? '').replace(/\s+/g, ' ').trim();
    if (text) blocks.push({ tag: (m[1] ?? 'p').toLowerCase(), text });
  }
  return blocks;
}

/** Extracts paragraphs and records the nearest heading or paragraph number for each. */
export async function extractDocx(name: string, bytes: Uint8Array): Promise<DocumentText> {
  const copy = new Uint8Array(bytes);
  // Node's mammoth reads `buffer`; the browser build reads `arrayBuffer`.
  const input = { buffer: copy, arrayBuffer: copy.buffer } as unknown as Parameters<typeof mammoth.convertToHtml>[0];
  const result = await mammoth.convertToHtml(input);
  return docxFromBlocks(name, htmlBlocks(result.value));
}

export function docxFromBlocks(name: string, blocks: Block[]): DocumentText {
  const segments: TextSegment[] = [];
  let text = '';
  let heading = '';
  let number = '';
  for (const b of blocks) {
    const isHeading = b.tag.startsWith('h');
    if (isHeading) {
      heading = b.text.length > 80 ? `${b.text.slice(0, 77)}...` : b.text;
      number = '';
    } else {
      const num = PARA_NUMBER.exec(b.text)?.[1];
      if (num) number = num.replace(/\.$/, '');
    }
    if (text) text += '\n\n';
    const start = text.length;
    text += b.text;
    let label: string;
    if (isHeading) label = heading;
    else if (number && heading) label = `${heading}, ${number}`;
    else if (number) label = /^\d/.test(number) ? `Section ${number}` : number;
    else label = heading || 'Opening text';
    segments.push({ start, end: text.length + 2, label });
  }
  return { name, kind: 'docx', text, segments };
}
