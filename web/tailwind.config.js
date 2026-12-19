/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          'Inter',
          '-apple-system',
          'BlinkMacSystemFont',
          '"PingFang SC"',
          '"Hiragino Sans GB"',
          '"Microsoft YaHei"',
          'sans-serif',
        ],
        mono: [
          '"JetBrains Mono"',
          'ui-monospace',
          'SFMono-Regular',
          'Menlo',
          'Monaco',
          'Consolas',
          'monospace',
        ],
      },
      colors: {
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
