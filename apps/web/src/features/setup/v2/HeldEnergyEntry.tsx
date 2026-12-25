import { HeldEnergyPage } from '../heldEnergy/HeldEnergyPage';
import { SetupFrame } from './SetupFrame';

/** Setup > Held readings (C-1). */
export function HeldEnergyEntry() {
  return (
    <SetupFrame page="Held energy readings" size="wide">
      <HeldEnergyPage />
    </SetupFrame>
  );
}
