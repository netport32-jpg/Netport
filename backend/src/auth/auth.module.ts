import { Global, Module, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { CaptchaService } from './captcha.service';
import { SessionService } from './session.service';
import { PrincipalLoader } from './principal.loader';
import { AuthGuard } from './auth.guard';
import { OtpService } from './otp.service';
import { SecurityController } from './security.controller';
import { SignInService } from './sign-in.service';
import { MfaService } from './mfa/mfa.service';
import { SiteCookieMiddleware } from './site-cookie.middleware';

@Global()
@Module({
  controllers: [AuthController, SecurityController],
  providers: [AuthService, OtpService, CaptchaService, SessionService, PrincipalLoader, AuthGuard, SignInService, MfaService],
  exports: [AuthService, OtpService, CaptchaService, SessionService, PrincipalLoader, AuthGuard, SignInService, MfaService],
})
export class AuthModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(SiteCookieMiddleware).forRoutes('auth/*path');
  }
}
