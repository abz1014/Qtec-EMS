import { Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../db/db.service';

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

const DEVICE_COLUMNS = 'id, name, template, unit_id, connection, enabled';

@Injectable()
export class DevicesService {
  constructor(private readonly db: DbService) {}

  list(): Promise<DeviceDto[]> {
    return this.db.query<DeviceDto>(`SELECT ${DEVICE_COLUMNS} FROM device ORDER BY id`);
  }

  async get(id: string): Promise<DeviceDto> {
    const rows = await this.db.query<DeviceDto>(
      `SELECT ${DEVICE_COLUMNS} FROM device WHERE id = $1`,
      [id],
    );
    if (rows.length === 0) throw new NotFoundException(`device "${id}" not found`);
    return rows[0];
  }

  async tags(id: string): Promise<TagDto[]> {
    await this.get(id);
    return this.db.query<TagDto>(
      'SELECT key, unit, is_counter, meta FROM tag WHERE device_id = $1 ORDER BY key',
      [id],
    );
  }
}
