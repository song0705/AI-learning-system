import { Component, lazy, Suspense, type ComponentProps, type ReactNode } from 'react';

const Renderer = lazy(async () => ({
  default: (await import('./ObsidianMarkdown')).ObsidianMarkdown,
}));

// Keep the editor and other messages available if a chunk or a note fails to render.
class PreviewBoundary extends Component<{ markdown: string; children: ReactNode }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div>
        <p role="alert" className="text-sm text-amber-700 dark:text-amber-400">
          预览失败，已显示原文。保存草稿后可刷新页面重试。
        </p>
        <pre className="whitespace-pre-wrap break-words">{this.props.markdown}</pre>
      </div>
    );
  }
}

export function ObsidianMarkdown(props: ComponentProps<typeof Renderer>) {
  return (
    <PreviewBoundary markdown={props.markdown}>
      <Suspense fallback={<span role="status" className="text-sm text-slate-500">正在加载预览…</span>}>
        <Renderer {...props} />
      </Suspense>
    </PreviewBoundary>
  );
}
