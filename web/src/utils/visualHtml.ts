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
  --bg: #f6f8fb;
  --surface: #ffffff;
  --surface-2: #f1f5f9;
  --border: #dce4ee;
  --text: #0f172a;
  --text-muted: #475569;
  --text-subtle: #64748b;
  --accent: #1d4ed8;
  --accent-soft: #eff6ff;
  --accent-border: #93c5fd;
  --green: #059669;
  --green-soft: #ecfdf5;
  --green-border: #86efac;
  --amber: #b45309;
  --amber-soft: #fffbeb;
  --amber-border: #f3d8a8;
  --red: #dc2626;
  --red-soft: #fef2f2;
  --red-border: #fca5a5;
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --bg: #0c1424;
  --surface: #111b2e;
  --surface-2: #162235;
  --border: #25334a;
  --text: #f1f5f9;
  --text-muted: #cbd5e1;
  --text-subtle: #94a3b8;
  --accent: #38bdf8;
  --accent-soft: rgba(14, 165, 233, 0.14);
  --accent-border: rgba(56, 189, 248, 0.45);
  --green: #34d399;
  --green-soft: rgba(16, 185, 129, 0.14);
  --green-border: rgba(52, 211, 153, 0.45);
  --amber: #fbbf24;
  --amber-soft: rgba(245, 158, 11, 0.14);
  --amber-border: rgba(251, 191, 36, 0.42);
  --red: #f87171;
  --red-soft: rgba(239, 68, 68, 0.14);
  --red-border: rgba(248, 113, 113, 0.45);
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--bg);
  color: var(--text);
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", Roboto, sans-serif;
  line-height: 1.5;
  overflow-x: hidden;
}
body {
  padding: 14px;
}
button, select, input {
  font-family: inherit;
}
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
