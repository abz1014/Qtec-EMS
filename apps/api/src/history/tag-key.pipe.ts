import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';
import { ID_RE } from '../common/query-reader';

@Injectable()
export class TagKeyPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (typeof value !== 'string' || !ID_RE.test(value)) {
      throw new BadRequestException(`key must match ${ID_RE.source}`);
    }
    return value;
  }
}
