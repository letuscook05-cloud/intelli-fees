import type { Config } from 'tailwindcss';

// Deep green + white + gold accent (trust / money), high contrast for sunlight.
export default {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: { DEFAULT: '#0B5D3B', dark: '#07422A', light: '#E7F3EC' },
        gold: { DEFAULT: '#C9A227', dark: '#9A7B12', light: '#FBF3D5' },
      },
    },
  },
  plugins: [],
} satisfies Config;
