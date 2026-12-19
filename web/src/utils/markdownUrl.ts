import { defaultUrlTransform } from 'react-markdown';

function decode(value: string) {
  try { return decodeURIComponent(value); } catch { return value; }
}

// Convert local document URLs to inert fragments before react-markdown strips file: URLs.
// All other URLs (including image sources) still use its normal protocol filter.
export function markdownUrl(url: string, key: string) {
  if (key === 'href' && !url.startsWith('//')) {
    let target = '';
    if (/^obsidian:\/\/open\?/i.test(url)) {
      target = new URLSearchParams(url.slice(url.indexOf('?') + 1)).get('file') || '';
    } else if (/^file:\/\//i.test(url) || !/^[a-z][a-z\d+.-]*:/i.test(url)) {
      const [path, fragment] = url.split('#', 2);
      const file = decode(path.split('?')[0]);
      if (/\.(?:md|pdf|pptx?)$/i.test(file)) {
        target = file + (fragment ? '#' + decode(fragment) : '');
      }
    }
    if (target) return '#wikilink:' + encodeURIComponent(target);
  }
  return defaultUrlTransform(url);
}

