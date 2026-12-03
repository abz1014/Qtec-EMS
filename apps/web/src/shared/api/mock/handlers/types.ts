/** A mock handler answers one domain's endpoints. Return undefined to pass the request on. */
export interface MockContext {
  /** Path below /api/v1, e.g. '/devices/x/latest'. */
  path: string;
  url: URL;
  /** Upper-case HTTP method. */
  method: string;
  /** Parsed JSON request body (undefined when absent or not JSON). */
  body?: unknown;
  headers: Headers;
}
export type MockHandler = (ctx: MockContext) => Response | undefined;

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export const notFound = (message: string) =>
  json({ statusCode: 404, error: 'Not Found', message }, 404);
