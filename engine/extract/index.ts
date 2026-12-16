import { extractDocx } from './docx';
import { extractPdf } from './pdf';
import type { DocumentText } from './types';

export type { DocumentText, TextSegment } from './types';

export class ExtractionError extends Error {
  readonly code: 'scanned_pdf' | 'unsupported_type' | 'unreadable' | 'empty';
  readonly fileName: string;
  constructor(code: ExtractionError['code'], fileName: string, message: string) {
    super(message);
    this.name = 'ExtractionError';
    this.code = code;
    this.fileName = fileName;
  }
}

export const ACCEPTED_EXTENSIONS = ['.pdf', '.docx'] as const;

export function kindOf(name: string): 'pdf' | 'docx' | undefined {
  const lower = name.toLowerCase();
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.docx')) return 'docx';
  return undefined;
}

/** Extracts text locally from one uploaded file. Bytes in, text out; nothing leaves the device. */
export async function extractDocument(name: string, bytes: Uint8Array): Promise<DocumentText> {
  const kind = kindOf(name);
  if (!kind) {
    throw new ExtractionError('unsupported_type', name, `${name} is not a PDF or Word (.docx) file.`);
  }
  let doc: DocumentText;
  try {
    doc = kind === 'pdf' ? await extractPdf(name, bytes) : await extractDocx(name, bytes);
  } catch (e) {
    if (e instanceof ExtractionError) throw e;
    throw new ExtractionError('unreadable', name, `${name} could not be read: ${(e as Error).message}`);
  }
  const visible = doc.text.replace(/\s+/g, '').length;
  if (kind === 'pdf') {
    const pages = Math.max(1, doc.segments.length);
    // No text layer: a scanned document. OCR is not part of this release.
    if (visible < 50 || visible / pages < 20) {
      throw new ExtractionError(
        'scanned_pdf',
        name,
        `${name} appears to be a scanned document with no text layer. Scanned documents are not supported in this release.`,
      );
    }
  } else if (visible === 0) {
    throw new ExtractionError('empty', name, `${name} contains no text.`);
  }
  return doc;
}

/**
 * Joins documents into one labeled block, as the Contracts flow's "Join Documents" node does.
 * Each document is introduced by a "=== FILE: name ===" heading.
 */
export function joinDocuments(docs: DocumentText[]): string {
  return docs
    .filter((d) => d.text.trim())
    .map((d) => `=== FILE: ${d.name} ===\n${d.text.trim()}`)
    .join('\n\n');
}
