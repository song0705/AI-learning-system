import type { BookSummary, SubjectDirectory } from '../types';
import { normalizeSubject } from './taxonomy.ts';

export const LOCATION_KEY = 'study.layout.lastLocation';

export function resolveLocation(raw: string | null, subjects: SubjectDirectory[], books: BookSummary[]) {
  if (!raw) return null;
  let saved;
  try {
    saved = JSON.parse(raw);
  } catch {
    return null;
  }
  const subject = subjects.find(s => s.name === saved?.subject);
  if (!subject) return null;
  const book = books.find(b => b.slug === saved.slug && normalizeSubject(b.subject) === subject.name);
  const chapter = book?.chapters.find(c => c.chapter_id === saved.chapterId);
  if (book && chapter) {
    return {
      kind: 'chapter',
      subject,
      book,
      chapter,
      source: saved.source === true,
      compare: saved.compare === true,
    } as const;
  }
  const note = subject.standalone_notes.find(n => n.filename === saved.filename);
  if (note) return { kind: 'note', subject, note } as const;
  return { kind: 'subject', subject } as const;
}
