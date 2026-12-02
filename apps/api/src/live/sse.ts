export interface SseMessage {
  event: string;
  data: string;
}

/** Incremental text/event-stream parser (comments and `id`/`retry` fields are ignored). */
export class SseParser {
  private buf = '';
  private event = '';
  private data: string[] = [];

  /** Feed decoded text; returns the complete messages it finished. */
  push(chunk: string): SseMessage[] {
    this.buf += chunk;
    const out: SseMessage[] = [];
    let i: number;
    while ((i = this.buf.search(/\r\n|\n|\r/)) >= 0) {
      const eol = this.buf.startsWith('\r\n', i) ? 2 : 1;
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + eol);
      if (line === '') {
        if (this.data.length > 0) {
          out.push({ event: this.event || 'message', data: this.data.join('\n') });
        }
        this.event = '';
        this.data = [];
      } else if (line.startsWith(':')) {
        continue;
      } else {
        const c = line.indexOf(':');
        const field = c < 0 ? line : line.slice(0, c);
        let value = c < 0 ? '' : line.slice(c + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'event') this.event = value;
        else if (field === 'data') this.data.push(value);
      }
    }
    return out;
  }
}

/** One SSE frame for a browser client. */
export function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}
