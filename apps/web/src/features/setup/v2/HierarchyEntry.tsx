import { HierarchyPage } from '../hierarchy/HierarchyPage';
import { SetupFrame } from './SetupFrame';

/** Setup > Hierarchy in the v2 setup frame (X4.5a). */
export function HierarchyEntry() {
  return (
    <SetupFrame page="Hierarchy" size="wide">
      <HierarchyPage v2 />
    </SetupFrame>
  );
}
