import { Suspense } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { fidelityRegistry } from './registry';

/** `/__fidelity/:id`: renders one registered fidelity page inside the redesign shell (mock builds only). */
export default function FidelityPage() {
  const { id = '' } = useParams();
  const Page = Object.prototype.hasOwnProperty.call(fidelityRegistry, id)
    ? fidelityRegistry[id]
    : undefined;
  if (!Page) return <Navigate to="/dashboards" replace />;
  return (
    <Suspense fallback={null}>
      <Page />
    </Suspense>
  );
}
