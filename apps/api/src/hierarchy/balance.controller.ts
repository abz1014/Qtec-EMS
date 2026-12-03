import { Controller, Get, Param, Query } from '@nestjs/common';
import { BalanceService, parseBalanceQuery } from './balance.service';

@Controller()
export class BalanceController {
  constructor(private readonly balance: BalanceService) {}

  /** Any authenticated user (data.read). */
  @Get('nodes/:id/energy-balance')
  energyBalance(@Param('id') id: string, @Query() query: Record<string, unknown>) {
    return this.balance.balance(id, parseBalanceQuery(query));
  }
}
