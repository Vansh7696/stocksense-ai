/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        fintech: {
          dark: '#F7F9FC',
          bg: '#F7F9FC',
          card: '#FFFFFF',
          surface: '#F1F5F9',
          border: '#E2E8F0',
          muted: '#64748B',
          accent: '#2563EB',
          cyan: '#0891B2',
          bullish: '#16A34A',
          bearish: '#DC2626',
          hold: '#D97706',
          hover: '#E2E8F0',
        }
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['JetBrains Mono', 'Menlo', 'monospace']
      }
    },
  },
  plugins: [],
}
