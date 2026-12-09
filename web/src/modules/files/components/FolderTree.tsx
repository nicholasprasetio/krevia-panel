import { ChevronRight, Folder, FolderOpen, House } from 'lucide-react';
import { useEffect, useState, type DragEvent } from 'react';
import { Skeleton } from '@/components/ui';
import { useApi } from '@/lib/query';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import type { TreeNode } from '../api';

export const DRAG_TYPE = 'application/x-kp-paths';

interface TreeProps {
  base: string;
  current: string;
  hidden?: boolean;
  /** Called when a folder is chosen. */
  onSelect: (path: string) => void;
  /** Drop of dragged items onto a folder (move). */
  onDropPaths?: (paths: string[], destination: string) => void;
  /** Folders (paths) that should not be selectable (e.g. the ones being moved). */
  disabledPaths?: string[];
  className?: string;
}

/** Lazy folder tree: children are fetched when a node is expanded. */
export function FolderTree({ base, current, hidden, onSelect, onDropPaths, disabledPaths = [], className }: TreeProps) {
  const [open, setOpen] = useState<Set<string>>(() => new Set(['']));

  // Keep the ancestors of the current folder open.
  useEffect(() => {
    setOpen((prev) => {
      const next = new Set(prev);
      const parts = current.split('/').filter(Boolean);
      let acc = '';
      next.add('');
      for (const p of parts.slice(0, -1)) {
        acc = acc ? `${acc}/${p}` : p;
        next.add(acc);
      }
      return next.size === prev.size ? prev : next;
    });
  }, [current]);

  const toggle = (path: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  return (
    <div role="tree" aria-label={t('Folder', 'Folders')} className={cn('grid gap-0.5 text-[13px]', className)}>
      <Row
        node={{ name: t('Beranda', 'Home'), path: '', has_children: true }}
        depth={0}
        isRoot
        open={open}
        toggle={toggle}
        {...{ base, current, hidden, onSelect, onDropPaths, disabledPaths }}
      />
    </div>
  );
}

interface RowProps extends Omit<TreeProps, 'className'> {
  node: TreeNode;
  depth: number;
  isRoot?: boolean;
  open: Set<string>;
  toggle: (path: string) => void;
}

function Row({ node, depth, isRoot, open, toggle, base, current, hidden, onSelect, onDropPaths, disabledPaths = [] }: RowProps) {
  const expanded = open.has(node.path);
  const selected = current === node.path;
  const disabled = disabledPaths.some((p) => node.path === p || node.path.startsWith(p + '/'));
  const [over, setOver] = useState(false);
  const Icon = isRoot ? House : expanded || selected ? FolderOpen : Folder;

  const onDragOver = (e: DragEvent) => {
    if (!onDropPaths || !e.dataTransfer.types.includes(DRAG_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setOver(true);
  };
  const onDrop = (e: DragEvent) => {
    setOver(false);
    if (!onDropPaths) return;
    const raw = e.dataTransfer.getData(DRAG_TYPE);
    if (!raw) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      onDropPaths(JSON.parse(raw) as string[], node.path);
    } catch {
      /* ignore malformed payload */
    }
  };

  return (
    <div role="none">
      <div
        role="treeitem"
        aria-expanded={node.has_children ? expanded : undefined}
        aria-selected={selected}
        className={cn(
          'group flex items-center rounded-md pr-1 transition-colors',
          selected ? 'bg-primary-soft text-primary-text' : 'text-fg hover:bg-surface-2',
          over && 'ring-2 ring-primary',
          disabled && 'opacity-50',
        )}
        style={{ paddingLeft: depth * 12 + 2 }}
        onDragOver={onDragOver}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        {node.has_children ? (
          <button
            type="button"
            onClick={() => toggle(node.path)}
            className="grid size-6 shrink-0 place-items-center rounded text-fg-subtle hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
            aria-label={expanded ? t('Ciutkan', 'Collapse') : t('Buka', 'Expand')}
          >
            <ChevronRight className={cn('size-3.5 transition-transform', expanded && 'rotate-90')} aria-hidden />
          </button>
        ) : (
          <span className="size-6 shrink-0" aria-hidden />
        )}
        <button
          type="button"
          disabled={disabled}
          onClick={() => onSelect(node.path)}
          className="flex min-w-0 flex-1 items-center gap-2 rounded py-1.5 pr-1 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
        >
          <Icon className={cn('size-4 shrink-0', selected ? 'text-primary-text' : 'text-fg-muted')} aria-hidden />
          <span className={cn('truncate', selected && 'font-semibold')}>{node.name}</span>
        </button>
      </div>
      {expanded && node.has_children && (
        <Children {...{ node, depth, open, toggle, base, current, hidden, onSelect, onDropPaths, disabledPaths }} />
      )}
    </div>
  );
}

function Children(props: Omit<RowProps, 'isRoot'>) {
  const { node, depth, base, hidden } = props;
  const q = useApi<{ items: TreeNode[] }>(`${base}/tree`, { params: { path: node.path, hidden: hidden ? 1 : 0 }, keepPrevious: true });
  if (q.isLoading)
    return (
      <div className="grid gap-1 py-1" style={{ paddingLeft: (depth + 1) * 12 + 8 }}>
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-4 w-20" />
      </div>
    );
  const items = q.data?.items ?? [];
  if (q.error)
    return <div className="py-1 text-xs text-danger" style={{ paddingLeft: (depth + 1) * 12 + 8 }}>{t('Gagal memuat folder', 'Could not load folders')}</div>;
  if (!items.length) return null;
  return (
    <div role="group">
      {items.map((n) => (
        <Row key={n.path} {...props} node={n} depth={depth + 1} isRoot={false} />
      ))}
    </div>
  );
}
