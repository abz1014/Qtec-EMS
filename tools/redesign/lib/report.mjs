// Markdown + HTML diff report. Pure string building; the CLI does the file writes.

const pct = (n) => `${n.toFixed(2)} %`;
/** One failure line; rows without a delta (count mismatch, missing element) use their reason. */
export function boxLine(b) {
  if (b.reason || typeof b.delta !== 'number') return `${b.name}: ${b.reason ?? 'no comparison'}`;
  return `${b.name}[${b.index}]: max edge delta ${b.delta.toFixed(1)} px`;
}
/** " (waived DEV-016 tabs[2])" for results that passed through an allowlist entry. */
export const waivedText = (r) => (r.waived?.length ? ` (waived: ${r.waived.map((w) => `${w.row} ${w.what}`).join(', ')})` : '');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** results: [{id,name,size:'1920x1080',verdict,boxes,masked,unmasked,files:{mockup,app,diff}}] */
export function buildMarkdown({ meta, results, thresholds }) {
  const failed = results.filter((r) => !r.verdict.ok);
  const lines = [
    '# Fidelity report',
    '',
    `- Run: ${meta.when}`,
    `- Mockup: ${meta.mockupLabel}`,
    `- App: ${meta.appLabel}`,
    `- Clock: ${meta.clock}`,
    `- Thresholds: boxes +/-${thresholds.boxTolerancePx} px; pixels <= ${thresholds.maskedMaxPct} % masked, <= ${thresholds.unmaskedMaxPct} % unmasked (pixelmatch threshold ${thresholds.pixelmatchThreshold})`,
    `- Result: **${failed.length === 0 ? 'PASS' : 'FAIL'}** (${results.length - failed.length}/${results.length} route x size passed)`,
    '',
    '| Route | Size | Boxes failing | Masked | Unmasked | Mask share (mockup / app) | Result |',
    '|---|---|---|---|---|---|---|',
  ];
  for (const r of results) {
    lines.push(
      `| ${r.id} ${r.name} | ${r.size} | ${r.verdict.boxFailures} / ${r.boxes.length} | ${pct(r.masked.pct)} | ${pct(r.unmasked.pct)} | ${r.maskShares ? `${r.maskShares.mockup.toFixed(1)} % / ${r.maskShares.app.toFixed(1)} %` : '-'} | ${r.verdict.ok ? 'pass' : 'FAIL'}${waivedText(r)} |`,
    );
  }
  for (const r of results) {
    for (const e of r.unusedAllow ?? []) lines.push('', `- stale allowlist entry in ${r.id}: ${e.row} box "${e.box}" waived nothing (remove it)`);
  }
  for (const r of failed) {
    const bad = r.boxes.filter((b) => !b.ok && !b.waived).slice(0, 12);
    const extra = r.verdict.maskReasons ?? [];
    if (bad.length === 0 && extra.length === 0) continue;
    lines.push('', `## ${r.id} ${r.name} @ ${r.size}: failures`, '');
    for (const b of bad) lines.push(`- ${boxLine(b)}`);
    for (const x of extra) lines.push(`- ${x}`);
  }
  if (meta.refResults?.length) {
    lines.push('', '## Mockup capture vs reference shots (1920x1080, informational)', '', '| Route | Unmasked diff |', '|---|---|');
    for (const r of meta.refResults) lines.push(`| ${r.id} ${r.name} | ${r.note ?? pct(r.pct)} |`);
  }
  return lines.join('\n') + '\n';
}

export function buildHtml({ meta, results, thresholds }) {
  const rows = results
    .map((r) => {
      const imgs = r.files
        ? `<div class="imgs"><figure><figcaption>mockup</figcaption><img loading="lazy" src="${esc(r.files.mockup)}"></figure>` +
          `<figure><figcaption>app</figcaption><img loading="lazy" src="${esc(r.files.app)}"></figure>` +
          (r.files.diff ? `<figure><figcaption>diff (masked)</figcaption><img loading="lazy" src="${esc(r.files.diff)}"></figure>` : '') +
          '</div>'
        : '';
      const bad = r.boxes
        .filter((b) => !b.ok && !b.waived)
        .slice(0, 12)
        .map((b) => `<li>${esc(boxLine(b))}</li>`)
        .join('');
      const maskNotes = (r.verdict.maskReasons ?? []).map((x) => `<li>${esc(x)}</li>`).join('');
      return `<details ${r.verdict.ok ? '' : 'open'}><summary class="${r.verdict.ok ? 'ok' : 'bad'}">${esc(r.id)} ${esc(r.name)} @ ${esc(r.size)} - ${r.verdict.ok ? 'pass' : 'FAIL'}${esc(waivedText(r))}
 (boxes ${r.verdict.boxFailures}/${r.boxes.length} failing, masked ${pct(r.masked.pct)}, unmasked ${pct(r.unmasked.pct)})</summary>${bad || maskNotes ? `<ul>${bad}${maskNotes}</ul>` : ''}${imgs}</details>`;
    })
    .join('\n');
  const failed = results.filter((r) => !r.verdict.ok).length;
  return `<!doctype html><meta charset="utf-8"><title>Fidelity report</title>
<style>body{font:14px system-ui;margin:20px;color:#1a2230}.ok{color:#1f7a49}.bad{color:#b03030;font-weight:600}summary{cursor:pointer;padding:4px 0}
.imgs{display:flex;gap:8px;flex-wrap:wrap}figure{margin:0;flex:1 1 30%}img{width:100%;border:1px solid #ccd}figcaption{font-size:12px;color:#5f6b7d}</style>
<h1>Fidelity report: ${failed === 0 ? '<span class="ok">PASS</span>' : `<span class="bad">FAIL (${failed})</span>`}</h1>
<p>${esc(meta.when)} | mockup ${esc(meta.mockupLabel)} | app ${esc(meta.appLabel)} | clock ${esc(meta.clock)}<br>
Thresholds: boxes +/-${thresholds.boxTolerancePx} px; pixels &le; ${thresholds.maskedMaxPct} % masked, &le; ${thresholds.unmaskedMaxPct} % unmasked</p>
${rows}`;
}
