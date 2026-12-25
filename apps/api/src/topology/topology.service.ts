import { Inject, Injectable } from '@nestjs/common';
import type { Role, TopologyDto } from '@qtech-ems/contracts';
import { ALARM_LIST_MAX, AlarmInstanceRepository } from '../app-db/alarm.repositories';
import { HierarchyRepository } from '../app-db/app.repositories';
import { AppConfig, DEFAULT_ONLINE_THRESHOLD_S } from '../config';
import { APP_CONFIG } from '../db/db.service';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import { HistoryRepository } from '../history/history.repository';
import { version } from '../version';
import { buildTopology, isCountedAd3, parseSpecConnections } from './topology.mapping';
import { TopologyRepository } from './topology.repository';

/** How far back "latest" looks for a row per tag (same as the overview). */
const LATEST_LOOKBACK_DAYS = 3;

/**
 * GET /topology: server -> collector -> connections -> devices of one site, from the site's devices, its
 * hierarchy and the newest config revision. Meter-agnostic: nothing here knows a device or load by name.
 */
@Injectable()
export class TopologyService {
  private readonly thresholdMs: number;

  constructor(
    private readonly history: HistoryRepository,
    private readonly hierarchyRepo: HierarchyRepository,
    private readonly hierarchy: HierarchyService,
    private readonly alarms: AlarmInstanceRepository,
    private readonly revisions: TopologyRepository,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.thresholdMs = (config.onlineThresholdS ?? DEFAULT_ONLINE_THRESHOLD_S) * 1000;
  }

  async get(siteId: string | undefined, role: Role, now = new Date()): Promise<TopologyDto> {
    const site = await this.hierarchy.resolveSite(siteId);
    const [siteDevices, all, state, latest, revision, active, unacked] = await Promise.all([
      this.hierarchyRepo.listSiteDevices(site),
      this.history.listDevices(),
      this.hierarchyRepo.getCurrent(site),
      this.history.latest(null, LATEST_LOOKBACK_DAYS),
      this.revisions.latestRevision(site),
      this.alarms.listActive(site),
      this.alarms.list(site, { view: 'unacked', shelved: 'include', limit: ALARM_LIST_MAX }),
    ]);
    const inSite = new Set(siteDevices.map((d) => d.id));
    const devices = all.filter((d) => inSite.has(d.id));
    const lastGood = await this.history.lastGoodReadings([...inSite]);
    const nodeOfDevice = new Map<string, string>();
    for (const n of state.nodes)
      if (n.deviceId && !nodeOfDevice.has(n.deviceId)) nodeOfDevice.set(n.deviceId, n.id);

    const counted = new Map<string, number>();
    const seen = new Set<string>();
    for (const a of [...active, ...unacked.items]) {
      if (seen.has(a.id)) continue;
      seen.add(a.id);
      if (!a.deviceId || !isCountedAd3(a, now.getTime())) continue;
      counted.set(a.deviceId, (counted.get(a.deviceId) ?? 0) + 1);
    }

    return buildTopology({
      siteId: site,
      now,
      version,
      onlineThresholdMs: this.thresholdMs,
      role,
      devices,
      nodeOfDevice,
      latest,
      lastGood,
      alarmsByDevice: counted,
      specConnections: revision ? parseSpecConnections(revision.spec) : null,
      configAppliedAt: revision?.appliedAt ?? null,
    });
  }
}
