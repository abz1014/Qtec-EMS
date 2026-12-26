import { Controller, Get, Query } from '@nestjs/common';
import { EnergyAverageService, parseEnergyAverageQuery } from './energy-average.service';
import { NodeEnergyService, parseNodeEnergyQuery } from './node-energy.service';

@Controller()
export class NodeEnergyController {
  constructor(
    private readonly nodeEnergy: NodeEnergyService,
    private readonly average: EnergyAverageService,
  ) {}

  /** Energy over a range per hierarchy node and per device (any authenticated user, data.read). */
  @Get('energy/nodes')
  energyNodes(@Query() query: Record<string, unknown>) {
    return this.nodeEnergy.nodeEnergy({ ...parseNodeEnergyQuery(query), places: true });
  }

  /** The time with data an average divides by (B-1), computed on the server (any authenticated user, data.read). */
  @Get('energy/average')
  energyAverage(@Query() query: Record<string, unknown>) {
    return this.average.average({ ...parseEnergyAverageQuery(query), places: true });
  }
}
