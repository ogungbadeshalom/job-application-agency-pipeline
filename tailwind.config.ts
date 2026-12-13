import type { Config } from 'tailwindcss';

const config: Config = {
  content: [
    './app/**/*.{js,ts,jsx,tsx,mdx}',
    './components/**/*.{js,ts,jsx,tsx,mdx}',
    './lib/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        // Warm-dark paper/ink palette — the filing desk at night (page bg
        // #161513, cards #1c1a18, raised #23211c, hairlines ~#2e2b26,
        // text ramp #efe9de → #aaa398 → #8a847a). Every screen keys off
        // these tokens; depth comes from surface steps + hairlines only.
        navy: {
          950: '#161513', // page background
          900: '#1c1a18', // cards / panels
          850: '#23211c', // elevated panel-2 / inputs
          800: '#262421', // table rows / hover
          750: '#2a2823',
          700: '#2e2b26', // hairline borders
          600: '#3a3630', // border-strong
          500: '#8a847a', // muted text
          400: '#aaa398', // secondary text
          300: '#c4beb2',
          200: '#d8d3c8',
          100: '#efe9de', // primary text
        },
        brand: {
          green: 'var(--accent)',
          greenDark: 'var(--accent-dark)',
          greenStrong: 'var(--accent-strong)',
          blue: '#58a6ff',
          yellow: '#d29922',
          red: '#f85149',
          purple: '#bc8cff',
        },
      },
      fontFamily: {
        sans: ['var(--font-geist-sans)', 'system-ui', 'sans-serif'],
        mono: ['var(--font-geist-mono)', 'ui-monospace', 'Menlo', 'monospace'],
      },
      boxShadow: {
        panel: '0 1px 0 rgba(0, 0, 0, 0.2)', // flat hairline-style separation
      },
      transitionTimingFunction: {
        'out-quart': 'cubic-bezier(0.25, 1, 0.5, 1)',
      },
    },
  },
  plugins: [],
};

export default config;
