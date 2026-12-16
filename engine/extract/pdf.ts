import type { DocumentText, TextSegment } from './types';

interface PdfTextItem {
  str: string;
  hasEOL?: boolean;
  transform?: number[];
  width?: number;
}

// The legacy build runs under Node (the Electron main process) as well as in browsers.
async function loadPdfjs() {
  return import('pdfjs-dist/legacy/build/pdf.mjs');
}

/** Extracts the text layer page by page. No OCR. */
export async function extractPdf(name: string, bytes: Uint8Array): Promise<DocumentText> {
  const pdfjs = await loadPdfjs();
  // PDF.js may transfer (detach) the buffer it is given, so give it a copy.
  const data = new Uint8Array(bytes);
  const task = pdfjs.getDocument({ data, disableFontFace: true, useSystemFonts: false, verbosity: 0 });
  const pdf = await task.promise;
  const segments: TextSegment[] = [];
  let text = '';
  try {
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const content = await page.getTextContent();
      const pageText = joinItems(content.items as PdfTextItem[]);
      if (text) text += '\n\n';
      const start = text.length;
      text += pageText;
      segments.push({ start, end: text.length + 2, label: `p. ${p}` });
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
  return { name, kind: 'pdf', text, segments };
}

/** Rebuilds lines from positioned text items, adding spaces and line breaks PDF.js leaves implicit. */
export function joinItems(items: PdfTextItem[]): string {
  let out = '';
  let prev: PdfTextItem | undefined;
  for (const item of items) {
    if (typeof item.str !== 'string') continue;
    if (prev && !prev.hasEOL && item.str) {
      const px = prev.transform?.[4];
      const py = prev.transform?.[5];
      const x = item.transform?.[4];
      const y = item.transform?.[5];
      if (py !== undefined && y !== undefined && Math.abs(py - y) > 2) {
        if (!out.endsWith('\n')) out += '\n';
      } else if (px !== undefined && x !== undefined && prev.width !== undefined) {
        const gap = x - (px + prev.width);
        if (gap > 1 && !out.endsWith(' ') && !item.str.startsWith(' ')) out += ' ';
      }
    }
    out += item.str;
    if (item.hasEOL) out += '\n';
    prev = item;
  }
  return out.replace(/[ \t]+\n/g, '\n').trim();
}
