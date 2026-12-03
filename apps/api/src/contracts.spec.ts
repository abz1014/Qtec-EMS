import { ROLES, type Role } from '@qtech-ems/contracts';

describe('@qtech-ems/contracts wiring', () => {
  it('resolves the shared package from the API', () => {
    const roles: readonly Role[] = ROLES;
    expect(roles).toEqual(['viewer', 'operator', 'engineer', 'admin']);
  });
});
