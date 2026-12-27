import type { Config } from 'tailwindcss';
export default {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}', './lib/**/*.ts'],
  theme: {
    extend: {
      colors: {
        plum: { DEFAULT: '#6B1A47', dark: '#4E1335', tint: '#E7D3DF', soft: '#F5E9F0' },
        mint: '#A5EBE3', butter: '#F8DE64', success: '#1F9D55', danger: '#E5484D',
        ink: '#111111', body: '#333333', muted: '#6B6B6B', line: '#E5E5E5', alt: '#F7F7F7',
      },
      fontFamily: { sans: ['Poppins', 'Montserrat', 'system-ui', 'sans-serif'] },
      borderRadius: { btn: '28px', card: '16px', input: '12px', sheet: '24px' },
      boxShadow: { card: '0 2px 12px rgba(17,17,17,0.06)' },
    },
  },
  plugins: [],
} satisfies Config;
