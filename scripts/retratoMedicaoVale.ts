/**
 * RETRATO DA MEDIÇÃO VALE — o que a aba "Turmas Realizadas", o painel de
 * pendências, o BM e um modelo por empresa produzem para fixtures conhecidas.
 *
 * Gravado em 17/12/2026, ANTES da categoria Combustível, em
 * scripts/fixtures/retrato-medicao-vale-2026-12-17.json. O smoke:combustivel
 * exige que o código de hoje reproduza o retrato célula a célula: medição SEM
 * item de Combustível gera a planilha Vale, as pendências e o BM iguais aos de
 * antes do pacote (pedido do Bernardo, item 9c).
 *
 * As fixtures são as dos smokes da Medição Vale (base, "todas as turmas", BM,
 * DEM-1297 do "não reembolsa") mais uma RICA, montada para este retrato:
 * Locomoção com notinha de nome "Combustível", combustível digitado 0 e > 0,
 * híbrida com despesa e combustível, medição v2 com dois donos e "pago pelo
 * instrutor", valores a conferir (sem valor, ilegível, suspeito) e soma com
 * ruído de ponto flutuante (0,1 + 0,2).
 *
 * O retrato guarda o RESULTADO (célula, fórmula, amarelo, texto de pendência,
 * número do BM), nunca a estrutura interna da linha — campo novo no dataset
 * não muda o retrato; número novo numa célula muda.
 *
 * Regravar só quando uma mudança APROVADA alterar a planilha de propósito:
 *   npm run smoke:combustivel -- --gravar-retrato
 */
import { buildMedicaoValeRows, toRowsSheetInput, type MedicaoValeRow } from '../domain/exports/datasets/medicaoVale';
import { buildBm, type BmResult } from '../domain/exports/datasets/medicaoValeBm';
import { buildPendencias } from '../domain/exports/pendencias';
import { VALE_TEMPLATE } from '../domain/exports/templates/vale';
import { VALE_BM_TEMPLATE } from '../domain/exports/templates/vale-bm';
import { resolveRowsSheet } from '../domain/exports/templates/resolve';
import { indexTemplateValues, type TemplateValuesIndex } from '../domain/exports/templates/values';
import type { TemplateSheet } from '../domain/exports/templates/types';
import { buildValeFixtureSource, buildTodasTurmasFixture, demandaVale, medicao } from './smokeMedicaoValeDatasets';
import { buildBmFixture } from './smokeMedicaoValeBmChecks';
import { buildBmNrFixture, dem1297, fonteNr, med1297 } from './smokeNaoReembolsaMedicaoCliente';

export const RETRATO_ARQUIVO = 'scripts/fixtures/retrato-medicao-vale-2026-12-17.json';

/** Um modelo por empresa (do banco) que lê TODOS os campos de despesa do catálogo de 17/12/2026. */
export const SHEET_MODELO_EMPRESA: TemplateSheet = {
  name: 'Despesas',
  kind: 'rows',
  rowScope: 'demand',
  headerRow: 1,
  firstDataRow: 2,
  columns: [
    { key: 'dem', header: 'Demanda', source: 'demand.id', format: 'text' },
    { key: 'loc', header: 'Locomoção', source: 'expenses.locomocao', format: 'currency' },
    { key: 'ali', header: 'Alimentação', source: 'expenses.alimentacao', format: 'currency' },
    { key: 'hos', header: 'Hospedagem', source: 'expenses.hospedagem', format: 'currency' },
    { key: 'out', header: 'Outros', source: 'expenses.outros', format: 'currency' },
    { key: 'tot', header: 'Total', source: 'expenses.total', format: 'currency' },
  ],
  totals: { sumColumns: ['loc', 'ali', 'hos', 'out', 'tot'] },
} as TemplateSheet;

/** A fixture RICA (ver o cabeçalho). Agosto/2026, tudo Sudeste. */
export function fixtureRica() {
  const base = buildValeFixtureSource();
  const demands = [
    demandaVale({ id: 'DEM-200', trainingLocal: 'Brucutu', startDate: '2026-08-03T08:00', endDate: '2026-08-04T17:00' }),
    demandaVale({ id: 'DEM-201', trainingLocal: 'Brucutu', startDate: '2026-08-05T08:00', endDate: '2026-08-05T17:00' }),
    demandaVale({ id: 'DEM-202', trainingId: 'T_HIB', trainingLocal: 'Timbopeba', startDate: '2026-08-06T08:00', endDate: '2026-08-07T17:00' }),
    demandaVale({ id: 'DEM-203', trainingLocal: 'Timbopeba', startDate: '2026-08-08T08:00', endDate: '2026-08-08T17:00' }),
  ];
  const measurements = [
    medicao('DEM-200', { attachments: [
      { id: 'r1', name: 'Combustível.jpg', url: 'https://storage/c.jpg', type: 'image/jpeg', category: 'LOCOMOCAO', value: '151,97' },
      { id: 'r2', name: 'Lançamento Avulso', url: '#', type: 'text/plain', category: 'LOCOMOCAO', value: 46.95, reembolsavel: false },
      { id: 'r3', name: 'Lançamento Avulso', url: '#', type: 'text/plain', category: 'CAFE', value: 12.5 },
    ] }),
    medicao('DEM-201', { attachments: [
      { id: 'r4', category: 'LOCOMOCAO', value: 0.1 },
      { id: 'r5', category: 'LOCOMOCAO', value: 0.2 },
      { id: 'r6', category: 'HOSPEDAGEM', value: 380 },
    ] }),
    medicao('DEM-202', { attachments: [
      { id: 'r7', category: 'LOCOMOCAO', value: 90 },
      { id: 'r8', category: 'JANTAR', value: 40 },
    ] }),
    medicao('DEM-203', {
      expenses: {
        classHours: 16, hourRate: 100,
        participantes: [{ instructorId: 'INS-T', papel: 'TITULAR' }, { instructorId: 'INS-2', papel: 'PARTICIPANTE', horas: 8, valorHH: 90 }],
      },
      attachments: [
        { id: 'r9', category: 'LOCOMOCAO', value: 70, instructorId: 'INS-2', pagoPeloInstrutor: true },
        { id: 'r10', name: 'nota.pdf', url: 'https://storage/n.pdf', type: 'application/pdf', category: 'LOCOMOCAO', value: 0 },
        { id: 'r11', category: 'ALMOCO', value: '1.234' },
        { id: 'r12', category: 'LOCOMOCAO', value: 1.234 },
        { id: 'r13', category: 'OUTROS', value: 15, otherId: 'O9' },
      ],
      otherExpenses: [{ id: 'O9', description: 'Estacionamento', value: '' }],
    }),
  ];
  const instructorAllocations = demands.map((d, i) => ({ id: `RR-${i}`, demandId: d.id, instructorId: 'INS-T', startDate: d.startDate, endDate: d.endDate }));
  const templateValues = indexTemplateValues([
    { scope: 'training', column_key: 'precoHH', training_id: 'T_PRE', demand_id: null, value: 120 },
    { scope: 'training', column_key: 'precoHHPresencial', training_id: 'T_HIB', demand_id: null, value: 290 },
    { scope: 'training', column_key: 'precoHHOnline', training_id: 'T_HIB', demand_id: null, value: 200 },
    { scope: 'demand', column_key: 'combustivel', training_id: null, demand_id: 'DEM-200', value: 0 },
    { scope: 'demand', column_key: 'combustivel', training_id: null, demand_id: 'DEM-201', value: 33.33 },
    { scope: 'demand', column_key: 'combustivel', training_id: null, demand_id: 'DEM-202', value: 20 },
    { scope: 'demand', column_key: 'pctDespesa', training_id: null, demand_id: 'DEM-201', value: 0.15 },
  ] as any);
  return { ...base, demands, measurements, instructorAllocations, templateValues };
}

/* ─────────────────────────── captura ─────────────────────────── */

const celula = (c: any) =>
  c === null ? null : { v: c.value ?? null, f: c.formula ?? null, h: !!c.highlight, fmt: c.format ?? null, e: !!c.editable };

function retratoSheet(sheet: TemplateSheet, rows: MedicaoValeRow[], values: TemplateValuesIndex, dividir: boolean) {
  const r = resolveRowsSheet(sheet, toRowsSheetInput(rows, dividir ? VALE_TEMPLATE : undefined), values);
  return {
    colunas: r.columns.map(c => `${c.letter}:${c.key}`),
    linhas: r.rows.map(l => l.map(celula)),
    totais: (r.totalsRow ?? []).map(celula),
  };
}

function retratoPendencias(rows: MedicaoValeRow[], values: TemplateValuesIndex) {
  return buildPendencias(rows, {
    sheet: VALE_TEMPLATE.sheets[0],
    template: VALE_TEMPLATE,
    templateValues: values,
    logisticAllocations: [],
    logisticBlocks: [],
  }).map(p => ({ demanda: p.demand.id, pendencias: p.pendencias.map(x => `${x.tipo}: ${x.texto}`) }));
}

function retratoBm(bm: BmResult) {
  return {
    corredor: bm.corredor,
    corredores: bm.corredores,
    minas: bm.minas.map(m => ({
      corredor: m.corredor, mina: m.mina, contextKey: m.contextKey, cabecalhoIncompleto: m.cabecalhoIncompleto,
      turmas: m.turmas.map(t => t.demand.id), linhas: m.linhas,
      totalTreinamentos: m.totalTreinamentos, totalDespesas: m.totalDespesas,
      naoReembolsavelExcluido: m.naoReembolsavelExcluido,
      turmasComNaoReembolsavel: m.turmasComNaoReembolsavel, turmasComValorAConferir: m.turmasComValorAConferir,
    })),
    semLocal: bm.semLocal.map(t => t.demand.id),
    semCorredor: bm.semCorredor.map(t => t.demand.id),
    nomesDuplicados: bm.nomesDuplicados,
    naoReembolsavelExcluido: bm.naoReembolsavelExcluido,
    turmasComNaoReembolsavel: bm.turmasComNaoReembolsavel,
  };
}

/** Uma fixture inteira: Medição Vale (aba Turmas), pendências, modelo por empresa e, se houver recorte, o BM. */
function retratoDe(rows: MedicaoValeRow[], values: TemplateValuesIndex, bms: { nome: string; recorte: MedicaoValeRow[]; corredor?: string }[] = []) {
  const elegiveis = rows.filter(r => r.elegivelTurmas);
  return {
    turmas: retratoSheet(VALE_TEMPLATE.sheets[0] as TemplateSheet, elegiveis, values, true),
    pendencias: retratoPendencias(rows, values),
    modeloEmpresa: retratoSheet(SHEET_MODELO_EMPRESA, elegiveis, values, false),
    bm: Object.fromEntries(bms.map(b => [b.nome, retratoBm(buildBm(b.recorte, values, VALE_BM_TEMPLATE, b.corredor === undefined ? {} : { corredor: b.corredor }))])),
  };
}

/** O retrato de todas as fixtures, já como JSON puro (o que vai para o arquivo). */
export function capturarRetratoVale() {
  const base = buildValeFixtureSource();
  const tt = buildTodasTurmasFixture();
  const bmF = buildBmFixture();
  const nr = fonteNr([dem1297()], [med1297()]);
  const bmNr = buildBmNrFixture();
  const rica = fixtureRica();
  const rowsRica = buildMedicaoValeRows(rica as any);

  const retrato = {
    base: retratoDe(buildMedicaoValeRows(base as any), base.templateValues),
    todasTurmas: retratoDe(buildMedicaoValeRows(tt as any), tt.templateValues),
    bm: retratoDe(bmF.rows, bmF.src.templateValues, [
      { nome: 'sudeste', recorte: bmF.recorte, corredor: 'Sudeste' },
      { nome: 'todos', recorte: bmF.recorteTodos },
    ]),
    naoReembolsa1297: retratoDe(buildMedicaoValeRows(nr as any), nr.templateValues),
    bmNaoReembolsa: retratoDe(bmNr.rows, bmNr.src.templateValues, [
      { nome: 'sudeste', recorte: bmNr.recorte, corredor: 'Sudeste' },
      { nome: 'todos', recorte: bmNr.recorteTodos },
    ]),
    rica: retratoDe(rowsRica, rica.templateValues, [{ nome: 'sudeste', recorte: rowsRica.filter(r => r.elegivelTurmas), corredor: 'Sudeste' }]),
  };
  return JSON.parse(JSON.stringify(retrato));
}

/**
 * O JSON do arquivo: indentado, mas uma linha da planilha (lista de células)
 * ou um objeto sem filhos fica numa linha só — o diff de uma célula mudada
 * aponta a linha inteira, e o arquivo não vira 200 KB de chaves soltas.
 */
export function formatarRetrato(v: any, nivel = 0): string {
  const raso = (x: any) => x === null || typeof x !== 'object' || (Object.values(x).every(y => y === null || typeof y !== 'object'));
  if (v === null || typeof v !== 'object' || (Array.isArray(v) ? v.every(raso) : raso(v))) return JSON.stringify(v);
  const pad = '  '.repeat(nivel + 1);
  const fim = '  '.repeat(nivel);
  if (Array.isArray(v)) {
    if (v.length === 0) return '[]';
    return `[\n${v.map(x => pad + formatarRetrato(x, nivel + 1)).join(',\n')}\n${fim}]`;
  }
  const chaves = Object.keys(v);
  if (chaves.length === 0) return '{}';
  return `{\n${chaves.map(k => `${pad}${JSON.stringify(k)}: ${formatarRetrato(v[k], nivel + 1)}`).join(',\n')}\n${fim}}`;
}

/** Primeira diferença entre dois JSON, como caminho legível; null se iguais. */
export function primeiraDiferenca(a: any, b: any, caminho = '$'): string | null {
  if (Object.is(a, b)) return null;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') {
    return `${caminho}: esperado ${JSON.stringify(a)}, veio ${JSON.stringify(b)}`;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return `${caminho}: um é lista e o outro não`;
  const chaves = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  for (const k of chaves) {
    const d = primeiraDiferenca(a[k], b[k], Array.isArray(a) ? `${caminho}[${k}]` : `${caminho}.${k}`);
    if (d) return d;
  }
  return null;
}
