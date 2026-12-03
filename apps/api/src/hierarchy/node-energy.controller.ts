import { Controller, Get, Query } from '@nestjs/common';
import { NodeEnergyService, parseNodeEnergyQuery } from './node-energy.service';

@Controller()
export class NodeEnergyController {
  constructor(private readonly nodeEnergy: NodeEnergyService) {}

  /** Energy over a range per hierarchy node and per device (any authenticated user, data.read). */
  @Get('energy/nodes')
  energyNodes(@Query() query: Record<string, unknown>) {
    return this.nodeEnergy.nodeEnergy(parseNodeEnergyQuery(query));
  }
}
