// Quote verification. A quote counts as found only on an exact match after normalizing
// whitespace, quotation marks, dashes, letter case and words hyphenated across line breaks.
// There is deliberately no fuzzy or similarity matching.

import { locate, type DocumentText } from './extract/types';

export interface EvidenceQuote {
  ref: string;
  document: string;
  quote: string;
}

export interface QuoteCheck extends EvidenceQuote {
  status: 'verified' | 'not_found';
  /** Page ("p. 3") for a PDF, nearest heading or paragraph number for Word. Empty when not found. */
  location: string;
  /** The document the quote was found in (the named one, matched by file name). */
  matchedDocument?: string;
}

const SINGLE_QUOTES = /[‘’‚‛′`´]/;
const DOUBLE_QUOTES = /[“”„‟″«»]/;
const DASHES = /[‐‑‒–—―−﹘﹣－]/;
const HYPHENS = /[-‐‑­]/;
const LETTER = /\p{L}/u;

export interface Normalized {
  text: string;
  /** map[i] is the offset in the original string of normalized character i. */
  map: number[];
}

/**
 * Normalizes text for matching. `mode` decides what happens to a word hyphenated across a
 * line break: "join" removes the hyphen (imple-\nmentation -> implementation), "keep" keeps it
 * (third-\nparty -> third-party). Both are tried, because a line-end hyphen can be either.
 */
export function normalizeForMatch(input: string, mode: 'join' | 'keep' = 'join'): Normalized {
  const chars = Array.from(input);
  // Offsets in UTF-16 units, so map values index the original JS string.
  const offsets: number[] = [];
  let o = 0;
  for (const c of chars) {
    offsets.push(o);
    o += c.length;
  }
  let text = '';
  const map: number[] = [];
  const push = (s: string, at: number) => {
    for (const ch of s) {
      text += ch;
      map.push(at);
    }
  };
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i] as string;
    const at = offsets[i] as number;
    if (HYPHENS.test(c) && i > 0 && LETTER.test(chars[i - 1] as string)) {
      // Look ahead for [spaces] newline [spaces] letter.
      let j = i + 1;
      while (j < chars.length && (chars[j] === ' ' || chars[j] === '\t')) j++;
      let sawNewline = false;
      if (chars[j] === '\r') j++;
      if (chars[j] === '\n') {
        sawNewline = true;
        j++;
      }
      while (j < chars.length && (chars[j] === ' ' || chars[j] === '\t')) j++;
      if (sawNewline && j < chars.length && LETTER.test(chars[j] as string)) {
        if (mode === 'keep') push('-', at);
        i = j - 1;
        continue;
      }
    }
    if (/\s/u.test(c)) {
      if (text.length && !text.endsWith(' ')) push(' ', at);
      continue;
    }
    if (c === '­') continue; // soft hyphen inside a word
    if (SINGLE_QUOTES.test(c)) {
      push("'", at);
      continue;
    }
    if (DOUBLE_QUOTES.test(c)) {
      push('"', at);
      continue;
    }
    if (DASHES.test(c)) {
      push('-', at);
      continue;
    }
    push(c.toLowerCase(), at);
  }
  if (text.endsWith(' ')) {
    text = text.slice(0, -1);
    map.pop();
  }
  return { text, map };
}

/** Finds the document a quote names, by file name: exact, then case-insensitive, then without extension. */
export function findNamedDocument(docs: DocumentText[], name: string): DocumentText | undefined {
  const n = name.trim();
  const stem = (s: string) => s.toLowerCase().replace(/\.(pdf|docx)$/i, '').trim();
  return (
    docs.find((d) => d.name === n) ??
    docs.find((d) => d.name.toLowerCase() === n.toLowerCase()) ??
    docs.find((d) => stem(d.name) === stem(n))
  );
}

/** Returns the offset in doc.text where the quote starts, or -1. */
export function findQuote(doc: DocumentText, quote: string): number {
  const q = quote.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '');
  if (!q.trim()) return -1;
  const quoteForms = new Set([normalizeForMatch(q, 'join').text, normalizeForMatch(q, 'keep').text]);
  for (const mode of ['join', 'keep'] as const) {
    const n = normalizeForMatch(doc.text, mode);
    for (const form of quoteForms) {
      if (!form) continue;
      const idx = n.text.indexOf(form);
      if (idx >= 0) return n.map[idx] ?? 0;
    }
  }
  return -1;
}

export function checkQuotes(docs: DocumentText[], quotes: EvidenceQuote[]): QuoteCheck[] {
  return quotes.map((q) => {
    const doc = findNamedDocument(docs, q.document);
    if (!doc) return { ...q, status: 'not_found', location: '' };
    const at = findQuote(doc, q.quote);
    if (at < 0) return { ...q, status: 'not_found', location: '' };
    return { ...q, status: 'verified', location: locate(doc, at), matchedDocument: doc.name };
  });
}

export function wordCount(s: string): number {
  return s.trim().split(/\s+/).filter(Boolean).length;
}
