import { Body, Controller, Get, Inject, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiParam, ApiTags } from '@nestjs/swagger';
import { AuthGuard, CurrentIdentity } from './auth.js';
import type { Identity } from './auth.js';
import { id } from './contracts.js';
import { describeBody } from './controllers.js';
import { parse } from './errors.js';
import {
  goodsReceive, movementQuery, orderCreate, ordersQuery, stockDocument, stockDocumentsQuery,
  supplierQuery, supplierUpdate, supplierWrite, traceHistoryQuery, traceQuery, valuationQuery, warehouseCreate,
} from './inventory-contracts.js';
import { InventoryOperations } from './inventory-operations.js';
import { PurchasingService } from './purchasing.js';

@ApiTags('Purchasing')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@Controller('businesses/:businessId/purchases')
export class PurchasingController {
  constructor(@Inject(PurchasingService) private readonly purchasing: PurchasingService,
    @Inject(InventoryOperations) private readonly operations: InventoryOperations) {}

  @Get('suppliers')
  async suppliers(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() query: unknown) {
    return { data: await this.purchasing.suppliers(user, parse(id, business), parse(supplierQuery, query)) };
  }

  @Post('suppliers')
  @describeBody(supplierWrite)
  async createSupplier(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Body() body: unknown) {
    return { data: await this.purchasing.createSupplier(user, parse(id, business), parse(supplierWrite, body)) };
  }

  @Put('suppliers/:supplierId')
  @describeBody(supplierUpdate)
  async updateSupplier(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('supplierId') supplier: string, @Body() body: unknown) {
    return { data: await this.purchasing.updateSupplier(user, parse(id, business), parse(id, supplier), parse(supplierUpdate, body)) };
  }

  @Get('orders')
  async orders(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() query: unknown) {
    return { data: await this.purchasing.orders(user, parse(id, business), parse(ordersQuery, query)) };
  }

  @Post('orders')
  @describeBody(orderCreate)
  async createOrder(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Body() body: unknown) {
    return { data: await this.purchasing.createOrder(user, parse(id, business), parse(orderCreate, body)) };
  }

  @Get('orders/:orderId')
  async order(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('orderId') order: string) {
    return { data: await this.purchasing.order(user, parse(id, business), parse(id, order)) };
  }

  @Post('orders/:orderId/cancel')
  async cancelOrder(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('orderId') order: string) {
    return { data: await this.purchasing.cancelOrder(user, parse(id, business), parse(id, order)) };
  }

  @Post('orders/:orderId/receipts')
  @describeBody(goodsReceive)
  async receive(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('orderId') order: string, @Body() body: unknown) {
    return { data: await this.operations.post(user, parse(id, business), { ...parse(goodsReceive, body), kind: 'purchase', orderId: parse(id, order) }) };
  }
}

@ApiTags('Inventory')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@ApiParam({ name: 'businessId', type: String, format: 'uuid' })
@Controller('businesses/:businessId/inventory')
export class StockOperationsController {
  constructor(@Inject(InventoryOperations) private readonly operations: InventoryOperations) {}

  @Get('documents')
  async documents(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() query: unknown) {
    return { data: await this.operations.list(user, parse(id, business), parse(stockDocumentsQuery, query)) };
  }

  @Get('documents/:documentId')
  async document(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Param('documentId') document: string) {
    return { data: await this.operations.get(user, parse(id, business), parse(id, document)) };
  }

  @Post('documents')
  @describeBody(stockDocument)
  async post(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Body() body: unknown) {
    return { data: await this.operations.post(user, parse(id, business), parse(stockDocument, body)) };
  }

  @Get('movements')
  async movements(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() query: unknown) {
    return { data: await this.operations.movements(user, parse(id, business), parse(movementQuery, query)) };
  }

  @Get('trace')
  async trace(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() query: unknown) {
    return { data: await this.operations.trace(user, parse(id, business), parse(traceQuery, query)) };
  }

  @Get('trace/:tagId/movements')
  async traceHistory(@CurrentIdentity() user: Identity, @Param('businessId') business: string,
    @Param('tagId') tagId: string, @Query() query: unknown) {
    return { data: await this.operations.traceHistory(user, parse(id, business), parse(id, tagId), parse(traceHistoryQuery, query)) };
  }

  @Get('valuation')
  async valuation(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Query() query: unknown) {
    return { data: await this.operations.valuation(user, parse(id, business), parse(valuationQuery, query)) };
  }

  @Post('warehouses')
  @describeBody(warehouseCreate)
  async createWarehouse(@CurrentIdentity() user: Identity, @Param('businessId') business: string, @Body() body: unknown) {
    return { data: await this.operations.createWarehouse(user, parse(id, business), parse(warehouseCreate, body)) };
  }
}
