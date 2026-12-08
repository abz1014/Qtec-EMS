/** The engine's clear margin (`MDI_DEADBAND_POINTS`, evaluate-mdi.ts). */
export const DEMAND_CLEAR_MARGIN_POINTS = 2;

/** Said under every demand percent: when a demand alarm clears. */
export const DEMAND_CLEAR_TEXT = `Each level clears only once demand is ${DEMAND_CLEAR_MARGIN_POINTS} points of the contract MDI below its setting, then after the clear delay. Demand is read about once a minute, so allow a minute or two.`;
