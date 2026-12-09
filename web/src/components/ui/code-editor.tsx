import { lazy, Suspense } from 'react';
import { cn } from '@/lib/utils';
import { Skeleton } from './display';

export type EditorLanguage = 'php' | 'javascript' | 'typescript' | 'json' | 'css' | 'html' | 'xml' | 'markdown' | 'python' | 'sql' | 'yaml' | 'text';

export interface CodeEditorProps {
  value: string;
  onChange?: (value: string) => void;
  /** Language; when omitted it is detected from `filename`. */
  language?: EditorLanguage;
  /** e.g. 'index.php', '.htaccess', 'config.yaml' — picks the syntax highlighting. */
  filename?: string;
  readOnly?: boolean;
  /** CSS height (default 420px). Use '100%' inside a sized container. */
  height?: string;
  minHeight?: string;
  maxHeight?: string;
  /** Soft-wrap long lines. */
  wrap?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  /** Ctrl/Cmd+S handler. */
  onSave?: () => void;
  className?: string;
}

const EXT: Record<string, EditorLanguage> = {
  php: 'php', phtml: 'php', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript',
  json: 'json', css: 'css', scss: 'css', less: 'css', html: 'html', htm: 'html', tpl: 'html', xml: 'xml', svg: 'xml',
  md: 'markdown', markdown: 'markdown', py: 'python', sql: 'sql', yaml: 'yaml', yml: 'yaml',
};

/** Detect the editor language from a file name. */
export function languageFromFilename(name: string | undefined): EditorLanguage {
  if (!name) return 'text';
  const base = name.split('/').pop()!.toLowerCase();
  const ext = base.includes('.') ? base.split('.').pop()! : '';
  return EXT[ext] ?? 'text';
}

const Impl = lazy(() => import('./lazy/code-editor-impl'));

/**
 * Code editor (CodeMirror 6, loaded on demand). Light/dark follows the panel theme.
 *   <CodeEditor filename="index.php" value={code} onChange={setCode} onSave={save} />
 */
export function CodeEditor(props: CodeEditorProps) {
  const language = props.language ?? languageFromFilename(props.filename);
  return (
    <div className={cn('overflow-hidden rounded-lg border border-line bg-surface', props.className)}>
      <Suspense fallback={<Skeleton className="rounded-none" style={{ height: props.height ?? '420px' }} />}>
        <Impl {...props} className={undefined} language={language} />
      </Suspense>
    </div>
  );
}
