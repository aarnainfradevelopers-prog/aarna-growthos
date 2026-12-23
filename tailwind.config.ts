import type { Config } from 'tailwindcss';

/**
 * Aarna CRM — light glass design system.
 *  brand  maroon, the single interactive hue (buttons, focus, active nav, chart series 1) · gold accent
 *  ink    warm text: DEFAULT (headings/values) · muted (body/secondary) · soft (captions; ≥ 4.5:1 on the glass)
 *  paper  pure white
 * Glass surfaces themselves are CSS components in src/index.css (.glass, .glass-strong, .glass-input, .app-bg).
 */
export default {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    screens: { xs: '375px', sm: '640px', md: '768px', lg: '1024px', xl: '1280px', '2xl': '1440px' },
    extend: {
      colors: {
        // Brand maroon (unchanged from the company palette) — buttons, focus, active navigation.
        brand: {
          50: '#FBF3F3', 100: '#F5E1E1', 200: '#E9BFBF', 300: '#D38E8E', 400: '#B35757',
          500: '#962626', 600: '#800000', 700: '#6A0606', 800: '#520909', 900: '#3D0A0A', 950: '#250505',
        },
        // Gold accent.
        gold: { DEFAULT: '#E0A82E', soft: '#F2CF72', deep: '#B9861A' },
        ink: { DEFAULT: '#221A16', muted: '#5C5048', soft: '#7D7067' },
        paper: '#FFFFFF',
      },
      fontFamily: {
        display: ['Inter', 'ui-sans-serif', 'system-ui', 'Segoe UI', 'Roboto', 'sans-serif'],
        ui: ['Inter', 'ui-sans-serif', 'system-ui', 'Segoe UI', 'Roboto', 'sans-serif'],
      },
      fontSize: {
        'step--1': ['0.78rem', { lineHeight: '1.25rem' }],
        'step-1': ['1.125rem', { lineHeight: '1.6rem' }],
      },
      // Corner radii: tag = badges, plate = buttons/inputs/tabs, card = cards and dialogs, panel = large surfaces.
      borderRadius: { tag: '6px', plate: '10px', card: '18px', panel: '24px' },
      boxShadow: {
        lift: '0 1px 2px rgba(61,10,10,.05), 0 18px 40px -20px rgba(61,10,10,.28)',
        raise: '0 2px 6px rgba(61,10,10,.06), 0 28px 56px -24px rgba(61,10,10,.34)',
        soft: '0 1px 2px rgba(61,10,10,.04), 0 8px 24px -14px rgba(61,10,10,.16)',
        cta: 'inset 0 1px 0 rgba(255,255,255,.16), 0 8px 18px -10px rgba(128,0,0,.6)',
      },
      keyframes: { shimmer: { '100%': { transform: 'translateX(100%)' } } },
      animation: { shimmer: 'shimmer 1.4s infinite' },
    },
  },
  plugins: [],
} satisfies Config;
