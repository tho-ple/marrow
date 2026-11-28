import { makeBundle } from './bundle';

makeBundle(process.cwd()).then(
  (r) => {
    (r.code === 0 ? process.stdout : process.stderr).write(r.out + '\n');
    process.exitCode = r.code;
  },
  (e) => {
    process.stderr.write(String(e?.stack ?? e) + '\n');
    process.exitCode = 2;
  },
);
