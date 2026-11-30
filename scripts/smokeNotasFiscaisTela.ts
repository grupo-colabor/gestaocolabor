/**
 * SMOKE DE TELA — seções "Notas fiscais" da aba Notificações
 *
 * Rodar com:  npm run smoke:notas-fiscais-tela
 *
 * Monta components/Notifications.tsx de verdade sobre happy-dom e confere o
 * que a pessoa vê: carregando, as demandas com quem falta e as dicas, o
 * contador do topo, o clique, o aviso de erro com "Atualizar" (falha em cada
 * uma das seis tabelas da carga) e o "nada pendente". O corpo do teste está em
 * scripts/notasFiscaisTela.entry.tsx.
 *
 * Este arquivo só empacota o entry. Duas trocas, e só elas:
 *   • `../App` importado por Notifications.tsx vira notasFiscaisTela.app.ts
 *     (App.tsx não exporta o contexto; qualquer outro import de App falha o
 *     empacotamento, para nada do app real entrar escondido);
 *   • o `import.meta.env` que o cliente do Supabase lê ao ser importado.
 * A rede é falsa (notasFiscaisTela.rede.ts); a carga, os fetchers e o
 * cliente do Supabase são os de verdade. Sai com código 1 se qualquer
 * asserção falhar.
 */
import fs from 'fs';
import path from 'path';
import { build, type Plugin } from 'esbuild';

const raiz = process.cwd();
const cache = path.join(raiz, 'node_modules', '.cache');
fs.mkdirSync(cache, { recursive: true });
const saida = path.join(cache, 'notas-fiscais-tela.entry.cjs');

const appFalso: Plugin = {
  name: 'app-falso',
  setup(b) {
    b.onResolve({ filter: /^\.\.\/App$/ }, args => {
      if (args.importer.replace(/\\/g, '/').endsWith('/components/Notifications.tsx')) {
        return { path: path.join(raiz, 'scripts', 'notasFiscaisTela.app.ts') };
      }
      return { errors: [{ text: `App.tsx importado por ${args.importer}: o smoke de tela não monta o app inteiro` }] };
    });
  },
};

async function main() {
  await build({
    entryPoints: [path.join(raiz, 'scripts', 'notasFiscaisTela.entry.tsx')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    outfile: saida,
    logLevel: 'error',
    plugins: [appFalso],
    define: {
      'import.meta.env.VITE_SUPABASE_URL': '"http://localhost"',
      'import.meta.env.VITE_SUPABASE_ANON_KEY': '"x"',
      'import.meta.env.VITE_AUTH_MODE': '"mock"',
      'import.meta.env': '{}',
      'process.env.NODE_ENV': '"test"',
    },
  });
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  require(saida);
}

main().catch(e => {
  console.log('❌ SMOKE NOTAS FISCAIS (TELA): falha ao empacotar', e);
  process.exit(1);
});
