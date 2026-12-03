/// <reference types="vite/client" />
interface ImportMetaEnv {
  /** "1" serves simulated data and live updates from src/shared/api/mock (development only). */
  readonly VITE_MOCK?: string;
  readonly VITE_MOCK_ROLE?: string;
}
