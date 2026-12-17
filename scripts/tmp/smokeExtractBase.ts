/**
 * Teste da extração descartável, sem banco: fixtures no formato das linhas do
 * Supabase e valores esperados calculados À MÃO (não pelas funções testadas).
 *
 *   node scripts/tmp/runExtractBase.cjs --teste
 */
import {
  AGORA_RELATORIO,
  comAgoraFixo,
  conferir,
  csvBase,
  csvInstrutores,
  mapearOrigem,
  montarBase,
  type LinhasDoBanco,
  type Referencia,
} from './extractBaseCore';

let falhas = 0;
const checkEq = (nome: string, obtido: unknown, esperado: unknown) => {
  const a = JSON.stringify(obtido);
  const b = JSON.stringify(esperado);
  if (a === b) console.log(`  ok  ${nome}`);
  else {
    falhas += 1;
    console.log(`  FALHA  ${nome}\n     obtido:   ${a}\n     esperado: ${b}`);
  }
};

const dem = (n: number, extra: Record<string, unknown>) => ({
  id: `DEM-${n}`,
  number: n,
  tipo: 'cliente',
  company_id: 'E1',
  training_id: 'T8',
  region_id: '1',
  status: 'NOVA',
  modality: 'PRESENCIAL',
  date_mode: 'CONTINUO',
  specific_dates: null,
  training_local: 'Brucutu',
  demand_state: 'MG',
  corredor: 'Corredor A',
  instructor_id: null,
  cancel_reason: null,
  ...extra,
});
const aloc = (demand_id: string, instructor_id: string, start_date: string, end_date: string) => ({
  id: `${demand_id}-${instructor_id}`, demand_id, instructor_id, start_date, end_date,
});

const banco: LinhasDoBanco = {
  regioes: ['Nordeste', 'Norte', 'Sudeste'],
  companyRows: [{ id: 'E1', name: 'Vale; Mina' }],
  trainingRows: [
    { id: 'T8', name: 'NR-10', hours: 8, practical_hours: null, modality: 'PRESENCIAL' },
    { id: 'T16', name: 'NR-35', hours: 16, practical_hours: null, modality: 'PRESENCIAL' },
    { id: 'TH', name: 'Híbrido 40', hours: 40, practical_hours: 8, modality: 'HIBRIDO' },
    { id: 'TE', name: 'EAD 10', hours: 10, practical_hours: null, modality: 'ONLINE' },
  ],
  instructorRows: [
    { id: 'A', full_name: 'Ana Titular', is_active: true, cpf: '11122233344', email: 'ana@x.com' },
    { id: 'B', full_name: 'Bia Split', is_active: true, cpf: '55566677788' },
    { id: 'C', full_name: 'Caio Inativo', is_active: false, cpf: '99900011122' },
    { id: 'F', full_name: 'Fabi Acompanha', is_active: true },
  ],
  demandRows: [
    // Jul: simples, com acompanhante.
    dem(1, { start_date: '2026-07-10', end_date: '2026-07-10', instructor_id: 'A' }),
    // Jul: cancelada conta em Total de Horas e não em Horas Concluídas.
    dem(2, { training_id: 'T16', region_id: '2', status: 'CANCELADA', cancel_reason: 'no show', start_date: '2026-07-15', end_date: '2026-07-16', instructor_id: 'A' }),
    // Jul/Ago: cruza o mês, split A/B em 4 dias.
    dem(3, { training_id: 'T16', start_date: '2026-07-30', end_date: '2026-08-02', instructor_id: 'A' }),
    // Ago: híbrida, vale a prática (8h) e não a carga total (40h).
    dem(4, { training_id: 'TH', region_id: '2', modality: 'HIBRIDO', start_date: '2026-08-10', end_date: '2026-08-14', instructor_id: 'B' }),
    // Set: override medido (6h) e instrutor inativo.
    dem(5, { start_date: '2026-09-01', end_date: '2026-09-01', instructor_id: 'C' }),
    // Set/Out: dias específicos nos dois formatos da coluna text[].
    dem(6, {
      region_id: '3', date_mode: 'DIAS_ESPECIFICOS', instructor_id: 'A',
      specific_dates: ['{"data":"2026-09-30","horarioInicio":"08:00","horarioFim":"12:00"}', '2026-10-01'],
      start_date: '2026-09-30T08:00', end_date: '2026-10-01T12:00',
    }),
    // Out: concluída sem alocação (EAD): conta como concluída, 0h.
    dem(7, { training_id: 'TE', region_id: '3', modality: 'ONLINE', start_date: '2026-10-05', end_date: '2026-10-06' }),
    // Nov: interna fica fora de tudo.
    dem(8, { tipo: 'interna', training_id: null, company_id: null, horas_previstas: 20, start_date: '2026-11-02', end_date: '2026-11-02', instructor_id: 'A' }),
    // Nov: terminou antes de 10:52 do dia 06.
    dem(9, { start_date: '2026-11-06T06:00:00-03:00', end_date: '2026-11-06T10:00:00-03:00', instructor_id: 'A' }),
    // Nov: termina depois de 10:52 do dia 06.
    dem(10, { start_date: '2026-11-06T08:00:00-03:00', end_date: '2026-11-06T17:00:00-03:00', instructor_id: 'B' }),
    // Dez: futura, sem instrutor, local nulo vira 'N/A' e dá PENDENTE.
    dem(11, { region_id: '2', training_local: null, start_date: '2026-12-10', end_date: '2026-12-10' }),
    // Set: split em terços (1 dia + 2 dias de 3).
    dem(12, { start_date: '2026-09-10', end_date: '2026-09-12', instructor_id: 'A' }),
    // Nov/Dez: aberta, cruza o mês, split A (2 dias) / B (1 dia).
    dem(13, { start_date: '2026-11-29', end_date: '2026-12-01', instructor_id: 'A' }),
    // Dez: híbrida aberta: previsão pela prática (8h); proporcional pela carga (40h).
    dem(14, { training_id: 'TH', region_id: '2', modality: 'HIBRIDO', start_date: '2026-12-14', end_date: '2026-12-18', instructor_id: 'B' }),
    // Dez: aberta com carga medida: previsão 5h; proporcional segue a nominal (8h).
    dem(15, { start_date: '2026-12-20', end_date: '2026-12-20', instructor_id: 'A' }),
    // Dez: instructor_id sem linha em instructor_allocations: fora da previsão.
    dem(16, { start_date: '2026-12-22', end_date: '2026-12-22', instructor_id: 'A' }),
    // Dez: datas invertidas: conta no mês, mas não tem dia nenhum para proporcionar.
    dem(17, { start_date: '2026-12-25', end_date: '2026-12-24' }),
  ],
  allocationRows: [
    aloc('DEM-1', 'A', '2026-07-10', '2026-07-10'),
    aloc('DEM-2', 'A', '2026-07-15', '2026-07-16'),
    aloc('DEM-3', 'A', '2026-07-30', '2026-07-31'),
    aloc('DEM-3', 'B', '2026-08-01', '2026-08-02'),
    aloc('DEM-4', 'B', '2026-08-14', '2026-08-14'),
    aloc('DEM-5', 'C', '2026-09-01', '2026-09-01'),
    aloc('DEM-6', 'A', '2026-09-30', '2026-10-01'),
    aloc('DEM-8', 'A', '2026-11-02', '2026-11-02'),
    aloc('DEM-9', 'A', '2026-11-06', '2026-11-06'),
    aloc('DEM-10', 'B', '2026-11-06', '2026-11-06'),
    aloc('DEM-12', 'A', '2026-09-10', '2026-09-10'),
    aloc('DEM-12', 'B', '2026-09-11', '2026-09-12'),
    aloc('DEM-13', 'A', '2026-11-29', '2026-11-30'),
    aloc('DEM-13', 'B', '2026-12-01', '2026-12-01'),
    aloc('DEM-14', 'B', '2026-12-18', '2026-12-18'),
    aloc('DEM-15', 'A', '2026-12-20', '2026-12-20'),
  ],
  companionRows: [
    { id: 'c1', demand_id: 'DEM-1', instructor_id: 'F', start_date: '2026-07-10', end_date: '2026-07-10' },
  ],
  measurementRows: [
    { id: 'M5', demand_id: 'DEM-5', status: 'CONCLUIDA', expenses: { classHours: 6, hourRate: 123, lunch: '99' }, attachments: [{ value: '500' }], other_expenses: [] },
    { id: 'M15', demand_id: 'DEM-15', status: 'NAO_INICIADA', expenses: { classHours: 5 }, attachments: [], other_expenses: [] },
  ],
};

const REF_FIXTURE: Referencia = {
  meses: {
    '2026-07': { demandas: 3, totalHoras: 40, concluidas: 2, horasConcluidas: 16, canceladas: 1 },
    '2026-08': { demandas: 2, totalHoras: 56, concluidas: 2, horasConcluidas: 16, canceladas: 0 },
    '2026-09': { demandas: 3, totalHoras: 24, concluidas: 3, horasConcluidas: 18, canceladas: 0 },
    '2026-10': { demandas: 2, totalHoras: 18, concluidas: 2, horasConcluidas: 4, canceladas: 0 },
    '2026-11': { demandas: 3, totalHoras: 24, concluidas: 1, horasConcluidas: 8, canceladas: 0 },
    '2026-12': { demandas: 6, totalHoras: 80, concluidas: 0, horasConcluidas: 0, canceladas: 0 },
  },
  regioes: {
    Sudeste: [2, 1, 2, 0, 3, 4],
    Norte: [1, 1, 0, 0, 0, 2],
    Nordeste: [0, 0, 1, 2, 0, 0],
  },
  // A: 8 (DEM-1) + 8 (DEM-3) = 16 em julho.
  amostra: { mes: '2026-07', horas: { 'Ana Titular': 16 } },
};

const dados = mapearOrigem(banco);
const dataReal = Date;
const ext = comAgoraFixo(AGORA_RELATORIO, () => montarBase(dados));

console.log('\n[1] Conferência contra os valores calculados à mão');
checkEq('nenhuma divergência (meses, regiões, amostra, coerência dos CSVs)', conferir(ext, REF_FIXTURE), []);
checkEq('Date global restaurado depois da conta', Date === dataReal, true);

console.log('\n[2] A conferência acusa diferença de verdade');
const refErrada: Referencia = JSON.parse(JSON.stringify(REF_FIXTURE));
refErrada.meses['2026-07'].horasConcluidas = 17;
refErrada.regioes.Norte[0] = 9;
refErrada.amostra.horas['Ana Titular'] = 15;
checkEq('três divergências, com valor obtido e do relatório', conferir(ext, refErrada), [
  '2026-07 · horas concluídas: obtido 16, relatório 17',
  '2026-07 · região Norte: obtido 1, relatório 9',
  '2026-07 · Ana Titular: obtido 16h, relatório 15h',
]);

console.log('\n[3] Regras linha a linha');
const baseDe = (numero: string, mes: string) => ext.base.find(l => l.numero === numero && l.mes_ref === mes);
checkEq('DEM-2 cancelada: 16h no total, 0h concluídas, No-Show normalizado', [baseDe('DEM-2', '2026-07')?.horas_dashboard, baseDe('DEM-2', '2026-07')?.horas_concluidas_dashboard, baseDe('DEM-2', '2026-07')?.cancelada_no_show], [16, 0, 's']);
checkEq('DEM-3 cruza o mês: nominal cheia nos dois, concluída recortada', [baseDe('DEM-3', '2026-07')?.horas_dashboard, baseDe('DEM-3', '2026-07')?.horas_concluidas_dashboard, baseDe('DEM-3', '2026-08')?.horas_dashboard, baseDe('DEM-3', '2026-08')?.horas_concluidas_dashboard], [16, 8, 16, 8]);
checkEq('DEM-4 híbrida: 40h no total, 8h práticas em concluídas', [baseDe('DEM-4', '2026-08')?.horas_dashboard, baseDe('DEM-4', '2026-08')?.horas_concluidas_dashboard], [40, 8]);
checkEq('DEM-5 override medido: 8h no total, 6h em concluídas', [baseDe('DEM-5', '2026-09')?.horas_dashboard, baseDe('DEM-5', '2026-09')?.horas_concluidas_dashboard], [8, 6]);
checkEq('DEM-6 dias específicos em setembro e outubro', [baseDe('DEM-6', '2026-09')?.horas_concluidas_dashboard, baseDe('DEM-6', '2026-10')?.horas_concluidas_dashboard], [4, 4]);
checkEq('DEM-7 concluída sem alocação: 0h', [baseDe('DEM-7', '2026-10')?.status, baseDe('DEM-7', '2026-10')?.horas_concluidas_dashboard], ['CONCLUIDA', 0]);
checkEq('DEM-8 interna fora das duas saídas', [ext.base.some(l => l.numero === 'DEM-8'), ext.instrutores.some(l => l.numero === 'DEM-8')], [false, false]);
checkEq('DEM-9 / DEM-10: o relógio de 10:52 separa concluída de em andamento', [baseDe('DEM-9', '2026-11')?.status, baseDe('DEM-10', '2026-11')?.status], ['CONCLUIDA', 'EM_ANDAMENTO']);
checkEq('DEM-11: local nulo vira N/A e dá PENDENTE', [baseDe('DEM-11', '2026-12')?.status, baseDe('DEM-11', '2026-12')?.local], ['PENDENTE', 'N/A']);
checkEq('DEM-3: titulares juntos com " + "', baseDe('DEM-3', '2026-07')?.instrutores_titulares, 'Ana Titular + Bia Split');
checkEq('Leitura: horas de canceladas e concluídas com 0h', [ext.resumos[0].horasCanceladas, ext.resumos[3].concluidasSemHoras], [16, 1]);
checkEq('Leitura: DEM-3, DEM-6 e DEM-13 repetem horas ao somar os meses', ext.emVariosMeses, { demandas: 3, horasRepetidas: 32 });
checkEq('Ranking só com ATIVO: Caio soma no KPI, fica fora do ranking', [ext.resumos[2].horasPorInstrutorAtivo.has('Caio Inativo'), ext.resumos[2].horasInativos], [false, 6]);

console.log('\n[4] Saída por pessoa');
const pessoas = ext.instrutores.map(l => `${l.mes_ref} ${l.numero} ${l.instrutor} ${l.papel} ${l.horas} ${l.instrutor_ativo} prev=${l.horas_previstas_rateio ?? 'vazio'}`);
checkEq('linhas exatas (split só no mês da pessoa; acompanhante e não concluída com 0h)', pessoas, [
  '2026-07 DEM-1 Ana Titular titular 8 s prev=vazio',
  '2026-07 DEM-1 Fabi Acompanha acompanhante 0 s prev=vazio',
  '2026-07 DEM-2 Ana Titular titular 0 s prev=vazio',
  '2026-07 DEM-3 Ana Titular titular 8 s prev=vazio',
  '2026-08 DEM-3 Bia Split titular 8 s prev=vazio',
  '2026-08 DEM-4 Bia Split titular 8 s prev=vazio',
  '2026-09 DEM-5 Caio Inativo titular 6 n prev=vazio',
  '2026-09 DEM-6 Ana Titular titular 4 s prev=vazio',
  '2026-09 DEM-12 Ana Titular titular 2.6667 s prev=vazio',
  '2026-09 DEM-12 Bia Split titular 5.3333 s prev=vazio',
  '2026-10 DEM-6 Ana Titular titular 4 s prev=vazio',
  '2026-11 DEM-9 Ana Titular titular 8 s prev=vazio',
  '2026-11 DEM-10 Bia Split titular 0 s prev=8',
  '2026-11 DEM-13 Ana Titular titular 0 s prev=5.3333',
  '2026-12 DEM-13 Bia Split titular 0 s prev=2.6667',
  '2026-12 DEM-14 Bia Split titular 0 s prev=8',
  '2026-12 DEM-15 Ana Titular titular 0 s prev=5',
  '2026-12 DEM-16 Ana Titular titular 0 s prev=vazio',
]);

console.log('\n[5] CSV');
const cBase = csvBase(ext.base);
const cPessoas = csvInstrutores(ext.instrutores);
checkEq('colunas da saída 1, na ordem pedida',
  cBase.replace('﻿', '').split('\r\n')[0],
  'mes_ref;numero;status;tipo;empresa;treinamento;modalidade;carga_horaria_treinamento;horas_dashboard;horas_concluidas_dashboard;regiao;uf;corredor;local;instrutores_titulares;data_inicio;data_fim;cancelada_no_show;horas_proporcionais_mes');
checkEq('colunas da saída 2 (instrutor_ativo e previsão no fim)',
  cPessoas.replace('﻿', '').split('\r\n')[0],
  'mes_ref;numero;instrutor;papel;horas;status;treinamento;regiao;instrutor_ativo;horas_previstas_rateio');
checkEq('BOM para o Excel pt-BR', [cBase.charCodeAt(0), cPessoas.charCodeAt(0)], [0xfeff, 0xfeff]);
checkEq('linha completa, com ; escapado e data dd/mm/aaaa',
  cBase.split('\r\n').find(l => l.includes('DEM-3;') && l.startsWith('2026-08')),
  '2026-08;DEM-3;CONCLUIDA;cliente;"Vale; Mina";NR-35;Presencial;16;16;8;Sudeste;MG;Corredor A;Brucutu;Ana Titular + Bia Split;30/07/2026;02/08/2026;n;8');
checkEq('decimal com vírgula', cPessoas.includes(';2,6667;'), true);
checkEq('coluna nova com decimal, e em branco quando não se aplica', [
  cBase.split('\r\n').find(l => l.startsWith('2026-11;DEM-13;'))?.endsWith(';n;5,3333'),
  cBase.split('\r\n').find(l => l.startsWith('2026-12;DEM-17;'))?.endsWith(';n;'),
  cPessoas.split('\r\n').find(l => l.startsWith('2026-11;DEM-13;'))?.endsWith(';s;5,3333'),
  cPessoas.split('\r\n').find(l => l.startsWith('2026-07;DEM-1;Ana'))?.endsWith(';s;'),
], [true, true, true, true]);
const tudo = cBase + cPessoas;
checkEq('sem CPF, e-mail, tarifa ou valor de medição',
  ['11122233344', '55566677788', '99900011122', 'ana@x.com', '123', '500'].filter(s => tudo.includes(s)), []);

console.log('\n[6] horas_proporcionais_mes');
const prop = (numero: string, mes: string) => baseDe(numero, mes)?.horas_proporcionais_mes;
checkEq('DEM-3, 16h em 4 dias: 2 em julho e 2 em agosto; horas_dashboard segue 16 nos dois',
  [prop('DEM-3', '2026-07'), prop('DEM-3', '2026-08'), baseDe('DEM-3', '2026-07')?.horas_dashboard, baseDe('DEM-3', '2026-08')?.horas_dashboard], [8, 8, 16, 16]);
checkEq('DEM-13, 8h em 3 dias: 2/3 em novembro e 1/3 em dezembro', [prop('DEM-13', '2026-11'), prop('DEM-13', '2026-12')], [5.3333, 2.6667]);
checkEq('DEM-6 em dias específicos: 1 de 2 em cada mês', [prop('DEM-6', '2026-09'), prop('DEM-6', '2026-10')], [4, 4]);
checkEq('DEM-4 híbrida inteira em agosto: carga nominal, não a prática', prop('DEM-4', '2026-08'), 40);
checkEq('DEM-15 usa a nominal, não a carga medida', prop('DEM-15', '2026-12'), 8);
checkEq('DEM-2 cancelada mantém a carga (o filtro por status é de quem usa)', prop('DEM-2', '2026-07'), 16);
checkEq('DEM-17 sem dias válidos fica em branco e é contada', [prop('DEM-17', '2026-12'), ext.resumos[5].semDias], [null, 1]);
const somaBase = (f: (l: (typeof ext.base)[number]) => number) => ext.base.reduce((a, l) => a + f(l), 0);
// Cargas das 15 demandas de cliente com dias válidos: 8+16+16+40+8+8+10+8+8+8+8+8+40+8+8 = 202.
checkEq('semestre: Σ proporcional = 202, cada demanda uma vez', Math.round(somaBase(l => l.horas_proporcionais_mes ?? 0) * 100) / 100, 202);
// 242 = 202 + 32 repetidas por cruzar mês + 8 da DEM-17, que não tem dias.
checkEq('semestre: Σ horas_dashboard = 242, repete quem cruza mês', somaBase(l => l.horas_dashboard), 242);

console.log('\n[7] horas_previstas_rateio');
const pessoa = (numero: string, mes: string, instrutor: string) =>
  ext.instrutores.find(l => l.numero === numero && l.mes_ref === mes && l.instrutor === instrutor);
checkEq('DEM-13 aberta: split recortado por mês fecha a carga',
  [pessoa('DEM-13', '2026-11', 'Ana Titular')?.horas_previstas_rateio, pessoa('DEM-13', '2026-12', 'Bia Split')?.horas_previstas_rateio], [5.3333, 2.6667]);
checkEq('DEM-14 híbrida aberta: prática (8h), não a carga total (40h)', pessoa('DEM-14', '2026-12', 'Bia Split')?.horas_previstas_rateio, 8);
checkEq('DEM-15 aberta com carga medida: 5h', pessoa('DEM-15', '2026-12', 'Ana Titular')?.horas_previstas_rateio, 5);
checkEq('DEM-10 em andamento às 10:52 entra na previsão', pessoa('DEM-10', '2026-11', 'Bia Split')?.horas_previstas_rateio, 8);
checkEq('concluída, cancelada e acompanhante ficam em branco', [
  pessoa('DEM-1', '2026-07', 'Ana Titular')?.horas_previstas_rateio,
  pessoa('DEM-2', '2026-07', 'Ana Titular')?.horas_previstas_rateio,
  pessoa('DEM-1', '2026-07', 'Fabi Acompanha')?.horas_previstas_rateio,
], [null, null, null]);
checkEq('DEM-16 sem instructor_allocations: linha existe, previsão em branco', pessoa('DEM-16', '2026-12', 'Ana Titular')?.horas_previstas_rateio, null);
checkEq('realizado e previsto nunca na mesma linha (dá para somar as duas colunas)',
  ext.instrutores.filter(l => l.horas > 0 && l.horas_previstas_rateio !== null).length, 0);
checkEq('Resumo: previstas por mês', ext.resumos.map(r => Math.round(r.horasPrevistas * 10000) / 10000), [0, 0, 0, 0, 13.3333, 15.6667]);
// Dezembro: DEM-11 (sem instrutor), DEM-16 (sem alocação) e DEM-17 (sem dias), 8h cada.
checkEq('Resumo: abertas fora da previsão, com a carga delas',
  [ext.resumos[4].abertasSemPrevisao, ext.resumos[5].abertasSemPrevisao, ext.resumos[5].horasAbertasSemPrevisao], [0, 3, 24]);

console.log('\n[8] As colunas novas ficam fora da conferência');
const adulterada = {
  ...ext,
  base: ext.base.map(l => ({ ...l, horas_proporcionais_mes: 999 })),
  instrutores: ext.instrutores.map(l => ({ ...l, horas_previstas_rateio: 999 })),
  resumos: ext.resumos.map(r => ({ ...r, horasProporcionais: 999, horasPrevistas: 999, abertasSemPrevisao: 999, semDias: 999 })),
};
checkEq('adulterar só as colunas novas não muda a conferência', conferir(adulterada, REF_FIXTURE), []);

console.log(falhas === 0 ? '\nSMOKE EXTRAÇÃO: OK\n' : `\nSMOKE EXTRAÇÃO: ${falhas} falha(s)\n`);
process.exit(falhas === 0 ? 0 : 1);
