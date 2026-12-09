import { stdin, stdout } from 'node:process';
import { runCli } from './cli/run';

// A CLI run never starts the daily retention timer, even if a command boots the app (B2.6c).
process.env.RETENTION_JOB = 'off';

/** Reads a line without echo on a TTY; reads the first line of piped stdin otherwise. */
function readPassword(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    stdout.write(prompt);
    let buf = '';
    const done = (value: string) => {
      if (stdin.isTTY) stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
      if (stdin.isTTY) stdout.write('\n');
      resolve(value);
    };
    const onData = (chunk: Buffer) => {
      for (const ch of chunk.toString('utf8')) {
        if (ch === '\u0003') {
          if (stdin.isTTY) stdin.setRawMode(false);
          reject(new Error('cancelled'));
          return;
        }
        if (ch === '\r' || ch === '\n') return done(buf);
        if (ch === '\u007f' || ch === '\b') buf = buf.slice(0, -1);
        else buf += ch;
      }
    };
    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}

void runCli(process.argv.slice(2), process.env, {
  out: (l) => console.log(l),
  err: (l) => console.error(l),
  readPassword,
}).then((code) => process.exit(code));
