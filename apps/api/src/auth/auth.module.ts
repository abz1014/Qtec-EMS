import { Global, Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module';
import { AuditService } from './audit.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { PasswordPolicyService } from './password-policy.service';
import { PasswordService } from './password.service';

@Global()
@Module({
  imports: [SettingsModule],
  controllers: [AuthController],
  providers: [AuthService, PasswordService, PasswordPolicyService, AuditService],
  exports: [AuthService, PasswordService, PasswordPolicyService, AuditService],
})
export class AuthModule {}
