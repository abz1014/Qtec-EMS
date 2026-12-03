/**
 * Layout-integrity audit. `auditLayout` is serialised by Playwright and executed inside the page, so it
 * must stay self-contained: no imports, no references to anything outside its own body.
 */
export type LayoutKind =
  | 'hscroll'
  | 'clipped-x'
  | 'clipped-y'
  | 'text-clipped'
  | 'text-overlap'
  | 'interactive-overlap'
  | 'interactive-obscured'
  | 'outside-viewport'
  | 'outside-parent'
  | 'zero-size-focusable'
  | 'invisible-focusable'
  | 'broken-image'
  | 'font-missing'
  | 'font-not-loaded';

export interface LayoutIssue {
  kind: LayoutKind;
  severity: 'error' | 'warn';
  selector: string;
  message: string;
}

export function auditLayout(maxPerKind: number): LayoutIssue[] {
  const issues: LayoutIssue[] = [];
  const perKind: Record<string, number> = {};
  const seen = new Set<string>();

  const selectorOf = (start: Element): string => {
    const parts: string[] = [];
    let n: Element | null = start;
    for (let i = 0; n && i < 5 && n !== document.documentElement; i++) {
      const tag = n.tagName.toLowerCase();
      if (n.id) {
        parts.unshift(`${tag}#${n.id}`);
        break;
      }
      const tid = n.getAttribute('data-testid');
      if (tid) {
        parts.unshift(`${tag}[data-testid="${tid}"]`);
        break;
      }
      const raw = n.getAttribute('class') ?? '';
      const cls = raw
        .trim()
        .split(/\s+/)
        .filter((c) => c && /^[A-Za-z_][\w-]*$/.test(c))
        .slice(0, 2)
        .map((c) => '.' + c)
        .join('');
      const parent: Element | null = n.parentElement;
      let nth = '';
      if (parent) {
        const same = Array.from(parent.children).filter((c) => c.tagName === n!.tagName);
        if (same.length > 1) nth = `:nth-of-type(${same.indexOf(n) + 1})`;
      }
      parts.unshift(tag + cls + nth);
      n = parent;
    }
    return parts.join(' > ');
  };

  const add = (
    kind: LayoutKind,
    severity: 'error' | 'warn',
    el: Element,
    message: string,
    key?: string,
  ) => {
    const selector = selectorOf(el);
    const dedupe = `${kind}|${selector}|${key ?? ''}`;
    if (seen.has(dedupe)) return;
    seen.add(dedupe);
    perKind[kind] = (perKind[kind] ?? 0) + 1;
    if (perKind[kind]! > maxPerKind) return;
    issues.push({ kind, severity, selector, message });
  };

  const css = (el: Element) => getComputedStyle(el);
  const isSrOnly = (el: Element) => {
    const c = el.getAttribute('class') ?? '';
    if (/\bsr-only\b/.test(c)) return true;
    const r = el.getBoundingClientRect();
    return r.width <= 1 && r.height <= 1;
  };
  const visible = (el: Element) => {
    const h = el as HTMLElement & {
      checkVisibility?: (o: { checkOpacity: boolean; checkVisibilityCSS: boolean }) => boolean;
    };
    if (h.checkVisibility && !h.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
      return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const inSrOnly = (el: Element) => !!el.closest('.sr-only') || isSrOnly(el);
  const layered = (el: Element) => {
    if (
      el.closest('[role="tooltip"],[role="menu"],[role="dialog"],[role="listbox"],[popover],dialog')
    )
      return true;
    for (let n: Element | null = el; n && n !== document.body; n = n.parentElement) {
      const c = css(n);
      if ((c.position === 'fixed' || c.position === 'absolute') && c.zIndex !== 'auto') return true;
    }
    return false;
  };
  const clipsX = (c: CSSStyleDeclaration) => c.overflowX !== 'visible';
  const clipsY = (c: CSSStyleDeclaration) => c.overflowY !== 'visible';
  const scrolls = (v: string) => v === 'auto' || v === 'scroll';
  const ellipsised = (el: Element) => css(el).textOverflow === 'ellipsis';
  const clamped = (el: Element) => {
    const c = css(el) as CSSStyleDeclaration & { webkitLineClamp?: string };
    return !!c.webkitLineClamp && c.webkitLineClamp !== 'none';
  };

  /**
   * The part of `box` (default: the element's own box) that is actually painted: intersected with every
   * clipping ancestor (overflow hidden/clip/auto/scroll). Content scrolled out of an inner scroll container
   * still has page coordinates beneath the header, but nobody can see or click it there. null = fully
   * clipped away. position:fixed escapes ancestor clipping; position:absolute escapes non-positioned ones.
   */
  const visibleBox = (el: Element, box?: DOMRect, includeSelf = false): DOMRect | null => {
    let l = (box ?? el.getBoundingClientRect()).left;
    let t = (box ?? el.getBoundingClientRect()).top;
    let r = (box ?? el.getBoundingClientRect()).right;
    let b = (box ?? el.getBoundingClientRect()).bottom;
    let escaping = css(el).position === 'absolute';
    if (css(el).position === 'fixed') return new DOMRect(l, t, r - l, b - t);
    // `includeSelf`: text drawn by an overflow:hidden element is itself cut at that element's box.
    for (
      let a: Element | null = includeSelf ? el : el.parentElement;
      a && a !== document.documentElement;
      a = a.parentElement
    ) {
      const c = css(a);
      if (a !== el && escaping && c.position === 'static') continue;
      escaping = c.position === 'absolute';
      if (c.position === 'fixed') escaping = false;
      const cx = c.overflowX !== 'visible';
      const cy = c.overflowY !== 'visible';
      if (!cx && !cy) continue;
      const ar = a.getBoundingClientRect();
      if (cx) {
        l = Math.max(l, ar.left + a.clientLeft);
        r = Math.min(r, ar.left + a.clientLeft + a.clientWidth);
      }
      if (cy) {
        t = Math.max(t, ar.top + a.clientTop);
        b = Math.min(b, ar.top + a.clientTop + a.clientHeight);
      }
      if (r - l <= 0.5 || b - t <= 0.5) return null;
    }
    return new DOMRect(l, t, r - l, b - t);
  };

  const all = Array.from(document.body.querySelectorAll('*')).filter(
    (el) => !/^(SCRIPT|STYLE|LINK|META|TITLE|NOSCRIPT|BR|HEAD)$/.test(el.tagName),
  );

  // 1. Horizontal page scroll.
  const de = document.documentElement;
  if (de.scrollWidth > window.innerWidth + 1)
    add(
      'hscroll',
      'error',
      de,
      `document scrollWidth ${de.scrollWidth}px > viewport ${window.innerWidth}px`,
    );
  if (document.body.scrollWidth > window.innerWidth + 1)
    add(
      'hscroll',
      'error',
      document.body,
      `body scrollWidth ${document.body.scrollWidth}px > viewport ${window.innerWidth}px`,
    );

  // 2. Clipped content in overflow:hidden/clip boxes (not intentionally ellipsised or line-clamped).
  for (const el of all) {
    if (inSrOnly(el) || !visible(el) || /^(CANVAS|SVG|IMG|VIDEO)$/i.test(el.tagName)) continue;
    const c = css(el);
    const hx = el as HTMLElement;
    if (
      (c.overflowX === 'hidden' || c.overflowX === 'clip') &&
      hx.scrollWidth > hx.clientWidth + 1 &&
      hx.clientWidth > 0
    ) {
      if (!ellipsised(el) && !clamped(el))
        add(
          'clipped-x',
          'error',
          el,
          `content ${hx.scrollWidth}px wide is clipped to ${hx.clientWidth}px (overflow-x: ${c.overflowX})`,
        );
    }
    if (
      (c.overflowY === 'hidden' || c.overflowY === 'clip') &&
      hx.scrollHeight > hx.clientHeight + 1 &&
      hx.clientHeight > 0
    ) {
      if (!clamped(el))
        add(
          'clipped-y',
          'error',
          el,
          `content ${hx.scrollHeight}px tall is clipped to ${hx.clientHeight}px (overflow-y: ${c.overflowY})`,
        );
    }
  }

  // Text-bearing elements: own non-blank text node(s), measured with a Range for a tight box.
  interface TextItem {
    el: Element;
    rects: DOMRect[];
    /** rects limited to what is painted (see visibleBox); empty when scrolled/clipped out of sight. */
    vis: DOMRect[];
  }
  const texts: TextItem[] = [];
  for (const el of all) {
    if (inSrOnly(el) || !visible(el)) continue;
    const own = Array.from(el.childNodes).filter(
      (n) => n.nodeType === 3 && (n.textContent ?? '').trim(),
    );
    if (!own.length) continue;
    const rects: DOMRect[] = [];
    for (const n of own) {
      const r = document.createRange();
      r.selectNodeContents(n);
      for (const q of Array.from(r.getClientRects())) {
        if (q.width <= 0.5 || q.height <= 0.5) continue;
        // Range boxes cover the font's full content area, which for large numerals is taller than the
        // glyphs and the line box. Keep the central 70% so only genuinely colliding glyphs count.
        const trim = q.height * 0.15;
        rects.push(new DOMRect(q.left, q.top + trim, q.width, q.height - 2 * trim));
      }
    }
    if (rects.length)
      texts.push({
        el,
        rects,
        vis: rects.map((q) => visibleBox(el, q, true)).filter((q): q is DOMRect => q !== null),
      });
  }

  // 3. Text clipped by a clipping ancestor (intentional ellipsis / line clamp excluded).
  for (const { el, rects } of texts) {
    if (clamped(el)) continue;
    const bx = Math.min(...rects.map((r) => r.left));
    const bX = Math.max(...rects.map((r) => r.right));
    const by = Math.min(...rects.map((r) => r.top));
    const bY = Math.max(...rects.map((r) => r.bottom));
    let intentional = ellipsised(el);
    let scrollsX = false;
    let scrollsY = false;
    for (let a: Element | null = el; a && a !== document.documentElement; a = a.parentElement) {
      const c = css(a);
      if (ellipsised(a) || clamped(a)) intentional = true;
      const ar = a.getBoundingClientRect();
      // A scroll container reaches its overflow by scrolling, so anything beyond it is not "cut off" by
      // containers further out.
      if (scrolls(c.overflowX)) scrollsX = true;
      if (scrolls(c.overflowY)) scrollsY = true;
      const xHit = !scrollsX && clipsX(c) && (bX > ar.right + 1 || bx < ar.left - 1);
      const yHit = !scrollsY && clipsY(c) && (bY > ar.bottom + 1 || by < ar.top - 1);
      if ((xHit || yHit) && !intentional)
        add(
          'text-clipped',
          'error',
          el,
          `"${(el.textContent ?? '').trim().slice(0, 40)}" is cut off by ${selectorOf(a)}`,
          selectorOf(a),
        );
      if (xHit || yHit) break;
    }
  }

  // 4. Overlapping visible text boxes (excluding ancestry, tooltips/menus and other layered UI).
  const overlay = texts.filter((t) => t.vis.length && !layered(t.el));
  const hit = (a: DOMRect, b: DOMRect) => {
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return w > 1.5 && h > 1.5 && w * h > 6;
  };
  for (let i = 0; i < overlay.length; i++) {
    for (let j = i + 1; j < overlay.length; j++) {
      const a = overlay[i]!;
      const b = overlay[j]!;
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      if (a.vis.some((ra) => b.vis.some((rb) => hit(ra, rb))))
        add(
          'text-overlap',
          'error',
          a.el,
          `text "${(a.el.textContent ?? '').trim().slice(0, 30)}" overlaps text in ${selectorOf(b.el)}`,
          selectorOf(b.el),
        );
    }
  }

  // 5. Interactive elements: overlap, obscured, zero-size/invisible.
  const FOCUSABLE =
    'a[href],button,input:not([type="hidden"]),select,textarea,summary,[tabindex]:not([tabindex="-1"]),[contenteditable="true"],[role="button"],[role="tab"],[role="menuitem"],[role="switch"]';
  const interactive = Array.from(document.body.querySelectorAll(FOCUSABLE)).filter(
    (el) => !(el as HTMLButtonElement).disabled && el.getAttribute('aria-hidden') !== 'true',
  );
  const shown: Element[] = [];
  const shownVis = new Map<Element, DOMRect>();
  for (const el of interactive) {
    const r = el.getBoundingClientRect();
    const c = css(el);
    const rendered = c.display !== 'none' && c.visibility !== 'hidden';
    const hiddenByAncestor = !(el as HTMLElement).checkVisibility?.({ checkVisibilityCSS: true });
    if (!rendered || hiddenByAncestor) continue; // not focusable at all: fine
    if (/\bsr-only\b/.test(el.getAttribute('class') ?? '')) continue; // skip links reveal on focus
    if (r.width < 2 || r.height < 2) {
      add(
        'zero-size-focusable',
        'error',
        el,
        `focusable control renders ${Math.round(r.width)}x${Math.round(r.height)}px`,
      );
      continue;
    }
    let op = 1;
    for (let n: Element | null = el; n; n = n.parentElement) op *= parseFloat(css(n).opacity);
    if (op < 0.02) {
      add('invisible-focusable', 'error', el, 'focusable control is fully transparent (opacity 0)');
      continue;
    }
    shown.push(el);
    const vb = visibleBox(el);
    if (vb) shownVis.set(el, vb);
  }
  for (let i = 0; i < shown.length; i++) {
    for (let j = i + 1; j < shown.length; j++) {
      const a = shown[i]!;
      const b = shown[j]!;
      if (a.contains(b) || b.contains(a)) continue;
      if (layered(a) || layered(b)) continue;
      const va = shownVis.get(a);
      const vb = shownVis.get(b);
      if (va && vb && hit(va, vb))
        add('interactive-overlap', 'error', a, `control overlaps ${selectorOf(b)}`, selectorOf(b));
    }
  }
  for (const el of shown) {
    const r = shownVis.get(el);
    if (!r) continue; // scrolled or clipped out of sight
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) continue;
    const top = document.elementFromPoint(cx, cy);
    if (top && !el.contains(top) && !top.contains(el) && !el.closest('label')?.contains(top))
      add(
        'interactive-obscured',
        'error',
        el,
        `centre of control is covered by ${selectorOf(top)}`,
        selectorOf(top),
      );
  }

  // 6. Elements extending outside the viewport or their panel.
  const clippedByAncestorX = (el: Element) => {
    for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement)
      if (clipsX(css(a))) return true;
    return false;
  };
  const isPanel = (el: Element) => {
    const c = css(el);
    const border = parseFloat(c.borderTopWidth) > 0 || parseFloat(c.borderLeftWidth) > 0;
    const bg = c.backgroundColor;
    const painted = bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent';
    return border || painted || c.boxShadow !== 'none';
  };
  const placed = (el: Element, stop: Element) => {
    for (let n: Element | null = el; n && n !== stop; n = n.parentElement) {
      const p = css(n).position;
      if (p === 'absolute' || p === 'fixed') return true;
    }
    return false;
  };
  const subjects = new Set<Element>([...texts.map((t) => t.el), ...shown]);
  for (const el of subjects) {
    if (inSrOnly(el)) continue;
    const r = el.getBoundingClientRect();
    if ((r.right > window.innerWidth + 1 || r.left < -1) && !clippedByAncestorX(el) && !layered(el))
      add(
        'outside-viewport',
        'error',
        el,
        `box spans ${Math.round(r.left)}..${Math.round(r.right)}px, viewport is ${window.innerWidth}px wide`,
      );
    let p: Element | null = el.parentElement;
    while (p && p !== document.body && !isPanel(p)) p = p.parentElement;
    if (p && p !== document.body && !placed(el, p)) {
      const pr = p.getBoundingClientRect();
      // Horizontally/vertically scrolling containers between the element and its panel (tab strips,
      // table wrappers) are designed to overflow on that axis.
      let sx = false;
      let sy = false;
      for (let a: Element | null = el.parentElement; a && a !== p; a = a.parentElement) {
        const c = css(a);
        if (scrolls(c.overflowX)) sx = true;
        if (scrolls(c.overflowY)) sy = true;
      }
      if (
        (!sx && (r.right > pr.right + 2 || r.left < pr.left - 2)) ||
        (!sy && (r.bottom > pr.bottom + 2 || r.top < pr.top - 2))
      )
        add(
          'outside-parent',
          'warn',
          el,
          `box extends beyond its panel ${selectorOf(p)}`,
          selectorOf(p),
        );
    }
  }

  // 7. Broken images.
  for (const img of Array.from(document.images)) {
    if (!visible(img) && img.loading === 'lazy') continue;
    if (img.currentSrc && img.complete && img.naturalWidth === 0)
      add('broken-image', 'error', img, `image failed to load: ${img.currentSrc.slice(0, 80)}`);
    else if (!img.complete)
      add('broken-image', 'error', img, 'image still loading after the page settled');
  }

  // 8. Fonts: Inter must be declared and actually loaded.
  const faces = Array.from(document.fonts).filter((f) => /inter/i.test(f.family));
  if (!faces.length) add('font-missing', 'error', document.body, 'no Inter @font-face declared');
  else {
    if (!faces.some((f) => f.status === 'loaded'))
      add(
        'font-not-loaded',
        'error',
        document.body,
        `no Inter face loaded (statuses: ${faces.map((f) => f.status).join(', ')})`,
      );
    for (const f of faces.filter((x) => x.status === 'error'))
      add(
        'font-not-loaded',
        'error',
        document.body,
        `Inter face failed to load (${f.family} ${f.weight} ${f.unicodeRange.slice(0, 30)})`,
        f.unicodeRange,
      );
  }
  if (!/inter/i.test(css(document.body).fontFamily))
    add(
      'font-missing',
      'error',
      document.body,
      `body font-family does not start from Inter: ${css(document.body).fontFamily}`,
    );

  return issues;
}

export interface ScrollRegion {
  /** data-qa-scroll value, or -1 for the document itself. */
  id: number;
  axis: 'x' | 'y';
  selector: string;
  client: number;
  scroll: number;
}

/**
 * Finds every inner scroll container (the app scrolls inside <main>, so a full-page screenshot and a
 * single audit at scrollTop 0 never see most of the page) and tags it with data-qa-scroll. Serialised into
 * the page like auditLayout: self-contained.
 */
export function findScrollRegions(): ScrollRegion[] {
  const out: ScrollRegion[] = [];
  const name = (el: Element) =>
    el.id
      ? `${el.tagName.toLowerCase()}#${el.id}`
      : `${el.tagName.toLowerCase()}${(el.getAttribute('class') ?? '')
          .trim()
          .split(/\s+/)
          .filter((c) => /^[A-Za-z_][\w-]*$/.test(c))
          .slice(0, 2)
          .map((c) => '.' + c)
          .join('')}`;
  const de = document.documentElement;
  if (de.scrollHeight > window.innerHeight + 1)
    out.push({
      id: -1,
      axis: 'y',
      selector: 'document',
      client: window.innerHeight,
      scroll: de.scrollHeight,
    });
  let n = 0;
  for (const el of Array.from(document.body.querySelectorAll('*'))) {
    const c = getComputedStyle(el);
    const h = el as HTMLElement;
    if (!h.checkVisibility?.({ checkVisibilityCSS: true })) continue;
    for (const axis of ['y', 'x'] as const) {
      const ov = axis === 'y' ? c.overflowY : c.overflowX;
      if (ov !== 'auto' && ov !== 'scroll') continue;
      const client = axis === 'y' ? h.clientHeight : h.clientWidth;
      const scroll = axis === 'y' ? h.scrollHeight : h.scrollWidth;
      if (client > 0 && scroll > client + 1) {
        h.setAttribute('data-qa-scroll', String(n));
        out.push({ id: n++, axis, selector: name(el), client, scroll });
      }
    }
  }
  return out;
}

/** Scroll a region (or the document) to `pos` along `axis`. */
export function scrollRegionTo([id, axis, pos]: [number, 'x' | 'y', number]): void {
  if (id === -1) {
    window.scrollTo(0, pos);
    return;
  }
  const el = document.querySelector(`[data-qa-scroll="${id}"]`);
  if (!el) return;
  if (axis === 'y') el.scrollTop = pos;
  else el.scrollLeft = pos;
}
