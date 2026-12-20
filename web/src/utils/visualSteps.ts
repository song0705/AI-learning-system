// Only split standalone horizontal rules outside fenced code.
export function visualSteps(body: string): string[] {
  const parts: string[][] = [[]];
  let fence = '';
  for (const line of body.split(/\r?\n/)) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = '';
    } else if (marker) {
      fence = marker;
    } else if (line.trim() === '---') {
      parts.push([]);
      continue;
    }
    parts[parts.length - 1].push(line);
  }
  return parts.map((lines) => lines.join('\n').trim()).filter(Boolean);
}

/**
 * Extract a concise pill label for a Markdown visual step (e.g. from leading heading or bold lead).
 */
export function extractStepLabel(stepMarkdown: string, index: number): string {
  const firstLine =
    stepMarkdown
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean) ?? '';

  const heading = firstLine.match(/^#{1,6}\s+(.+)$/)?.[1];
  if (heading) {
    return cleanLabel(heading, index);
  }
  const boldLead = firstLine.match(/^\*\*([^*]{1,28})\*\*/)?.[1];
  if (boldLead) {
    return cleanLabel(boldLead, index);
  }
  return `第 ${index + 1} 步`;
}

function cleanLabel(raw: string, index: number): string {
  const cleaned = raw
    .replace(/[`*_~]/g, '')
    .replace(/[：:]\s*$/, '')
    .trim();
  if (!cleaned) return `第 ${index + 1} 步`;
  return cleaned.length > 16 ? `${cleaned.slice(0, 15)}…` : cleaned;
}
