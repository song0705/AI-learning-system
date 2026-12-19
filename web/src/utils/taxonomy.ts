import type {
  BookSummary,
  ObsidianSyncResult,
  SourceKind,
  TaxonomyConfig,
  TaxonomyTemplateOption,
  TemplateProfile,
} from '../types';

export const DEFAULT_SUBJECTS: string[] = [
  '高等数学',
  '线性代数',
  '概率统计',
  '数据结构与算法',
  '操作系统',
  '计算机网络',
  '数据库系统',
  '计算机组成原理',
  '机器学习',
  '深度学习',
  '编译原理',
  '大学物理',
  '信号与系统',
  '微观经济学',
  '英语',
  '未分类',
];

export const DEFAULT_TEMPLATES: TaxonomyTemplateOption[] = [
  {
    id: 'stem_math',
    label: '数理推导',
    desc: '侧重公理定义、定理证明、公式推导与典型计算演练',
  },
  {
    id: 'cs_engineering',
    label: '计算机工程',
    desc: '侧重系统架构、核心算法、复杂度分析与协议/代码对照',
  },
  {
    id: 'concept_memory',
    label: '概念记忆',
    desc: '侧重理论脉络、概念辨析、案例归纳与主动回忆卡片',
  },
];

export const DEFAULT_TAXONOMY: TaxonomyConfig = {
  vault_subjects: [],
  subjects: DEFAULT_SUBJECTS,
  templates: DEFAULT_TEMPLATES,
};

export function normalizeSubject(subject?: string | null): string {
  const cleaned = (subject ?? '').trim();
  return cleaned || '未分类';
}

export function normalizeSourceKind(kind?: string | null): SourceKind {
  if (kind === 'slides' || kind === 'single_chapter' || kind === 'textbook') {
    return kind;
  }
  return 'textbook';
}

export function isSingleNoteKind(kind?: string | null): boolean {
  const normalized = normalizeSourceKind(kind);
  return normalized === 'slides' || normalized === 'single_chapter';
}

export function getSourceKindLabel(kind?: string | null): string {
  const normalized = normalizeSourceKind(kind);
  if (normalized === 'slides') return '课件 PPT';
  if (normalized === 'single_chapter') return '单章';
  return '整本教材';
}

export function normalizeTemplateProfile(profile?: string | null): TemplateProfile {
  if (
    profile === 'stem_math' ||
    profile === 'cs_engineering' ||
    profile === 'concept_memory'
  ) {
    return profile;
  }
  return 'stem_math';
}

export function getTemplateLabel(
  profile?: string | null,
  templates?: TaxonomyTemplateOption[]
): string {
  const normalized = normalizeTemplateProfile(profile);
  const fromDynamic = templates?.find((t) => t.id === normalized);
  if (fromDynamic) return fromDynamic.label;
  const fromDefault = DEFAULT_TEMPLATES.find((t) => t.id === normalized);
  return fromDefault?.label ?? '数理推导';
}

export function formatSubjectDisplay(
  subject?: string | null,
  course?: string | null
): string {
  const s = normalizeSubject(subject);
  const c = (course ?? '').trim();
  return c ? `${s} / ${c}` : s;
}

export function buildObsidianTargetPreview(
  subdir: string | undefined | null,
  book: Pick<BookSummary, 'slug' | 'subject' | 'course' | 'source_kind' | 'obsidian_rel_dir'> | null
): string {
  const root =
    (subdir || 'AI复习笔记').trim().replace(/^[/\\]+|[/\\]+$/g, '') || 'AI复习笔记';
  if (!book) {
    return `${root} / <具体学科>`;
  }

  const relDir = (book.obsidian_rel_dir ?? '').trim().replace(/^[/\\]+|[/\\]+$/g, '');
  if (relDir) {
    return relDir.split('/').filter(Boolean).join(' / ');
  }

  const subject = normalizeSubject(book.subject);
  const course = (book.course ?? '').trim();
  const parts = [root, subject];
  if (course) {
    parts.push(course);
  }
  if (!isSingleNoteKind(book.source_kind)) {
    parts.push(book.slug);
  }
  return parts.join(' / ');
}

export function buildObsidianNotePath(
  subdir: string | undefined | null,
  book: Pick<BookSummary, 'slug' | 'subject' | 'course' | 'source_kind' | 'obsidian_rel_dir'> | null,
  filename?: string | null
): string {
  const dir = buildObsidianTargetPreview(subdir, book);
  const cleanFile = (filename ?? '').trim().replace(/^[/\\]+/, '');
  if (!cleanFile) return dir;
  return `${dir} / ${cleanFile}`;
}

export function mergeExistingSubjects(
  vaultSubjects: string[] | undefined,
  books: BookSummary[]
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const s of vaultSubjects ?? []) {
    const cleaned = (s ?? '').trim();
    if (cleaned && cleaned !== '未分类' && !seen.has(cleaned)) {
      seen.add(cleaned);
      result.push(cleaned);
    }
  }
  for (const b of books) {
    const cleaned = normalizeSubject(b.subject);
    if (cleaned !== '未分类' && !seen.has(cleaned)) {
      seen.add(cleaned);
      result.push(cleaned);
    }
  }
  return result;
}

export function mergeSubjectSuggestions(
  presetSubjects: string[],
  books: BookSummary[],
  vaultSubjects: string[] = []
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const s of vaultSubjects) {
    const cleaned = (s ?? '').trim();
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      result.push(cleaned);
    }
  }
  for (const b of books) {
    const cleaned = normalizeSubject(b.subject);
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      result.push(cleaned);
    }
  }
  for (const s of presetSubjects) {
    const cleaned = s.trim();
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      result.push(cleaned);
    }
  }
  return result;
}

export function formatObsidianSyncFeedback(sync: ObsidianSyncResult): string {
  const subject = normalizeSubject(sync.subject);
  const course = (sync.course ?? '').trim();
  const location = course ? `${subject}/${course}` : subject;
  const preservedCount = Array.isArray(sync.preserved_notes)
    ? sync.preserved_notes.length
    : 0;

  if (preservedCount > 0) {
    return `已同步至 ${location}（含学科 MOC 与总览），保留 ${preservedCount} 篇手写批注/掌握度`;
  }
  return `已同步 ${sync.copied_notes.length} 篇笔记、${sync.copied_assets.length} 张插图至 ${location}（含学科 MOC 与总览）`;
}

const CN_DIGIT_MAP: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const CN_UNIT_MAP: Record<string, number> = {
  十: 10,
  百: 100,
  千: 1000,
};

/**
 * Parse Arabic or Chinese numerals (e.g. "11", "十一", "二十三", "一百零五") into a number.
 */
export function parseChineseOrArabicNumber(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) {
    const n = Number.parseInt(s, 10);
    return Number.isNaN(n) ? null : n;
  }

  let hasUnit = false;
  for (const ch of s) {
    if (ch in CN_UNIT_MAP) {
      hasUnit = true;
      break;
    }
  }

  if (!hasUnit) {
    let val = 0;
    for (const ch of s) {
      const d = CN_DIGIT_MAP[ch];
      if (d === undefined) return null;
      val = val * 10 + d;
    }
    return val;
  }

  let total = 0;
  let current = 0;
  for (const ch of s) {
    if (ch in CN_DIGIT_MAP) {
      current = CN_DIGIT_MAP[ch];
    } else if (ch in CN_UNIT_MAP) {
      const unit = CN_UNIT_MAP[ch];
      if (current === 0) {
        current = 1;
      }
      total += current * unit;
      current = 0;
    } else {
      return null;
    }
  }
  return total + current;
}

type NaturalToken = { kind: 'num'; value: number } | { kind: 'text'; value: string };

const PART_ORDER_MAP: Record<string, number> = {
  上: 1,
  中: 2,
  下: 3,
};

const NATURAL_TOKEN_RE =
  /(\d+)|第\s*([零〇一二两三四五六七八九十百千]+)\s*([次讲课章节篇部单周回卷册题])|[（(]([上中下])[）)]/g;

function tokenizeNatural(input: string): NaturalToken[] {
  const tokens: NaturalToken[] = [];
  let lastIndex = 0;
  NATURAL_TOKEN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = NATURAL_TOKEN_RE.exec(input)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ kind: 'text', value: input.slice(lastIndex, match.index) });
    }
    if (match[1] !== undefined) {
      tokens.push({ kind: 'num', value: Number.parseInt(match[1], 10) });
    } else if (match[2] !== undefined) {
      const parsed = parseChineseOrArabicNumber(match[2]);
      tokens.push({ kind: 'text', value: '第' });
      if (parsed !== null) {
        tokens.push({ kind: 'num', value: parsed });
      } else {
        tokens.push({ kind: 'text', value: match[2] });
      }
      tokens.push({ kind: 'text', value: match[3] });
    } else if (match[4] !== undefined) {
      tokens.push({ kind: 'num', value: PART_ORDER_MAP[match[4]] ?? 0 });
    }
    lastIndex = NATURAL_TOKEN_RE.lastIndex;
  }

  if (lastIndex < input.length) {
    tokens.push({ kind: 'text', value: input.slice(lastIndex) });
  }
  return tokens;
}

function compareNaturalTokens(a: string, b: string): number {
  const ta = tokenizeNatural(a);
  const tb = tokenizeNatural(b);
  const len = Math.min(ta.length, tb.length);
  for (let i = 0; i < len; i += 1) {
    const x = ta[i];
    const y = tb[i];
    if (x.kind === 'num' && y.kind === 'num') {
      if (x.value !== y.value) return x.value - y.value;
    } else if (x.kind !== y.kind) {
      return x.kind === 'num' ? -1 : 1;
    } else if (x.kind === 'text' && y.kind === 'text') {
      const cmp = x.value.localeCompare(y.value, 'zh-CN', { sensitivity: 'base' });
      if (cmp !== 0) return cmp;
    }
  }
  return ta.length - tb.length;
}

interface LeadingOrdinalKey {
  bucket: number;
  primary: number;
  secondary: number;
  subRank: number;
  remainder: string;
}

const LEADING_LECTURE_CN_RE =
  /^第\s*([0-9零〇一二两三四五六七八九十百千]+)(?:\s*[-~～—–]\s*([0-9零〇一二两三四五六七八九十百千]+))?\s*(次课|讲|课|周)\s*(.*)$/;
const LEADING_LECTURE_EN_RE =
  /^(?:lecture|lec|l)\s*(\d+)(?:\s*[-~～—–]\s*(\d+))?\b[\s._\-:：]*(.*)$/i;
const LEADING_CHAPTER_CN_RE =
  /^第\s*([0-9零〇一二两三四五六七八九十百千]+)(?:\s*[-~～—–]\s*([0-9零〇一二两三四五六七八九十百千]+))?\s*(篇|部分|单元|章|节)\s*(.*)$/;
const LEADING_CHAPTER_EN_RE =
  /^(?:chapter|ch|part|section|sec)\s*(\d+)(?:\s*[-~～—–]\s*(\d+))?\b[\s._\-:：]*(.*)$/i;
const LEADING_NUMERIC_PREFIX_RE = /^(\d+)(?:\s*[-~～—–]\s*(\d+))?[\s._\-:：]+(.*)$/;

const CHAPTER_UNIT_RANK: Record<string, number> = {
  篇: 0,
  部分: 1,
  单元: 2,
  章: 3,
  节: 4,
};

function extractLeadingOrdinalKey(raw: string): LeadingOrdinalKey {
  const s = raw.trim();

  const lecCn = LEADING_LECTURE_CN_RE.exec(s);
  if (lecCn) {
    const primary = parseChineseOrArabicNumber(lecCn[1]);
    if (primary !== null) {
      const secondary = lecCn[2] ? parseChineseOrArabicNumber(lecCn[2]) ?? 0 : 0;
      return { bucket: 0, primary, secondary, subRank: 0, remainder: lecCn[4] ?? '' };
    }
  }

  const lecEn = LEADING_LECTURE_EN_RE.exec(s);
  if (lecEn) {
    return {
      bucket: 0,
      primary: Number.parseInt(lecEn[1], 10),
      secondary: lecEn[2] ? Number.parseInt(lecEn[2], 10) : 0,
      subRank: 1,
      remainder: lecEn[3] ?? '',
    };
  }

  const chCn = LEADING_CHAPTER_CN_RE.exec(s);
  if (chCn) {
    const primary = parseChineseOrArabicNumber(chCn[1]);
    if (primary !== null) {
      const secondary = chCn[2] ? parseChineseOrArabicNumber(chCn[2]) ?? 0 : 0;
      return {
        bucket: 1,
        primary,
        secondary,
        subRank: CHAPTER_UNIT_RANK[chCn[3]] ?? 3,
        remainder: chCn[5] ?? '',
      };
    }
  }

  const chEn = LEADING_CHAPTER_EN_RE.exec(s);
  if (chEn) {
    return {
      bucket: 1,
      primary: Number.parseInt(chEn[1], 10),
      secondary: chEn[2] ? Number.parseInt(chEn[2], 10) : 0,
      subRank: 3,
      remainder: chEn[3] ?? '',
    };
  }

  const numPrefix = LEADING_NUMERIC_PREFIX_RE.exec(s);
  if (numPrefix) {
    return {
      bucket: 1,
      primary: Number.parseInt(numPrefix[1], 10),
      secondary: numPrefix[2] ? Number.parseInt(numPrefix[2], 10) : 0,
      subRank: 5,
      remainder: numPrefix[3] ?? '',
    };
  }

  return { bucket: 2, primary: 0, secondary: 0, subRank: 0, remainder: s };
}

/**
 * Natural Chinese/numeric comparator for lecture & chapter titles:
 * 第1次课 -> 第2次课 -> 第6次课 -> 第11次课 -> 第16次课 -> 第一章 -> 第二章 -> ...
 */
export function compareNaturalChinese(a: string, b: string): number {
  const ka = extractLeadingOrdinalKey(a);
  const kb = extractLeadingOrdinalKey(b);
  if (ka.bucket !== kb.bucket) return ka.bucket - kb.bucket;
  if (ka.primary !== kb.primary) return ka.primary - kb.primary;
  if (ka.secondary !== kb.secondary) return ka.secondary - kb.secondary;
  if (ka.subRank !== kb.subRank) return ka.subRank - kb.subRank;
  return compareNaturalTokens(ka.remainder, kb.remainder);
}
