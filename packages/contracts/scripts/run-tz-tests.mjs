// Period maths must give the same answer whatever the machine time zone is: site time is Asia/Karachi.
import { spawnSync } from "node:child_process";

let failed = false;
for (const tz of ["UTC", "America/Los_Angeles", "Pacific/Auckland"]) {
  console.log(`\n=== vitest with TZ=${tz}`);
  const r = spawnSync("pnpm", ["exec", "vitest", "run", "src/periods.test.ts", "src/productionCalendar.test.ts", "src/billingPeriods.test.ts"], {
    stdio: "inherit",
    shell: true,
    env: { ...process.env, TZ: tz },
  });
  if (r.status !== 0) failed = true;
}
process.exit(failed ? 1 : 0);
