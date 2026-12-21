/**
 * Pure utilities for sandboxed interactive HTML/SVG/JS visual widgets (` ```visual-html `).
 * Zero React imports so Node tests can import this file directly.
 */

export const VISUAL_HTML_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;";

export function extractVisualHtmlTitle(source: string): string {
  const commentMatch = source.match(/<!--\s*(?:title|标题)\s*:\s*([^-\n]+?)\s*-->/i);
  if (commentMatch?.[1]?.trim()) return commentMatch[1].trim();

  const titleMatch = source.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch?.[1]?.trim()) {
    return titleMatch[1].replace(/\s+/g, ' ').trim();
  }

  const dataTitleMatch = source.match(/data-title\s*=\s*["']([^"']+)["']/i);
  if (dataTitleMatch?.[1]?.trim()) return dataTitleMatch[1].trim();

  return '交互可视化演示';
}

function buildBridgeStyleAndScript(instanceId: string): { style: string; script: string } {
  const safeId = JSON.stringify(instanceId);
  const style = `
:root, :root[data-theme="light"] {
  color-scheme: light;
  /* Warm-paper palette shared with the workbench.
     --bg = figure tint (separates the widget from the white note page);
     --surface = white plates (canvas, nodes, cells, code) that sit on it. */
  --bg: #f4f2ed;
  --surface: #ffffff;
  --surface-2: #ebe8e1;
  --border: #dedad1;
  --border-strong: #cfcbc2;
  --text: #1f1f1f;
  --text-muted: #5f5e5a;
  --text-subtle: #9a9893;
  --accent: #2b5797;
  --accent-soft: rgba(43, 87, 151, 0.07);
  --accent-border: rgba(43, 87, 151, 0.38);
  --green: #3f7d58;
  --green-soft: rgba(63, 125, 88, 0.08);
  --green-border: rgba(63, 125, 88, 0.38);
  --amber: #9a5b2e;
  --amber-soft: rgba(154, 91, 46, 0.08);
  --amber-border: rgba(154, 91, 46, 0.38);
  --red: #b23b3b;
  --red-soft: rgba(178, 59, 59, 0.07);
  --red-border: rgba(178, 59, 59, 0.38);
  --font-sans: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", sans-serif;
  --font-mono: "JetBrains Mono", "SF Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
  --radius: 4px;
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --bg: #1b1a17;
  --surface: #2a2925;
  --surface-2: #33312b;
  --border: #3d3b34;
  --border-strong: #4d4a42;
  --text: #e8e6e1;
  --text-muted: #a6a39b;
  --text-subtle: #75726b;
  --accent: #8fb3e8;
  --accent-soft: rgba(143, 179, 232, 0.10);
  --accent-border: rgba(143, 179, 232, 0.40);
  --green: #7fb894;
  --green-soft: rgba(127, 184, 148, 0.10);
  --green-border: rgba(127, 184, 148, 0.40);
  --amber: #d79a6b;
  --amber-soft: rgba(215, 154, 107, 0.10);
  --amber-border: rgba(215, 154, 107, 0.40);
  --red: #c85c5c;
  --red-soft: rgba(200, 92, 92, 0.12);
  --red-border: rgba(200, 92, 92, 0.42);
}
* { box-sizing: border-box; }
/* No programming ligatures: beginners must see -> and != literally (font shorthand would reset inherited values) */
*, *::before, *::after {
  font-variant-ligatures: none !important;
  font-feature-settings: "liga" 0, "calt" 0 !important;
}
html, body {
  margin: 0;
  padding: 0;
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-sans);
  font-size: 13px;
  line-height: 1.55;
  overflow-x: hidden;
  -webkit-font-smoothing: antialiased;
}
body {
  padding: 12px 14px;
}
/* Quiet defaults: widgets inherit a textbook look even if the author forgets to style them */
button, select, input {
  font-family: inherit;
  font-size: 12px;
}
button {
  color: var(--text-muted);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 3px 9px;
  cursor: pointer;
  box-shadow: none;
  transition: background-color 120ms ease, color 120ms ease;
}
button:hover:not(:disabled) { background: var(--surface-2); color: var(--text); }
button:disabled { opacity: 0.45; cursor: default; }
code, pre, kbd, samp { font-family: var(--font-mono); }
svg text { font-family: var(--font-sans); }
`.trim();

  const script = `
(function() {
  var INSTANCE_ID = ${safeId};
  function reportHeight() {
    try {
      var h = Math.max(
        document.body ? document.body.scrollHeight : 0,
        document.documentElement ? document.documentElement.scrollHeight : 0
      );
      if (h > 0) {
        parent.postMessage({ type: 'study-visual-height', id: INSTANCE_ID, height: Math.ceil(h) }, '*');
      }
    } catch (e) {}
  }
  window.addEventListener('message', function(ev) {
    var d = ev && ev.data;
    if (!d || d.type !== 'study-visual-theme') return;
    if (d.id && d.id !== INSTANCE_ID) return;
    document.documentElement.setAttribute('data-theme', d.isDark ? 'dark' : 'light');
    requestAnimationFrame(reportHeight);
  });
  window.addEventListener('load', function() {
    reportHeight();
    setTimeout(reportHeight, 120);
  });
  if (typeof ResizeObserver !== 'undefined') {
    var ro = new ResizeObserver(reportHeight);
    ro.observe(document.documentElement);
    if (document.body) ro.observe(document.body);
  }
  if (typeof MutationObserver !== 'undefined' && document.body) {
    var mo = new MutationObserver(reportHeight);
    mo.observe(document.body, { childList: true, subtree: true, attributes: true });
  }
  requestAnimationFrame(reportHeight);
})();
`.trim();

  return { style, script };
}

export function buildVisualHtmlDocument(
  source: string,
  opts: { instanceId: string; isDark: boolean }
): string {
  const theme = opts.isDark ? 'dark' : 'light';
  const trimmed = source.trim();
  const { style, script } = buildBridgeStyleAndScript(opts.instanceId);
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${VISUAL_HTML_CSP}">`;
  const bridgeHead = `${cspMeta}\n<style data-study-bridge="true">\n${style}\n</style>`;
  const bridgeTail = `<script data-study-bridge="true">\n${script}\n</script>`;

  const isFullDoc = /<!doctype\s+html/i.test(trimmed) || /<html[\s>]/i.test(trimmed);
  if (isFullDoc) {
    let doc = trimmed;
    if (/<html\b([^>]*)>/i.test(doc)) {
      doc = doc.replace(/<html\b([^>]*)>/i, (_m, attrs: string) => {
        if (/data-theme\s*=/i.test(attrs)) {
          return `<html${attrs.replace(/data-theme\s*=\s*["'][^"']*["']/i, `data-theme="${theme}"`)}>`;
        }
        return `<html${attrs} data-theme="${theme}">`;
      });
    }
    if (/<head[\s>]/i.test(doc)) {
      doc = doc.replace(/<head([^>]*)>/i, `<head$1>\n${bridgeHead}`);
    } else if (/<html[^>]*>/i.test(doc)) {
      doc = doc.replace(/<html([^>]*)>/i, `<html$1>\n<head>${bridgeHead}</head>`);
    }
    if (/<\/body>/i.test(doc)) {
      doc = doc.replace(/<\/body>/i, `${bridgeTail}\n</body>`);
    } else {
      doc += `\n${bridgeTail}`;
    }
    return doc;
  }

  return `<!DOCTYPE html>
<html lang="zh-CN" data-theme="${theme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${bridgeHead}
</head>
<body>
${trimmed}
${bridgeTail}
</body>
</html>`;
}
