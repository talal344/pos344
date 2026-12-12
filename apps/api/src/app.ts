import 'reflect-metadata';
import { Inject, Injectable, Module } from '@nestjs/common';
import type { OnApplicationShutdown } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { Database } from '@pos-pro/database';
import helmet from 'helmet';
import { AUTH_CLIENT, AuthGuard, makeAuthClient } from './auth.js';
import { CustomerController, DashboardController, HealthController, InventoryController, ProductController, SalesController, WorkspaceController, HeldTransactionController, QuickSaleController } from './controllers.js';
import { CustomerService } from './customers.js';
import { DashboardService } from './dashboard.js';
import { ApiExceptionFilter } from './errors.js';
import { ProductImportService } from './product-import.js';
import { HeldTransactionService } from './held-transactions.js';
import { QuickSaleService } from './quick-sale.js';
import { PromotionController, PromotionService } from './promotions.js';
import { QuotationController, QuotationService } from './quotations.js';
import { ProductService } from './products.js';
import { SalesService } from './sales.js';
import { InventoryService } from './stock.js';
import { PurchasingController, StockOperationsController } from './inventory-controllers.js';
import { PurchasingService } from './purchasing.js';
import { InventoryOperations } from './inventory-operations.js';
import { SaleReturnController, SaleReturnService } from './sale-returns.js';
import { WorkspaceService } from './workspace.js';
import { AccountingController, AccountingService } from './accounting.js';
import { BankReconciliationController } from './bank-reconciliation.js';
import { ExpensesController } from './expenses.js';
import { IncomeController } from './income.js';
import { PettyCashController } from './petty-cash.js';
import { ContactLedgersService, CustomerLedgerController, SupplierLedgerController } from './contact-ledgers.js';
import { PayablesController, PayablesService } from './payables.js';
import { CashRegisterController, CashRegisterService } from './cash-register.js';
import { CashReserveController, CashReserveService } from './cash-reserve.js';
import { ReceivablesController, ReceivablesService } from './receivables.js';
import { OfflineSyncController, OfflineSyncService } from './offline-sync.js';
import { PlatformController } from './platform.js';
import { ApparelController } from './apparel.js';
import { ElectronicsController } from './electronics.js';
import { IndustrySettingsController } from './industry-settings.js';
import { BusinessProfileController } from './business-profile.js';
import { ReceiptSettingsController } from './receipt-settings.js';
import { PaymentMethodsController } from './payment-methods.js';
import { AuditLogsController } from './audit-logs.js';
import { BranchesController } from './branches.js';
import { MembersController } from './members.js';
import { RestaurantProductionController } from './restaurant-production.js';
import { RestaurantRecipesController } from './restaurant-recipes.js';
import { RestaurantController } from './restaurant.js';
import { KitchenController } from './kitchen.js';
import { WarrantyClaimsController } from './warranty-claims.js';
import { ReportsController } from './reports.js';
import { ReceiptEmailController } from './receipt-email.js';
import { BusinessSupportController, PlatformSupportController } from './support.js';

function requireEnv(name: string, fallback?: string): string {
  const value = process.env[name] || fallback;
  if (!value) throw new Error(`${name} is required. See .env.example.`);
  return value;
}

@Injectable()
class DatabaseShutdown implements OnApplicationShutdown {
  constructor(@Inject(Database) private readonly database: Database) {}
  onApplicationShutdown() { return this.database.close(); }
}

@Module({
  imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 1000 }])],
  controllers: [MembersController, BranchesController, AuditLogsController, PaymentMethodsController, ReceiptSettingsController, BusinessProfileController, BusinessSupportController, PlatformSupportController, ReceiptEmailController, ReportsController, IndustrySettingsController, RestaurantController, RestaurantRecipesController, RestaurantProductionController, KitchenController, ElectronicsController, WarrantyClaimsController, ApparelController, PlatformController, AccountingController, BankReconciliationController, ExpensesController, IncomeController, PettyCashController, CustomerLedgerController, SupplierLedgerController, PayablesController, ReceivablesController, CashRegisterController, CashReserveController, OfflineSyncController, SaleReturnController, PurchasingController, StockOperationsController, HealthController, WorkspaceController, DashboardController, ProductController, InventoryController, SalesController, CustomerController, HeldTransactionController, QuickSaleController, PromotionController, QuotationController],
  providers: [AccountingService, ContactLedgersService, PayablesService, ReceivablesService, CashRegisterService, CashReserveService, OfflineSyncService, SaleReturnService, WorkspaceService, ProductService, ProductImportService, HeldTransactionService, QuickSaleService, PromotionService, QuotationService, DashboardService, InventoryService, InventoryOperations, PurchasingService, SalesService, CustomerService, DatabaseShutdown, AuthGuard,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: Database, useFactory: () => new Database(requireEnv('DATABASE_URL'), {
      poolMax: Number(process.env.DATABASE_POOL_MAX) || undefined,
      caCert: process.env.DATABASE_CA_CERT || undefined,
    }) },
    { provide: AUTH_CLIENT, useFactory: () => makeAuthClient(requireEnv('SUPABASE_URL'), requireEnv('SUPABASE_PUBLISHABLE_KEY', process.env.SUPABASE_ANON_KEY)) },
  ],
})
class ApiModule {}

export async function createApp() {
  const app = await NestFactory.create(ApiModule, { abortOnError: false });
  app.setGlobalPrefix('api');
  app.use(helmet());
  app.use((_: unknown, response: { setHeader(name: string, value: string): void }, next: () => void) => {
    response.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.useGlobalFilters(new ApiExceptionFilter());
  const origins = (process.env.WEB_ORIGIN || 'http://localhost:5173').split(',').map((origin) => {
    const value = origin.trim();
    return value === 'pos-pro://app' ? value : new URL(value).origin;
  });
  app.enableCors({ origin: origins, methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], allowedHeaders: ['Authorization', 'Content-Type'] });
  app.enableShutdownHooks();
  if (process.env.NODE_ENV !== 'production') {
    const config = new DocumentBuilder().setTitle('POS Pro API').setVersion('0.1.0').addBearerAuth().build();
    SwaggerModule.setup('api/docs', app, () => SwaggerModule.createDocument(app, config));
  }
  return app;
}
