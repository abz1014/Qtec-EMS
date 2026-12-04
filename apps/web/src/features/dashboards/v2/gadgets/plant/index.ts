import { registerV2Gadget } from '../registry';
import { DeviceStatusBody } from './DeviceStatusBody';
import { HeatmapBody } from './HeatmapBody';
import { RankingBody } from './RankingBody';
import { RankingByDayBody } from './RankingByDayBody';
import { SankeyBody } from './SankeyBody';

/** Plant group (D2): ranking, ranking_by_day, heatmap, sankey, device_status. */
export function register(): void {
  registerV2Gadget({
    type: 'ranking',
    Body: RankingBody,
  });
  registerV2Gadget({
    type: 'ranking_by_day',
    Body: RankingByDayBody,
  });
  registerV2Gadget({
    type: 'heatmap',
    Body: HeatmapBody,
  });
  registerV2Gadget({
    type: 'sankey',
    Body: SankeyBody,
  });
  registerV2Gadget({
    type: 'device_status',
    Body: DeviceStatusBody,
  });
}
