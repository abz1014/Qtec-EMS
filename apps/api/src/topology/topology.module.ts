import { Module } from '@nestjs/common';
import { HierarchyModule } from '../hierarchy/hierarchy.module';
import { TopologyController } from './topology.controller';
import { TopologyRepository } from './topology.repository';
import { TopologyService } from './topology.service';

/** Communications topology (B4.1 D1): GET /topology. */
@Module({
  imports: [HierarchyModule],
  controllers: [TopologyController],
  providers: [TopologyService, TopologyRepository],
  exports: [TopologyService],
})
export class TopologyModule {}
