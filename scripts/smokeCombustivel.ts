/**
 * Smoke da categoria Combustível no Painel de Medição (dez/2026).
 *
 *   [C] retrato: medição SEM item de Combustível gera a Medição Vale (aba
 *       Turmas), as pendências, um modelo por empresa e o BM iguais, célula a
 *       célula, aos de 17/12/2026 — antes do pacote
 *       (scripts/fixtures/retrato-medicao-vale-2026-12-17.json).
 *
 * Regravar o retrato (só quando uma mudança APROVADA mexer na planilha de
 * propósito): npm run smoke:combustivel -- --gravar-retrato
 */
import * as fs from 'fs';
import { capturarRetratoVale, formatarRetrato, primeiraDiferenca, RETRATO_ARQUIVO } from './retratoMedicaoVale';

let falhas = 0;
let total = 0;
const ok = (cond: unknown, msg: string) => {
  total++;
  if (cond) return;
  falhas++;
  console.error(`  FALHOU: ${msg}`);
};

const gravar = process.argv.includes('--gravar-retrato');

console.log('[C] retrato da Medição Vale (medição sem Combustível = planilha de antes)');
{
  const atual = capturarRetratoVale();
  if (gravar) {
    fs.writeFileSync(RETRATO_ARQUIVO, formatarRetrato(atual) + '\n', 'utf8');
    console.log(`  retrato gravado em ${RETRATO_ARQUIVO}`);
  }
  const guardado = JSON.parse(fs.readFileSync(RETRATO_ARQUIVO, 'utf8'));
  for (const nome of Object.keys(guardado)) {
    const d = primeiraDiferenca(guardado[nome], atual[nome], nome);
    ok(d === null, `fixture «${nome}» mudou — ${d}`);
  }
  ok(Object.keys(atual).length === Object.keys(guardado).length, 'o retrato tem fixture nova ou perdeu uma');
  // O retrato precisa morder: sem turma, sem número e sem pendência ele não prova nada.
  const rica = guardado.rica;
  ok(rica && rica.turmas.linhas.length >= 5, 'fixture rica: híbrida em duas linhas + três turmas comuns');
  ok(rica && rica.pendencias.some((p: any) => p.pendencias.length > 0), 'fixture rica tem pendência para comparar');
  ok(rica && Object.keys(rica.bm).length === 1 && rica.bm.sudeste.minas.length > 0, 'fixture rica tem BM');
  ok(guardado.bm.bm.todos.minas.length > guardado.bm.bm.sudeste.minas.length, 'BM "Todos" tem mais minas que o de um corredor');
}

console.log(`\n${total - falhas}/${total} conferências OK`);
if (falhas > 0) {
  console.error(`${falhas} falha(s)`);
  process.exit(1);
}
