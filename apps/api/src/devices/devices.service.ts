import { Injectable, NotFoundException } from '@nestjs/common';
import { HistoryRepository } from '../history/history.repository';

export interface DeviceDto {
  id: string;
  name: string;
  template: string;
  unit_id: number;
  connection: string;
  enabled: boolean;
}

export interface TagDto {
  key: string;
  unit: string | null;
  is_counter: boolean;
  meta: Record<string, unknown>;
}

@Injectable()
export class DevicesService {
  constructor(private readonly repo: HistoryRepository) {}

  list(): Promise<DeviceDto[]> {
    return this.repo.listDevices();
  }

  async get(id: string): Promise<DeviceDto> {
    const device = await this.repo.getDevice(id);
    if (!device) throw new NotFoundException(`device "${id}" not found`);
    return device;
  }

  async tags(id: string): Promise<TagDto[]> {
    await this.get(id);
    return this.repo.listTags(id);
  }
}
