import { UsersPage } from '../users/UsersPage';
import { SetupFrame } from './SetupFrame';

/** Setup > Users in the v2 setup frame (X4.5a). The route is gated `users.manage`. */
export function UsersEntry() {
  return (
    <SetupFrame page="Users">
      <UsersPage v2 />
    </SetupFrame>
  );
}
