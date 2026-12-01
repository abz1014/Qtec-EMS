import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';

export const ID_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

@Injectable()
export class DeviceIdPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
      throw new BadRequestException('id must match ^[A-Za-z0-9_.-]{1,64}$');
    }
    return value;
  }
}
