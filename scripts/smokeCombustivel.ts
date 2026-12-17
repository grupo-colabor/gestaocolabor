/**
 * Smoke da categoria Combustível no Painel de Medição (dez/2026).
 *
 *   [A] Medição Vale: o item do card Combustível sai na coluna M (combustível)
 *       e não na L (locação); "não reembolsa" fica fora; na híbrida sai uma
 *       vez, na linha presencial; sem arredondar. Combustível DIGITADO na
 *       turma só vale se for > 0 (e gera aviso quando há itens no card); 0
 *       salvo ou vazio = soma dos itens. BM: o total é o mesmo com o item em
 *       Locomoção ou em Combustível. Amarelo e aviso de valor a conferir vão
 *       para a coluna M. Modelo por empresa: "locomoção, inclui combustível"
 *       continua incluindo; os campos novos existem; os dois juntos geram
 *       alerta no modelo.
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
import { capturarRetratoVale, formatarRetrato, primeiraDiferenca, RETRATO_ARQUIVO, SHEET_MODELO_EMPRESA } from './retratoMedicaoVale';
import { buildMedicaoValeRows, toRowsSheetInput } from '../domain/exports/datasets/medicaoVale';
import { buildBm } from '../domain/exports/datasets/medicaoValeBm';
import { buildPendencias } from '../domain/exports/pendencias';
import { VALE_TEMPLATE } from '../domain/exports/templates/vale';
import { VALE_BM_TEMPLATE } from '../domain/exports/templates/vale-bm';
import { resolveManualValue, resolveRowsSheet } from '../domain/exports/templates/resolve';
import { SOURCE_FIELDS } from '../domain/exports/templates/sourceFields';
import { avisoCombustivelEmDobro, validarTemplate } from '../domain/exports/templates/validate';
import { indexTemplateValues } from '../domain/exports/templates/values';
import type { TemplateSheet } from '../domain/exports/templates/types';
import { buildValeFixtureSource, demandaVale, medicao } from './smokeMedicaoValeDatasets';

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

/* ─────────────────────────── [A] Medição Vale ─────────────────────────── */

/**
 * Agosto/2026, Sudeste, seis turmas. `cat` = categoria dos itens de
 * combustível (a mesma medição com eles em Locomoção é a comparação do BM e
 * do modelo por empresa). `digitados` = combustível digitado na turma.
 *   DEM-300  151,97 (texto) + 46,95 + 30 "não reembolsa" no card; 80 em Locomoção; café 10
 *   DEM-301  25 no card                       (digitado 0 no cenário principal)
 *   DEM-302  25 no card                       (digitado 50)
 *   DEM-303  híbrida: 40 no card, 15 em Locomoção
 *   DEM-304  só Locomoção 60                  (digitado 50)
 *   DEM-305  notinha SEM valor no card; 20 em Locomoção
 */
function fixtureA(cat: 'COMBUSTIVEL' | 'LOCOMOCAO', digitados: Record<string, number | string> = {}) {
  const base = buildValeFixtureSource();
  const dia = (id: string, ini: string, fim: string, over: any = {}) =>
    demandaVale({ id, startDate: `2026-08-${ini}T08:00`, endDate: `2026-08-${fim}T17:00`, ...over });
  const demands = [
    dia('DEM-300', '03', '04'), dia('DEM-301', '05', '05'), dia('DEM-302', '06', '06'),
    dia('DEM-303', '07', '08', { trainingId: 'T_HIB' }), dia('DEM-304', '10', '10'), dia('DEM-305', '11', '11'),
  ];
  const measurements = [
    medicao('DEM-300', { attachments: [
      { id: 'a1', name: 'posto.jpg', url: 'https://storage/p.jpg', type: 'image/jpeg', category: cat, value: '151,97' },
      { id: 'a2', name: 'Lançamento Avulso', url: '#', type: 'text/plain', category: cat, value: 46.95 },
      { id: 'a3', name: 'Lançamento Avulso', url: '#', type: 'text/plain', category: cat, value: 30, reembolsavel: false },
      { id: 'a4', category: 'LOCOMOCAO', value: 80 },
      { id: 'a5', category: 'CAFE', value: 10 },
    ] }),
    medicao('DEM-301', { attachments: [{ id: 'b1', category: cat, value: 25 }] }),
    medicao('DEM-302', { attachments: [{ id: 'c1', category: cat, value: 25 }] }),
    medicao('DEM-303', { attachments: [{ id: 'd1', category: cat, value: 40 }, { id: 'd2', category: 'LOCOMOCAO', value: 15 }] }),
    medicao('DEM-304', { attachments: [{ id: 'e1', category: 'LOCOMOCAO', value: 60 }] }),
    medicao('DEM-305', { attachments: [
      { id: 'f1', name: 'cupom.pdf', url: 'https://storage/c.pdf', type: 'application/pdf', category: cat, value: 0 },
      { id: 'f2', category: 'LOCOMOCAO', value: 20 },
    ] }),
  ];
  const instructorAllocations = demands.map((d, i) => ({ id: `RA-${i}`, demandId: d.id, instructorId: 'INS-T', startDate: d.startDate, endDate: d.endDate }));
  const templateValues = indexTemplateValues([
    { scope: 'training', column_key: 'precoHH', training_id: 'T_PRE', demand_id: null, value: 120 },
    { scope: 'training', column_key: 'precoHHPresencial', training_id: 'T_HIB', demand_id: null, value: 290 },
    { scope: 'training', column_key: 'precoHHOnline', training_id: 'T_HIB', demand_id: null, value: 200 },
    ...Object.entries(digitados).map(([demand_id, value]) => ({ scope: 'demand', column_key: 'combustivel', training_id: null, demand_id, value })),
  ] as any);
  return { ...base, demands, measurements, instructorAllocations, templateValues };
}

/** A Medição Vale (aba Turmas), as pendências, um modelo por empresa e o BM de uma fonte. */
function valeDe(src: any) {
  const rows = buildMedicaoValeRows(src);
  const elegiveis = rows.filter(r => r.elegivelTurmas);
  const sheet = VALE_TEMPLATE.sheets[0] as TemplateSheet;
  const linhas = toRowsSheetInput(elegiveis, VALE_TEMPLATE);
  const res = resolveRowsSheet(sheet, linhas, src.templateValues);
  const iCol = (key: string) => res.columns.findIndex(c => c.key === key);
  const linha = (dem: string, parte?: string) => linhas.findIndex(l => l.refs.demandId === dem && (parte === undefined || l.refs.parte === parte));
  const cel = (dem: string, key: string, parte?: string): any => res.rows[linha(dem, parte)]?.[iCol(key)] ?? null;
  const fonteM = (dem: string, parte?: string) => {
    const l = linhas[linha(dem, parte)];
    return l ? resolveManualValue(sheet.columns.find(c => c.key === 'combustivel')!, l.refs, src.templateValues, l.input).fonte : null;
  };
  const pend = buildPendencias(rows, {
    sheet, template: VALE_TEMPLATE, templateValues: src.templateValues, logisticAllocations: [], logisticBlocks: [],
  });
  const avisos = (dem: string) => (pend.find(p => p.demand.id === dem)?.pendencias ?? []).map(p => p.texto);
  const modelo = (s: TemplateSheet) => resolveRowsSheet(s, toRowsSheetInput(elegiveis, undefined), src.templateValues);
  const bm = buildBm(elegiveis, src.templateValues, VALE_BM_TEMPLATE, { corredor: 'Sudeste' });
  return { res, cel, fonteM, avisos, modelo, bm, linhas };
}

const somaBm = (bm: any) => bm.minas.reduce((a: number, m: any) => a + m.totalDespesas, 0);
const valoresDoModelo = (r: any) => r.rows.map((l: any[]) => l.map(c => [c?.value ?? null, !!c?.highlight]));

console.log('[A] Medição Vale: card Combustível na coluna M');
{
  const digitados = { 'DEM-301': 0, 'DEM-302': 50, 'DEM-304': 50 };
  const C = valeDe(fixtureA('COMBUSTIVEL', digitados));
  const L = valeDe(fixtureA('LOCOMOCAO', digitados));

  eq(['locacao', 'combustivel'].map(k => C.res.columns.find(c => c.key === k)?.letter), ['L', 'M'], 'colunas: locação em L, combustível em M');

  // (a) o item de Combustível vai para M, não para L; "não reembolsa" fica fora; sem arredondar.
  eq(C.cel('DEM-300', 'locacao')?.value, 80, 'DEM-300: L = só o card Locomoção (80)');
  eq(C.cel('DEM-300', 'combustivel')?.value, 151.97 + 46.95, 'DEM-300: M = 151,97 + 46,95 do card Combustível (o 30 "não reembolsa" fica fora)');
  ok(C.cel('DEM-300', 'combustivel')?.value !== 198.92, 'DEM-300: M é a soma crua (198.92000000000002), sem arredondar no cálculo');
  ok(C.avisos('DEM-300').some(t => /^Item não reembolsável fora das colunas da Vale \(R\$\s30,00\)$/.test(t)), 'DEM-300: o "não reembolsa" do card Combustível avisa que ficou fora');
  eq(C.cel('DEM-300', 'alimentacao')?.value, 10, 'DEM-300: alimentação não muda');
  eq([L.cel('DEM-300', 'locacao')?.value, L.cel('DEM-300', 'combustivel')?.value], [151.97 + 46.95 + 80, 0], 'mesma medição com os itens em Locomoção: tudo em L, M = 0 (a planilha de antes)');

  // 0 salvo ou vazio = soma dos itens; só > 0 sobrescreve.
  eq([C.cel('DEM-300', 'combustivel')?.value, C.fonteM('DEM-300')], [151.97 + 46.95, 'medição'], 'vazio: M lê o card Combustível (fonte "medição")');
  eq([C.cel('DEM-301', 'combustivel')?.value, C.fonteM('DEM-301')], [25, 'medição'], '0 salvo NÃO sobrescreve: M = 25 do card (fonte "medição")');
  eq([C.cel('DEM-302', 'combustivel')?.value, C.fonteM('DEM-302')], [50, 'demanda'], 'digitado 50 (> 0) sobrescreve os 25 do card');
  eq(C.cel('DEM-302', 'locacao')?.value, 0, 'DEM-302: o item do card não vai para L quando o digitado vence');
  const substitui = C.avisos('DEM-302').filter(t => t.includes('substitui'));
  eq(substitui.length, 1, 'DEM-302: um aviso de digitado que substitui o card');
  ok(/^Combustível digitado \(R\$\s50,00\) substitui R\$\s25,00 do card Combustível — apague o digitado para usar o da medição \(célula M\)$/.test(substitui[0] ?? ''),
    'DEM-302: texto do aviso com os dois valores e a célula M', substitui[0]);
  ok(!C.avisos('DEM-301').some(t => t.includes('substitui')) && !C.avisos('DEM-300').some(t => t.includes('substitui')), '0 salvo e vazio: nenhum aviso de "substitui"');
  eq([C.cel('DEM-304', 'combustivel')?.value, C.fonteM('DEM-304')], [50, 'demanda'], 'DEM-304: digitado 50 sem item no card vale como sempre');
  ok(!C.avisos('DEM-304').some(t => t.includes('substitui')), 'DEM-304: sem item no card, sem aviso de "substitui"');
  const vazioTexto = valeDe(fixtureA('COMBUSTIVEL', { 'DEM-301': '' }));
  eq([vazioTexto.cel('DEM-301', 'combustivel')?.value, vazioTexto.fonteM('DEM-301')], [25, 'medição'], 'texto vazio salvo = vazio: M = 25 do card');
  const textoZero = valeDe(fixtureA('COMBUSTIVEL', { 'DEM-301': '0,00', 'DEM-302': '50,00' }));
  eq([textoZero.cel('DEM-301', 'combustivel')?.value, textoZero.fonteM('DEM-301'), textoZero.fonteM('DEM-302')], [25, 'medição', 'demanda'],
    'texto gravado lido pelo parser pt-BR: "0,00" = 0 (usa a medição), "50,00" > 0 sobrescreve');
  const ilegivel = valeDe(fixtureA('COMBUSTIVEL', { 'DEM-301': 'abc' }));
  eq([ilegivel.cel('DEM-301', 'combustivel')?.value, ilegivel.fonteM('DEM-301')], ['abc', 'demanda'],
    'texto gravado ilegível NÃO vira a soma em silêncio: a célula mostra o gravado, como antes');
  eq(resolveManualValue(VALE_TEMPLATE.sheets[0].columns.find(c => c.key === 'combustivel')!, C.linhas[0].refs, indexTemplateValues([] as any)).value, 0,
    'sem a linha da medição (quem só pergunta pelo digitado): o padrão 0 de sempre');

  // Híbrida: uma vez, na presencial.
  eq([C.cel('DEM-303', 'locacao', 'PRESENCIAL')?.value, C.cel('DEM-303', 'combustivel', 'PRESENCIAL')?.value], [15, 40], 'híbrida: L = 15 e M = 40 na linha presencial');
  eq([C.cel('DEM-303', 'locacao', 'ONLINE')?.value, C.cel('DEM-303', 'combustivel', 'ONLINE')?.value], [0, 0], 'híbrida: L = 0 e M = 0 na linha online (despesa sai uma vez)');

  // Valor a conferir: amarelo e aviso na coluna M, não na L.
  eq([C.cel('DEM-305', 'combustivel')?.highlight, !!C.cel('DEM-305', 'locacao')?.highlight], [true, false], 'notinha sem valor no card Combustível: M amarela, L não');
  ok(C.avisos('DEM-305').includes('Notinha sem valor em Combustível (1 item · célula M)'), 'aviso "Notinha sem valor em Combustível (… · célula M)"', JSON.stringify(C.avisos('DEM-305')));
  ok(!C.avisos('DEM-305').some(t => t.startsWith('Notinha sem valor em Locomoção')), '…e nada de aviso em Locomoção');
  eq([!!L.cel('DEM-305', 'combustivel')?.highlight, L.cel('DEM-305', 'locacao')?.highlight], [false, true], 'a mesma notinha em Locomoção: L amarela, M não (como antes)');
  ok(!C.cel('DEM-301', 'combustivel')?.highlight, 'M lida da medição sem valor a conferir não fica amarela');

  // BM: com o item em Locomoção ou em Combustível, o mesmo total — nada some, nada duplica.
  const semDig = valeDe(fixtureA('COMBUSTIVEL'));
  const semDigL = valeDe(fixtureA('LOCOMOCAO'));
  eq(semDig.bm.minas.map((m: any) => [m.mina, m.totalTreinamentos, m.totalDespesas]), semDigL.bm.minas.map((m: any) => [m.mina, m.totalTreinamentos, m.totalDespesas]),
    'BM: mesmos totais com o item em Combustível ou em Locomoção (sem digitado)');
  const reembolsaveis = (151.97 + 46.95 + 80 + 10) + 25 + 25 + (40 + 15) + 60 + 20;
  ok(Math.abs(somaBm(semDig.bm) - reembolsaveis * 1.2) < 1e-9, 'BM: despesas = Σ reembolsáveis × 1,2 (combustível conta uma vez)', `${somaBm(semDig.bm)} × ${reembolsaveis * 1.2}`);
  ok(Math.abs(somaBm(C.bm) - somaBm(semDig.bm) - (50 - 25 + 50) * 1.2) < 1e-9, 'BM: digitado > 0 substitui o card (DEM-302: 50 no lugar de 25; DEM-304: +50), o 0 da DEM-301 não muda nada');

  // Modelo por empresa: "locomoção, inclui combustível" continua incluindo.
  eq(valoresDoModelo(C.modelo(SHEET_MODELO_EMPRESA)), valoresDoModelo(L.modelo(SHEET_MODELO_EMPRESA)),
    'modelo por empresa com "locomoção, inclui combustível": mesmas células (e amarelos) com o item em Combustível ou em Locomoção');
  const novo = { ...SHEET_MODELO_EMPRESA, columns: [
    { key: 'dem', header: 'Demanda', source: 'demand.id', format: 'text' },
    { key: 'sem', header: 'Locomoção', source: 'expenses.locomocaoSemCombustivel', format: 'currency' },
    { key: 'cmb', header: 'Combustível', source: 'expenses.combustivel', format: 'currency' },
  ], totals: { sumColumns: ['sem', 'cmb'] } } as TemplateSheet;
  const m = C.modelo(novo);
  const lin300 = m.rows.find((l: any[]) => l[0]?.value === 'DEM-300');
  eq(lin300?.slice(1).map((c: any) => c.value), [80, 151.97 + 46.95], 'modelo com os campos novos: locomoção sem combustível = 80, combustível = 151,97 + 46,95');
  eq(['expenses.locomocao', 'expenses.locomocaoSemCombustivel', 'expenses.combustivel'].map(f => (SOURCE_FIELDS as any)[f]?.label),
    ['Despesa: locomoção, inclui combustível (reembolsável)', 'Despesa: locomoção sem combustível (reembolsável)', 'Despesa: combustível (reembolsável)'],
    'catálogo: os três campos de locomoção com rótulos que dizem o que somam');
}

console.log('[A] alerta de combustível em duas colunas no modelo');
{
  const col = (rotulo: string, ...campos: string[]) => ({ rotulo, campos });
  const t = avisoCombustivelEmDobro([col('Loc', 'expenses.locomocao'), col('Comb', 'expenses.combustivel')]);
  ok(!!t && t.includes('«Loc»') && t.includes('«Comb»') && t.includes('duas vezes') && t.includes('locomoção sem combustível'), 'inclui + combustível: alerta que sugere "locomoção sem combustível"', String(t));
  eq([
    avisoCombustivelEmDobro([col('Loc', 'expenses.locomocao')]),
    avisoCombustivelEmDobro([col('Sem', 'expenses.locomocaoSemCombustivel'), col('Comb', 'expenses.combustivel')]),
    avisoCombustivelEmDobro([col('Loc', 'expenses.locomocao'), col('Tot', 'expenses.total')]),
  ], [null, null, null], 'sem alerta: só "inclui", "sem" + combustível, "inclui" + total');
  ok(!!avisoCombustivelEmDobro([col('Loc', 'expenses.locomocao'), col('M', 'manual', 'expenses.combustivel')]), 'coluna digitada que cai no combustível (fallbackSource) também conta');

  const problemas = (sheet: any) => validarTemplate({ ...VALE_TEMPLATE, sheets: [sheet] } as any);
  const vale = validarTemplate(VALE_TEMPLATE as any);
  ok(!vale.problemas.some(p => p.key.startsWith('combustivel-em-dobro')), 'a Medição Vale de hoje não gera o alerta');
  const valeRevertida = problemas({ ...VALE_TEMPLATE.sheets[0], columns: VALE_TEMPLATE.sheets[0].columns.map(c => (c.key === 'locacao' ? { ...c, source: 'expenses.locomocao' } : c)) });
  const alerta = valeRevertida.problemas.find(p => p.key.startsWith('combustivel-em-dobro'));
  ok(alerta?.severidade === 'alerta' && valeRevertida.podeGerar, 'locação de volta a "inclui combustível" + coluna M: alerta (não bloqueia)', JSON.stringify(alerta));
  const dobro = problemas({ ...SHEET_MODELO_EMPRESA, columns: [...SHEET_MODELO_EMPRESA.columns, { key: 'cmb', header: 'Combustível', source: 'expenses.combustivel', format: 'currency' }] });
  ok(dobro.problemas.some(p => p.key.startsWith('combustivel-em-dobro') && p.severidade === 'alerta'), 'modelo por empresa com os dois campos: alerta');
  ok(!problemas(SHEET_MODELO_EMPRESA).problemas.some(p => p.key.startsWith('combustivel-em-dobro')), 'modelo por empresa de antes (só "inclui"): sem alerta');
}

console.log('[A] guardas de fonte (telas)');
{
  const grade = ler('components/exportacoes/GradeEditavel.tsx');
  ok(grade.includes('resolveManualValue(col, { ...r.refs, parte }, values, r.input)'), 'grade da Medição: a célula por turma passa a linha (mostra a soma do card como dica)');
  eq(contar(ler('components/exportacoes/modelos/ModeloConferencia.tsx'), 'linha.refs, values, linha.input)'), 2, 'conferência do modelo: as duas leituras de valor digitado passam a linha');
  const mapa = ler('components/exportacoes/modelos/ModeloMapeamento.tsx');
  ok(mapa.includes('avisoCombustivelEmDobro(') && mapa.includes('data-aviso-combustivel'), 'tela de mapeamento: o mesmo alerta enquanto a pessoa configura');
}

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
