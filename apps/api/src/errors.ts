import { Catch, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import type { ZodType } from 'zod';

export class ApiError extends HttpException {
  constructor(status: number, code: string, message: string, details?: unknown) {
    super({ error: { code, message, ...(details === undefined ? {} : { details }) } }, status);
  }
}

export function parse<T>(schema: ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new ApiError(400, 'VALIDATION_ERROR', 'Review the request fields.', parsed.error.issues.map(({ path, message }) => ({ path, message })));
}

export function missing(message = 'The requested record was not found.'): never {
  throw new ApiError(404, 'NOT_FOUND', message);
}

export function conflict(code: string, message: string): never {
  throw new ApiError(409, code, message);
}

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<{ status(code: number): { json(body: unknown): void } }>();
    if (exception instanceof ApiError) {
      response.status(exception.getStatus()).json(exception.getResponse());
      return;
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      response.status(status).json({ error: { code: HttpStatus[status] ?? 'REQUEST_ERROR', message: exception.message } });
      return;
    }
    if (exception instanceof SyntaxError && 'status' in exception && exception.status === 400) {
      response.status(400).json({ error: { code: 'INVALID_JSON', message: 'Send a well-formed JSON request.' } });
      return;
    }
    const code = exception && typeof exception === 'object' && 'code' in exception ? exception.code : undefined;
    if (code === '23505') {
      response.status(409).json({ error: { code: 'DUPLICATE_RECORD', message: 'A record with the same unique value already exists.' } });
      return;
    }
    if (code === 'P0401') {
      response.status(409).json({ error: { code: 'ACCOUNTING_PERIOD_CLOSED', message: 'The accounting period for this posting date is closed.' } });
      return;
    }
    if (code === 'P0454') {
      response.status(409).json({ error: { code: 'SALE_REVIEWED', message: 'A manager resolved this sale in synchronization review.' } });
      return;
    }
    if (code === 'P0521' || code === 'P0522' || code === 'P0523' || code === 'P0524') {
      const errors = {
        P0521: ['PRODUCTION_NOT_POSTED', 'Post the production order before recording wastage.'],
        P0522: ['PRODUCTION_YIELD_EXCEEDED', 'Recorded wastage would exceed the posted production yield.'],
        P0523: ['PRODUCTION_WASTAGE_REVERSED', 'This production wastage was already reversed.'],
        P0524: ['INSUFFICIENT_UNTRACKED_STOCK', 'There is insufficient untracked finished stock in this warehouse.'],
      };
      const [name, message] = errors[code];
      response.status(409).json({ error: { code: name, message } });
      return;
    }
    const platformError = code === 'P0801' ? [403, 'CHECKOUT_UNAVAILABLE', 'New sales are unavailable. Contact your platform administrator.'] as const
      : code === 'P0802' ? [403, 'OFFLINE_PLAN_REQUIRED', 'This subscription does not include offline checkout.'] as const
        : code === 'P0804' ? [404, 'NOT_FOUND', 'Subscription not found.'] as const
          : code === 'P0809' ? [409, 'SUBSCRIPTION_CHANGED', 'The subscription changed. Reload it before saving.'] as const
            : null;
    if (platformError) {
      const [status, name, message] = platformError;
      response.status(status).json({ error: { code: name, message } });
      return;
    }
    if (code === 'P0924') {
      response.status(404).json({ error: { code: 'NOT_FOUND', message: 'The kitchen station or order was not found in this branch.' } });
      return;
    }
    if (code === 'P0927') {
      response.status(409).json({ error: { code: 'RESTAURANT_TABLE_OCCUPIED', message: 'The destination table already has an open order.' } });
      return;
    }
    if (code === 'P0928' || code === 'P0929') {
      const message = code === 'P0928' ? 'This revision is already assigned to a kitchen station.' : 'The kitchen ticket changed. Reload it before continuing.';
      response.status(409).json({ error: { code: 'KITCHEN_TICKET_CHANGED', message } });
      return;
    }
    if (code === 'P0947' || code === 'P0948' || code === 'P0949') {
      const outcomes = {
        P0947: ['WARRANTY_CLAIM_UNAVAILABLE', 'This serial has no eligible warranty or already has an open claim.'],
        P0948: ['IDEMPOTENCY_CONFLICT', 'This intake command already belongs to a different claim.'],
        P0949: ['WARRANTY_CLAIM_CHANGED', 'The claim changed. Reload its history before updating it.'],
      };
      const [name, message] = outcomes[code];
      response.status(409).json({ error: { code: name, message } });
      return;
    }
    if (code === 'P0909' || code === 'P0908' || code === 'P0903') {
      const errors = {
        P0909: ['RESTAURANT_ORDER_CHANGED', 'This table order changed. Reopen it before continuing.'],
        P0908: ['RESTAURANT_ORDER_ITEMS_CHANGED', 'The sale items must match the saved table order.'],
        P0903: ['RESTAURANT_PRODUCT_UNAVAILABLE', 'A product on the table order is unavailable.'],
      };
      const [name, message] = errors[code];
      response.status(409).json({ error: { code: name, message } });
      return;
    }
    if (code === '23503' || code === '23514' || code === '22003' || code === '22023') {
      response.status(400).json({ error: { code: 'INVALID_RECORD', message: 'A value is out of range or references an unavailable record.' } });
      return;
    }
    if (code === '42501') {
      response.status(403).json({ error: { code: 'PERMISSION_REQUIRED', message: 'Your role does not allow this action.' } });
      return;
    }
    if (code === '40001' || code === '40P01') {
      response.status(503).json({ error: { code: 'RETRY_TRANSACTION', message: 'The transaction could not finish. Retry the same request.' } });
      return;
    }
    // Keep the client response generic, but log enough server-side to
    // diagnose: PostgreSQL errors carry name "error" and hide the cause in
    // code/message/detail, so include those fields when present.
    const fields = exception && typeof exception === 'object'
      ? ['code', 'detail', 'constraint', 'table', 'routine']
        .map((field) => [field, (exception as Record<string, unknown>)[field]] as const)
        .filter(([, value]) => typeof value === 'string' && value)
        .map(([field, value]) => `${field}=${value}`)
        .join(' ')
      : '';
    const message = exception instanceof Error ? `${exception.name}: ${exception.message}` : 'unknown exception';
    this.logger.error(`Unhandled request exception. ${message}${fields ? ` (${fields})` : ''}`, exception instanceof Error ? exception.stack : undefined);
    response.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'The request could not be completed.' } });
  }
}
