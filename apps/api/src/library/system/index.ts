import {
  DASHBOARD_SCHEMA_VERSION,
  DashboardDocSchema,
  type LibraryItem,
} from '@qtech-ems/contracts';
import manifest from './dashboards/index.json';
import plantEnergyAnnual from './dashboards/plant-energy__annual.json';
import plantEnergyCost from './dashboards/plant-energy__cost.json';
import plantEnergyHeatmaps from './dashboards/plant-energy__heatmaps.json';
import plantEnergyLast30 from './dashboards/plant-energy__last30.json';
import plantEnergyRanking from './dashboards/plant-energy__ranking.json';
import plantEnergySankey from './dashboards/plant-energy__sankey.json';
import plantEnergyStatus from './dashboards/plant-energy__status.json';
import plantEnergySummary from './dashboards/plant-energy__summary.json';
import operationsBalance from './dashboards/operations__balance.json';
import operationsHealth from './dashboards/operations__health.json';
import operationsLive from './dashboards/operations__live.json';
import operationsPq from './dashboards/operations__pq.json';

/**
 * System library items ship with the app (AD-A2): versioned with the code, read-only by construction and
 * never stored in `app.library_item`. The 12 dashboards are generated from the mockup by
 * `tools/redesign/extract-dashboards.mjs` (`--check` fails CI on drift); do not edit the JSON by hand.
 *
 * Ids are stable: `sys-<folder>-<item>` (for example `sys-plant-energy-summary`), the same as the document's
 * own `id`. Folder names and order come from the mockup library ("1 - Plant Energy", "2 - Operations").
 * Users copy a system dashboard to My Dashboards with a normal `POST /library/items` of its document.
 */
const FILES: Record<string, unknown> = {
  'plant-energy__summary.json': plantEnergySummary,
  'plant-energy__annual.json': plantEnergyAnnual,
  'plant-energy__last30.json': plantEnergyLast30,
  'plant-energy__cost.json': plantEnergyCost,
  'plant-energy__ranking.json': plantEnergyRanking,
  'plant-energy__heatmaps.json': plantEnergyHeatmaps,
  'plant-energy__sankey.json': plantEnergySankey,
  'plant-energy__status.json': plantEnergyStatus,
  'operations__live.json': operationsLive,
  'operations__pq.json': operationsPq,
  'operations__balance.json': operationsBalance,
  'operations__health.json': operationsHealth,
};

function load(): LibraryItem[] {
  const items: LibraryItem[] = [];
  for (const folder of manifest.folders) {
    for (const entry of folder.items) {
      const raw = FILES[entry.file];
      if (!raw)
        throw new Error(`system dashboard file ${entry.file} is not registered in system/index.ts`);
      // Parsing here fails the API at start-up (and the unit test) if a document stops matching the contract.
      const doc = DashboardDocSchema.parse(raw);
      items.push({
        id: doc.id,
        kind: 'dashboard',
        scope: 'system',
        siteId: null,
        ownerId: null,
        ownerName: null,
        name: doc.name,
        folder: folder.name,
        schemaVersion: DASHBOARD_SCHEMA_VERSION,
        revision: 0,
        createdAt: null,
        updatedAt: null,
        doc,
      });
    }
  }
  return items;
}

export const SYSTEM_ITEMS: readonly LibraryItem[] = load();

export function findSystemItem(id: string): LibraryItem | undefined {
  return SYSTEM_ITEMS.find((i) => i.id === id);
}
