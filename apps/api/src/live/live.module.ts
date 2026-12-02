import { Module } from '@nestjs/common';
import { LiveController } from './live.controller';
import { LiveRelayService } from './live-relay.service';

@Module({
  controllers: [LiveController],
  providers: [LiveRelayService],
  exports: [LiveRelayService],
})
export class LiveModule {}
