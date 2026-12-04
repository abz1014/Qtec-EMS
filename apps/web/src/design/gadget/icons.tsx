/** The three glyphs a gadget header needs, ported literally from the mockup (`EMS.icons.menu/maximize/close`). */
const PATHS = {
  menu: <path d="M4 6h16M4 12h16M4 18h16" />,
  maximize: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="1.5" />
      <path d="M3 9h18" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6 6 18" />,
} as const;

export function GadgetIcon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg
      className="ico"
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[name]}
    </svg>
  );
}
