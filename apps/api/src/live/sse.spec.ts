import { SseParser, frame } from './sse';

describe('SseParser', () => {
  it('parses events split across chunks, ignoring comments', () => {
    const p = new SseParser();
    expect(p.push('event: snap')).toEqual([]);
    expect(
      p.push('shot\ndata: {"a":1}\n\n: ping\n\nevent: delta\r\ndata: x\r\ndata: y\r\n\r\n'),
    ).toEqual([
      { event: 'snapshot', data: '{"a":1}' },
      { event: 'delta', data: 'x\ny' },
    ]);
  });

  it('defaults the event name and skips data-less blocks', () => {
    expect(new SseParser().push('data: hi\n\nevent: x\n\n')).toEqual([
      { event: 'message', data: 'hi' },
    ]);
  });

  it('frame() renders one SSE frame', () => {
    expect(frame('ping', { t: 1 })).toBe('event: ping\ndata: {"t":1}\n\n');
  });
});
