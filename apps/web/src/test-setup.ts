import * as jestDomMatchers from '@testing-library/jest-dom/matchers';
// Types only (erased at build time): keeps the toBeInTheDocument etc. typings on vitest's expect.
import type {} from '@testing-library/jest-dom/vitest';
import { expect } from 'vitest';
import { configure } from '@testing-library/react';

// Register the matchers on the runner's own expect. The package entry '@testing-library/jest-dom/vitest' does its own
// `import { expect } from 'vitest'`; jest-dom has no vitest of its own, so under pnpm it can resolve a second vitest
// copy (peer variants differ by @types/node 22.20.5 web vs 22.20.7 api/contracts) whose snapshot client is never set up,
// which made toMatchSnapshot fail with 'snapshot state ... not found' (CI run 48598057938).
expect.extend(jestDomMatchers);

// findBy*/waitFor poll for at most 1 s by default. With several jsdom workers rendering in parallel (or a busy
// CI/dev machine) a large tree can legitimately take longer than that to appear, so a correct test failed
// with "Unable to find ..." (HierarchyPage 'Name', setup/users). A passing test never waits this long.
configure({ asyncUtilTimeout: 8000 });
