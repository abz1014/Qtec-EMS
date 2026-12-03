import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';

// findBy*/waitFor poll for at most 1 s by default. With several jsdom workers rendering in parallel (or a busy
// CI/dev machine) a large tree can legitimately take longer than that to appear, so a correct test failed
// with "Unable to find ..." (HierarchyPage 'Name', setup/users). A passing test never waits this long.
configure({ asyncUtilTimeout: 8000 });
