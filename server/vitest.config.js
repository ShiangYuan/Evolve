import { defineConfig } from 'vitest/config';
import { cloudflareTest } from '@cloudflare/vitest-plugin';

export default defineConfig({
    plugins: [
        cloudflareTest({
            wrangler: { configPath: './wrangler.toml' },
            miniflare: { bindings: { ADMIN_KEY: 'test-admin', IP_SALT: 'test-salt', TEST_MODE: '1', TEST_TIME_SCALE: '', TEST_MUSTER_MS: '' } }
        })
    ]
});
