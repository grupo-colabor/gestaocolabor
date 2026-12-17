/**
 * SMOKE — Notas fiscais pendentes (Hospedagem / Locomoção) em Notificações
 *
 * Rodar com:  npm run smoke:notas-fiscais
 *
 * Exercita a regra pura de domain/notasFiscaisPendentes.ts:
 *
 *  [1]  parâmetros decididos (corte 21/11/2026 e modos de locomoção) e a dica;
 *  [2]  universo: concluída sim; em andamento, cancelada e No-Show não;
 *  [3]  corte pelo dia de término de parede (o próprio dia entra);
 *  [4]  o que é nota: arquivo, "não vinculado", avulso, otherId, categoria,
 *       valor vazio; NF só na Logística não resolve (mas acende a dica);
 *  [5]  modos de hospedagem e locomoção; forma de pagamento não importa;
 *  [6]  por pessoa: acompanhante, participante, item sem dono, dono fora da
 *       lista, blocos repetidos;
 *  [7]  bloco sem dono — regra tolerante: multi-pessoa, demanda dividida,
 *       nome digitado, pessoa que saiu, absorvente com bloco próprio;
 *  [8]  bordas: sem medição, sem ninguém no cadastro, v1 só com participante,
 *       linha legada (cliente × interna), bloco de demanda inexistente;
 *  [9]  pureza: a entrada não é alterada; o módulo não importa I/O.
 *  [10] carga: só fetchers paginados existentes, erro propaga (fonte);
 *  [11] texto do card: nomes, papel, "Titular não definido" e dicas.
 *
 * A tela montada (carregando, erro com "Atualizar", contador do topo,
 * clique) é coberta por npm run smoke:notas-fiscais-tela.
 *
 * Sai com código 1 se qualquer asserção falhar.
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  notasFiscaisPendentes,
  NOTAS_FISCAIS_CORTE,
  MODOS_LOCOMOCAO_COM_NOTA,
  MODO_HOSPEDAGEM_COM_NOTA,
  DICA_NF_SO_NA_LOGISTICA,
  type NotasFiscaisInput,
  type NotasFiscaisOptions,
  type NotasFiscaisPendentes,
  type PessoaSemNota,
  resumoNotaFiscal,
  ROTULO_SEM_TITULAR,
  ROTULO_INSTRUTOR_DESCONHECIDO,
  DICA_SEM_MEDICAO,
} from '../domain/notasFiscaisPendentes';

let falhas = 0;

function check(nome: string, condicao: boolean, detalhe = '') {
  if (condicao) {
    console.log(`  ok    ${nome}`);
  } else {
    falhas++;
    console.log(`  FALHA ${nome}${detalhe ? ` — ${detalhe}` : ''}`);
  }
}

function eq(nome: string, atual: unknown, esperado: unknown) {
  const a = JSON.stringify(atual);
  const e = JSON.stringify(esperado);
  check(nome, a === e, `esperado ${e}, veio ${a}`);
}

/* ========================================================================== */
/* Fixtures                                                                   */
/* ========================================================================== */

let seq = 0;
const uid = (p: string) => `${p}-${++seq}`;

const dem = (over: Record<string, unknown> = {}): any => ({
  id: 'DEM-1',
  tipo: 'cliente',
  status: 'CONCLUIDA',
  instructorId: 'A',
  // Horário de parede, como o PostgREST devolve (ver domain/demandDateTime.ts).
  startDate: '2026-11-23T08:00:00+00:00',
  endDate: '2026-11-24T18:00:00+00:00',
  ...over,
});

const hotel = (over: Record<string, unknown> = {}): any => ({
  id: uid('BLK'),
  demand_id: 'DEM-1',
  block_type: 'HOSPEDAGEM',
  block_order: 0,
  instructor_id: null,
  instructor_name: null,
  lodging_mode: 'PRECISA_HOTEL',
  hotel_payment: 'Faturado',
  hotel_receipt_urls: null,
  ...over,
});

const loco = (over: Record<string, unknown> = {}): any => ({
  id: uid('BLK'),
  demand_id: 'DEM-1',
  block_type: 'LOCOMOCAO',
  block_order: 0,
  instructor_id: null,
  instructor_name: null,
  transport_mode: 'TAXI',
  receipt_url: null,
  ...over,
});

/** Notinha como o upload do painel grava (Measurement.tsx). */
const arquivo = (category: string, over: Record<string, unknown> = {}): any => ({
  id: uid('ATT'),
  name: 'nota.pdf',
  url: 'https://storage.exemplo/measurement/nota.pdf',
  type: 'application/pdf',
  date: '2026-11-25',
  category,
  value: 350,
  bucket: 'measurement',
  path: 'DEM-1/nota.pdf',
  size: 1000,
  ...over,
});

/** "Valor avulso" como handleAddManualValue grava. */
const avulso = (category: string, over: Record<string, unknown> = {}): any => ({
  id: uid('ATT'),
  name: 'Valor avulso',
  url: '#',
  type: 'text/plain',
  date: '2026-11-25',
  category,
  value: 350,
  ...over,
});

/** Arquivo que perdeu a referência (legado base64): "Arquivo não vinculado". */
const orfao = (category: string, over: Record<string, unknown> = {}): any => ({
  id: uid('ATT'),
  name: 'nota.jpg',
  type: 'image/jpeg',
  category,
  value: 120,
  ...over,
});

const med = (attachments: any[], expenses: Record<string, unknown> = {}, demandId = 'DEM-1'): any => ({
  demandId,
  status: 'EM_ANDAMENTO',
  attachments,
  expenses,
  otherExpenses: [],
});

function rodar(partial: Partial<NotasFiscaisInput<any>>, opts?: NotasFiscaisOptions): NotasFiscaisPendentes<any> {
  const input: NotasFiscaisInput<any> = {
    demandas: [],
    medicoes: [],
    blocos: [],
    logisticaLegada: [],
    alocacoes: [],
    participantes: [],
    acompanhantes: [],
    ...partial,
  };
  const antes = JSON.stringify(input);
  const r = notasFiscaisPendentes(input, opts);
  if (JSON.stringify(input) !== antes) {
    falhas++;
    console.log('  FALHA a regra alterou a entrada');
  }
  return r;
}

/** Uma demanda concluída, com status calculado CONCLUIDA. */
const so = (d: any, status = 'CONCLUIDA') => [{ demand: d, status }];

/** Ids sem nota de uma seção para DEM-1 ('∅' = sem titular); null = demanda fora da seção. */
function faltam(r: NotasFiscaisPendentes<any>, secao: 'hospedagem' | 'locomocao', demandId = 'DEM-1'): string[] | null {
  const item = r[secao].find(p => p.demand.id === demandId);
  return item ? item.pessoas.map(p => p.instructorId || '∅') : null;
}

function pessoa(r: NotasFiscaisPendentes<any>, secao: 'hospedagem' | 'locomocao', id: string): PessoaSemNota | undefined {
  return r[secao].find(p => p.demand.id === 'DEM-1')?.pessoas.find(p => p.instructorId === id);
}

/* ========================================================================== */
console.log('\n[1] Parâmetros decididos e dica do card');
/* ========================================================================== */

eq('locomoção com nota (decisão 1): Táxi, Aplicativo e Outros', [...MODOS_LOCOMOCAO_COM_NOTA], ['TAXI', 'CARRO_APLICATIVO', 'OUTROS']);
check('Carro Alugado fora (decisão 1)', !MODOS_LOCOMOCAO_COM_NOTA.includes('CARRO_ALUGADO'));
check('Carro Próprio fora (decisão 1)', !MODOS_LOCOMOCAO_COM_NOTA.includes('CARRO_PROPRIO'));
eq('corte em 21/11/2026 (decisão 4)', NOTAS_FISCAIS_CORTE, '2026-11-21');
eq('hospedagem com nota = "Hotel Requerido"', MODO_HOSPEDAGEM_COM_NOTA, 'PRECISA_HOTEL');
eq('texto da dica', DICA_NF_SO_NA_LOGISTICA, 'NF anexada na Logística, anexe na Medição');

/* ========================================================================== */
console.log('\n[2] Universo: só concluída, nunca cancelada');
/* ========================================================================== */
{
  const blocos = [hotel(), loco()];
  const base = rodar({ demandas: so(dem()), blocos });
  eq('concluída sem nota: hospedagem', faltam(base, 'hospedagem'), ['A']);
  eq('concluída sem nota: locomoção', faltam(base, 'locomocao'), ['A']);
  eq('cliente e interna entram (interna)', faltam(rodar({ demandas: so(dem({ tipo: 'interna' })), blocos }), 'hospedagem'), ['A']);

  for (const st of ['NOVA', 'PENDENTE', 'ALOCADA', 'EM_ANDAMENTO']) {
    const r = rodar({ demandas: so(dem(), st), blocos });
    check(`status ${st}: fora das duas seções`, r.hospedagem.length === 0 && r.locomocao.length === 0);
  }
  const canc = rodar({ demandas: so(dem({ status: 'CANCELADA' }), 'CANCELADA'), blocos });
  check('cancelada: fora', canc.hospedagem.length === 0 && canc.locomocao.length === 0);
  const noShow = rodar({ demandas: so(dem({ status: 'CANCELADA', cancelReason: 'No-Show' }), 'CANCELADA'), blocos });
  check('cancelada por No-Show: fora', noShow.hospedagem.length === 0 && noShow.locomocao.length === 0);
  const colunaCancelada = rodar({ demandas: so(dem({ status: 'CANCELADA' }), 'CONCLUIDA'), blocos });
  check('coluna CANCELADA vence status calculado CONCLUIDA', colunaCancelada.hospedagem.length === 0);
  eq('mesma demanda nas duas seções', [base.hospedagem.length, base.locomocao.length], [1, 1]);
}

/* ========================================================================== */
console.log('\n[3] Corte por dia de término');
/* ========================================================================== */
{
  const blocos = [hotel()];
  // Sem opção: vale a constante (21/11/2026), pelo dia de PAREDE do término.
  const fimEm = (fim: unknown) => faltam(rodar({ demandas: so(dem({ endDate: fim })), blocos }), 'hospedagem');
  eq('termina em 21/11 (o próprio dia): entra', fimEm('2026-11-21T18:00:00+00:00'), ['A']);
  eq('termina depois de 21/11: entra', fimEm('2026-11-28T18:00:00+00:00'), ['A']);
  eq('termina em 20/11: fora', fimEm('2026-11-20T18:00:00+00:00'), null);
  eq('termina 20/11 às 23:59 de parede: fora (não desloca fuso)', fimEm('2026-11-20T23:59:00+00:00'), null);
  eq('termina 21/11 às 00:30 de parede (noturno): entra (não volta um dia)', fimEm('2026-11-21T00:30:00+00:00'), ['A']);
  eq('parede sem fuso "2026-11-21T08:00": entra', fimEm('2026-11-21T08:00'), ['A']);
  eq('só a data "2026-11-21": entra', fimEm('2026-11-21'), ['A']);
  eq('sem data de término: fora', fimEm(''), null);
  eq('término nulo: fora', fimEm(null), null);

  // A opção sobrescreve a constante.
  const comFim = (fim: string, corte: string | null) =>
    faltam(rodar({ demandas: so(dem({ endDate: fim })), blocos }, { corte }), 'hospedagem');
  eq('opção corte: o próprio dia entra', comFim('2026-03-01T20:00:00+00:00', '2026-03-01'), ['A']);
  eq('opção corte: a véspera fica fora', comFim('2026-02-28T23:59:00+00:00', '2026-03-01'), null);
  eq('opção corte null: todo o histórico entra', comFim('2020-01-10T20:00:00+00:00', null), ['A']);
}

/* ========================================================================== */
console.log('\n[4] O que conta como nota');
/* ========================================================================== */
{
  const blocos = [hotel(), loco()];
  const com = (attachments: any[]) => rodar({ demandas: so(dem()), blocos, medicoes: [med(attachments)] });

  eq('arquivo de hospedagem resolve hospedagem', faltam(com([arquivo('HOSPEDAGEM')]), 'hospedagem'), null);
  eq('…e não resolve locomoção', faltam(com([arquivo('HOSPEDAGEM')]), 'locomocao'), ['A']);
  eq('arquivo de locomoção resolve locomoção', faltam(com([arquivo('LOCOMOCAO')]), 'locomocao'), null);
  eq('upload com url "#" mas bucket+path: é arquivo', faltam(com([arquivo('HOSPEDAGEM', { url: '#' })]), 'hospedagem'), null);
  eq('"Arquivo não vinculado" conta como nota', faltam(com([orfao('HOSPEDAGEM')]), 'hospedagem'), null);
  eq('valor avulso NÃO resolve', faltam(com([avulso('HOSPEDAGEM')]), 'hospedagem'), ['A']);
  eq('arquivo com valor vazio resolve', faltam(com([arquivo('HOSPEDAGEM', { value: '' })]), 'hospedagem'), null);
  eq('arquivo com valor zero resolve', faltam(com([arquivo('HOSPEDAGEM', { value: 0 })]), 'hospedagem'), null);
  eq('item com otherId não conta', faltam(com([arquivo('HOSPEDAGEM', { otherId: 'OUT-1' })]), 'hospedagem'), ['A']);
  eq('arquivo de CAFE não resolve hospedagem', faltam(com([arquivo('CAFE')]), 'hospedagem'), ['A']);
  // Combustível (12/2026): o cupom do posto não é a nota do táxi/aplicativo.
  eq('arquivo de COMBUSTIVEL não resolve locomoção', faltam(com([arquivo('COMBUSTIVEL')]), 'locomocao'), ['A']);
  eq('…nem hospedagem', faltam(com([arquivo('COMBUSTIVEL')]), 'hospedagem'), ['A']);
  eq('arquivo de COMBUSTIVEL não cria pendência de locomoção (sem bloco de locomoção)',
    faltam(rodar({ demandas: so(dem()), blocos: [hotel()], medicoes: [med([arquivo('COMBUSTIVEL'), arquivo('HOSPEDAGEM')])] }), 'locomocao'), null);
  eq('…e com as duas notinhas, a de locomoção resolve sozinha',
    faltam(com([arquivo('COMBUSTIVEL'), arquivo('LOCOMOCAO')]), 'locomocao'), null);
  eq('arquivo "não reembolsável" resolve', faltam(com([arquivo('HOSPEDAGEM', { reembolsavel: false })]), 'hospedagem'), null);
  eq('arquivo "pago pelo instrutor" resolve', faltam(com([arquivo('HOSPEDAGEM', { pagoPeloInstrutor: true })]), 'hospedagem'), null);

  const soLogistica = rodar({
    demandas: so(dem()),
    blocos: [hotel({ hotel_receipt_urls: ['hotel-receipts/x/nf.pdf'] }), loco({ receipt_url: ['receipts/x/nf.pdf'] })],
    medicoes: [med([])],
  });
  eq('NF do hotel só na Logística: continua pendente', faltam(soLogistica, 'hospedagem'), ['A']);
  check('…com a dica acesa (hospedagem)', pessoa(soLogistica, 'hospedagem', 'A')?.nfNaLogistica === true);
  eq('NF de táxi só na Logística: continua pendente', faltam(soLogistica, 'locomocao'), ['A']);
  check('…com a dica acesa (locomoção)', pessoa(soLogistica, 'locomocao', 'A')?.nfNaLogistica === true);
  check('sem NF na Logística: dica apagada', pessoa(com([]), 'hospedagem', 'A')?.nfNaLogistica === false);
  check('lista de NF vazia na Logística: dica apagada',
    pessoa(rodar({ demandas: so(dem()), blocos: [hotel({ hotel_receipt_urls: [] })] }), 'hospedagem', 'A')?.nfNaLogistica === false);
}

/* ========================================================================== */
console.log('\n[5] Modos e forma de pagamento');
/* ========================================================================== */
{
  const hosp = (lodging_mode: unknown) =>
    faltam(rodar({ demandas: so(dem()), blocos: [hotel({ lodging_mode })] }), 'hospedagem');
  eq('PRECISA_HOTEL gera', hosp('PRECISA_HOTEL'), ['A']);
  for (const m of ['NA', 'NAO_NECESSARIO', null, '']) eq(`hospedagem ${JSON.stringify(m)} não gera`, hosp(m), null);

  const loc = (transport_mode: unknown, opts?: NotasFiscaisOptions) =>
    faltam(rodar({ demandas: so(dem()), blocos: [loco({ transport_mode })] }, opts), 'locomocao');
  for (const m of ['TAXI', 'CARRO_APLICATIVO', 'OUTROS']) eq(`locomoção ${m} gera`, loc(m), ['A']);
  for (const m of ['CARRO_ALUGADO', 'CARRO_PROPRIO', 'NA', 'NAO_NECESSARIO', null, '']) eq(`locomoção ${JSON.stringify(m)} não gera`, loc(m), null);
  eq('modo com espaço/minúscula é normalizado', loc(' taxi '), ['A']);
  eq('a lista de modos é o parâmetro: com CARRO_ALUGADO na lista, gera', loc('CARRO_ALUGADO', { modosLocomocao: ['TAXI', 'CARRO_ALUGADO'] }), ['A']);

  const pag = (hotel_payment: unknown) =>
    faltam(rodar({ demandas: so(dem()), blocos: [hotel({ hotel_payment })] }), 'hospedagem');
  eq('Faturado gera igual', pag('Faturado'), ['A']);
  eq('Reembolso gera igual', pag('Reembolso'), ['A']);
  eq('sem forma de pagamento gera igual', pag(null), ['A']);
}

/* ========================================================================== */
console.log('\n[6] Por pessoa');
/* ========================================================================== */
{
  // Cliente: titular A + acompanhante C (companion_allocations: UMA LINHA POR DIA).
  const acompanhantes = [
    { demandId: 'DEM-1', instructorId: 'C' },
    { demandId: 'DEM-1', instructorId: 'C' },
  ];
  const blocos = [hotel({ instructor_id: 'A', instructor_name: 'Ana' }), hotel({ instructor_id: 'C', instructor_name: 'Caio', block_order: 1 })];
  const comAcomp = (attachments: any[]) =>
    rodar({ demandas: so(dem()), blocos, acompanhantes, medicoes: [med(attachments)] });

  eq('ninguém com nota: titular e acompanhante (uma vez cada)', faltam(comAcomp([]), 'hospedagem'), ['A', 'C']);
  eq('nota do titular: falta o acompanhante', faltam(comAcomp([arquivo('HOSPEDAGEM', { instructorId: 'A' })]), 'hospedagem'), ['C']);
  eq('nota de cada um: resolvida', faltam(comAcomp([arquivo('HOSPEDAGEM', { instructorId: 'A' }), arquivo('HOSPEDAGEM', { instructorId: 'C' })]), 'hospedagem'), null);
  eq('item sem dono é do titular', faltam(comAcomp([arquivo('HOSPEDAGEM')]), 'hospedagem'), ['C']);
  eq('item de dono fora da lista é do titular', faltam(comAcomp([arquivo('HOSPEDAGEM', { instructorId: 'Z' })]), 'hospedagem'), ['C']);
  eq('nota só do acompanhante: falta o titular', faltam(comAcomp([arquivo('HOSPEDAGEM', { instructorId: 'C' })]), 'hospedagem'), ['A']);
  eq('papéis vêm da lista do cadastro',
    rodar({ demandas: so(dem()), blocos, acompanhantes }).hospedagem[0]?.pessoas.map(p => p.papel), ['TITULAR', 'ACOMPANHANTE']);
  eq('origem: bloco próprio', pessoa(comAcomp([]), 'hospedagem', 'C')?.origens, ['bloco']);

  // Interna: titular A + participante P.
  const participantes = [{ demandId: 'DEM-1', instructorId: 'P' }];
  const interna = (attachments: any[]) =>
    rodar({
      demandas: so(dem({ tipo: 'interna' })),
      blocos: [loco({ instructor_id: 'A' }), loco({ instructor_id: 'P', block_order: 1, transport_mode: 'CARRO_APLICATIVO' })],
      participantes,
      medicoes: [med(attachments)],
    });
  eq('interna: titular e participante', faltam(interna([]), 'locomocao'), ['A', 'P']);
  eq('interna: nota do participante resolve só ele', faltam(interna([arquivo('LOCOMOCAO', { instructorId: 'P' })]), 'locomocao'), ['A']);
  eq('interna: papel PARTICIPANTE', pessoa(interna([]), 'locomocao', 'P')?.papel, 'PARTICIPANTE');

  // Blocos repetidos da mesma pessoa = uma exigência.
  const repetidos = rodar({
    demandas: so(dem()),
    blocos: [hotel({ instructor_id: 'A' }), hotel({ instructor_id: 'A', block_order: 1 }), hotel({ instructor_id: 'C', block_order: 2 })],
    acompanhantes,
  });
  eq('dois hotéis do titular: uma exigência só', faltam(repetidos, 'hospedagem'), ['A', 'C']);

  // Medição v2 gravada (participantes no JSON) dá o mesmo resultado.
  const v2Gravada = rodar({
    demandas: so(dem()),
    blocos,
    acompanhantes,
    medicoes: [med([arquivo('HOSPEDAGEM', { instructorId: 'C' })], {
      participantes: [{ instructorId: 'A', papel: 'TITULAR' }, { instructorId: 'C', papel: 'ACOMPANHANTE' }],
    })],
  });
  eq('medição v2 gravada: mesma regra de dono', faltam(v2Gravada, 'hospedagem'), ['A']);
}

/* ========================================================================== */
console.log('\n[7] Bloco sem dono — regra tolerante');
/* ========================================================================== */
{
  // Uma pessoa só: o anônimo é dela, como sempre foi.
  eq('uma pessoa, bloco anônimo: exigência do titular',
    faltam(rodar({ demandas: so(dem()), blocos: [hotel()] }), 'hospedagem'), ['A']);
  eq('uma pessoa, dois anônimos: uma exigência só',
    faltam(rodar({ demandas: so(dem()), blocos: [hotel(), hotel({ block_order: 1 })] }), 'hospedagem'), ['A']);

  // Multi-pessoa: C identificado, um anônimo (o titular nunca ganhou bloco próprio).
  const acompanhantes = [{ demandId: 'DEM-1', instructorId: 'C' }];
  const multi = (attachments: any[]) =>
    rodar({
      demandas: so(dem()),
      blocos: [hotel(), hotel({ instructor_id: 'C', block_order: 1 })],
      acompanhantes,
      medicoes: [med(attachments)],
    });
  eq('anônimo vai para o titular', faltam(multi([arquivo('HOSPEDAGEM', { instructorId: 'C' })]), 'hospedagem'), ['A']);
  eq('…origem bloco sem dono', pessoa(multi([arquivo('HOSPEDAGEM', { instructorId: 'C' })]), 'hospedagem', 'A')?.origens, ['bloco_sem_dono']);
  eq('nota do acompanhante (que tem bloco próprio) NÃO resolve o anônimo', faltam(multi([arquivo('HOSPEDAGEM', { instructorId: 'C' })]), 'hospedagem'), ['A']);
  eq('nota do titular resolve o anônimo', faltam(multi([arquivo('HOSPEDAGEM', { instructorId: 'A' }), arquivo('HOSPEDAGEM', { instructorId: 'C' })]), 'hospedagem'), null);

  // Demanda dividida: A (principal) e B por alocação, sem acompanhante, um hotel anônimo.
  const alocacoes = [
    { id: 'AL-1', demandId: 'DEM-1', instructorId: 'A', startDate: '2026-11-23', endDate: '2026-11-23' },
    { id: 'AL-2', demandId: 'DEM-1', instructorId: 'B', startDate: '2026-11-24', endDate: '2026-11-24' },
  ];
  const dividida = (attachments: any[], blocos = [hotel()]) =>
    rodar({ demandas: so(dem()), blocos, alocacoes, medicoes: [med(attachments)] });
  eq('dividida sem nota: pendente no principal', faltam(dividida([]), 'hospedagem'), ['A']);
  eq('dividida: nota do 2º titular resolve (não fica insolúvel)', faltam(dividida([arquivo('HOSPEDAGEM', { instructorId: 'B' })]), 'hospedagem'), null);
  eq('dividida: nota do principal resolve', faltam(dividida([arquivo('HOSPEDAGEM', { instructorId: 'A' })]), 'hospedagem'), null);
  eq('dividida, dois anônimos, uma nota: resolve (o preço da tolerância)',
    faltam(dividida([arquivo('HOSPEDAGEM', { instructorId: 'B' })], [hotel(), hotel({ block_order: 1 })]), 'hospedagem'), null);
  eq('dividida sem medição: pendente no principal', faltam(rodar({ demandas: so(dem()), blocos: [hotel()], alocacoes }), 'hospedagem'), ['A']);

  // Só nome digitado (sem instructor_id): sem dono; o nome vira dica, nunca vínculo.
  const digitado = rodar({
    demandas: so(dem()),
    blocos: [hotel({ instructor_id: 'A' }), hotel({ instructor_name: 'Caio Digitado', block_order: 1 })],
    acompanhantes,
  });
  eq('nome digitado: exigência no absorvente, que já tem bloco próprio', faltam(digitado, 'hospedagem'), ['A']);
  eq('…origens: bloco próprio + sem dono', pessoa(digitado, 'hospedagem', 'A')?.origens, ['bloco', 'bloco_sem_dono']);
  eq('…nome digitado só como dica', pessoa(digitado, 'hospedagem', 'A')?.nomesDigitados, ['Caio Digitado']);

  // Absorvente com bloco próprio previsto fica estrito: nota de outro não o resolve.
  const estrito = rodar({
    demandas: so(dem()),
    blocos: [hotel({ instructor_id: 'A' }), hotel({ block_order: 1 })],
    alocacoes,
    acompanhantes,
    medicoes: [med([arquivo('HOSPEDAGEM', { instructorId: 'B' })])],
  });
  eq('absorvente com bloco próprio: nota do 2º titular não o resolve', faltam(estrito, 'hospedagem'), ['A']);

  // Pessoa que saiu da demanda: o bloco dela fica sem dono, a nota dela cai no titular.
  const saiu = rodar({
    demandas: so(dem()),
    blocos: [hotel({ instructor_id: 'X', instructor_name: 'Xavier' })],
    medicoes: [med([arquivo('HOSPEDAGEM', { instructorId: 'X' })], {
      participantes: [{ instructorId: 'A', papel: 'TITULAR' }, { instructorId: 'X', papel: 'ACOMPANHANTE' }],
    })],
  });
  eq('quem saiu: nota dela (que vai para o titular) resolve o bloco dela', faltam(saiu, 'hospedagem'), null);
  const saiuSemNota = rodar({ demandas: so(dem()), blocos: [hotel({ instructor_id: 'X', instructor_name: 'Xavier' })] });
  eq('quem saiu, sem nota: pendente no titular', faltam(saiuSemNota, 'hospedagem'), ['A']);
  eq('…com o nome dela como dica', pessoa(saiuSemNota, 'hospedagem', 'A')?.nomesDigitados, ['Xavier']);

  // Absorvente com bloco próprio NÃO previsto (N/A): a tolerância continua valendo —
  // só bloco próprio PREVISTO torna a exigência estrita.
  const absorventeNA = (attachments: any[]) =>
    rodar({ demandas: so(dem()), blocos: [hotel({ instructor_id: 'A', lodging_mode: 'NA' }), hotel({ block_order: 1 })], alocacoes, medicoes: [med(attachments)] });
  eq('absorvente com bloco N/A + anônimo previsto, sem nota: pendente nele', faltam(absorventeNA([]), 'hospedagem'), ['A']);
  eq('…a nota do 2º titular (sem bloco próprio) resolve', faltam(absorventeNA([arquivo('HOSPEDAGEM', { instructorId: 'B' })]), 'hospedagem'), null);

  // Bloco próprio conta "previsto ou não": quem tem bloco do tipo, mesmo vazio
  // (o que ensureLogisticBlocksForPerson cria), não é candidato a dono do anônimo.
  eq('acompanhante com bloco próprio VAZIO não resolve o anônimo com a nota dele',
    faltam(rodar({
      demandas: so(dem()),
      blocos: [hotel({ instructor_id: 'A', lodging_mode: 'NA' }), hotel({ instructor_id: 'C', lodging_mode: null, block_order: 1 }), hotel({ block_order: 2 })],
      acompanhantes,
      medicoes: [med([arquivo('HOSPEDAGEM', { instructorId: 'C' })])],
    }), 'hospedagem'), ['A']);

  // Candidato não é só titular: acompanhante e participante sem bloco próprio também resolvem.
  eq('acompanhante SEM bloco próprio: a nota dele resolve o anônimo',
    faltam(rodar({ demandas: so(dem()), blocos: [hotel()], acompanhantes, medicoes: [med([arquivo('HOSPEDAGEM', { instructorId: 'C' })])] }), 'hospedagem'), null);
  eq('participante SEM bloco próprio: a nota dele resolve o anônimo',
    faltam(rodar({
      demandas: so(dem({ tipo: 'interna' })),
      blocos: [hotel()],
      participantes: [{ demandId: 'DEM-1', instructorId: 'P' }],
      medicoes: [med([arquivo('HOSPEDAGEM', { instructorId: 'P' })])],
    }), 'hospedagem'), null);

  // A dica vem também do bloco sem dono que se soma à exigência estrita do absorvente.
  const dicaDoAnonimo = rodar({
    demandas: so(dem()),
    blocos: [hotel({ instructor_id: 'A' }), hotel({ block_order: 1, hotel_receipt_urls: ['hotel-receipts/x/nf.pdf'] })],
    acompanhantes,
    medicoes: [med([])],
  });
  check('NF na Logística só no bloco anônimo: dica acesa no absorvente', pessoa(dicaDoAnonimo, 'hospedagem', 'A')?.nfNaLogistica === true);
}

/* ========================================================================== */
console.log('\n[8] Bordas');
/* ========================================================================== */
{
  const semMed = rodar({ demandas: so(dem()), blocos: [hotel()] });
  check('sem medição: pendente e marcada', semMed.hospedagem[0]?.semMedicao === true);
  check('com medição: não marcada', rodar({ demandas: so(dem()), blocos: [hotel()], medicoes: [med([])] }).hospedagem[0]?.semMedicao === false);
  eq('concluída sem bloco e sem linha legada: fora', faltam(rodar({ demandas: so(dem()) }), 'hospedagem'), null);

  // Ninguém no cadastro: '' ("Titular não definido"); qualquer nota da medição resolve.
  const ninguem = (attachments: any[]) =>
    rodar({ demandas: so(dem({ instructorId: undefined, tipo: 'interna' })), blocos: [hotel()], medicoes: [med(attachments)] });
  eq('sem ninguém no cadastro: pendente sem titular', faltam(ninguem([]), 'hospedagem'), ['∅']);
  eq('…papel nulo', pessoa(ninguem([]), 'hospedagem', '')?.papel, null);
  eq('…nota da medição resolve', faltam(ninguem([arquivo('HOSPEDAGEM')]), 'hospedagem'), null);

  // Interna só com participante (sem titular): v1, o dono das notas é ele.
  const soParticipante = (attachments: any[]) =>
    rodar({
      demandas: so(dem({ instructorId: undefined, tipo: 'interna' })),
      blocos: [hotel({ instructor_id: 'P' })],
      participantes: [{ demandId: 'DEM-1', instructorId: 'P' }],
      medicoes: [med(attachments)],
    });
  eq('só participante, sem nota: pendente nele', faltam(soParticipante([]), 'hospedagem'), ['P']);
  eq('só participante: item sem dono é dele (v1)', faltam(soParticipante([arquivo('HOSPEDAGEM')]), 'hospedagem'), null);

  // Interna sem titular com DOIS participantes (v2): quem absorve é o 1º da lista,
  // o mesmo bloco que recebe os itens sem dono na medição. Nunca '' — senão a
  // pendência ficaria sem nenhuma nota capaz de resolvê-la.
  const semTitularV2 = (attachments: any[]) =>
    rodar({
      demandas: so(dem({ instructorId: undefined, tipo: 'interna' })),
      blocos: [hotel({ instructor_id: 'P1', lodging_mode: null }), hotel({ instructor_id: 'P2', lodging_mode: null, block_order: 1 }), hotel({ block_order: 2 })],
      participantes: [{ demandId: 'DEM-1', instructorId: 'P1' }, { demandId: 'DEM-1', instructorId: 'P2' }],
      medicoes: [med(attachments)],
    });
  eq('v2 sem titular, sem nota: pendente no 1º da lista (quem absorve)', faltam(semTitularV2([]), 'hospedagem'), ['P1']);
  eq('v2 sem titular: nota sem dono resolve', faltam(semTitularV2([arquivo('HOSPEDAGEM')]), 'hospedagem'), null);
  eq('v2 sem titular: nota do 1º da lista resolve', faltam(semTitularV2([arquivo('HOSPEDAGEM', { instructorId: 'P1' })]), 'hospedagem'), null);

  // Linha legada de logistic_allocations.
  const legado = [{ demand_id: 'DEM-1', transport_mode: 'CARRO_PROPRIO', lodging_mode: 'PRECISA_HOTEL' }];
  const leg = rodar({ demandas: so(dem()), logisticaLegada: legado });
  eq('cliente sem bloco de hotel + legado Hotel: pendente', faltam(leg, 'hospedagem'), ['A']);
  eq('…origem legado', pessoa(leg, 'hospedagem', 'A')?.origens, ['legado']);
  eq('…legado Carro Próprio não gera locomoção', faltam(leg, 'locomocao'), null);
  eq('interna + legado Hotel: fora (o form de interna não lê a linha)',
    faltam(rodar({ demandas: so(dem({ tipo: 'interna' })), logisticaLegada: legado }), 'hospedagem'), null);
  eq('cliente com bloco de hotel N/A + legado Hotel: o bloco manda',
    faltam(rodar({ demandas: so(dem()), blocos: [hotel({ lodging_mode: 'NA' })], logisticaLegada: legado }), 'hospedagem'), null);
  eq('cliente só com bloco de LOCOMOÇÃO + legado Hotel: hotel vem do legado',
    faltam(rodar({ demandas: so(dem()), blocos: [loco({ transport_mode: 'NA' })], logisticaLegada: legado }), 'hospedagem'), ['A']);
  eq('legado resolvido pela nota do titular',
    faltam(rodar({ demandas: so(dem()), logisticaLegada: legado, medicoes: [med([arquivo('HOSPEDAGEM')])] }), 'hospedagem'), null);

  // Bloco de demanda que não está na lista: ignorado, sem quebrar.
  const orfaoDemanda = rodar({ demandas: so(dem()), blocos: [hotel({ demand_id: 'DEM-999' })] });
  check('bloco de demanda inexistente: ignorado', orfaoDemanda.hospedagem.length === 0);

  // Medição de outra demanda não resolve esta.
  eq('nota de outra demanda não resolve',
    faltam(rodar({ demandas: so(dem()), blocos: [hotel()], medicoes: [med([arquivo('HOSPEDAGEM')], {}, 'DEM-2')] }), 'hospedagem'), ['A']);

  // Duas demandas: cada uma com o seu resultado, na ordem da entrada.
  const duas = rodar({
    demandas: [...so(dem({ id: 'DEM-2' })), ...so(dem())],
    blocos: [hotel(), hotel({ demand_id: 'DEM-2' })],
    medicoes: [med([arquivo('HOSPEDAGEM')], {}, 'DEM-2')],
  });
  eq('duas demandas: só a sem nota aparece', duas.hospedagem.map(p => p.demand.id), ['DEM-1']);
}

/* ========================================================================== */
console.log('\n[9] Pureza');
/* ========================================================================== */
{
  const fonte = fs.readFileSync(path.join(process.cwd(), 'domain/notasFiscaisPendentes.ts'), 'utf8');
  const imports = [...fonte.matchAll(/^import[\s\S]*?from\s+['"]([^'"]+)['"]/gm)].map(m => m[1]);
  check('o módulo só importa de domain/ e de types', imports.length > 0 && imports.every(i => i.startsWith('./') || i === '../types'), imports.join(', '));
  check('nota = temArquivo (mesmo critério do painel)', /import \{ temArquivo \} from '\.\/expenseValueIssues'/.test(fonte));
  check('dono da nota = resolvePersonBlocks (sem cópia da regra)', /resolvePersonBlocks\(/.test(fonte) && !/normalizeMeasurementBlocks\(/.test(fonte));
}

/* ========================================================================== */
console.log('\n[10] Carga: só fetchers paginados existentes, erro propaga');
/* ========================================================================== */
{
  const ler = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
  const semComentarios = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  /** Corpo de `export async function nome` até a próxima declaração exportada. */
  const corpo = (src: string, nome: string) => {
    const i = src.indexOf(`export async function ${nome}(`);
    if (i < 0) return '';
    const j = src.indexOf('\nexport ', i + 1);
    return src.slice(i, j < 0 ? undefined : j);
  };

  const FETCHERS: [arquivo: string, nome: string, desempate: RegExp][] = [
    ['services/measurements.ts', 'fetchMeasurements', /\.order\('created_at'[^)]*\)\s*\.order\('id'/],
    ['services/logistics.ts', 'fetchAllLogisticBlocks', /\.order\('id'/],
    ['services/logisticAllocations.ts', 'fetchLogisticAllocations', /\.order\('demand_id'/],
    ['services/instructorAllocations.ts', 'fetchInstructorAllocations', /\.order\('start_date'[^)]*\)\s*[\s\S]{0,200}\.order\('id'/],
    ['services/demandParticipants.ts', 'fetchDemandParticipants', /\.order\('id'/],
    ['services/companionAllocations.ts', 'fetchCompanionAllocations', /\.order\('id'/],
  ];

  const loader = semComentarios(ler('services/notasFiscaisData.ts'));
  const lido = corpo(loader, 'loadNotasFiscaisData');
  check('loadNotasFiscaisData existe', lido.length > 0);
  check('carga sem query nova (não fala com o supabase direto)', !/supabase|\.from\(/.test(loader));
  check('carga sem catch: o erro chega à tela', !/\bcatch\b|\.catch\(|\btry\b/.test(loader));
  check('carga num Promise.all (rejeita na primeira falha)', /await Promise\.all\(\[/.test(lido));
  check('carga não devolve lista vazia de fallback', !/\?\?\s*\[\]|\|\|\s*\[\]/.test(lido.replace(/Array\.isArray\(r\.attachments\) \? r\.attachments : \[\]/, '')));

  for (const [arquivo, nome, desempate] of FETCHERS) {
    check(`carga chama ${nome}`, new RegExp(`\\b${nome}\\(\\)`).test(lido));
    const f = corpo(semComentarios(ler(arquivo)), nome);
    check(`${nome}: paginado (fetchAllPaginated)`, /fetchAllPaginated</.test(f));
    check(`${nome}: ordem estável`, desempate.test(f));
    check(`${nome}: falha não vira lista vazia`, !/catch[\s\S]*?return\s*\[\]/.test(f) && (!/\bcatch\b/.test(f) || /catch[\s\S]*?throw /.test(f)));
  }
}

/* ========================================================================== */
console.log('\n[11] Texto do card');
/* ========================================================================== */
{
  const nomes = new Map([['A', 'Ana Souza'], ['B', 'Bruno Reis'], ['C', 'Caio Lima'], ['P', 'Paulo Lima']]);
  const nomeDe = (id: string) => nomes.get(id);
  const resumo = (r: NotasFiscaisPendentes<any>, secao: 'hospedagem' | 'locomocao' = 'hospedagem') => {
    const p = r[secao].find(x => x.demand.id === 'DEM-1');
    return p ? resumoNotaFiscal(p, nomeDe) : null;
  };

  eq('titular só, com medição e sem NF na Logística: só o nome, sem dica',
    resumo(rodar({ demandas: so(dem()), blocos: [hotel()], medicoes: [med([])] })), { semNota: 'Sem nota: Ana Souza', dicas: [] });

  const acompanhantes = [{ demandId: 'DEM-1', instructorId: 'C' }];
  eq('acompanhante sai com o papel; titular só com o nome',
    resumo(rodar({ demandas: so(dem()), blocos: [hotel({ instructor_id: 'A' }), hotel({ instructor_id: 'C' })], acompanhantes, medicoes: [med([])] }))?.semNota,
    'Sem nota: Ana Souza, Caio Lima (acompanhante)');
  eq('participante sai com o papel',
    resumo(rodar({ demandas: so(dem({ tipo: 'interna' })), blocos: [loco({ instructor_id: 'P' })], participantes: [{ demandId: 'DEM-1', instructorId: 'P' }], medicoes: [med([])] }), 'locomocao')?.semNota,
    'Sem nota: Paulo Lima (participante)');

  const alocacoes = [
    { id: 'AL-1', demandId: 'DEM-1', instructorId: 'A', startDate: '2026-11-23', endDate: '2026-11-23' },
    { id: 'AL-2', demandId: 'DEM-1', instructorId: 'B', startDate: '2026-11-24', endDate: '2026-11-24' },
  ];
  eq('dois titulares (dividida, cada um com bloco): só os nomes',
    resumo(rodar({ demandas: so(dem()), blocos: [hotel({ instructor_id: 'A' }), hotel({ instructor_id: 'B' })], alocacoes, medicoes: [med([])] }))?.semNota,
    'Sem nota: Ana Souza, Bruno Reis');

  eq('ninguém no cadastro: "Titular não definido"',
    resumo(rodar({ demandas: so(dem({ instructorId: undefined, tipo: 'interna' })), blocos: [hotel()], medicoes: [med([])] }))?.semNota,
    `Sem nota: ${ROTULO_SEM_TITULAR}`);
  eq('id fora do cadastro de instrutores: rótulo neutro, nunca o id',
    resumo(rodar({ demandas: so(dem({ instructorId: 'Z' })), blocos: [hotel()], medicoes: [med([])] }))?.semNota,
    `Sem nota: ${ROTULO_INSTRUTOR_DESCONHECIDO}`);

  eq('sem medição: dica "Medição não aberta"',
    resumo(rodar({ demandas: so(dem()), blocos: [hotel()] }))?.dicas, [DICA_SEM_MEDICAO]);
  eq('NF só na Logística: a dica do pedido, com o texto exato',
    resumo(rodar({ demandas: so(dem()), blocos: [hotel({ hotel_receipt_urls: ['x.pdf'] })], medicoes: [med([])] }))?.dicas,
    ['NF anexada na Logística, anexe na Medição']);
  eq('nome digitado em bloco sem dono: dica, não pessoa',
    resumo(rodar({ demandas: so(dem()), blocos: [hotel({ instructor_id: 'A' }), hotel({ instructor_name: 'Caio Digitado' })], acompanhantes, medicoes: [med([arquivo('HOSPEDAGEM', { instructorId: 'C' })])] })),
    { semNota: 'Sem nota: Ana Souza', dicas: ['Bloco de logística sem dono: Caio Digitado'] });
  eq('ordem das dicas: medição, NF na Logística, bloco sem dono',
    resumo(rodar({ demandas: so(dem()), blocos: [hotel({ instructor_id: 'A', hotel_receipt_urls: ['x.pdf'] }), hotel({ instructor_name: 'Fulano' })], acompanhantes }))?.dicas,
    [DICA_SEM_MEDICAO, DICA_NF_SO_NA_LOGISTICA, 'Bloco de logística sem dono: Fulano']);
}

console.log(falhas === 0 ? '\n✅ SMOKE NOTAS FISCAIS: OK' : `\n❌ SMOKE NOTAS FISCAIS: ${falhas} falha(s)`);
process.exit(falhas === 0 ? 0 : 1);
