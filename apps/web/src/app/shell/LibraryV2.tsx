import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useMaybeAuth } from '@/app/auth/AuthProvider';
import { Ico } from './icons';
import { MY_FOLDER, type LibFolder, type LibItem, type V2Route } from './librarySpec';
import { PopMenu, type PopItem } from './PopMenu';
import { ConfirmDialog } from './library/ConfirmDialog';
import { lostAnswerText } from '@/shared/api/lostAnswer';
import {
  NO_ID_REASON,
  NO_VIEW_REASON,
  NO_WRITE_REASON,
  OPEN_SAVE_VIEW,
  SHARED_REASON,
  sharedChangeReason,
  systemReason,
  useLibraryWrites,
  writeError,
  type LibraryCallbacks,
} from './library/actions';
import { readCollapsed, writeCollapsed } from './library/collapsed';
import { useLibrarySource, type LibrarySource } from './library/sources';

export { readCollapsed, writeCollapsed };

// Loaded when first opened: it brings the dashboard editor's document code with it.
const NewDashboardDialog = lazy(() => import('./library/NewDashboardDialog'));
const MoveToFolderDialog = lazy(() => import('./library/MoveToFolderDialog'));

/** Alarm pages with a filter of their own that can be saved as a view. */
const SAVE_VIEW_PAGES = ['active', 'unacked', 'history'];

/**
 * A flat library lists its first folder's rows directly (`/<tab>/<id>`); any further folder of a flat library
 * (My trends, My views) holds stored items and opens `/<tab>/<folder.id>/<id>`.
 */
const hrefFor = (tab: string, flat: boolean, folder: LibFolder, item: LibItem, first = true) =>
  flat && first
    ? `/${tab}/${item.id}`
    : `/${tab}/${folder.path ?? folder.id}/${flat ? encodeURIComponent(item.id) : item.id}`;

const DELETE_TITLE: Partial<Record<string, string>> = {
  trends: 'Delete trend',
  alarms: 'Delete view',
  'saved-reports': 'Delete report',
};

/**
 * Where to go after the open item is deleted: the first remaining item of its folder, else the first item
 * of any folder, else the tab root.
 */
export function afterDeletePath(
  folders: readonly LibFolder[],
  folderId: string | null,
  deletedId: string,
  spec: { tab: string; flat: boolean } = { tab: 'dashboards', flat: false },
): string {
  const href = (f: LibFolder, i: LibItem) => hrefFor(spec.tab, spec.flat, f, i, f === folders[0]);
  const own = folders.find((f) => f.id === folderId);
  const sibling = own?.items.find((i) => i.id !== deletedId);
  if (own && sibling) return href(own, sibling);
  for (const f of folders) {
    const first = f.items.find((i) => i.id !== deletedId);
    if (first) return href(f, first);
  }
  return `/${spec.tab}`;
}

/**
 * The sliding left library panel (mockup `#library`): header with options and collapse, search, Back row,
 * numbered rows with a kebab menu, footer actions, and a 44 px rail when collapsed. Collapse is a user
 * action only, never automatic. Row actions write through `library/actions.ts` (rename, duplicate, delete,
 * copy); a missing callback disables its entry.
 */
export function LibraryV2({
  route,
  onCollapsed,
  source,
  actions = {},
}: {
  route: V2Route;
  onCollapsed: (c: boolean) => void;
  /** Rows per tab. Defaults to the tab's own source (static system items plus stored user items). */
  source?: LibrarySource | null;
  actions?: LibraryCallbacks;
}) {
  const own = useLibrarySource(route.tab);
  const src = source === undefined ? own : source;
  const spec = src?.spec;
  const folders = src ? src.folders() : [];
  const writes = useLibraryWrites();
  const nav = useNavigate();
  const auth = useMaybeAuth();
  const { pathname, search } = useLocation();
  const [creating, setCreating] = useState<'dashboard' | 'folder' | null>(null);
  const [moving, setMoving] = useState<LibItem | null>(null);
  const [renaming, setRenaming] = useState<{ key: string; value: string } | null>(null);
  const [confirmDel, setConfirmDel] = useState<LibItem | null>(null);
  const [msg, setMsg] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);
  const [q, setQ] = useState('');
  const [level, setLevel] = useState<'items' | 'folders'>('items');
  const [folderId, setFolderId] = useState<string | null>(route.folder);

  // The folder that holds the open item. A stored dashboard's URL says "my" whatever its folder, so its
  // folder is looked up; null while the list is not loaded or does not have it.
  const holder = folders.find(
    (f) => (f.path ?? f.id) === route.folder && f.items.some((i) => i.id === route.item),
  );
  const openFolder = spec?.tab === 'dashboards' ? (holder?.id ?? null) : null;

  // A new route shows its own folder's items again (mockup `onRoute`).
  useEffect(() => {
    setFolderId(openFolder ?? route.folder);
    setLevel('items');
  }, [route.tab, route.folder, route.item]); // eslint-disable-line react-hooks/exhaustive-deps
  // The open dashboard's folder changed (the list arrived, or it was moved): show it. A refetch that leaves
  // it where it was changes nothing, so the user can browse other folders.
  useEffect(() => {
    if (openFolder === null) return;
    setFolderId(openFolder);
    setLevel('items');
  }, [openFolder]);
  useEffect(() => {
    setQ('');
    setRenaming(null);
    setMsg(null);
    setCreating(null);
    setMoving(null);
  }, [route.tab]);

  // The folder on screen. When it is gone (its last dashboard was moved or deleted), the open dashboard's
  // folder is shown, else the folder list.
  const picked = folderId === null ? folders[0] : folders.find((f) => f.id === folderId);
  const current = picked ?? holder;
  const shownLevel = current ? level : 'folders';
  const lost = spec?.flat === false && folders.length > 0 && !picked;
  useEffect(() => {
    if (!lost) return;
    if (holder) setFolderId(holder.id);
    else setLevel('folders');
  }, [lost, holder?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!spec || folders.length === 0) return null;
  const nameLower = q.trim().toLowerCase();

  const commitRename = async (item: LibItem, value: string, key: string) => {
    const name = value.trim();
    setRenaming(null);
    if (!name || name === item.name) return;
    try {
      await writes.renameItem(item, name);
      setMsg(null);
    } catch (err) {
      setMsg({ kind: 'error', text: writeError(err, 'rename') });
      // what was typed stays; only Enter sends it, leaving the box does not
      if (lostAnswerText(err)) setRenaming((now) => now ?? { key, value });
    }
  };
  const run = async (verb: string, done: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
      setMsg({ kind: 'ok', text: done });
    } catch (err) {
      setMsg({ kind: 'error', text: writeError(err, verb) });
    }
  };
  const copyToMy = (item: LibItem) =>
    actions.onCopyToMy
      ? void actions.onCopyToMy(item)
      : void run('copy', 'Copied to My Dashboards.', async () => {
          const created = await writes.copyItem(item, `Copy of ${item.name}`);
          // The private copy opens straight away (mockup: it lands in My Dashboards).
          nav(`/dashboards/${MY_FOLDER}/${encodeURIComponent(created.id)}`);
        });

  /** "Copy to Shared Dashboards": a shared write needs `library.write.shared` (engineer and above; the server decides). */
  const copyToShared = (item: LibItem) =>
    void run('copy', 'Copied to Shared Dashboards.', async () => {
      const created = await writes.copyItem(item, `Copy of ${item.name}`, 'shared');
      nav(`/dashboards/${MY_FOLDER}/${encodeURIComponent(created.id)}`);
    });
  /** A duplicate of one's own dashboard stays in its folder; of someone else's it goes to "My Dashboards". */
  const duplicate = (item: LibItem) => {
    const me = auth?.me?.user.id;
    const own = item.scope === 'private' || (me !== undefined && item.ownerId === me);
    const folder = own ? (item.folder ?? '') : '';
    return run('duplicate', 'Duplicated.', () =>
      writes.copyItem(item, `Copy of ${item.name}`, 'private', folder),
    );
  };
  const sharedEntry = (item: LibItem): PopItem => {
    const roleDenied = auth !== null && !auth.can('library.write.shared');
    const noCopy = !item.apiId;
    return {
      // The reason is in the label as text, so it reads without a tooltip (a disabled entry takes no hover on touch).
      label: roleDenied
        ? 'Copy to Shared Dashboards (engineers and admins only)'
        : 'Copy to Shared Dashboards',
      disabled: roleDenied || noCopy,
      title: roleDenied ? SHARED_REASON : noCopy ? NO_ID_REASON : undefined,
      onClick: () => copyToShared(item),
    };
  };

  const menuFor = (key: string, href: string, item: LibItem): PopItem[] => {
    if (item.system) {
      // A copy is a private write: the role needs `library.write.private` (the server still decides).
      const roleDenied = auth !== null && !auth.can('library.write.private');
      const canCopy = Boolean(actions.onCopyToMy ?? item.apiId) && !roleDenied;
      return [
        ...(spec?.tab === 'dashboards'
          ? [
              {
                label: 'Copy to My Dashboards',
                disabled: !canCopy,
                title: roleDenied
                  ? 'Your role cannot change library items.'
                  : canCopy
                    ? undefined
                    : 'Available once system dashboards are stored.',
                onClick: () => copyToMy(item),
              },
              sharedEntry(item),
              { label: '', sep: true },
            ]
          : []),
        ...(spec?.tab === 'dashboards'
          ? [{ label: 'Edit', disabled: true, title: 'Built-in dashboard: copy it to edit' }]
          : []),
        { label: 'Rename', disabled: true, title: systemReason(route.tab) },
        { label: 'Delete', danger: true, disabled: true, title: systemReason(route.tab) },
      ];
    }
    // Role gate (the server still decides): a private write needs `library.write.private`, a shared item `.shared`.
    const sharedDenied =
      auth !== null && item.scope === 'shared' && !auth.can('library.write.shared');
    const denied = !auth
      ? undefined
      : sharedDenied
        ? sharedChangeReason(route.tab)
        : !auth.can('library.write.private')
          ? 'Your role cannot change library items.'
          : undefined;
    // The reason also reads as text in the label, so it shows without a tooltip (as DEV-041).
    const gated = (label: string) =>
      sharedDenied ? `${label} (engineers and admins only)` : label;
    const noId = !item.apiId || denied !== undefined;
    const noIdTitle = denied ?? (item.apiId ? undefined : NO_ID_REASON);
    return [
      ...(spec?.tab === 'dashboards'
        ? [
            {
              label: 'Edit',
              disabled: noId,
              title: noIdTitle,
              onClick: () => nav(`${href}?edit=1`),
            },
          ]
        : []),
      {
        label: gated('Rename'),
        disabled: noId,
        title: noIdTitle,
        onClick: () => setRenaming({ key, value: item.name }),
      },
      ...(spec?.tab === 'dashboards'
        ? [
            {
              label: gated('Move to folder'),
              disabled: noId,
              title: noIdTitle,
              onClick: () => {
                setMsg(null);
                setMoving(item);
              },
            },
          ]
        : []),
      ...(spec?.tab === 'dashboards' ? [sharedEntry(item)] : []),
      {
        label: 'Duplicate',
        disabled: !item.apiId || (auth !== null && !auth.can('library.write.private')),
        title:
          auth !== null && !auth.can('library.write.private')
            ? 'Your role cannot change library items.'
            : item.apiId
              ? undefined
              : NO_ID_REASON,
        onClick: () => void duplicate(item),
      },
      {
        label: gated('Delete'),
        danger: true,
        disabled: noId,
        title: noIdTitle,
        onClick: () => setConfirmDel(item),
      },
    ];
  };

  // "New view" saves the filter on screen: on a page without one it opens Active first.
  const newView = () => {
    const state = { [OPEN_SAVE_VIEW]: true };
    const here =
      route.folder === 'views' || (route.folder === null && SAVE_VIEW_PAGES.includes(route.id));
    if (here) nav({ pathname, search }, { replace: true, state });
    else nav('/alarms/active', { state });
  };
  const roleCannotWrite = auth !== null && !auth.can('library.write.private');
  /** The one thing this panel can create (footer "+" and the options menu); none on the other panels. */
  const create: { label: string; reason?: string; run: () => void } | null =
    spec.tab === 'dashboards'
      ? {
          label: 'New dashboard',
          reason: roleCannotWrite ? NO_WRITE_REASON : undefined,
          run: () => setCreating('dashboard'),
        }
      : spec.tab === 'trends'
        ? { label: 'New trend', run: () => nav('/trends/new') }
        : spec.tab === 'alarms'
          ? {
              label: 'New view',
              reason: roleCannotWrite ? NO_VIEW_REASON : undefined,
              run: newView,
            }
          : null;

  /** The names of the user's own folders, as shown. */
  const folderNames = folders.filter((f) => f.path !== undefined).map((f) => f.name);
  const openFolderRow = (id: string) => {
    setFolderId(id);
    setLevel('items');
  };

  const row = (folder: LibFolder, item: LibItem, idx: number, showFolder = false) => {
    const first = folder === folders[0];
    const href = hrefFor(spec.tab, spec.flat, folder, item, first);
    const active =
      spec.flat && first
        ? route.item === item.id
        : route.folder === (folder.path ?? folder.id) && route.item === item.id;
    const label = `${item.noNumber ? '' : `${idx + 1} - `}${item.name}`;
    const key = `${folder.path ?? folder.id}/${item.id}`;
    const editing = renaming?.key === key;
    return (
      <div key={key} className={`lib-row${active ? ' active' : ''}`}>
        {editing ? (
          <>
            <span className="lib-ico">
              <Ico name="grid" size={14} />
            </span>
            <input
              className="lib-rename"
              aria-label={`Rename ${item.name}`}
              value={renaming.value}
              autoFocus
              onChange={(e) => setRenaming({ key, value: e.target.value })}
              onBlur={() => setRenaming(null)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Escape') setRenaming(null);
                if (e.key === 'Enter') void commitRename(item, renaming.value, key);
              }}
            />
          </>
        ) : (
          <Link
            to={href}
            className="lib-link"
            aria-current={active ? 'page' : undefined}
            title={label}
            onKeyDown={(e) => {
              // A link activates on Enter only; the mockup's rows also take Space.
              if (e.key === ' ') {
                e.preventDefault();
                nav(href);
              }
            }}
          >
            <span className="lib-ico">
              <Ico name={item.noNumber ? 'plus' : 'grid'} size={14} />
            </span>
            <span className="lib-name">{label}</span>
            {item.badge && <span className="lib-badge">{item.badge}</span>}
            {showFolder && <span className="lib-folder">{folder.name}</span>}
          </Link>
        )}
        <PopMenu
          label={`More actions for ${item.name}`}
          triggerClass="lib-kebab"
          trigger={<Ico name="kebab" />}
          items={menuFor(key, href, item)}
        />
      </div>
    );
  };

  const list = () => {
    if (nameLower) {
      const rows = folders.flatMap((f) =>
        f.items
          .map((item, i) => ({ item, i }))
          .filter(({ item }) => item.name.toLowerCase().includes(nameLower))
          .map(({ item, i }) => row(f, item, i, !spec.flat)),
      );
      return rows.length ? rows : <div className="lib-empty">No matches</div>;
    }
    if (spec.flat)
      // The first folder is the library itself; a further one (My trends) is set off by its name.
      return folders.flatMap((f, fi) => [
        ...(fi > 0
          ? [
              <div key={`group-${f.id}`} className="lib-group-name">
                {f.name}
              </div>,
            ]
          : []),
        ...f.items.map((item, i) => row(f, item, i)),
      ]);
    if (shownLevel === 'folders') {
      return folders.map((f) => (
        <div
          key={f.id}
          className="lib-row folder"
          role="button"
          tabIndex={0}
          onClick={() => openFolderRow(f.id)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault(); // Space would scroll the list
            openFolderRow(f.id);
          }}
        >
          <span className="lib-ico">
            <Ico name="folder" size={14} />
          </span>
          <span className="lib-name">{f.name}</span>
          <span className="lib-chev">
            <Ico name="chevron" />
          </span>
        </div>
      ));
    }
    return current!.items.map((item, i) => row(current!, item, i));
  };

  const backFolder = !spec.flat && shownLevel === 'items' && !nameLower ? current : null;

  return (
    <>
      <div className="lib-rail">
        <button
          type="button"
          className="lib-iconbtn"
          title="Expand panel"
          aria-label="Expand library panel"
          onClick={() => onCollapsed(false)}
        >
          <Ico name="expand" />
        </button>
        <div className="lib-rail-title">{spec.title}</div>
      </div>
      <div className="lib-main">
        <div className="lib-head">
          <span className="lib-title">{spec.title}</span>
          <span className="lib-head-btns">
            {create && (
              <PopMenu
                label="Library options"
                triggerClass="lib-iconbtn"
                trigger={<Ico name="menu" />}
                align="left"
                items={[
                  {
                    label: create.label,
                    disabled: create.reason !== undefined,
                    title: create.reason,
                    onClick: create.run,
                  },
                  ...(spec.tab === 'dashboards'
                    ? [
                        {
                          label: 'New folder',
                          disabled: roleCannotWrite,
                          title: create.reason,
                          onClick: () => setCreating('folder'),
                        },
                      ]
                    : []),
                ]}
              />
            )}
            <button
              type="button"
              className="lib-iconbtn"
              title="Collapse panel"
              aria-label="Collapse library panel"
              onClick={() => onCollapsed(true)}
            >
              <Ico name="collapse" />
            </button>
          </span>
        </div>
        <label className="lib-search">
          <span>
            <Ico name="search" />
          </span>
          <input
            type="search"
            placeholder={`Search ${spec.title}...`}
            aria-label={`Search ${spec.title}`}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
        <div className="lib-back-slot">
          {backFolder && (
            <div className="lib-back">
              <button type="button" className="lib-backbtn" onClick={() => setLevel('folders')}>
                <span>
                  <Ico name="back" />
                </span>
                Back
              </button>
              <span className="lib-backname">{backFolder.name}</span>
            </div>
          )}
        </div>
        <div className="lib-list">{list()}</div>
        <div className="lib-foot">
          {msg && (
            <div className={`lib-msg ${msg.kind}`} role={msg.kind === 'error' ? 'alert' : 'status'}>
              {msg.text}
            </div>
          )}
          <div className="lib-note">Names are examples; meters are assigned by the user.</div>
          <div className="lib-foot-btns">
            {create && (
              <button
                type="button"
                title={create.reason ?? create.label}
                aria-label={create.label}
                disabled={create.reason !== undefined}
                onClick={create.run}
              >
                <Ico name="plus" />
              </button>
            )}
            {spec.tab === 'dashboards' && (
              <button
                type="button"
                title={create?.reason ?? 'New folder'}
                aria-label="New folder"
                disabled={roleCannotWrite}
                onClick={() => setCreating('folder')}
              >
                <Ico name="folderPlus" />
              </button>
            )}
            <button
              type="button"
              title="Home"
              aria-label="Home"
              onClick={() =>
                actions.onHome ? actions.onHome() : nav('/dashboards/plant-energy/summary')
              }
            >
              <Ico name="home" />
            </button>
          </div>
        </div>
      </div>
      {creating && (
        <Suspense fallback={null}>
          <NewDashboardDialog
            canShared={auth === null || auth.can('library.write.shared')}
            folders={creating === 'folder' ? folderNames : undefined}
            onClose={() => setCreating(null)}
          />
        </Suspense>
      )}
      {moving && (
        <Suspense fallback={null}>
          <MoveToFolderDialog item={moving} folders={folderNames} onClose={() => setMoving(null)} />
        </Suspense>
      )}
      {confirmDel && (
        <ConfirmDialog
          title={DELETE_TITLE[spec.tab] ?? 'Delete dashboard'}
          message={`Delete "${confirmDel.name}"? This cannot be undone.`}
          confirmLabel="Delete"
          onCancel={() => setConfirmDel(null)}
          onConfirm={() => {
            const item = confirmDel;
            setConfirmDel(null);
            void run('delete', 'Deleted.', async () => {
              const own = folders.find((f) => f.items.some((i) => i.id === item.id));
              await writes.deleteItem(item);
              if (route.item === item.id)
                // the open item is gone: an unsaved edit of it has nothing to stay for, so no question
                nav(afterDeletePath(folders, own?.id ?? route.folder, item.id, spec), {
                  state: { deletedItem: item.id },
                });
            });
          }}
        />
      )}
    </>
  );
}
