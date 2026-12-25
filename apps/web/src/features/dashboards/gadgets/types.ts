import type { ComponentType, ReactElement } from 'react';
import type { z } from 'zod';
import type {
  GadgetDoc,
  GadgetSpan,
  GadgetType,
  PeriodPreset,
  ResolvedPeriod,
} from '@qtech-ems/contracts';
import type { ResolvedSource } from '@/shared/hierarchy/resolveSources';
import type { CsvTable } from './csv';

export type GadgetSize = 'normal' | 'large';

/** Everything a gadget needs to fetch and draw. Built by the host from the DashboardDoc entry. */
export interface GadgetContext<O = Record<string, unknown>> {
  gadget: GadgetDoc;
  period: ResolvedPeriod;
  /** Doc options merged over the type's defaults and validated. */
  options: O;
  /** Tag key: the doc value or the type's default. */
  measurement: string;
  /** Selected device ids (node sources resolved through the hierarchy); null means all enabled devices. */
  deviceIds: string[] | null;
  /**
   * One entry per source in the doc (a node, or a device), with the devices behind it. null when the doc
   * has no sources (all enabled devices). Lets a gadget rank or plot per source instead of per device.
   */
  groups: ResolvedSource[] | null;
  /** Site the hierarchy belongs to, when the doc has node sources. */
  siteId: string | null;
  size: GadgetSize;
}

/** A link shown under an empty state (e.g. to the setting that is missing). */
export interface EmptyAction {
  label: string;
  to: string;
}

/** Uniform lifecycle so the frame renders loading / error / no-data the same way for every gadget. */
export type GadgetResult<D> =
  | { state: 'loading' }
  | { state: 'error'; message: string; retry?: () => void }
  | { state: 'empty'; reason: string; title?: string; action?: EmptyAction }
  /** `updatedAt`: when the card's figures were read from the server (the queries' own `dataUpdatedAt`). */
  | { state: 'ready'; data: D; updatedAt: number | null };

/** Edit-form field stub; the form itself arrives with A19. */
export interface EditField {
  key: string;
  label: string;
  kind: 'number' | 'text' | 'boolean' | 'select';
  choices?: { value: string; label: string }[];
}

export interface GadgetDefinition<D = unknown, O = Record<string, unknown>> {
  type: GadgetType;
  label: string;
  description: string;
  defaultSpan: GadgetSpan;
  /** Lists or counts meters one by one (fleet, events, ranking, per-meter lines): with no sources it reads every enabled meter, not the site total. */
  allMeters?: boolean;
  defaultPeriod: PeriodPreset;
  defaultMeasurement: string;
  defaultOptions: O;
  optionsSchema: z.ZodType<O>;
  editFields: EditField[];
  /** Not period-driven: the subtitle says "Live" instead of the period. */
  live?: boolean;
  /** Always shows this period whatever the doc says (no period picker), e.g. carbon: today and this month. */
  fixedPeriod?: PeriodPreset;
  /** Label for the period pill when `fixedPeriod` is set. */
  fixedPeriodLabel?: string;
  useData(ctx: GadgetContext<O>): GadgetResult<D>;
  View: ComponentType<{ data: D; ctx: GadgetContext<O> }>;
  /** Unit shown next to the title. */
  unit(ctx: GadgetContext<O>, data?: D): string | null;
  toCsv(data: D, ctx: GadgetContext<O>): CsvTable;
}

// Registry entries are stored type-erased; defineGadget keeps each definition checked at its own site.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyGadgetDefinition = GadgetDefinition<any, any>;

export function defineGadget<D, O>(def: GadgetDefinition<D, O>): AnyGadgetDefinition {
  return def as unknown as AnyGadgetDefinition;
}

export type GadgetElement = ReactElement;
