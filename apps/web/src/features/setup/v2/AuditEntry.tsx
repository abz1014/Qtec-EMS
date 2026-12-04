import { AuditPage } from '../audit/AuditPage';

/** Setup > Audit (R1b). The route is gated `audit.read` (administrators). */
export function AuditEntry() {
  return <AuditPage />;
}
