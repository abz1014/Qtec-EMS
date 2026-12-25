/**
 * Saving rates in e2e tests as the tariff page does: preview first, then save with the confirmation the preview asked
 * for. `send` is the test's own authenticated (administrator) request.
 */
export type Send = (
  method: 'GET' | 'POST' | 'PUT',
  url: string,
  body?: unknown,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
) => Promise<{ status: number; body: any }>;

export async function saveVersion(
  send: Send,
  change: { tariff: unknown; effectiveFrom?: string | null },
  id?: string,
) {
  const p = await send('POST', '/cost/tariff/versions/preview', {
    action: id ? 'update' : 'create',
    id,
    ...change,
  });
  if (p.status !== 200) return p;
  const body = { ...change, ...(p.body.confirm ? { confirm: p.body.confirm } : {}) };
  return id
    ? send('PUT', `/cost/tariff/versions/${id}`, body)
    : send('POST', '/cost/tariff/versions', body);
}

/** The single rate set of a site: added when there is none, else its first version is changed. */
export async function setRates(send: Send, tariff: unknown): Promise<void> {
  const list = await send('GET', '/cost/tariff/versions');
  const res = await saveVersion(send, { tariff }, list.body.versions[0]?.id);
  if (res.status >= 300) throw new Error(`tariff not saved: ${res.status} ${res.body?.message}`);
}
