import yaml from 'js-yaml';
import { getAssetImageUrl } from '../api';

export interface ParsedFrontmatter {
  data: Record<string, unknown>;
  body: string;
}

export type CalloutFold = '-' | '+' | null;

export type MarkdownSegment =
  | { kind: 'markdown'; content: string }
  | {
      kind: 'callout';
      calloutType: string;
      fold: CalloutFold;
      title: string;
      body: string;
    };

const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

export function extractFrontmatter(markdown: string): ParsedFrontmatter {
  const normalized = markdown.replace(/^\uFEFF/, '');
  const match = normalized.match(FRONTMATTER_REGEX);
  if (!match) {
    return { data: {}, body: normalized };
  }
  const rawYaml = match[1];
  const body = normalized.slice(match[0].length);
  try {
    const parsed = yaml.load(rawYaml, { schema: yaml.JSON_SCHEMA });
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { data: parsed as Record<string, unknown>, body };
    }
  } catch {
    // Fallback to default schema with Date normalization if non-JSON YAML tags appear
    try {
      const fallback = yaml.load(rawYaml);
      if (fallback && typeof fallback === 'object' && !Array.isArray(fallback)) {
        const normalizedObj: Record<string, unknown> = {};
        for (const [key, val] of Object.entries(fallback as Record<string, unknown>)) {
          normalizedObj[key] =
            val instanceof Date ? val.toISOString().slice(0, 10) : val;
        }
        return { data: normalizedObj, body };
      }
    } catch {
      // Fallback to empty frontmatter if YAML is malformed while user is mid-edit
    }
  }
  return { data: {}, body };
}

/**
 * Split a Markdown document into plain Markdown segments and Obsidian Callout segments,
 * ignoring fenced code blocks so literal examples inside code blocks are never altered.
 */
export function splitObsidianCallouts(markdown: string): MarkdownSegment[] {
  const lines = markdown.split(/\r?\n/);
  const segments: MarkdownSegment[] = [];
  let buffer: string[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  const flushBuffer = () => {
    if (buffer.length > 0) {
      segments.push({ kind: 'markdown', content: buffer.join('\n') });
      buffer = [];
    }
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // Track fenced code blocks (``` or ~~~)
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        inFence = false;
      }
      buffer.push(line);
      i += 1;
      continue;
    }

    if (!inFence) {
      const calloutStart = line.match(
        /^\s*>\s*\[!([a-zA-Z0-9_-]+)\]([+-])?(?:\s+(.*))?$/
      );
      if (calloutStart) {
        flushBuffer();
        const calloutType = calloutStart[1].toLowerCase();
        const fold = (calloutStart[2] as CalloutFold) || null;
        const title = (calloutStart[3] ?? '').trim();
        const bodyLines: string[] = [];
        i += 1;

        while (i < lines.length) {
          const nextLine = lines[i];
          if (/^\s*>/.test(nextLine)) {
            // Strip a single leading "> " or ">"
            bodyLines.push(nextLine.replace(/^\s*>\s?/, ''));
            i += 1;
          } else {
            break;
          }
        }

        segments.push({
          kind: 'callout',
          calloutType,
          fold,
          title,
          body: bodyLines.join('\n').trim(),
        });
        continue;
      }
    }

    buffer.push(line);
    i += 1;
  }

  flushBuffer();
  return segments;
}

const HAIR_SPACE = '\u200A';
const UNICODE_PUNCT_RE = /\p{P}|\p{S}/u;
const UNICODE_WS_RE = /\s/;

function isUnicodePunct(ch: string): boolean {
  return ch.length > 0 && UNICODE_PUNCT_RE.test(ch);
}

function isUnicodeWhitespace(ch: string): boolean {
  return ch.length > 0 && UNICODE_WS_RE.test(ch);
}

function hasTrailingOddBackslashes(str: string): boolean {
  let count = 0;
  for (let i = str.length - 1; i >= 0 && str[i] === '\\'; i -= 1) {
    count += 1;
  }
  return count % 2 === 1;
}

function getFirstRealChar(str: string, tokens: string[]): string {
  if (!str) return '';
  const match = str.match(/^\uE000[BI](\d+)\uE001/);
  if (match) {
    const resolved = tokens[Number(match[1])] ?? '';
    return Array.from(resolved)[0] ?? '';
  }
  return Array.from(str)[0] ?? '';
}

function getLastRealChar(str: string, tokens: string[]): string {
  if (!str) return '';
  const match = str.match(/\uE000[BI](\d+)\uE001$/);
  if (match) {
    const resolved = tokens[Number(match[1])] ?? '';
    const chars = Array.from(resolved);
    return chars.length > 0 ? chars[chars.length - 1] ?? '' : '';
  }
  const chars = Array.from(str);
  return chars.length > 0 ? chars[chars.length - 1] ?? '' : '';
}

/**
 * Mask fenced code blocks, inline code spans, display math (`$$...$$`), and inline math (`$...$`)
 * with opaque placeholders so prose transforms never alter code or LaTeX expressions.
 */
function maskProtectedSpans(markdown: string): { masked: string; tokens: string[] } {
  const tokens: string[] = [];
  const pushToken = (kind: 'B' | 'I', value: string): string => {
    const idx = tokens.length;
    tokens.push(value);
    return `\uE000${kind}${idx}\uE001`;
  };

  // Stage 1: mask fenced code blocks line-by-line (``` or ~~~)
  const lines = markdown.split(/\r?\n/);
  const outLines: string[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let fenceBuffer: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (!inFence) {
      if (fenceMatch) {
        inFence = true;
        fenceChar = fenceMatch[1][0];
        fenceLen = fenceMatch[1].length;
        fenceBuffer = [line];
      } else {
        outLines.push(line);
      }
    } else {
      fenceBuffer.push(line);
      if (
        fenceMatch &&
        fenceMatch[1][0] === fenceChar &&
        fenceMatch[1].length >= fenceLen &&
        /^\s*(`{3,}|~{3,})\s*$/.test(line)
      ) {
        outLines.push(pushToken('B', fenceBuffer.join('\n')));
        inFence = false;
        fenceBuffer = [];
      }
    }
  }
  if (inFence && fenceBuffer.length > 0) {
    outLines.push(pushToken('B', fenceBuffer.join('\n')));
  }

  // Stage 2: mask inline code spans, display math ($$...$$), and inline math ($...$)
  const inlineProtectRegex =
    /(?<!\\)(`+)(?!`)(?:(?!\1)[^\n])+?\1(?!`)|(?<!\\)\$\$[\s\S]*?(?<!\\)\$\$|(?<!\\)\$(?!\$)(?:\\\$|[^$\n])+?(?<!\\)\$/g;

  const masked = outLines.join('\n').replace(inlineProtectRegex, (match) => {
    const isBlock = match.startsWith('$$') && match.includes('\n');
    return pushToken(isBlock ? 'B' : 'I', match);
  });

  return { masked, tokens };
}

/**
 * Fix CommonMark flanking edge cases for CJK / punctuation-bounded bold spans (`**...**` / `***...***`).
 * Example: `**查询处理器（Query Processor）**负责解析` fails CommonMark right-flanking because `）`
 * is Unicode punctuation followed immediately by a non-whitespace CJK letter `负`.
 * Inserting a Unicode hair space (`\u200A`, category Zs) lets micromark parse `<strong>` cleanly
 * without visibly disrupting typography or touching raw source files.
 */
function fixCjkBoldFlanking(maskedText: string, tokens: string[]): string {
  const boldSpanRegex =
    /(?<!\*)(\*{2,3})(?!\*)([^\s\n\uE000]|(?:\uE000I\d+\uE001))((?:(?!\1)[^\n\uE000]|(?:\uE000I\d+\uE001))*?)(?<!\s)\1(?!\*)/g;

  return maskedText
    .split('\n')
    .map((line) => {
      if (!line.includes('**')) return line;
      return line.replace(
        boldSpanRegex,
        (fullMatch, _delim: string, firstPart: string, restPart: string, offset: number) => {
          const inner = firstPart + restPart;
          const beforeStr = line.slice(0, offset);
          const afterStr = line.slice(offset + fullMatch.length);

          if (hasTrailingOddBackslashes(beforeStr) || hasTrailingOddBackslashes(inner)) {
            return fullMatch;
          }

          const beforeChar = getLastRealChar(beforeStr, tokens);
          const firstChar = getFirstRealChar(inner, tokens);
          const lastChar = getLastRealChar(inner, tokens);
          const afterChar = getFirstRealChar(afterStr, tokens);

          const needsLeadingSpace =
            isUnicodePunct(firstChar) &&
            beforeChar !== '' &&
            !isUnicodeWhitespace(beforeChar) &&
            !isUnicodePunct(beforeChar);

          const needsTrailingSpace =
            isUnicodePunct(lastChar) &&
            afterChar !== '' &&
            !isUnicodeWhitespace(afterChar) &&
            !isUnicodePunct(afterChar);

          if (!needsLeadingSpace && !needsTrailingSpace) {
            return fullMatch;
          }

          return `${needsLeadingSpace ? HAIR_SPACE : ''}${fullMatch}${
            needsTrailingSpace ? HAIR_SPACE : ''
          }`;
        }
      );
    })
    .join('\n');
}

/**
 * Transform Obsidian embeds `![[assets/foo.png]]` and wikilinks `[[Target|Alias]]`
 * into standard Markdown image / anchor links, strip `<!-- user-notes:start|end -->` markers
 * from preview prose, and normalize CJK punctuation-bounded bold flanking — while preserving
 * fenced code blocks, inline code spans, and LaTeX math completely untouched.
 */
export function preprocessObsidianSyntax(markdown: string, bookSlug?: string): string {
  const { masked, tokens } = maskProtectedSpans(markdown);

  // 1. Strip internal user-notes boundary comments in preview prose (never affects source mode)
  let processed = masked
    .replace(/^[ \t]*<!--\s*user-notes:(?:start|end)\s*-->[ \t]*(?:\r?\n|$)/gim, '')
    .replace(/<!--\s*user-notes:(?:start|end)\s*-->/gi, '');

  // 2. Transform Obsidian embeds and wikilinks
  const obsidianLinkRegex = /!\[\[([^\]\n]+)\]\]|\[\[([^\]\n]+)\]\]/g;
  processed = processed.replace(obsidianLinkRegex, (fullMatch, embedInner, wikiInner) => {
    if (embedInner !== undefined) {
      const raw = String(embedInner).trim();
      const parts = raw.split(/\\?\|/);
      const targetPath = parts[0].trim();
      const caption = (parts[1] ?? '').trim();

      if (/\.(png|jpe?g|gif|webp|svg)$/i.test(targetPath) && bookSlug) {
        const isPage = targetPath.startsWith('pages/');
        const url = isPage
          ? `/api/books/${encodeURIComponent(bookSlug)}/pages/${encodeURIComponent(
              targetPath.replace(/^pages\//, '')
            )}`
          : getAssetImageUrl(bookSlug, targetPath);
        const alt = caption || targetPath.split('/').pop() || '教材插图';
        return `![${alt}](${url})`;
      }

      // Non-image embed fallback -> clickable wikilink
      const label = caption || targetPath;
      return `[${label}](#wikilink:${encodeURIComponent(targetPath)})`;
    }

    if (wikiInner !== undefined) {
      const raw = String(wikiInner).trim();
      const parts = raw.split(/\\?\|/);
      const target = parts[0].trim();
      const alias = (parts[1] ?? '').trim();
      const displayLabel = alias || target.split('#')[0].split('/').pop() || target;
      return `[${displayLabel}](#wikilink:${encodeURIComponent(target)})`;
    }

    return fullMatch;
  });

  // 3. Fix CJK punctuation-bounded bold flanking in prose segments
  processed = fixCjkBoldFlanking(processed, tokens);

  // 4. Restore protected code and math spans verbatim
  return processed.replace(/\uE000[BI](\d+)\uE001/g, (_m, idx) => tokens[Number(idx)] ?? '');
}

export function normalizeStringArray(value: unknown): string[] {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value
      .map((item) => String(item ?? '').trim())
      .filter(Boolean);
  }
  if (typeof value === 'string') {
    return value
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}
