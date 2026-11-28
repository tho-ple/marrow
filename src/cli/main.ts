import { runCli } from './cli';

runCli(process.argv.slice(2), process.cwd()).then(
  (r) => {
    if (r.out) process.stdout.write(r.out + '\n');
    process.exitCode = r.code;
  },
  (e) => {
    process.stderr.write(String(e?.stack ?? e) + '\n');
    process.exitCode = 2;
  },
);
