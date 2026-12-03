import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Ico } from './icons';
import { LIBRARY_SPECS, type LibFolder, type LibItem, type V2Route } from './librarySpec';
import { PopMenu } from './PopMenu';

const KEY = 'ems.lib.collapsed';

export const readCollapsed = (): boolean => {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
};
export const writeCollapsed = (c: boolean) => {
  try {
    localStorage.setItem(KEY, c ? '1' : '0');
  } catch {
    /* storage unavailable */
  }
};

const hrefFor = (tab: string, flat: boolean, folder: LibFolder, item: LibItem) =>
  flat ? `/${tab}/${item.id}` : `/${tab}/${folder.id}/${item.id}`;

/**
 * The sliding left library panel (mockup `#library`): header with options and collapse, search, Back row,
 * numbered rows with a kebab menu, footer actions, and a 44 px rail when collapsed. Collapse is a user
 * action only, never automatic. Row actions are inert until the library task (C3) wires them.
 */
export function LibraryV2({
  route,
  onCollapsed,
}: {
  route: V2Route;
  onCollapsed: (c: boolean) => void;
}) {
  const spec = LIBRARY_SPECS[route.tab];
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [level, setLevel] = useState<'items' | 'folders'>('items');
  const [folderId, setFolderId] = useState<string | null>(route.folder);

  // A new route shows its own folder's items again (mockup `onRoute`).
  useEffect(() => {
    setFolderId(route.folder);
    setLevel('items');
  }, [route.tab, route.folder]);
  useEffect(() => setQ(''), [route.tab]);

  if (!spec) return null;
  const nameLower = q.trim().toLowerCase();

  const row = (folder: LibFolder, item: LibItem, idx: number, showFolder = false) => {
    const href = hrefFor(spec.tab, spec.flat, folder, item);
    const active = spec.flat
      ? route.item === item.id
      : route.folder === folder.id && route.item === item.id;
    const label = `${item.noNumber ? '' : `${idx + 1} - `}${item.name}`;
    return (
      <div key={`${folder.id}/${item.id}`} className={`lib-row${active ? ' active' : ''}`}>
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
        <PopMenu
          label={`More actions for ${item.name}`}
          triggerClass="lib-kebab"
          trigger={<Ico name="kebab" />}
          items={[
            { label: 'Rename', disabled: true },
            { label: 'Duplicate', disabled: true },
            { label: 'Delete', danger: true, disabled: true },
          ]}
        />
      </div>
    );
  };

  const list = () => {
    if (nameLower) {
      const rows = spec.folders.flatMap((f) =>
        f.items
          .map((item, i) => ({ item, i }))
          .filter(({ item }) => item.name.toLowerCase().includes(nameLower))
          .map(({ item, i }) => row(f, item, i, !spec.flat)),
      );
      return rows.length ? rows : <div className="lib-empty">No matches</div>;
    }
    if (spec.flat) return spec.folders[0]!.items.map((item, i) => row(spec.folders[0]!, item, i));
    if (level === 'folders') {
      return spec.folders.map((f) => (
        <div
          key={f.id}
          className="lib-row folder"
          role="button"
          tabIndex={0}
          onClick={() => {
            setFolderId(f.id);
            setLevel('items');
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              setFolderId(f.id);
              setLevel('items');
            }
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
    const folder = spec.folders.find((f) => f.id === folderId) ?? spec.folders[0]!;
    return folder.items.map((item, i) => row(folder, item, i));
  };

  const backFolder =
    !spec.flat && level === 'items' && !nameLower
      ? (spec.folders.find((f) => f.id === folderId) ?? spec.folders[0]!)
      : null;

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
            <PopMenu
              label="Library options"
              triggerClass="lib-iconbtn"
              trigger={<Ico name="menu" />}
              align="left"
              items={[
                { label: 'New dashboard', disabled: true },
                { label: 'Import', disabled: true },
              ]}
            />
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
          <div className="lib-note">Names are examples; meters are assigned by the user.</div>
          <div className="lib-foot-btns">
            <button type="button" title="New" aria-label="New item" disabled>
              <Ico name="plus" />
            </button>
            <button type="button" title="New folder" aria-label="New folder" disabled>
              <Ico name="folderPlus" />
            </button>
            <button
              type="button"
              title="Home"
              aria-label="Home"
              onClick={() => nav('/dashboards/plant-energy/summary')}
            >
              <Ico name="home" />
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
