import { Injectable, NotFoundException } from '@nestjs/common';
import { DeviceRecord, HistoryRepository } from '../history/history.repository';

export interface DeviceDto {
  id: string;
  name: string;
  template: string;
  unit_id: number;
  connection: string;
  enabled: boolean;
  /** Retired meters only: when it was retired (ISO), null = no known date (never counted). Absent for live meters. */
  retired_at?: string | null;
}

export interface TagDto {
  key: string;
  unit: string | null;
  is_counter: boolean;
  meta: Record<string, unknown>;
}

function toDto({ retired_at, ...d }: DeviceRecord): DeviceDto {
  if (d.enabled) return d;
  return { ...d, retired_at: retired_at ? new Date(retired_at).toISOString() : null };
}

@Injectable()
export class DevicesService {
  constructor(private readonly repo: HistoryRepository) {}

  async list(): Promise<DeviceDto[]> {
    return (await this.repo.listDevices()).map(toDto);
  }

  async get(id: string): Promise<DeviceDto> {
    const device = await this.repo.getDevice(id);
    if (!device) throw new NotFoundException(`device "${id}" not found`);
    return toDto(device);
  }

  async tags(id: string): Promise<TagDto[]> {
    await this.get(id);
    return this.repo.listTags(id);
  }
}
