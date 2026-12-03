import * as engine from '../engine';
import { json, notFound, type MockHandler } from './types';

export const devicesHandler: MockHandler = ({ path, url }) => {
  if (path === '/devices') return json(engine.listDevices());
  const latest = /^\/devices\/([^/]+)\/latest$/.exec(path);
  if (latest) {
    const d = engine.latest(decodeURIComponent(latest[1]!));
    return d ? json(d) : notFound('unknown device');
  }
  const dev = /^\/devices\/([^/]+)\/tags\/([^/]+)\/trend$/.exec(path);
  if (dev) {
    const from = Date.parse(url.searchParams.get('from') ?? '');
    const to = Date.parse(url.searchParams.get('to') ?? '');
    const maxPoints = Number(url.searchParams.get('maxPoints')) || 600;
    const t = engine.trend(
      decodeURIComponent(dev[1]!),
      decodeURIComponent(dev[2]!),
      from,
      to,
      maxPoints,
    );
    return t ? json(t) : notFound('unknown tag');
  }
  const tagsM = /^\/devices\/([^/]+)\/tags$/.exec(path);
  if (tagsM) {
    const t = engine.tags(decodeURIComponent(tagsM[1]!));
    return t ? json(t) : notFound('unknown device');
  }
  const one = /^\/devices\/([^/]+)$/.exec(path);
  if (one) {
    const d = engine.getDevice(decodeURIComponent(one[1]!));
    return d ? json(d) : notFound('unknown device');
  }
  return undefined;
};
