import { createServer, Server, Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import {
  buildWriteRequest,
  ModbusWriteError,
  writeSingleCoil,
  writeSingleRegister,
} from './modbus-write';
import { parseEndpoint } from './alarm-outputs.service';

type Handler = (req: Buffer, socket: Socket) => void;

describe('modbus write client', () => {
  let server: Server;
  let port: number;
  let handler: Handler;
  const seen: Buffer[] = [];

  beforeAll(async () => {
    server = createServer((s) => {
      s.on('data', (d) => {
        seen.push(Buffer.from(d));
        handler(d, s);
      });
      s.on('error', () => undefined);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));
  beforeEach(() => {
    seen.length = 0;
    handler = (req, s) => s.write(req); // FC05/FC06 response is an echo
  });
  const target = () => ({ host: '127.0.0.1', port, unitId: 1 });

  it('writes a coil on with FC05 0xFF00 and a valid MBAP header', async () => {
    await writeSingleCoil(target(), 0, true);
    const r = seen[0]!;
    expect(r.length).toBe(12);
    expect(r.readUInt16BE(2)).toBe(0);
    expect(r.readUInt16BE(4)).toBe(6);
    expect([...r.subarray(6)]).toEqual([1, 5, 0, 0, 0xff, 0x00]);
  });

  it('writes a coil off with 0x0000 at the given address', async () => {
    await writeSingleCoil({ ...target(), unitId: 7 }, 9, false);
    expect([...seen[0]!.subarray(6)]).toEqual([7, 5, 0, 9, 0, 0]);
  });

  it('writes a register with FC06', async () => {
    await writeSingleRegister(target(), 258, 4660);
    expect([...seen[0]!.subarray(6)]).toEqual([1, 6, 1, 2, 0x12, 0x34]);
  });

  it('turns an exception response into an error with the code', async () => {
    handler = (req, s) => {
      const r = Buffer.from([...req.subarray(0, 4), 0, 3, req[6]!, req[7]! | 0x80, 2]);
      s.write(r);
    };
    const err = await writeSingleCoil(target(), 50, true).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModbusWriteError);
    expect((err as ModbusWriteError).exceptionCode).toBe(2);
    expect((err as Error).message).toMatch(/illegal data address/);
  });

  it('rejects a response that does not echo the request', async () => {
    handler = (req, s) => {
      const r = Buffer.from(req);
      r.writeUInt16BE(0x1234, 8);
      s.write(r);
    };
    await expect(writeSingleCoil(target(), 0, true)).rejects.toThrow(/different address or value/);
  });

  it('rejects a mismatching transaction id', async () => {
    handler = (req, s) => {
      const r = Buffer.from(req);
      r.writeUInt16BE((r.readUInt16BE(0) + 1) & 0xffff, 0);
      s.write(r);
    };
    await expect(writeSingleCoil(target(), 0, true)).rejects.toThrow(/transaction id/);
  });

  it('handles a response split over two TCP segments', async () => {
    handler = (req, s) => {
      s.write(req.subarray(0, 5));
      setTimeout(() => s.write(req.subarray(5)), 20);
    };
    await expect(writeSingleCoil(target(), 3, true)).resolves.toBeUndefined();
  });

  it('times out when the device never answers', async () => {
    handler = () => undefined;
    const t0 = Date.now();
    await expect(writeSingleCoil(target(), 0, true, 150)).rejects.toThrow(/timeout/);
    expect(Date.now() - t0).toBeLessThan(1500);
  });

  it('reports a refused connection', async () => {
    const closed = createServer();
    await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r));
    const p = (closed.address() as AddressInfo).port;
    await new Promise<void>((r) => closed.close(() => r()));
    await expect(
      writeSingleCoil({ host: '127.0.0.1', port: p, unitId: 1 }, 0, true),
    ).rejects.toThrow(/connection failed/);
  });

  it('can only build FC05 and FC06 and validates ranges', () => {
    expect(() => buildWriteRequest(1, 1, 0x10, 0, 1)).toThrow(/not allowed/);
    expect(() => buildWriteRequest(1, 1, 0x01, 0, 1)).toThrow(/not allowed/);
    expect(() => buildWriteRequest(1, 0, 5, 0, 1)).toThrow(/unit id/);
    expect(() => buildWriteRequest(1, 248, 5, 0, 1)).toThrow(/unit id/);
    expect(() => buildWriteRequest(1, 1, 5, 70000, 1)).toThrow(/address/);
    expect(() => buildWriteRequest(1, 1, 6, 0, 70000)).toThrow(/value/);
  });
});

describe('parseEndpoint', () => {
  it('reads host:port forms and ignores plain names', () => {
    expect(parseEndpoint('192.168.1.5:502')).toEqual({
      host: '192.168.1.5',
      port: 502,
      unit: undefined,
    });
    expect(parseEndpoint('tcp://localhost:502/10')).toEqual({
      host: '127.0.0.1',
      port: 502,
      unit: 10,
    });
    expect(parseEndpoint('mbslave-gw')).toBeNull();
    expect(parseEndpoint('sim-gw:abc')).toBeNull();
  });
});
