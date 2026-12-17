/**
 * Runner da extração descartável (mesmo padrão de scripts/runReconcileExportacoes.cjs).
 *
 *   node scripts/tmp/runExtractBase.cjs          → extração real (exige login)
 *   node scripts/tmp/runExtractBase.cjs --teste  → fixtures, sem banco: não lê o
 *                                                  .env e usa URL fictícia
 *
 * Fuso fixo: `new Date('...T08:00')` é hora local, e a conta precisa ver a mesma
 * hora que o navegador de quem gerou o relatório.
 */
process.env.TZ = 'America/Sao_Paulo';

const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const teste = process.argv.includes('--teste');

function lerEnv() {
  const out = {};
  const p = path.join(process.cwd(), '.env');
  if (!fs.existsSync(p)) return out;
  for (const linha of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(linha);
    if (!m) continue;
    out[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
  return out;
}

(async () => {
  const env = teste ? {} : { ...lerEnv(), ...process.env };
  const url = teste ? 'http://127.0.0.1:9' : env.VITE_SUPABASE_URL;
  const key = teste ? 'chave-de-teste' : env.VITE_SUPABASE_ANON_KEY;
  if (!url || !key) {
    console.error('VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY não encontrados (.env ou ambiente).');
    process.exit(2);
  }
  const outfile = path.join('node_modules', '.cache', teste ? 'smoke-extract-base.cjs' : 'extract-base.cjs');
  await esbuild.build({
    entryPoints: [teste ? 'scripts/tmp/smokeExtractBase.ts' : 'scripts/tmp/extractBase.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    logLevel: 'error',
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(url),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify(key),
      'import.meta.env.VITE_AUTH_MODE': JSON.stringify(env.VITE_AUTH_MODE || 'supabase'),
      'import.meta.env.DEV': 'false',
      'import.meta.env': '{}',
    },
  });
  require(path.resolve(outfile));
})().catch(e => {
  console.error(e);
  process.exit(2);
});
