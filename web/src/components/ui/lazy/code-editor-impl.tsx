import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { php } from '@codemirror/lang-php';
import { python } from '@codemirror/lang-python';
import { sql } from '@codemirror/lang-sql';
import { xml } from '@codemirror/lang-xml';
import { yaml } from '@codemirror/lang-yaml';
import CodeMirror, { EditorView, type Extension } from '@uiw/react-codemirror';
import { useMemo } from 'react';
import { useTheme } from '@/lib/theme';
import type { CodeEditorProps, EditorLanguage } from '../code-editor';

function languageExtension(lang: EditorLanguage | undefined): Extension[] {
  switch (lang) {
    case 'php':
      return [php()];
    case 'javascript':
      return [javascript({ jsx: true })];
    case 'typescript':
      return [javascript({ jsx: true, typescript: true })];
    case 'json':
      return [json()];
    case 'css':
      return [css()];
    case 'html':
      return [html()];
    case 'xml':
      return [xml()];
    case 'markdown':
      return [markdown()];
    case 'python':
      return [python()];
    case 'sql':
      return [sql()];
    case 'yaml':
      return [yaml()];
    default:
      return [];
  }
}

export default function CodeEditorImpl({ value, onChange, language, readOnly, height = '420px', minHeight, maxHeight, wrap, placeholder, autoFocus, className, onSave }: CodeEditorProps & { language?: EditorLanguage }) {
  const { resolved } = useTheme();
  const extensions = useMemo(() => {
    const ext: Extension[] = [...languageExtension(language), EditorView.theme({
        '&': { fontSize: '13px' },
        '.cm-content, .cm-gutters': { fontFamily: 'var(--font-mono)' },
        // Blend with the panel surfaces in both themes (syntax colours come from the light/dark theme).
        '&.cm-editor': { backgroundColor: 'var(--kp-surface)' },
        '&.cm-editor .cm-gutters': { backgroundColor: 'var(--kp-surface-2)', color: 'var(--kp-fg-subtle)', borderRight: '1px solid var(--kp-line)' },
      })];
    if (wrap) ext.push(EditorView.lineWrapping);
    if (onSave)
      ext.push(
        EditorView.domEventHandlers({
          keydown: (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
              e.preventDefault();
              onSave();
              return true;
            }
            return false;
          },
        }),
      );
    return ext;
  }, [language, wrap, onSave]);
  return (
    <CodeMirror
      value={value}
      onChange={onChange}
      readOnly={readOnly}
      editable={!readOnly}
      height={height}
      minHeight={minHeight}
      maxHeight={maxHeight}
      theme={resolved}
      placeholder={placeholder}
      autoFocus={autoFocus}
      extensions={extensions}
      basicSetup={{ highlightActiveLine: !readOnly, foldGutter: true, tabSize: 4 }}
      className={className}
    />
  );
}
