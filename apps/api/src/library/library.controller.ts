import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { LIBRARY_KINDS, type LibraryKind } from '@qtech-ems/contracts';
import type { FastifyReply } from 'fastify';
import { Requires } from '../auth/auth.decorators';
import { DEV_USER, type AuthedRequest } from '../auth/auth.guard';
import { QueryReader } from '../common/query-reader';
import { parseIfMatch } from '../hierarchy/hierarchy.service';
import { LibraryService } from './library.service';

function itemId(id: string): string {
  // System items use readable ids; stored items are lowercase uuids. Shape is checked on lookup.
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(id)) throw new BadRequestException('invalid library item id');
  return id;
}

function requireIfMatch(header: string | undefined): number {
  if (header === undefined) {
    throw new HttpException(
      'If-Match header with the item revision is required',
      HttpStatus.PRECONDITION_REQUIRED,
    );
  }
  const n = parseIfMatch(header);
  if (n === null) throw new BadRequestException('If-Match must be a revision number');
  return n;
}

const etag = (reply: FastifyReply, revision: number) => void reply.header('ETag', `"${revision}"`);

/**
 * Library items. Reads: any signed-in user (private items only for their owner). Writes: library.write.private
 * (operator+); shared items additionally need library.write.shared (engineer+), checked in the service
 * because the scope lives in the body or the stored item.
 */
@Controller('library')
export class LibraryController {
  constructor(private readonly library: LibraryService) {}

  @Get()
  list(@Query() q: Record<string, unknown>, @Req() req: AuthedRequest) {
    const r = new QueryReader(q);
    const kind: LibraryKind = r.oneOf('kind', LIBRARY_KINDS, false) ?? 'dashboard';
    const siteId = r.id('siteId', false);
    r.done();
    return this.library.list(kind, siteId, req.user ?? DEV_USER);
  }

  @Get('items/:id')
  async get(
    @Param('id') id: string,
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const item = await this.library.get(itemId(id), req.user ?? DEV_USER);
    etag(reply, item.revision);
    return item;
  }

  @Post('items')
  @Requires('library.write.private')
  async create(
    @Body() body: unknown,
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const item = await this.library.create(body, req.user ?? DEV_USER, req);
    void reply.code(201);
    etag(reply, item.revision);
    return item;
  }

  @Put('items/:id')
  @Requires('library.write.private')
  async update(
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    itemId(id);
    const item = await this.library.update(
      id,
      body,
      requireIfMatch(ifMatch),
      req.user ?? DEV_USER,
      req,
    );
    etag(reply, item.revision);
    return item;
  }

  @Patch('items/:id')
  @Requires('library.write.private')
  async rename(
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    itemId(id);
    const item = await this.library.rename(
      id,
      body,
      requireIfMatch(ifMatch),
      req.user ?? DEV_USER,
      req,
    );
    etag(reply, item.revision);
    return item;
  }

  /** `If-Match` is optional here: without it the item is deleted whatever its revision. */
  @Delete('items/:id')
  @HttpCode(204)
  @Requires('library.write.private')
  async remove(
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Req() req: AuthedRequest,
  ): Promise<void> {
    itemId(id);
    const expected = ifMatch === undefined ? null : requireIfMatch(ifMatch);
    await this.library.remove(id, expected, req.user ?? DEV_USER, req);
  }
}
