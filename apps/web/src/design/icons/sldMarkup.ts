/**
 * SLD symbol markup, copied unchanged from tools/redesign/mockup-snapshot/assets/icons/sld/*.svg
 * (the mockup is the binding spec). A test compares each string with its snapshot file.
 */
export const SLD_NAMES = [
  'utility',
  'meter',
  'motor',
  'process',
  'fan',
  'pump',
  'lighting',
  'building',
  'generic',
] as const;
export type SldName = (typeof SLD_NAMES)[number];

export const SLD_SVG: Record<SldName, string> = {
  utility:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="48" height="48"><rect x="2" y="2" width="44" height="44" rx="6" fill="#fff" stroke="#111" stroke-width="2.6"/><g fill="none" stroke="#111" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M24 7v6M18 13h12M24 13 14 42M24 13l10 29M19 28h10M16 36h16M24 13l-5 15M24 13l5 15M10 20h28"/></g></svg>',
  meter:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="48" height="48"><rect x="3" y="3" width="42" height="42" rx="5" fill="#fff" stroke="#44505c" stroke-width="3"/><rect x="8" y="8" width="32" height="24" rx="2" fill="#e4eef3" stroke="#44505c" stroke-width="1.6"/><path d="M11 27l6-8 5 5 6-9 8 9" fill="none" stroke="#2E9E48" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="14" cy="38" r="2.2" fill="#44505c"/><circle cx="24" cy="38" r="2.2" fill="#44505c"/><circle cx="34" cy="38" r="2.2" fill="#44505c"/></svg>',
  motor:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="48" height="48" fill="none" stroke="#111" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="14" width="26" height="20" rx="3"/><path d="M33 20h8v8h-8M11 34v5h18v-5M12 14v-4h16v4M14 29V19l6 6 6-6v10"/></svg>',
  process:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="48" height="48" fill="none" stroke="#111" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 42h38M9 42V23l10 7V23l10 7V23l10 7v12M32 30V9h8v21"/><path d="M14 36h4M24 36h4M34 36h3"/></svg>',
  fan: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="48" height="48" fill="none" stroke="#111" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="24" cy="24" r="3"/><path d="M24 21c-3-9 1-14 7-11 4 3 1 9-7 11zM27 25c9-1 13 4 10 9-3 4-9 1-10-9zM22 26c-6 6-12 5-13 0-1-5 5-6 13 0z"/><circle cx="24" cy="24" r="20"/></svg>',
  pump: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="48" height="48" fill="none" stroke="#111" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="22" cy="28" r="13"/><path d="M12 19l20 18M4 28h5M22 15V8h18v10M40 18h4M18 43h8"/></svg>',
  lighting:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="48" height="48" fill="none" stroke="#111" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M24 5a13 13 0 0 0-7 24v5h14v-5a13 13 0 0 0-7-24z"/><path d="M18 39h12M20 43h8M24 14v8"/></svg>',
  building:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="48" height="48" fill="none" stroke="#111" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 21 24 8l19 13M9 21v21M39 21v21M5 42h38M16 42V27h16v15M16 32h16M16 37h16"/></svg>',
  generic:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="48" height="48" fill="none" stroke="#111" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="32" height="32" rx="5"/><path d="M27 13 17 27h7l-2 9 10-14h-7z"/></svg>',
};
