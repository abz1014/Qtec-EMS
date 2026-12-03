import { Global, Module } from '@nestjs/common';
import { AuditService } from './audit.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { PasswordService } from './password.service';

@Global()
@Module({
  controllers: [AuthController],
  providers: [AuthService, PasswordService, AuditService],
  exports: [AuthService, PasswordService, AuditService],
})
export class AuthModule {}
