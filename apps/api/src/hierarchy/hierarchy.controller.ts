import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseIntPipe,
  HttpException,
  HttpStatus,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { Requires } from '../auth/auth.decorators';
import { AuthUser, DEV_USER } from '../auth/auth.guard';
import { QueryReader } from '../common/query-reader';
import { HierarchyService, parseIfMatch, parseRevisionsQuery } from './hierarchy.service';

@Controller('sites')
export class SitesController {
  constructor(private readonly hierarchy: HierarchyService) {}

  /** Every site, for any authenticated user (data.read). */
  @Get()
  list() {
    return this.hierarchy.listSites();
  }
}

@Controller('hierarchy')
export class HierarchyController {
  constructor(private readonly hierarchy: HierarchyService) {}

  private async site(q: Record<string, unknown>): Promise<string> {
    const r = new QueryReader(q);
    const siteId = r.id('siteId', false);
    r.done();
    return this.hierarchy.resolveSite(siteId);
  }

  /** Readable by any authenticated user. */
  @Get()
  async get(@Query() q: Record<string, unknown>, @Res({ passthrough: true }) reply: FastifyReply) {
    const res = await this.hierarchy.get(await this.site(q));
    void reply.header('ETag', `"${res.revision}"`);
    return res;
  }

  /** Engineer or admin. `If-Match: <revision>` is required (0 for a site never saved). */
  @Put()
  @Requires('hierarchy.write')
  async put(
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @Req() req: { user?: AuthUser; ip?: string },
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    if (ifMatch === undefined) {
      throw new HttpException(
        'If-Match header with the current revision is required',
        HttpStatus.PRECONDITION_REQUIRED,
      );
    }
    const expected = parseIfMatch(ifMatch);
    if (expected === null) throw new BadRequestException('If-Match must be a revision number');
    const user = req.user ?? DEV_USER;
    const res = await this.hierarchy.save(body, expected, user, req.ip ?? null);
    void reply.header('ETag', `"${res.revision}"`);
    return res;
  }

  @Get('revisions')
  async revisions(@Query() q: Record<string, unknown>) {
    const p = parseRevisionsQuery(q);
    return this.hierarchy.revisions(await this.hierarchy.resolveSite(p.siteId), p);
  }

  @Get('revisions/:revision')
  async revision(
    @Param('revision', ParseIntPipe) revision: number,
    @Query() q: Record<string, unknown>,
  ) {
    return this.hierarchy.revision(await this.site(q), revision);
  }
}
