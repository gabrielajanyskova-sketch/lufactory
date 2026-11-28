// Testy workeru běží v runtime Cloudflare Workers (Miniflare) s lokální D1
// databází založenou z worker/migrations. Spuštění: npm test
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

const dir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(async () => ({
  root: dir,
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.toml' },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations(path.join(dir, 'migrations')),
          ADMIN_PASSWORD: 'testovaci-heslo'
        }
      }
    })
  ],
  test: {
    include: ['test/**/*.test.js'],
    setupFiles: ['./test/setup.js']
  }
}));
