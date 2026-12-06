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
    this.logger.error(`Unhandled request exception (${exception instanceof Error ? exception.name : 'unknown'}).`);
    response.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'The request could not be completed.' } });
  }
}
