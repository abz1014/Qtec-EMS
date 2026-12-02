import type { Config } from 'tailwindcss';

// Colours resolve to CSS variables declared in src/theme/tokens.css (single source of truth).
const v = (name: string) => `rgb(var(--${name}) / <alpha-value>)`;

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: v('bg'),
        surface: v('surface'),
        raised: v('raised'),
        line: v('line'),
        ink: v('ink'),
        dim: v('dim'),
        faint: v('faint'),
        power: v('power'),
        live: v('live'),
        good: v('good'),
        warn: v('warn'),
        bad: v('bad'),
        info: v('info'),
        'ph-a': v('ph-a'),
        'ph-b': v('ph-b'),
        'ph-c': v('ph-c'),
      },
      fontFamily: {
        display: ['"Bricolage Grotesque Variable"', 'system-ui', 'sans-serif'],
        sans: ['"Geist Variable"', 'system-ui', 'sans-serif'],
      },
    },
  },
  plugins: [],
} satisfies Config;
