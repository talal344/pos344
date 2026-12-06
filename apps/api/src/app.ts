import 'reflect-metadata';
import { Inject, Injectable, Module } from '@nestjs/common';
import type { OnApplicationShutdown } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { Database } from '@pos-pro/database';
import helmet from 'helmet';
import { AUTH_CLIENT, AuthGuard, makeAuthClient } from './auth.js';
import { CustomerController, DashboardController, HealthController, InventoryController, ProductController, SalesController, WorkspaceController } from './controllers.js';
import { CustomerService } from './customers.js';
import { DashboardService } from './dashboard.js';
import { ApiExceptionFilter } from './errors.js';
import { ProductService } from './products.js';
import { SalesService } from './sales.js';
import { InventoryService } from './stock.js';
import { WorkspaceService } from './workspace.js';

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
  controllers: [HealthController, WorkspaceController, DashboardController, ProductController, InventoryController, SalesController, CustomerController],
  providers: [WorkspaceService, ProductService, DashboardService, InventoryService, SalesService, CustomerService, DatabaseShutdown, AuthGuard,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: Database, useFactory: () => new Database(requireEnv('DATABASE_URL')) },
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
  const origins = (process.env.WEB_ORIGIN || 'http://localhost:5173').split(',').map((origin) => new URL(origin.trim()).origin);
  app.enableCors({ origin: origins, methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], allowedHeaders: ['Authorization', 'Content-Type'] });
  app.enableShutdownHooks();
  if (process.env.NODE_ENV !== 'production') {
    const config = new DocumentBuilder().setTitle('POS Pro API').setVersion('0.1.0').addBearerAuth().build();
    SwaggerModule.setup('api/docs', app, () => SwaggerModule.createDocument(app, config));
  }
  return app;
}
