import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { Controller, DynamicModule, Get, Inject, Logger, Module } from '@nestjs/common';
import { APP_FILTER, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { sql } from 'drizzle-orm';
import { CONFIG, type AppConfig } from './config';
import { DB, type Database } from './db/client';
import { Public } from './common/actor';
import { PASSWORDS, passwordsFor } from './common/passwords';
import { AllExceptionsFilter } from './common/exception.filter';
import { AuthModule } from './modules/auth/auth.module';
import { AdminController } from './modules/admin/admin.controller';
import { AdminService } from './modules/admin/admin.service';
import { CatalogController } from './modules/catalog/catalog.controller';
import { CatalogService } from './modules/catalog/catalog.service';
import { CustomersController } from './modules/customers/customers.controller';
import { CustomersService } from './modules/customers/customers.service';
import { ExpensesController } from './modules/expenses/expenses.controller';
import { ExpensesService } from './modules/expenses/expenses.service';
import { InventoryController } from './modules/inventory/inventory.controller';
import { InventoryService } from './modules/inventory/inventory.service';
import { ProductionController } from './modules/production/production.controller';
import { ProductionService } from './modules/production/production.service';
import { ReportsController } from './modules/reports/reports.controller';
import { ReportsService } from './modules/reports/reports.service';
import { SalesController } from './modules/sales/sales.controller';
import { SalesService } from './modules/sales/sales.service';
import { TransfersController } from './modules/transfers/transfers.controller';
import { TransfersService } from './modules/transfers/transfers.service';

@Controller('health')
class HealthController {
  constructor(@Inject(DB) private readonly db: Database) {}

  @Public()
  @Get()
  async health() {
    const started = Date.now();
    await this.db.execute(sql`select 1`);
    return { status: 'ok', db: 'ok', dbLatencyMs: Date.now() - started, time: new Date() };
  }
}

@Module({})
export class AppModule {
  static forRoot(config: AppConfig, db: Database): DynamicModule {
    return {
      module: AppModule,
      global: true,
      imports: [AuthModule],
      controllers: [
        HealthController,
        AdminController,
        CatalogController,
        InventoryController,
        ProductionController,
        TransfersController,
        SalesController,
        CustomersController,
        ExpensesController,
        ReportsController,
      ],
      providers: [
        { provide: CONFIG, useValue: config },
        { provide: DB, useValue: db },
        { provide: PASSWORDS, useValue: passwordsFor(config) },
        { provide: APP_FILTER, useClass: AllExceptionsFilter },
        AdminService,
        CatalogService,
        InventoryService,
        ProductionService,
        TransfersService,
        SalesService,
        CustomersService,
        ExpensesService,
        ReportsService,
      ],
      exports: [CONFIG, DB, PASSWORDS],
    };
  }
}

/** Builds the Fastify-based Nest application (used by main.ts and by the e2e tests). */
export async function createApp(config: AppConfig, db: Database): Promise<NestFastifyApplication> {
  const adapter = new FastifyAdapter({ trustProxy: config.env === 'production', bodyLimit: 1_000_000 });
  const app = await NestFactory.create<NestFastifyApplication>(AppModule.forRoot(config, db), adapter, {
    logger: config.env === 'test' ? false : ['log', 'warn', 'error'],
  });
  app.setGlobalPrefix('api');

  await app.register(require('@fastify/helmet'), {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        // Product photos may be hosted elsewhere (owner enters an https:// URL); scripts stay self-only.
        imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
        styleSrc: ["'self'", "'unsafe-inline'"],
        scriptSrc: ["'self'"],
        connectSrc: ["'self'"],
        mediaSrc: ["'self'", 'blob:'],
      },
    },
    hsts: config.env === 'production' ? { maxAge: 31536000, includeSubDomains: true } : false,
  });
  if (config.corsOrigins.length) {
    // Credentials = the session cookie. Only the listed origins may send it.
    app.enableCors({ origin: config.corsOrigins, credentials: true, allowedHeaders: ['Content-Type', 'X-Requested-With'] });
  }

  // Optional: serve the built frontend (single-server deployment). Unknown non-API paths
  // fall back to index.html so client-side routes work on refresh.
  if (config.staticDir && fs.existsSync(path.join(config.staticDir, 'index.html'))) {
    const root = path.resolve(config.staticDir);
    await app.register(require('@fastify/static'), { root, prefix: '/', wildcard: false });
    // Nest owns Fastify's not-found handler, so the SPA fallback is a wildcard GET route.
    // Fastify's router always prefers specific routes (API endpoints, static files) over '/*'.
    const fastify = app.getHttpAdapter().getInstance();
    // Read per request so a redeployed frontend is picked up without restarting the API.
    const indexPath = path.join(root, 'index.html');
    fastify.get('/*', (req: { url: string }, reply: { status: (n: number) => { send: (b: unknown) => unknown }; header: (k: string, v: string) => unknown; type: (t: string) => { send: (b: unknown) => unknown } }) => {
      if (req.url === '/api' || req.url.startsWith('/api/')) {
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Not found.' } });
      }
      reply.header('cache-control', 'no-cache');
      return reply.type('text/html; charset=utf-8').send(fs.readFileSync(indexPath));
    });
    new Logger('Static').log(`Serving frontend from ${root}`);
  }

  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
}
