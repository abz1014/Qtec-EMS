import { createConnection } from 'node:net';

/**
 * Minimal Modbus TCP writer for alarm outputs. The EMS is read-only toward meters (EMS-DOC-001
 * goal 1); this is the one owner-approved exception. Only two function codes can ever be built:
 * FC05 (write single coil) and FC06 (write single register). One short-lived connection per write.
 */
export const FC_WRITE_SINGLE_COIL = 0x05;
export const FC_WRITE_SINGLE_REGISTER = 0x06;
export const MODBUS_TIMEOUT_MS = 2000;

export interface ModbusTarget {
  host: string;
  port: number;
  unitId: number;
}

export class ModbusWriteError extends Error {
  constructor(
    message: string,
    /** Modbus exception code when the device answered with one. */
    readonly exceptionCode?: number,
  ) {
    super(message);
    this.name = 'ModbusWriteError';
  }
}

const EXCEPTION_TEXT: Record<number, string> = {
  1: 'illegal function',
  2: 'illegal data address',
  3: 'illegal data value',
  4: 'device failure',
  6: 'device busy',
};

let nextTid = 1;

/** MBAP header (7 bytes) + FC + address + value. */
export function buildWriteRequest(
  tid: number,
  unitId: number,
  fc: number,
  address: number,
  value: number,
): Buffer {
  if (fc !== FC_WRITE_SINGLE_COIL && fc !== FC_WRITE_SINGLE_REGISTER)
    throw new ModbusWriteError(`function code ${fc} is not allowed (only FC05 and FC06)`);
  if (!Number.isInteger(unitId) || unitId < 1 || unitId > 247)
    throw new ModbusWriteError('unit id must be 1 to 247');
  if (!Number.isInteger(address) || address < 0 || address > 0xffff)
    throw new ModbusWriteError('address must be 0 to 65535');
  if (!Number.isInteger(value) || value < 0 || value > 0xffff)
    throw new ModbusWriteError('value must be 0 to 65535');
  const b = Buffer.alloc(12);
  b.writeUInt16BE(tid & 0xffff, 0);
  b.writeUInt16BE(0, 2); // protocol id
  b.writeUInt16BE(6, 4); // unit + pdu (5)
  b.writeUInt8(unitId, 6);
  b.writeUInt8(fc, 7);
  b.writeUInt16BE(address, 8);
  b.writeUInt16BE(value, 10);
  return b;
}

/** Validates a complete response ADU against the request; throws ModbusWriteError when it is not an echo. */
export function checkWriteResponse(req: Buffer, res: Buffer): void {
  if (res.length < 9) throw new ModbusWriteError('short Modbus response');
  if (res.readUInt16BE(0) !== req.readUInt16BE(0))
    throw new ModbusWriteError('Modbus transaction id mismatch');
  if (res.readUInt16BE(2) !== 0) throw new ModbusWriteError('not a Modbus TCP response');
  const fc = res.readUInt8(7);
  if (fc === (req.readUInt8(7) | 0x80)) {
    const code = res.readUInt8(8);
    throw new ModbusWriteError(
      `device rejected the write: exception ${code} (${EXCEPTION_TEXT[code] ?? 'unknown'})`,
      code,
    );
  }
  if (fc !== req.readUInt8(7) || res.length < 12)
    throw new ModbusWriteError('unexpected Modbus function in response');
  if (res.readUInt16BE(8) !== req.readUInt16BE(8) || res.readUInt16BE(10) !== req.readUInt16BE(10))
    throw new ModbusWriteError('device echoed a different address or value');
}

function exchange(target: ModbusTarget, req: Buffer, timeoutMs: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const chunks: Buffer[] = [];
    let got = 0;
    const socket = createConnection({
      host: target.host.replace(/^\[|\]$/g, ''),
      port: target.port,
    });
    const finish = (err: Error | null, res?: Buffer): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else resolve(res as Buffer);
    };
    const timer = setTimeout(
      () => finish(new ModbusWriteError(`timeout after ${timeoutMs} ms`)),
      timeoutMs,
    );
    socket.setNoDelay(true);
    socket.on('connect', () => socket.write(req));
    socket.on('error', (e) => finish(new ModbusWriteError(`connection failed: ${e.message}`)));
    socket.on('close', () => finish(new ModbusWriteError('connection closed before a response')));
    socket.on('data', (d) => {
      chunks.push(d);
      got += d.length;
      const all = Buffer.concat(chunks, got);
      if (all.length < 7) return;
      const total = 6 + all.readUInt16BE(4);
      if (total > 260) return finish(new ModbusWriteError('invalid Modbus frame length'));
      if (all.length >= total) finish(null, all.subarray(0, total));
    });
  });
}

async function write(
  target: ModbusTarget,
  fc: number,
  address: number,
  value: number,
  timeoutMs: number,
): Promise<void> {
  const tid = nextTid++ & 0xffff;
  const req = buildWriteRequest(tid, target.unitId, fc, address, value);
  const res = await exchange(target, req, timeoutMs);
  checkWriteResponse(req, res);
}

/** FC05: coil on = 0xFF00, off = 0x0000. */
export function writeSingleCoil(
  target: ModbusTarget,
  address: number,
  on: boolean,
  timeoutMs = MODBUS_TIMEOUT_MS,
): Promise<void> {
  return write(target, FC_WRITE_SINGLE_COIL, address, on ? 0xff00 : 0x0000, timeoutMs);
}

/** FC06: write one holding register (0 to 65535). */
export function writeSingleRegister(
  target: ModbusTarget,
  address: number,
  value: number,
  timeoutMs = MODBUS_TIMEOUT_MS,
): Promise<void> {
  return write(target, FC_WRITE_SINGLE_REGISTER, address, value, timeoutMs);
}
