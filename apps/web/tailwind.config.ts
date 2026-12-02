import type { Config } from 'tailwindcss';

// Colours resolve to CSS variables declared in src/design/tokens.css (single source of truth).
// Hex tokens + color-mix keep Tailwind opacity modifiers (bg-ground/40) working.
const v = (name: string) =>
  `color-mix(in srgb, var(--${name}) calc(<alpha-value> * 100%), transparent)`;

const font = ['"Inter Variable"', 'Inter', 'system-ui', 'sans-serif'];

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // v2.1 names
        ground: v('ground'),
        surface: v('surface'),
        head: v('head'),
        ink: v('ink'),
        muted: v('muted'),
        brand: v('brand'),
        'brand-bg': v('brand-bg'),
        'brand-ink': v('brand-ink'),
        ok: v('ok'),
        'ok-text': v('ok-text'),
        'ok-bg': v('ok-bg'),
        warn: v('warn'),
        'warn-text': v('warn-text'),
        'warn-bg': v('warn-bg'),
        bad: v('bad'),
        'bad-text': v('bad-text'),
        'bad-bg': v('bad-bg'),
        nd: v('nd'),
        info: v('info'),
        'info-bg': v('info-bg'),
        'p-hi': v('p-hi'),
        'p-med': v('p-med'),
        'p-lo': v('p-lo'),
        s1: v('s1'),
        s2: v('s2'),
        s3: v('s3'),
        s4: v('s4'),
        // Legacy aliases (deprecated) so pre-v2.1 pages keep rendering; migrate away over Phase A.
        bg: v('ground'),
        raised: v('head'),
        line: v('line-solid'),
        dim: v('muted'),
        faint: v('nd'),
        power: v('s1'),
        live: v('s2'),
        good: v('ok-text'),
        'ph-a': v('s1'),
        'ph-b': v('s2'),
        'ph-c': v('s3'),
      },
      borderRadius: { sm2: 'var(--r-sm)', md2: 'var(--r-md)', lg2: 'var(--r-lg)' },
      boxShadow: { card: 'var(--sh)', soft: 'var(--shs)' },
      transitionDuration: {
        fast: 'var(--dur-fast)',
        med: 'var(--dur-med)',
        slow: 'var(--dur-slow)',
      },
      fontFamily: { sans: font, display: font },
    },
  },
  plugins: [],
} satisfies Config;
