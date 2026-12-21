import type { SubjectDirectory } from '../types';

export function findDocument(path: string, subjects: SubjectDirectory[], current: string | null, activeSlug?: string) {
  const parts = path.replace(/\\/g, '/').split('/').filter(p => p && p !== '.' && p !== '..');
  const filename = parts.pop() ?? '';
  const stem = filename.replace(/\.md$/i, '');
  if (!stem) return null;
  const subject = subjects.find(s => parts.includes(s.name));
  const scope = subject ? [subject] : subjects;
  const source = /\.(?:pdf|pptx?)$/i.test(filename);
  const directory = '/' + parts.join('/');
  type Match = { kind: 'subject'; name: string }
    | { kind: 'standalone'; name: string; note: SubjectDirectory['standalone_notes'][number] }
    | { kind: 'chapter' | 'source'; slug: string; id: string }
    | { kind: 'moc'; slug: string };
  const matches: { target: Match; score: number }[] = [];
  for (const s of scope) {
    const add = (target: Match, folder: string) => {
      const exact = folder && directory.endsWith('/' + folder);
      const active = 'slug' in target && target.slug === activeSlug;
      matches.push({ target, score: (exact ? 4 : 0) + (active ? 2 : 0) + (s.name === current ? 1 : 0) });
    };
    if (stem === s.moc_filename.replace(/\.md$/i, '')) add({ kind: 'subject', name: s.name }, s.rel_dir);
    for (const note of s.standalone_notes) {
      const noteParts = note.filename.replace(/\\/g, '/').split('/');
      const baseStem = (noteParts.pop() ?? '').replace(/\.md$/i, '');
      const subFolder = note.folder || noteParts.join('/');
      const noteFolder = subFolder ? `${s.rel_dir}/${subFolder}` : s.rel_dir;
      if (baseStem === stem) add({ kind: 'standalone', name: s.name, note }, noteFolder);
    }
    for (const book of s.books) {
      const slug = book.slug;
      const folder = book.obsidian_rel_dir || '';
      if (source) {
        if (book.chapters.length && (book.file_name === filename || book.source_pdf?.split('/').pop() === filename)) {
          add({ kind: 'source', slug, id: book.chapters[0].chapter_id }, folder);
        }
      } else if (stem === '00-总览-MOC' && book.has_moc) {
        add({ kind: 'moc', slug }, folder);
      } else {
        const chapter = book.chapters.find(
          ch => ch.has_note !== false && (ch.note_filename.replace(/\.md$/i, '') === stem || ch.title === stem)
        );
        if (chapter) {
          add({ kind: 'chapter', slug, id: chapter.chapter_id }, folder);
        } else if (book.title === stem && book.chapters.length && book.chapters[0].has_note !== false) {
          add({ kind: 'chapter', slug, id: book.chapters[0].chapter_id }, folder);
        }
      }
    }
  }
  matches.sort((a, b) => b.score - a.score);
  if (matches.length > 1 && matches[0].score === matches[1].score) return 'ambiguous';
  return matches[0]?.target ?? null;
}
