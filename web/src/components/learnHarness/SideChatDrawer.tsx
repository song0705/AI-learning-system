import React, { useEffect, useRef, useState } from 'react';
import { Loader2, Send, Trash2, X } from 'lucide-react';
import { streamSubjectSideChat } from '../../api';
import type { SideChatExchange } from '../../types';
import { ObsidianMarkdown } from '../LazyMarkdown';

interface SideChatDrawerProps {
  open: boolean;
  subject: string;
  cliAgent: string;
  cliModel: string;
  activeNoteTitle?: string;
  isDark: boolean;
  onClose: () => void;
}

export const SideChatDrawer: React.FC<SideChatDrawerProps> = ({
  open,
  subject,
  cliAgent,
  cliModel,
  activeNoteTitle,
  isDark,
  onClose,
}) => {
  const [exchanges, setExchanges] = useState<SideChatExchange[]>([]);
  const [input, setInput] = useState('');
  const [streamingText, setStreamingText] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      window.requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  useEffect(() => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [exchanges, streamingText]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  if (!open) return null;

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = input.trim();
    if (!q || isStreaming) return;

    const userItem: SideChatExchange = {
      id: `side_u_${Date.now()}`,
      role: 'user',
      content: q,
    };
    const nextHistory = [...exchanges, userItem];
    setExchanges(nextHistory);
    setInput('');
    setStreamingText('');
    setIsStreaming(true);

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let acc = '';

    try {
      await streamSubjectSideChat(
        subject,
        {
          question: q,
          cli_agent: cliAgent,
          cli_model: cliModel,
          active_note_title: activeNoteTitle || '',
          recent_exchanges: exchanges.slice(-4).map((x) => ({
            role: x.role,
            content: x.content,
          })),
        },
        {
          onToken: (delta) => {
            acc += delta;
            setStreamingText(acc);
          },
          onDone: (finalText) => {
            const text = (finalText || acc).trim();
            setExchanges((prev) => [
              ...prev,
              {
                id: `side_a_${Date.now()}`,
                role: 'assistant',
                content: text || '（未返回正文内容）',
              },
            ]);
            setStreamingText('');
            setIsStreaming(false);
          },
          onError: (detail) => {
            setExchanges((prev) => [
              ...prev,
              {
                id: `side_e_${Date.now()}`,
                role: 'assistant',
                content: '',
                error: detail,
              },
            ]);
            setStreamingText('');
            setIsStreaming(false);
          },
        },
        ctrl.signal
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setExchanges((prev) => [
          ...prev,
          {
            id: `side_e_${Date.now()}`,
            role: 'assistant',
            content: '',
            error: err instanceof Error ? err.message : '旁路提问失败',
          },
        ]);
      }
      setStreamingText('');
      setIsStreaming(false);
    }
  };

  return (
    <div
      data-testid="side-chat-drawer"
      className="mb-2 flex max-h-[280px] flex-col overflow-hidden rounded-md border border-line bg-paper shadow-pop"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-line bg-panel px-3 py-1.5">
        <div className="flex items-center gap-2 text-[11.5px]">
          <span className="font-semibold text-ink">旁路快问</span>
          <span className="text-ink-3">不打断主线教学与路线图</span>
        </div>
        <div className="flex items-center gap-1">
          {exchanges.length > 0 && !isStreaming && (
            <button
              type="button"
              onClick={() => setExchanges([])}
              title="清空旁路记录"
              aria-label="清空旁路记录"
              className="rounded p-1 text-ink-3 transition hover:bg-muted hover:text-ink"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              abortRef.current?.abort();
              setIsStreaming(false);
              onClose();
            }}
            aria-label="关闭旁路快问"
            className="rounded p-1 text-ink-3 transition hover:bg-muted hover:text-ink"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Exchanges */}
      <div ref={bodyRef} className="flex-1 space-y-2.5 overflow-y-auto px-3 py-2.5 text-[12.5px]">
        {exchanges.length === 0 && !isStreaming ? (
          <div className="py-2 text-[11.5px] text-ink-3">
            遇到陌生符号、前置概念或临时小疑问？在这里快速问清，主教学/刷题进度完全不受影响。
          </div>
        ) : (
          exchanges.map((item) =>
            item.role === 'user' ? (
              <div
                key={item.id}
                className="rounded bg-muted px-2.5 py-1.5 text-[12px] text-ink"
              >
                {item.content}
              </div>
            ) : item.error ? (
              <div
                key={item.id}
                className="rounded border border-line bg-bad-soft/70 px-2.5 py-1.5 text-[11.5px] text-bad"
              >
                {item.error}
              </div>
            ) : (
              <div key={item.id} className="border-l border-line-strong pl-2.5">
                <ObsidianMarkdown
                  markdown={item.content}
                  isDark={isDark}
                  showFrontmatter={false}
                  compact
                />
              </div>
            )
          )
        )}

        {isStreaming && (
          <div className="border-l border-line-strong pl-2.5">
            {streamingText ? (
              <ObsidianMarkdown
                markdown={streamingText}
                isDark={isDark}
                showFrontmatter={false}
                compact
              />
            ) : (
              <span className="inline-flex items-center gap-1.5 text-[11.5px] text-ink-3">
                <Loader2 className="h-3 w-3 animate-spin" />
                正在快速澄清…
              </span>
            )}
          </div>
        )}
      </div>

      {/* Input */}
      <form
        onSubmit={handleSend}
        className="flex items-center gap-1.5 border-t border-line bg-panel px-2.5 py-1.5"
      >
        <input
          ref={inputRef}
          type="text"
          disabled={isStreaming}
          data-testid="side-chat-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
          }}
          placeholder="输入临时小问题（例如：这个符号是什么意思？）"
          className="min-w-0 flex-1 bg-transparent text-[12px] text-ink placeholder:text-ink-3 focus:outline-none"
        />
        <button
          type="submit"
          disabled={!input.trim() || isStreaming}
          aria-label="发送旁路提问"
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded bg-solid text-solid-fg transition hover:bg-solid-hover disabled:opacity-40"
        >
          {isStreaming ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Send className="h-3 w-3" />
          )}
        </button>
      </form>
    </div>
  );
};
