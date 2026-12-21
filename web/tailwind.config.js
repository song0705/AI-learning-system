/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--font-ui)'],
        serif: ['var(--font-serif)'],
        body: ['var(--font-body)'],
        mono: ['var(--font-mono)'],
      },
      boxShadow: {
        pop: 'var(--shadow-pop)',
      },
      colors: {
        paper: 'rgb(var(--c-paper) / <alpha-value>)',
        panel: 'rgb(var(--c-panel) / <alpha-value>)',
        muted: 'rgb(var(--c-muted) / <alpha-value>)',
        figure: 'rgb(var(--c-figure) / <alpha-value>)',
        selected: 'rgb(var(--c-selected) / <alpha-value>)',
        line: {
          DEFAULT: 'rgb(var(--c-line) / <alpha-value>)',
          strong: 'rgb(var(--c-line-strong) / <alpha-value>)',
        },
        ink: {
          DEFAULT: 'rgb(var(--c-ink) / <alpha-value>)',
          2: 'rgb(var(--c-ink-2) / <alpha-value>)',
          3: 'rgb(var(--c-ink-3) / <alpha-value>)',
        },
        accent: {
          DEFAULT: 'rgb(var(--c-accent) / <alpha-value>)',
          hover: 'rgb(var(--c-accent-hover) / <alpha-value>)',
        },
        solid: {
          DEFAULT: 'rgb(var(--c-solid) / <alpha-value>)',
          hover: 'rgb(var(--c-solid-hover) / <alpha-value>)',
          fg: 'rgb(var(--c-solid-fg) / <alpha-value>)',
        },
        ok: 'rgb(var(--c-ok) / <alpha-value>)',
        warn: 'rgb(var(--c-warn) / <alpha-value>)',
        bad: {
          DEFAULT: 'rgb(var(--c-bad) / <alpha-value>)',
          soft: 'rgb(var(--c-bad-soft) / <alpha-value>)',
        },
        canvas: {
          light: '#ffffff',
          subtle: '#f8fafc',
          sidebar: '#f7f9fb',
          dark: '#0f172a',
          'dark-subtle': '#131c2e',
          'dark-sidebar': '#0b1120',
        },
      },
    },
  },
  plugins: [require('@tailwindcss/typography')],
};
