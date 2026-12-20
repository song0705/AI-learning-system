import React, { useEffect, useState } from 'react';
import { AlertCircle, FolderTree, Loader2, Save, Tag, X } from 'lucide-react';
import type {
  BookSummary,
  BookTaxonomyUpdatePayload,
  TaxonomyConfig,
  TemplateProfile,
} from '../types';
import {
  buildObsidianTargetPreview,
  DEFAULT_TEMPLATES,
  normalizeSubject,
  normalizeTemplateProfile,
} from '../utils/taxonomy';

interface EditBookModalProps {
  book: BookSummary | null;
  taxonomy: TaxonomyConfig;
  subjectSuggestions: string[];
  obsidianSubdir: string;
  onClose: () => void;
  onSave: (slug: string, payload: BookTaxonomyUpdatePayload) => Promise<void>;
}

const QUICK_SUBJECT_LIMIT = 8;

export const EditBookModal: React.FC<EditBookModalProps> = ({
  book,
  taxonomy,
  subjectSuggestions,
  obsidianSubdir,
  onClose,
  onSave,
}) => {
  const [title, setTitle] = useState('');
  const [subject, setSubject] = useState('');
  const [course, setCourse] = useState('');
  const [templateProfile, setTemplateProfile] = useState<TemplateProfile>('stem_math');
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!book) return;
    setTitle(book.title || '');
    setSubject(normalizeSubject(book.subject));
    setCourse(book.course || '');
    setTemplateProfile(normalizeTemplateProfile(book.template_profile));
    setError(null);
  }, [book]);

  useEffect(() => {
    if (!book) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSaving) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [book, isSaving, onClose]);

  if (!book) return null;

  const templateOptions =
    taxonomy.templates && taxonomy.templates.length > 0
      ? taxonomy.templates
      : DEFAULT_TEMPLATES;

  const quickSubjects = subjectSuggestions
    .filter((s) => s !== '未分类')
    .slice(0, QUICK_SUBJECT_LIMIT);

  const previewPath = buildObsidianTargetPreview(obsidianSubdir, {
    slug: book.slug,
    subject: subject.trim() || '未分类',
    course: course.trim(),
    source_kind: book.source_kind,
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    setError(null);
    try {
      const payload: BookTaxonomyUpdatePayload = {
        subject: subject.trim() || '未分类',
        course: course.trim(),
        template_profile: templateProfile,
      };
      const cleanedTitle = title.trim();
      if (cleanedTitle && cleanedTitle !== book.title) {
        payload.title = cleanedTitle;
      }
      await onSave(book.slug, payload);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存教材分类失败');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-solid/45 p-4 backdrop-blur-sm"
      onClick={() => {
        if (!isSaving) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-book-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-md border border-line bg-panel shadow-pop"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line-strong/80 bg-selected text-accent">
              <Tag className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="edit-book-modal-title"
                className="truncate text-[15px] font-semibold text-ink"
              >
                编辑教材分类与模板
              </h2>
              <p className="mt-0.5 truncate font-mono text-[11px] text-ink-2">
                {book.slug}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            aria-label="关闭分类编辑弹窗"
            className="rounded p-1.5 text-ink-3 transition hover:bg-muted hover:text-ink-2 disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {error && (
            <div className="flex items-center gap-2 rounded-md border border-line bg-bad-soft/80 px-3.5 py-2.5 text-xs text-bad">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Book Title */}
          <div>
            <label
              htmlFor="edit-book-title"
              className="mb-1.5 block text-xs font-medium text-ink-2"
            >
              教材名称
            </label>
            <input
              id="edit-book-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="输入教材显示标题"
              className="w-full rounded-md border border-line bg-panel px-3 py-2 text-xs text-ink placeholder:text-ink-3 transition focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/15"
            />
          </div>

          {/* Concrete Subject + Optional Sub-topic */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="edit-book-subject"
                className="mb-1.5 block text-xs font-medium text-ink-2"
              >
                具体学科
              </label>
              <input
                id="edit-book-subject"
                type="text"
                list="edit-book-subject-presets"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="如 数据库系统、线性代数"
                className="w-full rounded-md border border-line bg-panel px-3 py-2 text-xs text-ink placeholder:text-ink-3 transition focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/15"
              />
              <datalist id="edit-book-subject-presets">
                {subjectSuggestions.map((item) => (
                  <option key={item} value={item} />
                ))}
              </datalist>
            </div>

            <div>
              <label
                htmlFor="edit-book-course"
                className="mb-1.5 block text-xs font-medium text-ink-2"
              >
                细分专题（可选）
              </label>
              <input
                id="edit-book-course"
                type="text"
                value={course}
                onChange={(e) => setCourse(e.target.value)}
                placeholder="如 考研强化，可留空"
                className="w-full rounded-md border border-line bg-panel px-3 py-2 text-xs text-ink placeholder:text-ink-3 transition focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/15"
              />
            </div>
          </div>

          {/* Quick Concrete Subject Chips */}
          {quickSubjects.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-0.5 text-[11px] text-ink-3">
                常用学科：
              </span>
              {quickSubjects.map((preset) => {
                const isSelected = subject.trim() === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setSubject(preset)}
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition ${
                      isSelected
                        ? 'border-line-strong bg-selected text-accent'
                        : 'border-line bg-paper text-ink-2 hover:border-line-strong hover:bg-panel hover:text-ink'
                    }`}
                  >
                    {preset}
                  </button>
                );
              })}
            </div>
          )}

          {/* Discipline Note Template Selector */}
          <div>
            <div className="mb-2 text-xs font-medium text-ink-2">
              笔记模板
            </div>
            <div className="space-y-2">
              {templateOptions.map((tpl) => {
                const selected = templateProfile === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => setTemplateProfile(tpl.id)}
                    aria-pressed={selected}
                    className={`flex w-full items-start gap-2.5 rounded-md border px-3.5 py-2.5 text-left transition ${
                      selected
                        ? 'border-accent bg-selected/80 ring-1 ring-accent/15'
                        : 'border-line bg-panel hover:border-line-strong hover:bg-paper'
                    }`}
                  >
                    <span
                      className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                        selected
                          ? 'border-accent bg-accent'
                          : 'border-line-strong bg-panel'
                      }`}
                    >
                      {selected && (
                        <span className="h-1.5 w-1.5 rounded-full bg-panel" />
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div
                        className={`text-xs font-semibold ${
                          selected
                            ? 'text-accent'
                            : 'text-ink'
                        }`}
                      >
                        {tpl.label}
                      </div>
                      <div className="mt-0.5 text-[11px] leading-relaxed text-ink-2">
                        {tpl.desc}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Live Obsidian Path Preview */}
          <div className="flex items-start gap-2.5 rounded-md border border-line-strong/80 bg-selected px-3.5 py-2.5 text-xs">
            <FolderTree className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
            <div className="min-w-0 flex-1">
              <div className="text-[11px] font-medium text-accent">
                Obsidian 同步目录预览
              </div>
              <div className="mt-0.5 break-all font-mono text-[11.5px] text-ink">
                {previewPath}/
              </div>
            </div>
          </div>

          {/* Footer */}
          <div className="flex items-center justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              disabled={isSaving}
              onClick={onClose}
              className="rounded-md border border-line bg-panel px-4 py-2 text-xs font-medium text-ink-2 transition hover:bg-paper hover:text-ink disabled:opacity-40"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="inline-flex items-center gap-1.5 rounded-md bg-solid px-4 py-2 text-xs font-semibold text-solid-fg transition hover:bg-solid-hover disabled:opacity-60"
            >
              {isSaving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              <span>保存分类</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
