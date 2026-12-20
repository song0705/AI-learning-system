import React, { useMemo, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import go from 'highlight.js/lib/languages/go';
import ini from 'highlight.js/lib/languages/ini';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import latex from 'highlight.js/lib/languages/latex';
import makefile from 'highlight.js/lib/languages/makefile';
import markdown from 'highlight.js/lib/languages/markdown';
import matlab from 'highlight.js/lib/languages/matlab';
import plaintext from 'highlight.js/lib/languages/plaintext';
import python from 'highlight.js/lib/languages/python';
import r from 'highlight.js/lib/languages/r';
import rust from 'highlight.js/lib/languages/rust';
import scss from 'highlight.js/lib/languages/scss';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import verilog from 'highlight.js/lib/languages/verilog';
import x86asm from 'highlight.js/lib/languages/x86asm';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

hljs.registerLanguage('bash', bash);
hljs.registerLanguage('c', c);
hljs.registerLanguage('cpp', cpp);
hljs.registerLanguage('css', css);
hljs.registerLanguage('diff', diff);
hljs.registerLanguage('dockerfile', dockerfile);
hljs.registerLanguage('go', go);
hljs.registerLanguage('ini', ini);
hljs.registerLanguage('java', java);
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('json', json);
hljs.registerLanguage('latex', latex);
hljs.registerLanguage('makefile', makefile);
hljs.registerLanguage('markdown', markdown);
hljs.registerLanguage('matlab', matlab);
hljs.registerLanguage('plaintext', plaintext);
hljs.registerLanguage('python', python);
hljs.registerLanguage('r', r);
hljs.registerLanguage('rust', rust);
hljs.registerLanguage('scss', scss);
hljs.registerLanguage('sql', sql);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('verilog', verilog);
hljs.registerLanguage('x86asm', x86asm);
hljs.registerLanguage('xml', xml);
hljs.registerLanguage('yaml', yaml);

const LANGUAGE_ALIASES: Record<string, string> = {
  py: 'python',
  python3: 'python',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  console: 'bash',
  'c++': 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  h: 'c',
  html: 'xml',
  htm: 'xml',
  svg: 'xml',
  xhtml: 'xml',
  yml: 'yaml',
  jsonc: 'json',
  mysql: 'sql',
  pgsql: 'sql',
  postgres: 'sql',
  postgresql: 'sql',
  sqlite: 'sql',
  plsql: 'sql',
  tsql: 'sql',
  rs: 'rust',
  golang: 'go',
  md: 'markdown',
  patch: 'diff',
  toml: 'ini',
  make: 'makefile',
  mk: 'makefile',
  docker: 'dockerfile',
  tex: 'latex',
  sv: 'verilog',
  systemverilog: 'verilog',
  asm: 'x86asm',
  nasm: 'x86asm',
  text: 'plaintext',
  txt: 'plaintext',
  plain: 'plaintext',
};

const DISPLAY_LABELS: Record<string, string> = {
  sql: 'SQL',
  mysql: 'MySQL',
  pgsql: 'PostgreSQL',
  postgresql: 'PostgreSQL',
  sqlite: 'SQLite',
  python: 'Python',
  py: 'Python',
  java: 'Java',
  c: 'C',
  cpp: 'C++',
  'c++': 'C++',
  javascript: 'JavaScript',
  js: 'JavaScript',
  jsx: 'JSX',
  typescript: 'TypeScript',
  ts: 'TypeScript',
  tsx: 'TSX',
  bash: 'Bash',
  sh: 'Shell',
  shell: 'Shell',
  zsh: 'Zsh',
  json: 'JSON',
  yaml: 'YAML',
  yml: 'YAML',
  html: 'HTML',
  xml: 'XML',
  css: 'CSS',
  scss: 'SCSS',
  go: 'Go',
  rust: 'Rust',
  markdown: 'Markdown',
  diff: 'Diff',
  latex: 'LaTeX',
  tex: 'LaTeX',
  verilog: 'Verilog',
  x86asm: 'Assembly',
  asm: 'Assembly',
  pseudo: 'Pseudocode',
  pseudocode: 'Pseudocode',
  plaintext: 'Text',
  text: 'Text',
  txt: 'Text',
};

const AUTO_SUBSET = ['sql', 'python', 'java', 'cpp', 'c', 'javascript', 'typescript', 'bash', 'json', 'yaml', 'xml', 'css'];
const BOX_DRAWING_RE = /[├└│┌┐┘┴┬┼─━═║╔╗╚╝]/;

export interface CodeBlockProps {
  code: string;
  language?: string;
}

const CodeBlock: React.FC<CodeBlockProps> = React.memo(({ code, language }) => {
  const [copied, setCopied] = useState(false);

  const rawLang = (language ?? '').trim().toLowerCase();

  const { html, displayLang } = useMemo(() => {
    const resolved = LANGUAGE_ALIASES[rawLang] ?? rawLang;

    if (resolved === 'plaintext') {
      return { html: null, displayLang: DISPLAY_LABELS[rawLang] ?? 'Text' };
    }

    if (resolved && hljs.getLanguage(resolved)) {
      try {
        const res = hljs.highlight(code, { language: resolved, ignoreIllegals: true });
        return {
          html: res.value,
          displayLang: DISPLAY_LABELS[rawLang] ?? DISPLAY_LABELS[resolved] ?? rawLang.toUpperCase(),
        };
      } catch {
        return { html: null, displayLang: DISPLAY_LABELS[rawLang] ?? rawLang };
      }
    }

    if (rawLang === 'pseudo' || rawLang === 'pseudocode') {
      try {
        const res = hljs.highlightAuto(code, ['python', 'java', 'c', 'cpp', 'sql']);
        return { html: res.value, displayLang: 'Pseudocode' };
      } catch {
        return { html: null, displayLang: 'Pseudocode' };
      }
    }

    if (!BOX_DRAWING_RE.test(code) && code.trim().length >= 12) {
      try {
        const res = hljs.highlightAuto(code, AUTO_SUBSET);
        if (res.relevance >= 5 && res.language) {
          return {
            html: res.value,
            displayLang: rawLang
              ? DISPLAY_LABELS[rawLang] ?? rawLang
              : DISPLAY_LABELS[res.language] ?? res.language.toUpperCase(),
          };
        }
      } catch {
        // fallback to plain rendering
      }
    }

    return { html: null, displayLang: rawLang ? DISPLAY_LABELS[rawLang] ?? rawLang : '' };
  }, [code, rawLang]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div
      data-testid="code-block"
      className="not-prose code-block-shell my-4 overflow-hidden rounded-md border border-line bg-muted/85"
    >
      <div className="flex items-center justify-between border-b border-line/80 bg-paper/70 px-3.5 py-1.5">
        <span className="font-mono text-[11px] font-medium tracking-wide text-ink-3">
          {displayLang || 'Code'}
        </span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          aria-label="复制代码"
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-ink-3 transition hover:bg-muted hover:text-ink"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-ok" />
              <span className="text-ok">已复制</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>复制</span>
            </>
          )}
        </button>
      </div>
      <pre className="m-0 overflow-x-auto border-0 bg-transparent px-4 py-3 font-mono text-[13px] leading-[1.68] text-ink">
        {html !== null ? (
          <code
            className="hljs block bg-transparent p-0 font-mono text-inherit"
            dangerouslySetInnerHTML={{ __html: html }}
          />
        ) : (
          <code className="block bg-transparent p-0 font-mono text-inherit">{code}</code>
        )}
      </pre>
    </div>
  );
});

CodeBlock.displayName = 'CodeBlock';

export default CodeBlock;
