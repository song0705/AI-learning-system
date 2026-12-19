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
  return parts.map(lines => lines.join('\n').trim()).filter(Boolean);
}
