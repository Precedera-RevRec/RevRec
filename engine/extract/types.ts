export interface TextSegment {
  /** Offsets into DocumentText.text, end exclusive. */
  start: number;
  end: number;
  /** Where a quote in this span is: "p. 3" for a PDF, the nearest heading or paragraph number for Word. */
  label: string;
}

export interface DocumentText {
  name: string;
  kind: 'pdf' | 'docx';
  text: string;
  segments: TextSegment[];
}

export function locate(doc: DocumentText, offset: number): string {
  for (const s of doc.segments) {
    if (offset >= s.start && offset < s.end) return s.label;
  }
  const last = doc.segments[doc.segments.length - 1];
  return last && offset >= last.start ? last.label : '';
}
