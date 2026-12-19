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
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-sm"
      onClick={() => {
        if (!isSaving) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-book-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white shadow-xl dark:border-slate-800 dark:bg-[#131C2E]"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#E5EAF0] px-5 py-4 dark:border-slate-800">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#BAE6FD]/80 bg-[#F0F9FF] text-[#0284C7] dark:border-sky-800/60 dark:bg-sky-950/60 dark:text-sky-400">
              <Tag className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="edit-book-modal-title"
                className="truncate text-[15px] font-semibold text-[#0F172A] dark:text-slate-100"
              >
                编辑教材分类与模板
              </h2>
              <p className="mt-0.5 truncate font-mono text-[11px] text-[#64748B] dark:text-slate-400">
                {book.slug}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            aria-label="关闭分类编辑弹窗"
            className="rounded-lg p-1.5 text-[#94A3B8] transition hover:bg-slate-100 hover:text-[#475569] disabled:opacity-40 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {error && (
            <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50/80 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-800/70 dark:bg-rose-950/40 dark:text-rose-300">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Book Title */}
          <div>
            <label
              htmlFor="edit-book-title"
              className="mb-1.5 block text-xs font-medium text-[#334155] dark:text-slate-300"
            >
              教材名称
            </label>
            <input
              id="edit-book-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="输入教材显示标题"
              className="w-full rounded-xl border border-[#DCE4EE] bg-white px-3 py-2 text-xs text-[#0F172A] placeholder:text-[#94A3B8] transition focus:border-[#0284C7] focus:outline-none focus:ring-2 focus:ring-[#0284C7]/15 dark:border-slate-700 dark:bg-[#0F172A] dark:text-slate-100 dark:focus:border-sky-400"
            />
          </div>

          {/* Concrete Subject + Optional Sub-topic */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="edit-book-subject"
                className="mb-1.5 block text-xs font-medium text-[#334155] dark:text-slate-300"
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
                className="w-full rounded-xl border border-[#DCE4EE] bg-white px-3 py-2 text-xs text-[#0F172A] placeholder:text-[#94A3B8] transition focus:border-[#0284C7] focus:outline-none focus:ring-2 focus:ring-[#0284C7]/15 dark:border-slate-700 dark:bg-[#0F172A] dark:text-slate-100 dark:focus:border-sky-400"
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
                className="mb-1.5 block text-xs font-medium text-[#334155] dark:text-slate-300"
              >
                细分专题（可选）
              </label>
              <input
                id="edit-book-course"
                type="text"
                value={course}
                onChange={(e) => setCourse(e.target.value)}
                placeholder="如 考研强化，可留空"
                className="w-full rounded-xl border border-[#DCE4EE] bg-white px-3 py-2 text-xs text-[#0F172A] placeholder:text-[#94A3B8] transition focus:border-[#0284C7] focus:outline-none focus:ring-2 focus:ring-[#0284C7]/15 dark:border-slate-700 dark:bg-[#0F172A] dark:text-slate-100 dark:focus:border-sky-400"
              />
            </div>
          </div>

          {/* Quick Concrete Subject Chips */}
          {quickSubjects.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-0.5 text-[11px] text-[#94A3B8] dark:text-slate-500">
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
                        ? 'border-[#BAE6FD] bg-[#F0F9FF] text-[#0369A1] dark:border-sky-700 dark:bg-sky-950/60 dark:text-sky-300'
                        : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#475569] hover:border-[#CBD5E1] hover:bg-white hover:text-[#0F172A] dark:border-slate-700/80 dark:bg-slate-800/60 dark:text-slate-300 dark:hover:bg-slate-800'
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
            <div className="mb-2 text-xs font-medium text-[#334155] dark:text-slate-300">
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
                    className={`flex w-full items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-left transition ${
                      selected
                        ? 'border-[#0284C7] bg-[#F0F9FF]/80 ring-1 ring-[#0284C7]/15 dark:border-sky-500/80 dark:bg-sky-950/35 dark:ring-sky-500/20'
                        : 'border-[#E2E8F0] bg-white hover:border-[#CBD5E1] hover:bg-[#F8FAFC] dark:border-slate-800 dark:bg-[#0F172A] dark:hover:border-slate-700'
                    }`}
                  >
                    <span
                      className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                        selected
                          ? 'border-[#0284C7] bg-[#0284C7] dark:border-sky-400 dark:bg-sky-400'
                          : 'border-[#CBD5E1] bg-white dark:border-slate-600 dark:bg-transparent'
                      }`}
                    >
                      {selected && (
                        <span className="h-1.5 w-1.5 rounded-full bg-white dark:bg-slate-950" />
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div
                        className={`text-xs font-semibold ${
                          selected
                            ? 'text-[#0369A1] dark:text-sky-300'
                            : 'text-[#0F172A] dark:text-slate-100'
                        }`}
                      >
                        {tpl.label}
                      </div>
                      <div className="mt-0.5 text-[11px] leading-relaxed text-[#64748B] dark:text-slate-400">
                        {tpl.desc}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Live Obsidian Path Preview */}
          <div className="flex items-start gap-2.5 rounded-xl border border-[#BAE6FD]/80 bg-[#F0F9FF] px-3.5 py-2.5 text-xs dark:border-sky-800/50 dark:bg-sky-950/35">
            <FolderTree className="mt-0.5 h-4 w-4 shrink-0 text-[#0284C7] dark:text-sky-400" />
            <div className="min-w-0 flex-1">
              <div className="text-[11px] font-medium text-[#0369A1] dark:text-sky-300">
                Obsidian 同步目录预览
              </div>
              <div className="mt-0.5 break-all font-mono text-[11.5px] text-[#1E293B] dark:text-slate-200">
                {previewPath}/
              </div>
            </div>
          </div>

          {/* Footer */}
          <div className="flex items-center justify-end gap-2 border-t border-[#E5EAF0] pt-4 dark:border-slate-800">
            <button
              type="button"
              disabled={isSaving}
              onClick={onClose}
              className="rounded-xl border border-[#E2E8F0] bg-white px-4 py-2 text-xs font-medium text-[#475569] transition hover:bg-[#F8FAFC] hover:text-[#0F172A] disabled:opacity-40 dark:border-slate-700 dark:bg-transparent dark:text-slate-300 dark:hover:bg-slate-800"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#0284C7] px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-[#0369A1] disabled:opacity-60 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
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
