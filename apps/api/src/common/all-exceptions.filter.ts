import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { STATUS_CODES } from 'node:http';
import type { FastifyReply, FastifyRequest } from 'fastify';

const CONNECTION_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'EHOSTUNREACH',
]);
/** What `pg` says, without a code, when a connection was not made, was lost, or gave no answer in time. */
const CONNECTION_LOST =
  /timeout exceeded when trying to connect|Query read timeout|Connection terminated|not queryable/i;

export function isDbUnavailable(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown };
  // an error with a code says what it is: its text may quote anything, a value that was typed too
  if (typeof e?.code === 'string')
    return CONNECTION_CODES.has(e.code) || /^(08|57P0|53)/.test(e.code);
  return typeof e?.message === 'string' && CONNECTION_LOST.test(e.message);
}

/** All errors become {statusCode, error, message}; stack traces are logged, never returned. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('HttpError');

  /** spaIndex: contents of the web app's index.html; unknown non-API GETs are answered with it. */
  constructor(private readonly spaIndex?: string) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const reply = http.getResponse<FastifyReply>();
    if (this.spaIndex !== undefined && exception instanceof NotFoundException) {
      const req = http.getRequest<FastifyRequest>();
      const path = req.url.split('?')[0];
      if (req.method === 'GET' && path !== '/api' && !path.startsWith('/api/')) {
        void reply.code(200).type('text/html; charset=utf-8').send(this.spaIndex);
        return;
      }
    }
    let statusCode = 500;
    let message = 'Internal server error';
    let details: unknown;

    if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const body = exception.getResponse();
      const m = typeof body === 'string' ? body : (body as { message?: unknown }).message;
      message = Array.isArray(m) ? m.join('; ') : String(m ?? exception.message);
      // Structured extras (validation issues, current revision on 409).
      details = typeof body === 'object' ? (body as { details?: unknown }).details : undefined;
    } else if (isDbUnavailable(exception)) {
      statusCode = 503;
      message = 'Database unavailable';
      this.logger.warn(`database unavailable: ${(exception as Error).message}`);
    } else {
      const err = exception as Error;
      this.logger.error(err?.message ?? String(exception), err?.stack);
    }

    void reply.code(statusCode).send({
      statusCode,
      error: STATUS_CODES[statusCode] ?? 'Error',
      message,
      ...(details === undefined ? {} : { details }),
    });
  }
}
