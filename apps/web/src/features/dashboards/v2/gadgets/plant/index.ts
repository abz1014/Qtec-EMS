import { registerV2Gadget } from '../registry';
import { DeviceStatusBody } from './DeviceStatusBody';
import { HeatmapBody } from './HeatmapBody';
import { RankingBody } from './RankingBody';
import { RankingByDayBody } from './RankingByDayBody';
import { SankeyBody } from './SankeyBody';
import { lazyCsv } from './shared';

/** Plant group (D2): ranking, ranking_by_day, heatmap, sankey, device_status. */
export function register(): void {
  registerV2Gadget({
    type: 'ranking',
    Body: RankingBody,
    toCsv: ({ doc, period }) => lazyCsv(doc.id, period, 'area-energy-ranking'),
  });
  registerV2Gadget({
    type: 'ranking_by_day',
    Body: RankingByDayBody,
    toCsv: ({ doc, period }) => lazyCsv(doc.id, period, 'meter-energy-ranking-by-day'),
  });
  registerV2Gadget({
    type: 'heatmap',
    Body: HeatmapBody,
    toCsv: ({ doc, period }) => lazyCsv(doc.id, period, 'heatmap'),
  });
  registerV2Gadget({
    type: 'sankey',
    Body: SankeyBody,
    toCsv: ({ doc, period }) => lazyCsv(doc.id, period, 'plant-energy-sankey'),
  });
  registerV2Gadget({
    type: 'device_status',
    Body: DeviceStatusBody,
    toCsv: ({ doc, period }) => lazyCsv(doc.id, period, 'meter-status'),
  });
}
