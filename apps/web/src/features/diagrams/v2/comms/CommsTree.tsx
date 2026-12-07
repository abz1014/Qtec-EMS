import { useId, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { StatusIcon } from './CommsDiagram';
import {
  LEVEL_WORD,
  endpointText,
  type CommsDevice,
  type CommsLevel,
  type CommsModel,
} from './model';

function Icon({ kind, hatched }: { kind: 'ok' | 'warn' | 'bad'; hatched?: boolean }) {
  return (
    <svg
      className={`cm-tree-ico${hatched ? ' hatched' : ''}`}
      width={16}
      height={16}
      viewBox="0 0 16 16"
      aria-hidden="true"
    >
      <StatusIcon cx={8} cy={8} kind={kind} />
    </svg>
  );
}

interface TreeNode {
  id: string;
  title: string;
  sub: string;
  icon: 'ok' | 'warn' | 'bad';
  hatched?: boolean;
  tag?: string;
  tagKind?: string;
  deviceId?: string;
  endpoint?: string;
  children?: TreeNode[];
}

const levelIcon = (l: CommsLevel): 'ok' | 'warn' | 'bad' => l;

function deviceNode(d: CommsDevice): TreeNode {
  return {
    id: `dev:${d.id}`,
    title: d.name,
    sub: d.sub,
    icon: d.status === 'ok' ? 'ok' : d.status === 'attention' ? 'warn' : 'bad',
    hatched: d.status === 'offline',
    tag: d.status === 'offline' ? 'Offline' : d.tag || 'Online',
    tagKind: d.status,
    deviceId: d.id,
  };
}

/** The model as nested nodes: diagram server > collector > connections > meters. */
export function treeOf(model: CommsModel): TreeNode {
  const conns: TreeNode[] = model.connections.map((c) => {
    const ep = endpointText(c.endpoint);
    return {
      id: `conn:${c.id}`,
      title: c.id,
      sub: `${c.typeLabel}${ep ? ` · ${ep}` : ''} · ${c.sub}`,
      icon: levelIcon(c.level),
      hatched: c.level === 'bad',
      tag: LEVEL_WORD[c.level],
      tagKind: c.level,
      children: c.devices.map(deviceNode),
    };
  });
  return {
    id: 'server',
    title: 'Diagram server',
    sub: 'Running',
    icon: 'ok',
    children: [
      {
        id: 'collector',
        title: 'Collector',
        sub: model.collector.sub,
        icon: levelIcon(model.collector.level),
        hatched: model.collector.level === 'bad',
        tag: LEVEL_WORD[model.collector.level],
        tagKind: model.collector.level,
        children: conns,
      },
    ],
  };
}

/**
 * Narrow-screen fallback (under 768 px): the same hierarchy as a WAI-ARIA tree. One tab stop; Up/Down/Home/End
 * move, Right/Left open, close or step in and out, Enter or Space opens a meter's device page.
 */
export function CommsTree({
  model,
  onOpen,
}: {
  model: CommsModel;
  onOpen: (deviceId: string) => void;
}) {
  const root = useRef<HTMLUListElement>(null);
  const uid = useId().replace(/:/g, '');
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [active, setActive] = useState('server');

  const rows = () =>
    Array.from(root.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? []);
  const focusRow = (el: HTMLElement | undefined) => {
    if (!el?.dataset.tid) return;
    setActive(el.dataset.tid);
    el.focus();
  };
  const flip = (id: string, open: boolean) =>
    setClosed((c) => {
      const n = new Set(c);
      if (open) n.delete(id);
      else n.add(id);
      return n;
    });

  const onKey = (e: KeyboardEvent<HTMLElement>, n: TreeNode) => {
    if (e.target !== e.currentTarget) return;
    const list = rows();
    const i = list.indexOf(e.currentTarget);
    const hasKids = !!n.children?.length;
    const isOpen = !closed.has(n.id);
    const stop = () => e.preventDefault();
    switch (e.key) {
      case 'ArrowDown':
        stop();
        focusRow(list[Math.min(list.length - 1, i + 1)]);
        break;
      case 'ArrowUp':
        stop();
        focusRow(list[Math.max(0, i - 1)]);
        break;
      case 'Home':
        stop();
        focusRow(list[0]);
        break;
      case 'End':
        stop();
        focusRow(list[list.length - 1]);
        break;
      case 'ArrowRight':
        if (hasKids) {
          stop();
          if (!isOpen) flip(n.id, true);
          else focusRow(list[i + 1]);
        }
        break;
      case 'ArrowLeft':
        stop();
        if (hasKids && isOpen) flip(n.id, false);
        else focusRow(list.find((x) => x.dataset.tid === e.currentTarget.dataset.pid));
        break;
      case 'Enter':
      case ' ':
        stop();
        if (n.deviceId) onOpen(n.deviceId);
        else if (hasKids) flip(n.id, !isOpen);
        break;
    }
  };

  let seq = 0;
  const render = (n: TreeNode, level: number, pid: string | null): ReactNode => {
    const hasKids = !!n.children?.length;
    const isOpen = !closed.has(n.id);
    const gid = `${uid}-g${seq++}`;
    // The treeitem is the row only; its group is a sibling that the row owns (aria-owns). That keeps the
    // item's name to its own text, which axe's label-content-name-mismatch rule needs.
    return (
      <li key={n.id} role="none">
        <div
          role="treeitem"
          data-tid={n.id}
          data-pid={pid ?? undefined}
          aria-level={level}
          aria-expanded={hasKids ? isOpen : undefined}
          aria-owns={hasKids && isOpen ? gid : undefined}
          tabIndex={active === n.id ? 0 : -1}
          className={`cm-tree-item${n.deviceId ? ' meter' : ''}${n.hatched ? ' off' : ''}`}
          onFocus={(e) => {
            if (e.target === e.currentTarget) setActive(n.id);
          }}
          onKeyDown={(e) => onKey(e, n)}
          onClick={() => {
            if (n.deviceId) onOpen(n.deviceId);
            else if (hasKids) flip(n.id, !isOpen);
          }}
        >
          <div className="cm-tree-row">
            <Icon kind={n.icon} hatched={n.hatched} />
            <span className="cm-tree-main">
              <b>{n.title}</b>
              <span className="cm-tree-sub">{n.sub}</span>
            </span>
            {n.tag && <span className={`cm-tree-tag ${n.tagKind ?? ''}`}>{n.tag}</span>}
          </div>
        </div>
        {hasKids && isOpen && (
          <ul role="group" id={gid}>
            {n.children!.map((c) => render(c, level + 1, n.id))}
          </ul>
        )}
      </li>
    );
  };

  return (
    <ul
      ref={root}
      role="tree"
      aria-label="Communications"
      className="cm-tree"
      data-testid="comms-tree"
    >
      {render(treeOf(model), 1, null)}
    </ul>
  );
}
