import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Database } from '@pos-pro/database';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity } from './auth.js';
import type { Identity } from './auth.js';
import { archiveQuery, catalogEntry, catalogEntryUpdate, catalogKind, catalogUnit, catalogUnitUpdate, checkoutTaxUpdate, customerQuery, customerUpdate, customerWrite, dashboardQuery, id, onboarding, productCreate, productExportQuery, productQuery, productUpdate, saleCreate, salesForecastQuery, salesQuery, stockReceipt } from './contracts.js';
import { CustomerService } from './customers.js';
import { DashboardService } from './dashboard.js';
import { ApiError, parse } from './errors.js';
import { ProductImportService, productImportConfirm, productImportPreview } from './product-import.js';
import { HeldTransactionService, heldTransactionCreate, heldTransactionQuery } from './held-transactions.js';
import { QuickSaleService, quickSaleQuery } from './quick-sale.js';
import { ProductService } from './products.js';
import { SalesService } from './sales.js';
import { InventoryService } from './stock.js';
import { WorkspaceService } from './workspace.js';

export function describeBody(schema: z.ZodType) {
  const jsonSchema = z.toJSONSchema(schema, { target: 'openapi-3.0', io: 'input' });
  delete jsonSchema.$schema;
  return ApiBody({ schema: jsonSchema as SchemaObject });
}

@ApiTags('System')
@Controller()
export class HealthController {
  constructor(@Inject(Database) private readonly database: Database) {}

  @Get('health')
  @ApiOperation({ summary: 'Check PostgreSQL connectivity' })
  async health() {
    try {
      await this.database.health();
      return { data: { status: 'ok', database: 'ok' } };
    } catch (error) {
      // Keep the client response generic, but log the cause server-side so a
      // misconfigured connection is diagnosable from platform logs.
      const detail = error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error';
      console.error('Database health check failed.', detail);
      throw new ApiError(503, 'DATABASE_UNAVAILABLE', 'PostgreSQL is temporarily unavailable.');
    }
  }
}

@ApiTags('Workspace')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller()
export class WorkspaceController {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  @Get('me')
  @ApiOperation({ summary: 'Read the signed-in user and authorized workspaces' })
  async profile(@CurrentIdentity() identity: Identity) {
    return { data: await this.workspace.profile(identity) };
  }

  @Post('businesses')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Create a business, default locations and owner membership' })
  @describeBody(onboarding)
  async register(@CurrentIdentity() identity: Identity, @Body() body: unknown) {
    return { data: await this.workspace.register(identity, parse(onboarding, body)) };
  }

  @Put('businesses/:businessId/checkout-tax')
  @ApiParam({ name: 'businessId', type: String, format: 'uuid' })
  @ApiOperation({ summary: 'Set the tax-exclusive rate for future sales' })
  @describeBody(checkoutTaxUpdate)
  async updateCheckoutTax(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string, @Body() body: unknown) {
    return { data: await this.workspace.updateCheckoutTax(identity, parse(id, businessId), parse(checkoutTaxUpdate, body)) };
  }
}

@ApiTags('Dashboard')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@Controller('businesses/:businessId/dashboard')
export class DashboardController {
  constructor(@Inject(DashboardService) private readonly dashboard: DashboardService) {}

  @Get()
  @ApiOperation({ summary: 'Read business performance and inventory indicators' })
  @ApiQuery({ name: 'branchId', required: false })
  @ApiQuery({ name: 'days', enum: ['7', '30', '90'], required: false })
  async get(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string, @Query() query: unknown) {
    return { data: await this.dashboard.get(identity, parse(id, businessId), parse(dashboardQuery, query)) };
  }

  @Get('sales-forecast')
  @ApiOperation({ summary: 'Estimate branch sales revenue from completed weekdays' })
  @ApiQuery({ name: 'branchId', required: true })
  @ApiQuery({ name: 'days', enum: ['7', '14'], required: false })
  async forecast(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string, @Query() query: unknown) {
    return { data: await this.dashboard.forecast(identity, parse(id, businessId), parse(salesForecastQuery, query)) };
  }
}

@ApiTags('Catalog')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@Controller('businesses/:businessId')
export class ProductController {
  constructor(
    @Inject(ProductService) private readonly products: ProductService,
    @Inject(ProductImportService) private readonly productImport: ProductImportService,
  ) {}

  @Get('catalog')
  @ApiOperation({ summary: 'List product categories, brands and units' })
  async catalog(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string) {
    return { data: await this.products.catalog(identity, parse(id, businessId)) };
  }

  @Post('catalog/:kind')
  @ApiParam({ name: 'kind', enum: catalogKind.options })
  @ApiOperation({ summary: 'Create a category, brand or unit of measure' })
  @describeBody(catalogEntry.extend({ abbreviation: catalogUnit.shape.abbreviation.optional() }))
  async addCatalogEntry(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string,
    @Param('kind') rawKind: string, @Body() body: unknown) {
    const kind = parse(catalogKind, rawKind);
    const input = kind === 'units' ? parse(catalogUnit, body) : parse(catalogEntry, body);
    return { data: await this.products.createCatalogEntry(identity, parse(id, businessId), kind, input) };
  }

  @Patch('catalog/:kind/:entryId')
  @ApiParam({ name: 'kind', enum: catalogKind.options })
  @ApiParam({ name: 'entryId', type: String, format: 'uuid' })
  @ApiOperation({ summary: 'Update a catalog entry at a known version' })
  @describeBody(catalogEntryUpdate.extend({ abbreviation: catalogUnit.shape.abbreviation.optional() }))
  async editCatalogEntry(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string,
    @Param('kind') rawKind: string, @Param('entryId') entryId: string, @Body() body: unknown) {
    const kind = parse(catalogKind, rawKind);
    const input = kind === 'units' ? parse(catalogUnitUpdate, body) : parse(catalogEntryUpdate, body);
    return { data: await this.products.updateCatalogEntry(identity, parse(id, businessId), kind, parse(id, entryId), input) };
  }

  @Get('products')
  @ApiOperation({ summary: 'Search and paginate products' })
  @ApiQuery({ name: 'q', required: false })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'status', required: false, enum: ['active', 'archived', 'all'] })
  @ApiQuery({ name: 'warehouseId', required: false })
  @ApiQuery({ name: 'categoryId', required: false })
  async list(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string, @Query() query: unknown) {
    return { data: await this.products.list(identity, parse(id, businessId), parse(productQuery, query)) };
  }

  @Post('products')
  @ApiOperation({ summary: 'Create a product' })
  @describeBody(productCreate)
  async create(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string, @Body() body: unknown) {
    return { data: await this.products.create(identity, parse(id, businessId), parse(productCreate, body)) };
  }

  @Get('products/export')
  @ApiOperation({ summary: 'Export up to 10,000 scoped products' })
  async exportProducts(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string, @Query() query: unknown) {
    const { status } = parse(productExportQuery, query);
    return { data: await this.products.exportProducts(identity, parse(id, businessId), status) };
  }

  @Post('products/import/preview')
  @ApiOperation({ summary: 'Validate bulk product import rows without writing' })
  @describeBody(productImportPreview)
  async previewImport(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string, @Body() body: unknown) {
    return { data: await this.productImport.preview(identity, parse(id, businessId), parse(productImportPreview, body)) };
  }

  @Post('products/import')
  @ApiOperation({ summary: 'Import products with opening stock in one transaction' })
  @describeBody(productImportConfirm)
  async confirmImport(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string, @Body() body: unknown) {
    return { data: await this.productImport.confirm(identity, parse(id, businessId), parse(productImportConfirm, body)) };
  }

  @Get('products/:productId')
  @ApiParam({ name: 'productId', type: String, format: 'uuid' })
  @ApiOperation({ summary: 'Read a product' })
  async get(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string, @Param('productId') productId: string) {
    return { data: await this.products.get(identity, parse(id, businessId), parse(id, productId)) };
  }

  @Patch('products/:productId')
  @ApiParam({ name: 'productId', type: String, format: 'uuid' })
  @ApiOperation({ summary: 'Edit a product at a known version' })
  @describeBody(productUpdate)
  async update(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string, @Param('productId') productId: string, @Body() body: unknown) {
    return { data: await this.products.update(identity, parse(id, businessId), parse(id, productId), parse(productUpdate, body)) };
  }

  @Delete('products/:productId')
  @ApiParam({ name: 'productId', type: String, format: 'uuid' })
  @ApiOperation({ summary: 'Archive a product at a known version' })
  @ApiQuery({ name: 'version', type: Number })
  async archive(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string, @Param('productId') productId: string, @Query() query: unknown) {
    return { data: await this.products.archive(identity, parse(id, businessId), parse(id, productId), parse(archiveQuery, query).version) };
  }
}

@ApiTags('Customers')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@Controller('businesses/:businessId/customers')
export class CustomerController {
  constructor(@Inject(CustomerService) private readonly customers: CustomerService) {}

  @Get()
  @ApiOperation({ summary: 'Search and paginate customers' })
  @ApiQuery({ name: 'q', required: false })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'status', required: false, enum: ['active', 'archived', 'all'] })
  async list(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string, @Query() query: unknown) {
    return { data: await this.customers.list(identity, parse(id, businessId), parse(customerQuery, query)) };
  }

  @Post()
  @ApiOperation({ summary: 'Create a customer' })
  @describeBody(customerWrite)
  async create(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string, @Body() body: unknown) {
    return { data: await this.customers.create(identity, parse(id, businessId), parse(customerWrite, body)) };
  }

  @Get(':customerId')
  @ApiParam({ name: 'customerId', type: String, format: 'uuid' })
  @ApiOperation({ summary: 'Read a customer record' })
  async get(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string, @Param('customerId') customerId: string) {
    return { data: await this.customers.get(identity, parse(id, businessId), parse(id, customerId)) };
  }

  @Put(':customerId')
  @ApiParam({ name: 'customerId', type: String, format: 'uuid' })
  @ApiOperation({ summary: 'Save a customer’s details at a known version' })
  @describeBody(customerUpdate)
  async update(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string,
    @Param('customerId') customerId: string, @Body() body: unknown) {
    return { data: await this.customers.update(identity, parse(id, businessId), parse(id, customerId), parse(customerUpdate, body)) };
  }

  @Delete(':customerId')
  @ApiParam({ name: 'customerId', type: String, format: 'uuid' })
  @ApiOperation({ summary: 'Archive a customer at a known version' })
  @ApiQuery({ name: 'version', type: Number })
  async archive(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string,
    @Param('customerId') customerId: string, @Query() query: unknown) {
    return { data: await this.customers.archive(identity, parse(id, businessId), parse(id, customerId), parse(archiveQuery, query).version) };
  }
}

@ApiTags('Stock')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@Controller('businesses/:businessId/inventory')
export class InventoryController {
  constructor(@Inject(InventoryService) private readonly inventory: InventoryService) {}

  @Post('receipts')
  @ApiOperation({ summary: 'Record an idempotent opening stock receipt' })
  @describeBody(stockReceipt)
  async receive(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string, @Body() body: unknown) {
    return { data: await this.inventory.receive(identity, parse(id, businessId), parse(stockReceipt, body)) };
  }
}

@ApiTags('Sales')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@Controller('businesses/:businessId/sales')
export class SalesController {
  constructor(@Inject(SalesService) private readonly sales: SalesService) {}

  @Get()
  @ApiOperation({ summary: 'List sales' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'branchId', required: false })
  @ApiQuery({ name: 'customerId', required: false })
  async list(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string, @Query() query: unknown) {
    return { data: await this.sales.list(identity, parse(id, businessId), parse(salesQuery, query)) };
  }

  @Get(':saleId')
  @ApiParam({ name: 'saleId', type: String, format: 'uuid' })
  @ApiOperation({ summary: 'Read a sale receipt' })
  async get(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string, @Param('saleId') saleId: string) {
    return { data: await this.sales.get(identity, parse(id, businessId), parse(id, saleId)) };
  }

  @Post()
  @ApiOperation({ summary: 'Post an idempotent sale and balanced journal' })
  @describeBody(saleCreate)
  async create(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string, @Body() body: unknown) {
    return { data: await this.sales.create(identity, parse(id, businessId), parse(saleCreate, body)) };
  }
}

@ApiTags('Sales')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@Controller('businesses/:businessId/held-transactions')
export class HeldTransactionController {
  constructor(@Inject(HeldTransactionService) private readonly held: HeldTransactionService) {}

  @Get()
  @ApiOperation({ summary: 'List held (parked) transactions for a branch' })
  @ApiQuery({ name: 'branchId', required: true })
  async list(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string, @Query() query: unknown) {
    return { data: await this.held.list(identity, parse(id, businessId), parse(heldTransactionQuery, query)) };
  }

  @Post()
  @ApiOperation({ summary: 'Hold (park) the current cart without posting anything' })
  @describeBody(heldTransactionCreate)
  async create(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string, @Body() body: unknown) {
    return { data: await this.held.create(identity, parse(id, businessId), parse(heldTransactionCreate, body)) };
  }

  @Get(':heldId')
  @ApiParam({ name: 'heldId', type: String, format: 'uuid' })
  @ApiOperation({ summary: 'Read a held transaction with current prices and stock for resume' })
  async get(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string, @Param('heldId') heldId: string) {
    return { data: await this.held.get(identity, parse(id, businessId), parse(id, heldId)) };
  }

  @Delete(':heldId')
  @ApiParam({ name: 'heldId', type: String, format: 'uuid' })
  @ApiOperation({ summary: 'Delete a held transaction' })
  async remove(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string, @Param('heldId') heldId: string) {
    return { data: await this.held.remove(identity, parse(id, businessId), parse(id, heldId)) };
  }
}

@ApiTags('Sales')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@Controller('businesses/:businessId/quick-sale')
export class QuickSaleController {
  constructor(@Inject(QuickSaleService) private readonly quickSale: QuickSaleService) {}

  @Get('products')
  @ApiOperation({ summary: 'List Quick Sale grid products, frequent first' })
  @ApiQuery({ name: 'branchId', required: true })
  @ApiQuery({ name: 'warehouseId', required: true })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  async products(@CurrentIdentity() identity: Identity, @Param('businessId') businessId: string, @Query() query: unknown) {
    return { data: await this.quickSale.products(identity, parse(id, businessId), parse(quickSaleQuery, query)) };
  }
}
