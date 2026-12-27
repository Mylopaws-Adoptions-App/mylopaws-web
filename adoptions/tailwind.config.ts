import type { Config } from 'tailwindcss';
export default {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}', './lib/**/*.ts'],
  theme: {
    extend: {
      colors: { // mylopaws.com brand kit
        plum: { DEFAULT: '#681947', dark: '#4a1032', tint: '#f0dbe6', soft: '#f8eef3' },
        mint: '#a4eae6', butter: '#fee46b', success: '#1fbf79', danger: '#c93238',
        ink: '#1e1420', body: '#33283a', muted: '#6c6271', line: '#ebe4e9', alt: '#faf6f8',
      },
      fontFamily: { sans: ['var(--font-mont)', 'Montserrat', 'Segoe UI', 'system-ui', 'sans-serif'] },
      borderRadius: { btn: '10px', card: '22px', input: '10px', sheet: '22px' },
      boxShadow: { card: '0 2px 12px rgba(17,17,17,0.06)' },
    },
  },
  plugins: [],
} satisfies Config;
