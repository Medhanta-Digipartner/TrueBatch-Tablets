import { describe, expect, it } from 'vitest';
import { linkUrls, loadConfig } from '../server/config.js';
import { PROVIDERS } from '../shared/engine/links.js';
import { TABLETS } from '../server/product.js';
import { PACKING } from '../packing/product.js';

// Fix 30 Nov 2026: the link URLs come under the platform's env names, keyed on each provider's product code (the
// platform's apply writes them), never on a product's display name: the 22 Nov screen-name round had renamed
// QMS_DATABASE_URL to ASSURE_DATABASE_URL and left the QMS link off on the demo.
const base = { MASTER_DATA_DATABASE_URL: 'postgres://u@h/md', OIDC_ISSUER: 'https://id.example.test', OIDC_CLIENT_SECRET: 's',
  OIDC_REDIRECT_URI: 'https://tb.example.test/cb' };
const PLATFORM: Record<string, string> = { deviations: 'DEVIATIONS_DATABASE_URL', qms: 'QMS_DATABASE_URL', logbook: 'LOGBOOK_DATABASE_URL',
  mms: 'MMS_DATABASE_URL', recruitment: 'RECRUITMENT_DATABASE_URL', lims: 'LIMS_DATABASE_URL', operations: 'OPS_DATABASE_URL', historian: 'HISTORIAN_DATABASE_URL',
  truebatch: 'TRUEBATCH_DATABASE_URL' };

describe('link URLs under the platform env names', () => {
  it('reads every link the platform writes, by its platform name', () => {
    const env = { ...base, TRUEBATCH_PACKING_DATABASE_URL: 'postgres://u@h/own',
      ...Object.fromEntries(Object.entries(PLATFORM).map(([p, n]) => [n, `postgres://u@h/${p}`])) };
    const urls = linkUrls(loadConfig(env, PACKING));
    for (const p of PROVIDERS) expect(urls[p], p).toBe(`postgres://u@h/${p}`);
  });
  it('QMS_DATABASE_URL turns the QMS link on (ASSURE_DATABASE_URL accepted too; QMS_ wins)', () => {
    expect(linkUrls(loadConfig({ ...base, TRUEBATCH_DATABASE_URL: 'postgres://u@h/tb', QMS_DATABASE_URL: 'postgres://u@h/qms' }, TABLETS)).qms).toBe('postgres://u@h/qms');
    expect(linkUrls(loadConfig({ ...base, TRUEBATCH_DATABASE_URL: 'postgres://u@h/tb', ASSURE_DATABASE_URL: 'postgres://u@h/a' }, TABLETS)).qms).toBe('postgres://u@h/a');
    expect(linkUrls(loadConfig({ ...base, TRUEBATCH_DATABASE_URL: 'postgres://u@h/tb', QMS_DATABASE_URL: 'postgres://u@h/qms', ASSURE_DATABASE_URL: 'postgres://u@h/a' }, TABLETS)).qms).toBe('postgres://u@h/qms');
    expect(linkUrls(loadConfig({ ...base, TRUEBATCH_DATABASE_URL: 'postgres://u@h/tb' }, TABLETS)).qms).toBeUndefined();
  });
  it('Tablets itself has no TrueBatch link (its own database is TRUEBATCH_DATABASE_URL)', () => {
    const c = loadConfig({ ...base, TRUEBATCH_DATABASE_URL: 'postgres://u@h/tb' }, TABLETS);
    expect(c.DATABASE_URL).toBe('postgres://u@h/tb');
    expect(linkUrls(c).truebatch).toBeUndefined();
  });
});
