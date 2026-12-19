import { Global, Module } from '@nestjs/common';
import { AccessVouchersController } from './access-vouchers.controller';
import { AccessVouchersService } from './access-vouchers.service';
import { ResellerAppController, ResellerAuthController, ResellersController } from './resellers.controller';
import { ResellersService } from './resellers.service';
import { ResellerWalletService } from './reseller-wallet.service';

/** Wi-Fi access vouchers and resellers (MASTER_PLAN §5.5, §30.2). Global: RADIUS, the portal and C2B use it. */
@Global()
@Module({
  controllers: [AccessVouchersController, ResellersController, ResellerAuthController, ResellerAppController],
  providers: [AccessVouchersService, ResellersService, ResellerWalletService],
  exports: [AccessVouchersService, ResellersService, ResellerWalletService],
})
export class ResaleModule {}
