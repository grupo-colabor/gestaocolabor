/**
 * Smoke da categoria Combustível no Painel de Medição (dez/2026).
 *
 *   [B] fora da Medição Vale, combustível CONTA COMO LOCOMOÇÃO: a mesma
 *       medição com o item em Locomoção ou em Combustível dá o mesmo número
 *       no painel, nas quebras, no Dashboard (cards, somas por categoria,
 *       aba Custos do Excel), no Excel de pagamento, nos datasets Despesas e
 *       Medições e no BM. No dataset Despesas só o rótulo muda. Mais: as somas
 *       do Dashboard extraídas para o domínio são as de antes, o Salvar trata
 *       Combustível como as outras categorias do painel e o botão de mover.
 *   [C] retrato: medição SEM item de Combustível gera a Medição Vale (aba
 *       Turmas), as pendências, um modelo por empresa e o BM iguais, célula a
 *       célula, aos de 17/12/2026 — antes do pacote
 *       (scripts/fixtures/retrato-medicao-vale-2026-12-17.json).
 *
 * Regravar o retrato (só quando uma mudança APROVADA mexer na planilha de
 * propósito): npm run smoke:combustivel -- --gravar-retrato
 */
import * as fs from 'fs';
import {
  CATEGORIAS_LOCOMOCAO,
  EXPENSE_CATEGORY_LABELS,
  categoriaParaMover,
  computeMeasurementTotals,
  medicoesComCategoriaDashboard,
  panelBucketOf,
  parseExpenseValue,
  somaPorCategoriaDashboard,
} from '../domain/measurementTotals';
import { apareceNoPainel, prepararItensParaSalvar } from '../domain/expenseItemSave';
import { listNonReimbursableByDemand } from '../domain/nonReimbursableExpenses';
import { buildDespesasRows, CATEGORIA_DESPESA_OPTIONS } from '../domain/exports/datasets/despesas';
import { capturarSuperficies, fixtureNumerica } from './valorMonetarioSuperficies';
import { capturarRetratoVale, formatarRetrato, primeiraDiferenca, RETRATO_ARQUIVO } from './retratoMedicaoVale';

let falhas = 0;
let total = 0;
const ok = (cond: unknown, msg: string, detalhe = '') => {
  total++;
  if (cond) return;
  falhas++;
  console.error(`  FALHOU: ${msg}${detalhe ? ` — ${detalhe}` : ''}`);
};
const eq = (atual: unknown, esperado: unknown, msg: string) =>
  ok(Object.is(atual, esperado) || JSON.stringify(atual) === JSON.stringify(esperado), msg, `esperado ${JSON.stringify(esperado)}, veio ${JSON.stringify(atual)}`);
const ler = (p: string) => fs.readFileSync(p, 'utf8');
const contar = (s: string, trecho: string) => s.split(trecho).length - 1;

const gravar = process.argv.includes('--gravar-retrato');

/* ─────────────────────────── fixture do [B] ─────────────────────────── */

/** Itens que mudam de card em [B]: um de cada jeito (notinha, avulso NR + pago, dono v2, interna). */
const MOVIDOS = new Set(['f-loc', 'v-uber', 'p4', 'i1']);

/**
 * A fixture numérica do smoke:valor-monetario (v1, v2 dividida, híbrida,
 * interna, órfão, 0, null, 3 casas...), SEM o combustível digitado da
 * DEM-2001: digitado > 0 substitui os itens do card na Medição Vale (regra do
 * bloco [A]) — aqui a pergunta é só "mover muda algum total?".
 * \`comCombustivel\` = os itens de MOVIDOS em COMBUSTIVEL.
 */
function fonte(comCombustivel: boolean) {
  const src: any = fixtureNumerica();
  src.templateValues.demand.get('DEM-2001')?.delete('combustivel');
  if (comCombustivel) {
    for (const m of src.measurements) {
      m.attachments = m.attachments.map((a: any) => (MOVIDOS.has(a.id) ? { ...a, category: 'COMBUSTIVEL' } : a));
    }
  }
  return src;
}

console.log('[B] combustível conta como Locomoção fora da Medição Vale');
{
  const A = fonte(false);
  const B = fonte(true);
  const movidosEmB = B.measurements.flatMap((m: any) => m.attachments).filter((a: any) => a.category === 'COMBUSTIVEL');
  ok(movidosEmB.length >= 5, 'a fixture move itens de verdade (notinha, avulso NR+pago, dono v2, interna, híbrida)', String(movidosEmB.length));
  ok(A.measurements.flatMap((m: any) => m.attachments).some((a: any) => a.category === 'LOCOMOCAO')
    && B.measurements.flatMap((m: any) => m.attachments).some((a: any) => a.category === 'LOCOMOCAO'),
  'sobra Locomoção nos dois lados (mistura Locomoção + Combustível na mesma medição)');

  // 1. Todas as superfícies numéricas, de uma vez (a foto do smoke:valor-monetario).
  const fotoA: any = JSON.parse(JSON.stringify(capturarSuperficies(A)));
  const fotoB: any = JSON.parse(JSON.stringify(capturarSuperficies(B)));
  // A Medição Vale SEPARA combustível (coluna M) — comparada só no total abaixo.
  const SEPARAM = new Set(['medicaoVale', 'medicaoValeLinhas']);
  // O dataset Despesas ordena por categoria (Combustível logo depois de
  // Locomoção): a linha movida muda de POSIÇÃO. Comparado sem a ordem aqui; item
  // a item (valor, bucket, flags, pessoa) no passo 4.
  const SEM_ORDEM = new Set(['datasetDespesas']);
  const ordenar = (linhas: any[]) => linhas.map(l => JSON.stringify(l)).sort();
  for (const k of SEM_ORDEM) eq(ordenar(fotoB[k]), ordenar(fotoA[k]), `superfície «${k}» igual com o item em Combustível (sem a ordem das linhas)`);
  for (const k of Object.keys(fotoA)) {
    if (SEPARAM.has(k) || SEM_ORDEM.has(k)) continue;
    const d = primeiraDiferenca(fotoA[k], fotoB[k], k);
    ok(d === null, `superfície «${k}» igual com o item em Combustível`, d ?? '');
  }
  ok(['pagamento', 'bm', 'datasetMedicoes', 'datasetDespesas', 'dashboardAgregado', 'dashboardQuebra', 'dashboardNaoReembolsaveis'].every(k => k in fotoA),
    'a foto cobre Excel de pagamento, BM, datasets e cards do Dashboard');
  // Medição Vale: L..P de cada linha somam o mesmo (o valor só muda de coluna).
  const somaDespesas = (linha: any) => ['locacao', 'combustivel', 'alimentacao', 'hospedagem', 'outros'].reduce((s, c) => s + (linha[c] ?? 0), 0);
  eq(fotoB.medicaoVale.map(somaDespesas), fotoA.medicaoVale.map(somaDespesas), 'Medição Vale: Σ das colunas de despesa de cada linha igual');
  eq(fotoB.medicaoVale.length, fotoA.medicaoVale.length, 'Medição Vale: mesmas linhas');

  // 2. Painel: \`locomocao\` inclui combustível; \`combustivel\` informa o card sozinho.
  for (const [i, mA] of A.measurements.entries()) {
    const mB = B.measurements[i];
    const tA = computeMeasurementTotals(mA);
    const tB = computeMeasurementTotals(mB);
    const soCombustivel = mB.attachments.filter((a: any) => a.category === 'COMBUSTIVEL' && !a.otherId)
      .reduce((s: number, a: any) => s + parseExpenseValue(a.value), 0);
    eq(tB.combustivel, soCombustivel, `${mA.demandId}: totals.combustivel = Σ do card Combustível`);
    eq(tA.combustivel, 0, `${mA.demandId}: sem item de Combustível, totals.combustivel = 0`);
    eq(tB.locomocao, tA.locomocao, `${mA.demandId}: totals.locomocao igual bit a bit (um percurso só, na ordem dos itens)`);
    eq(tB.naoReembolsavelPorCategoria.LOCOMOCAO + tB.naoReembolsavelPorCategoria.COMBUSTIVEL,
      tA.naoReembolsavelPorCategoria.LOCOMOCAO, `${mA.demandId}: não reembolsável de Locomoção = Locomoção + Combustível`);
    const chaves = Object.values(tB.naoReembolsavelPorCategoria).reduce((s, v) => s + v, 0);
    ok(Math.abs(chaves - tB.naoReembolsavel) < 1e-9, `${mA.demandId}: Σ por categoria = não reembolsável`);
  }
  // Mistura na ordem: [L 0,1; C 0,2; L 0,3] tem de somar exatamente como [L; L; L].
  const ordem = (cats: string[]) => computeMeasurementTotals({ attachments: [0.1, 0.2, 0.3].map((v, i) => ({ category: cats[i], value: v })) }).locomocao;
  eq(ordem(['LOCOMOCAO', 'COMBUSTIVEL', 'LOCOMOCAO']), ordem(['LOCOMOCAO', 'LOCOMOCAO', 'LOCOMOCAO']), 'Locomoção + Combustível intercalados: mesma soma em ponto flutuante');

  // 3. Dashboard (aba CUSTOS e aba Custos do Excel): as somas por categoria.
  const msA = A.measurements; const msB = B.measurements;
  eq(somaPorCategoriaDashboard(msB, CATEGORIAS_LOCOMOCAO), somaPorCategoriaDashboard(msA, 'LOCOMOCAO'), 'Dashboard: Locomoção (com combustível) = Locomoção de antes');
  eq(medicoesComCategoriaDashboard(msB, CATEGORIAS_LOCOMOCAO), medicoesComCategoriaDashboard(msA, 'LOCOMOCAO'), 'Dashboard: medições com Locomoção iguais');
  for (const c of ['HOSPEDAGEM', 'CAFE', 'ALMOCO', 'JANTAR', 'OUTROS']) {
    eq(somaPorCategoriaDashboard(msB, c), somaPorCategoriaDashboard(msA, c), `Dashboard: ${c} igual`);
  }
  // O "Total em Despesas" do Dashboard soma todo item, de qualquer categoria.
  const totalDash = (ms: any[]) => ms.reduce((acc, m) => acc + m.attachments.reduce((s: number, a: any) => s + (Number(parseExpenseValue(a.value)) || 0), 0), 0);
  eq(totalDash(msB), totalDash(msA), 'Dashboard: Total em Despesas igual');

  // As funções extraídas são as cópias que moravam em Dashboard.tsx (regra de antes).
  const toVal = (v: any): number => { const n = parseExpenseValue(v); return Number(n) || 0; };
  const normCat = (c: any) => String(c ?? '').toUpperCase().trim();
  const somaAntiga = (ms: any[], cats: string | string[]) => {
    const catList = (Array.isArray(cats) ? cats : [cats]).map(c => c.toUpperCase());
    return ms.reduce((acc, m) => acc + m.attachments.filter((a: any) => catList.includes(normCat(a.category))).reduce((s: number, a: any) => s + toVal(a.value), 0), 0);
  };
  const contaAntiga = (ms: any[], cats: string | string[]) => {
    const catList = (Array.isArray(cats) ? cats : [cats]).map(c => c.toUpperCase());
    return ms.filter(m => m.attachments.some((a: any) => catList.includes(normCat(a.category)) && toVal(a.value) > 0)).length;
  };
  const estranhas = [...msA, { attachments: [
    { category: ' locomocao ', value: '10,50' }, { category: 'Hospedagem', value: 'R$ 1.000,00' }, { category: null, value: 3 },
    { category: 'OUTROS', value: 7, otherId: 'apagada' }, { category: 'cafe', value: 'abc' }, { category: 'ALMOCO', value: -0 },
  ] }];
  for (const cats of ['HOSPEDAGEM', 'LOCOMOCAO', 'CAFE', 'ALMOCO', 'JANTAR', 'OUTROS', ['CAFE', 'ALMOCO', 'JANTAR']] as (string | string[])[]) {
    eq(somaPorCategoriaDashboard(estranhas, cats), somaAntiga(estranhas, cats), `Dashboard extraído = cópia antiga (soma ${String(cats)})`);
    eq(medicoesComCategoriaDashboard(estranhas, cats), contaAntiga(estranhas, cats), `Dashboard extraído = cópia antiga (contagem ${String(cats)})`);
  }

  // 4. Dataset Despesas: só o rótulo muda.
  const dA = buildDespesasRows(A); const dB = buildDespesasRows(B);
  const porItem = (rows: any[]) => new Map(rows.map(r => [`${r.demand.id}:${r.item.id}`, r]));
  const mA = porItem(dA); const mB = porItem(dB);
  eq([...mB.keys()].sort(), [...mA.keys()].sort(), 'Despesas: mesmas linhas');
  let movidas = 0;
  for (const [k, rB] of mB) {
    const rA: any = mA.get(k);
    if (!rA) continue;
    const id = k.split(':')[1];
    eq([rB.valor, rB.bucket, rB.naoReembolsa, rB.pagoPeloInstrutor, rB.orfao, rB.instructorId],
      [rA.valor, rA.bucket, rA.naoReembolsa, rA.pagoPeloInstrutor, rA.orfao, rA.instructorId], `Despesas ${k}: valor, bucket, flags e pessoa iguais`);
    if (MOVIDOS.has(id)) {
      movidas++;
      eq(rB.categoriaLabel, 'Combustível', `Despesas ${k}: categoria "Combustível"`);
      eq(rA.categoriaLabel, 'Locomoção', `Despesas ${k}: antes, "Locomoção"`);
    } else {
      eq(rB.categoriaLabel, rA.categoriaLabel, `Despesas ${k}: rótulo igual`);
    }
  }
  ok(movidas >= 5, 'Despesas: as linhas movidas foram conferidas', String(movidas));
  eq(panelBucketOf('COMBUSTIVEL'), 'locomocao', 'bucket do painel de COMBUSTIVEL = Locomoção');
  eq(CATEGORIA_DESPESA_OPTIONS.map(o => o.label), ['Hospedagem', 'Locomoção', 'Combustível', 'Café da manhã', 'Almoço', 'Jantar', 'Outras despesas'],
    'filtro de categoria do dataset Despesas: Combustível logo depois de Locomoção');

  // 5. Lista "Despesas não reembolsáveis" do Dashboard: mesmo total; rótulo "Locomoção · Combustível".
  const nrA = listNonReimbursableByDemand(A); const nrB = listNonReimbursableByDemand(B);
  eq([nrB.total, nrB.qtdItens, nrB.quebra], [nrA.total, nrA.qtdItens, nrA.quebra], 'não reembolsáveis: total, itens e quebra iguais');
  const uber = nrB.itens.find((i: any) => i.itemId === 'v-uber');
  eq(uber?.categoriaLabel, 'Locomoção · Combustível', 'não reembolsáveis: item de Combustível rotulado "Locomoção · Combustível"');
  eq(nrA.itens.find((i: any) => i.itemId === 'v-uber')?.categoriaLabel, 'Locomoção', '…e o mesmo item em Locomoção, "Locomoção"');
}

console.log('[B] Salvar do painel e botão de mover');
{
  const ids = new Set<string>();
  ok(apareceNoPainel({ category: 'COMBUSTIVEL' } as any, ids), 'item de Combustível aparece no painel (o Salvar o valida)');
  ok(!apareceNoPainel({ category: 'COMBUSTIVEL', otherId: 'X' } as any, ids), 'Combustível com otherId não aparece (como Locomoção)');
  const p = prepararItensParaSalvar([{ id: 'c1', category: 'COMBUSTIVEL', value: '151,97' }, { id: 'c2', category: 'COMBUSTIVEL', value: '' }], { outrosIds: ids });
  eq(p.ok && p.itens.map((i: any) => [i.value, i.valorDigitado ?? null]), [[151.97, '151,97'], [0, null]], 'Salvar: texto de Combustível vira número (pt-BR); vazio vira 0');
  const bloqueia = prepararItensParaSalvar([{ id: 'c3', category: 'COMBUSTIVEL', value: '1.234' }], { outrosIds: ids });
  ok(!bloqueia.ok && bloqueia.invalidos?.[0]?.categoria === 'COMBUSTIVEL', 'Salvar: valor ambíguo em Combustível bloqueia, como nas outras categorias');
  eq(EXPENSE_CATEGORY_LABELS.COMBUSTIVEL, 'Combustível', 'rótulo da categoria');

  eq(categoriaParaMover('LOCOMOCAO'), 'COMBUSTIVEL', 'mover: Locomoção → Combustível');
  eq(categoriaParaMover('COMBUSTIVEL'), 'LOCOMOCAO', 'mover: Combustível → Locomoção');
  eq(['HOSPEDAGEM', 'CAFE', 'ALMOCO', 'JANTAR', 'OUTROS', '', null].map(c => categoriaParaMover(c as any)), [null, null, null, null, null, null, null], 'mover: nenhuma outra categoria tem botão');
}

console.log('[B] guardas de fonte (telas)');
{
  const dash = ler('components/Dashboard.tsx');
  eq(contar(dash, "'LOCOMOCAO'"), 0, "Dashboard: nenhuma soma por 'LOCOMOCAO' sozinha (usa CATEGORIAS_LOCOMOCAO)");
  ok(contar(dash, 'CATEGORIAS_LOCOMOCAO') >= 6, 'Dashboard: CATEGORIAS_LOCOMOCAO no import + pizza, média, comparação, barras e aba Custos do Excel');
  ok(dash.includes('const sumByCategory = somaPorCategoriaDashboard;') && dash.includes('const sumByCat = somaPorCategoriaDashboard;')
    && !/const normCat\w* = /.test(dash), 'Dashboard: as somas por categoria são as do domínio (sem cópia local)');

  const med = ler('components/Measurement.tsx');
  eq(contar(med, 'category="COMBUSTIVEL" label="Combustível" icon={Fuel}'), 2, 'Painel: card Combustível na medição de uma pessoa e na por pessoa');
  eq(contar(med, 'onMoverCategoria={handleMoverCategoria}'), 4, 'Painel: botão de mover nos cards Locomoção e Combustível (v1 e v2)');
  ok(/\{ key: 'COMBUSTIVEL', label: '⛽ COMBUSTÍVEL', soComItens: true \}/.test(med) && med.includes('if (cat.soComItens && attachments.length === 0) continue;'),
    'Word: seção "⛽ COMBUSTÍVEL" só quando há item (Word de medição antiga não muda)');
  ok(med.includes('_totalsBefore.combustivel !== _totalsAfter.combustivel'), 'Auditoria do Salvar: linha de Combustível (o mover não muda Locomoção)');
  // O grid que abre a linha do card Hospedagem (v1 e v2) tem de ser de três colunas.
  const gridDaHospedagem = (dono: string) => {
    const i = med.indexOf(`category="HOSPEDAGEM" label="Hospedagem"`, med.indexOf(dono));
    const g = med.lastIndexOf('<div className="grid', i);
    return i < 0 || g < 0 ? '' : med.slice(g, med.indexOf('>', g));
  };
  ok(gridDaHospedagem('As categorias da pessoa.').includes('md:grid-cols-3'), 'Painel v2: Hospedagem, Locomoção e Combustível em três colunas');
  ok(gridDaHospedagem('{!temBlocosPorPessoa && (').includes('md:grid-cols-3'), 'Painel v1: Hospedagem, Locomoção e Combustível em três colunas');
  ok(!med.includes('lg:grid-cols-2 gap-6">\n                <CategoryBlock'), 'Painel v1: o grid de duas colunas da primeira linha saiu');
}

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
