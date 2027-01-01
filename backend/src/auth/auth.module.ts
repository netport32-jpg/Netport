import { Global, Module, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { AccountNoticesService } from './account-notices.service';
import { CaptchaService } from './captcha.service';
import { GuessesService } from './guesses.service';
import { SessionService } from './session.service';
import { PrincipalLoader } from './principal.loader';
import { AuthGuard } from './auth.guard';
import { OtpService } from './otp.service';
import { SecurityController } from './security.controller';
import { SignInService } from './sign-in.service';
import { GoogleClient } from './google/google.client';
import { GoogleController } from './google/google.controller';
import { GoogleService } from './google/google.service';
import { MfaService } from './mfa/mfa.service';
import { SiteCookieMiddleware } from './site-cookie.middleware';

@Global()
@Module({
  controllers: [AuthController, SecurityController, GoogleController],
  providers: [AuthService, OtpService, CaptchaService, GuessesService, AccountNoticesService, SessionService, PrincipalLoader, AuthGuard, SignInService, MfaService, GoogleClient, GoogleService],
  exports: [AuthService, OtpService, CaptchaService, GuessesService, AccountNoticesService, SessionService, PrincipalLoader, AuthGuard, SignInService, MfaService],
})
export class AuthModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(SiteCookieMiddleware).forRoutes('auth/*path');
  }
}
