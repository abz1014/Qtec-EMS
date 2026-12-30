/// <reference types="vite/client" />
interface ImportMetaEnv {
  /** "1" serves simulated data and live updates from src/shared/api/mock (development only). */
  readonly VITE_MOCK?: string;
  readonly VITE_MOCK_ROLE?: string;
  /** Practice plant a mock preview opens with: 'image' | '20' | '30' (see api/mock/plants.ts). */
  readonly VITE_PLANT?: string;
}
