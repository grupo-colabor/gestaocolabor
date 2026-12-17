/**
 * SMOKE — Medição v2: blocos por pessoa e override de horas
 *
 * Rodar com:  npm run smoke:medicao-blocos
 *
 * A F2 faz o participante de demanda interna gerar pagamento. O risco todo está
 * em duas propriedades, e este arquivo existe para prendê-las:
 *
 *   [A] SOMA DOS BLOCOS = TOTAL DA MEDIÇÃO. Os blocos são uma PARTIÇÃO dos
 *       mesmos `attachments`, indexada por um campo opcional cujo ausente cai
 *       no titular. Se algum item escapar da partição, o painel passa a mostrar
 *       um total que não fecha com a soma das seções — e ninguém confere isso a
 *       olho numa medição com 3 pessoas.
 *
 *   [B] `horas` AUSENTE ≠ ZERO. O default (`horas_previstas`) é de UI: aparece
 *       como placeholder e só vira valor gravado quando alguém digita. Gravar
 *       com avidez faria toda interna com bloco trocar rateio por
 *       horas-por-pessoa no dia do deploy — uma interna de 16h dividida entre 2
 *       instrutores saltaria para 32h. E um `?? 0` no lugar do fallback zera
 *       pagamento em silêncio. O bloco [5] exige que as duas versões erradas
 *       falhem.
 *
 * Padrão da casa: as implementações ANTIGA/ERRADA estão reproduzidas aqui e o
 * smoke exige que elas divirjam — sem isso o teste ficaria verde sobre qualquer
 * coisa (ver smokeLocalOnline.ts e smokeDatasDemanda.ts).
 *
 * Sai com código 1 se qualquer asserção falhar.
 */
import {
  normalizeMeasurementBlocks,
  blockHoraAula,
  blockPanelHours,
  blockExpenseBreakdown,
  computeMeasurementTotals,
  computePanelExpenseBreakdown,
  countTitulares,
  aggregateMeasurements,
  isNaoReembolsavel,
  isPagoPeloInstrutor,
  type TotalizableMeasurement,
} from '../domain/measurementTotals';
import { resolvePersonBlocks, horasRateioPorTitular } from '../domain/measurementPersonBlocks';
import { resolveMeasurementPeople } from '../domain/measurementPeople';
import { applyHybridBlankHours, buildCompanionRowsWithoutHours, isHibridaParaPagamento, reembolsoDaPessoa } from '../domain/paymentRows';
import { compareExcelWithExport, ORIGEM_ACOMPANHANTE_SEM_HORAS, ORIGEM_HIBRIDA_SEM_HORAS } from './reconcileExportacoesCore';
import {
  applyMeasurementOverrides,
  companionDefaultHours,
  companionDaysFromRows,
  type HoursRowLike,
} from '../domain/measurementOverrides';
import { isHybridModality } from '../domain/modalityRules';
import { computeInstructorHoursByDemand, rateioDaDemanda } from '../domain/instructorHours';
import fs from 'fs';
import path from 'path';

const ler = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

let falhas = 0;

function check(nome: string, condicao: boolean, detalhe = '') {
  if (condicao) {
    console.log(`  ok    ${nome}`);
  } else {
    falhas++;
    console.log(`  FALHA ${nome}${detalhe ? ` — ${detalhe}` : ''}`);
  }
}

const eq = (nome: string, atual: unknown, esperado: unknown) =>
  check(
    nome,
    Object.is(atual, esperado),
    `esperado ${JSON.stringify(esperado)}, veio ${JSON.stringify(atual)}`
  );

const soma = (ns: number[]) => ns.reduce((a, b) => a + b, 0);

/* ────────────────────────────────────────────────────────────────────────────
 * Fixtures
 * ────────────────────────────────────────────────────────────────────────── */
const TITULAR = 'INS-T';
const P2 = 'INS-2';
const P3 = 'INS-3';

/** Medição v1 — como TODA medição gravada até hoje. */
const V1: TotalizableMeasurement = {
  expenses: { classHours: 16, hourRate: 100 },
  otherExpenses: [{ id: 'O1' }],
  attachments: [
    { category: 'HOSPEDAGEM', value: 300 },
    { category: 'LOCOMOCAO', value: 120 },
    { category: 'ALMOCO', value: 45 },
    { category: 'OUTROS', value: 30, otherId: 'O1' },
  ],
};

/** Medição v2 — três pessoas, itens com dono. */
const V2: TotalizableMeasurement = {
  expenses: {
    classHours: 16,
    hourRate: 100,
    participantes: [
      { instructorId: TITULAR, papel: 'TITULAR', horas: 16, valorHH: 100 },
      { instructorId: P2, papel: 'PARTICIPANTE', horas: 8, valorHH: 90 },
      // sem `horas`: é o caso que o fallback resolve
      { instructorId: P3, papel: 'PARTICIPANTE', valorHH: 80 },
    ],
  },
  otherExpenses: [{ id: 'O1' }],
  attachments: [
    { category: 'HOSPEDAGEM', value: 300 },                       // sem dono -> titular
    { category: 'LOCOMOCAO', value: 120, instructorId: TITULAR },
    { category: 'ALMOCO', value: 45, instructorId: P2 },
    { category: 'HOSPEDAGEM', value: 280, instructorId: P2 },
    { category: 'OUTROS', value: 30, otherId: 'O1', instructorId: P3 },
  ],
};

/* ────────────────────────────────────────────────────────────────────────────
 * [1] SOMA DOS BLOCOS = TOTAL DA MEDIÇÃO
 * ────────────────────────────────────────────────────────────────────────── */
console.log('\n[1] Partição: a soma dos blocos fecha com o total');
{
  const blocos = normalizeMeasurementBlocks(V2, TITULAR);
  eq('três blocos', blocos.length, 3);

  const totalMedicao = computePanelExpenseBreakdown(V2).total;
  const somaBlocos = soma(blocos.map(b => blockExpenseBreakdown(V2, b).total));
  eq('Σ despesas dos blocos = total da medição', somaBlocos, totalMedicao);
  eq('e o número é o esperado', totalMedicao, 300 + 120 + 45 + 280 + 30);

  // Nenhum item pode aparecer em dois blocos nem sumir.
  eq(
    'os itens são particionados, sem repetir nem perder',
    soma(blocos.map(b => b.attachments.length)),
    (V2.attachments ?? []).length
  );

  const SEM_DEFAULT = { demandDefaultHours: 0 };   // aqui o que se mede e so o informado
  const horaAulaMedicao = soma(blocos.map(b => blockHoraAula(b, SEM_DEFAULT)));
  eq('Σ hora/aula dos blocos', horaAulaMedicao, 16 * 100 + 8 * 90);
  check('o bloco sem horas não inventa valor', blockHoraAula(blocos[2], SEM_DEFAULT) === 0);

  // --- item com dono DESCONHECIDO (participante removido depois do lançamento)
  const comOrfaoDeDono: TotalizableMeasurement = {
    ...V2,
    attachments: [...(V2.attachments ?? []), { category: 'JANTAR', value: 60, instructorId: 'INS-QUE-SAIU' }],
  };
  const blocosOrfao = normalizeMeasurementBlocks(comOrfaoDeDono, TITULAR);
  eq(
    'item de dono desconhecido cai no titular, não evapora',
    soma(blocosOrfao.map(b => blockExpenseBreakdown(comOrfaoDeDono, b).total)),
    computePanelExpenseBreakdown(comOrfaoDeDono).total
  );
  check(
    'e é o bloco titular que o recebe',
    blocosOrfao[0].attachments.some(a => a.instructorId === 'INS-QUE-SAIU')
  );

  // --- órfão de OUTROS (aponta para linha de other_expenses apagada) ---
  // Fica fora do total, como já ficava — mas a exclusão tem de valer igual nos
  // dois lados, senão a soma dos blocos deixa de bater.
  const comOrfaoDeOutros: TotalizableMeasurement = {
    ...V2,
    attachments: [...(V2.attachments ?? []), { category: 'OUTROS', value: 999, otherId: 'APAGADO', instructorId: P2 }],
  };
  const blocosOO = normalizeMeasurementBlocks(comOrfaoDeOutros, TITULAR);
  eq(
    'órfão de OUTROS fica fora dos dois lados',
    soma(blocosOO.map(b => blockExpenseBreakdown(comOrfaoDeOutros, b).total)),
    computePanelExpenseBreakdown(comOrfaoDeOutros).total
  );
  check('e continua contado como órfão', computePanelExpenseBreakdown(comOrfaoDeOutros).itensOrfaos === 1);
}

/* ────────────────────────────────────────────────────────────────────────────
 * [2] COMPATIBILIDADE v1 — regressão ancorada
 * ────────────────────────────────────────────────────────────────────────── */
console.log('\n[2] Medição v1 lê idêntico ao comportamento de hoje');
{
  const blocos = normalizeMeasurementBlocks(V1, TITULAR);
  eq('exatamente 1 bloco', blocos.length, 1);
  eq('papel TITULAR', blocos[0].papel, 'TITULAR');
  check('e ele é o titular', blocos[0].titular);
  eq('com TODOS os attachments', blocos[0].attachments.length, (V1.attachments ?? []).length);

  // A implementação ANTIGA da parcela de hora/aula, reproduzida.
  const horaAulaV1Antiga = Number(V1.expenses?.classHours) * Number(V1.expenses?.hourRate);
  eq('hora/aula do bloco = classHours × hourRate', blockHoraAula(blocos[0], { demandDefaultHours: 0 }), horaAulaV1Antiga);
  eq('e bate com computeMeasurementTotals', computeMeasurementTotals(V1).horaAula, horaAulaV1Antiga);

  // computeMeasurementTotals NÃO pode ter mudado de resultado.
  const t = computeMeasurementTotals(V1);
  eq('hospedagem', t.hospedagem, 300);
  eq('locomoção', t.locomocao, 120);
  eq('almoço', t.almoco, 45);
  eq('outros', t.outros, 30);
  eq('total de despesas', t.total, 495);
  eq('total com hora/aula', t.totalComHoraAula, 495 + 1600);

  // ...nem sobre uma medição v2: ela continua devolvendo o total da DEMANDA,
  // ignorando um campo que não conhece.
  const t2 = computeMeasurementTotals(V2);
  eq('v2: computeMeasurementTotals segue somando a demanda inteira', t2.total, 775);

  // Medição vazia / sem expenses não pode explodir.
  eq('medição vazia -> 1 bloco', normalizeMeasurementBlocks({}, TITULAR).length, 1);
  eq('medição nula -> 1 bloco', normalizeMeasurementBlocks(null).length, 1);
  check('sem classHours, horas fica NÃO INFORMADA', !normalizeMeasurementBlocks({}, TITULAR)[0].horasInformadas);
}

/* ────────────────────────────────────────────────────────────────────────────
 * [3] EXPORT — override, nunca soma
 * ────────────────────────────────────────────────────────────────────────── */
console.log('\n[3] Override de horas no export');

const INTERNA = {
  id: 'DEM-900',
  tipo: 'interna',
  horasPrevistas: 16,
  instructorId: TITULAR,
  dateMode: 'CONTINUO',
  startDate: '2026-03-10T08:00',
  endDate: '2026-03-11T18:00',
};

const rateioDoTitular = (horas = 16): HoursRowLike[] => [
  { instructorId: TITULAR, demandId: 'DEM-900', horas, dias: ['2026-03-10', '2026-03-11'], dividida: false },
];

{
  // Titular com rateio + participante com bloco -> DUAS linhas, e a soma é a
  // carga da demanda, não o dobro.
  const medicao = {
    demandId: 'DEM-900',
    expenses: {
      participantes: [
        { instructorId: TITULAR, papel: 'TITULAR' as const, horas: 8, valorHH: 100 },
        { instructorId: P2, papel: 'PARTICIPANTE' as const, horas: 8, valorHH: 90 },
      ],
    },
  };

  const out = applyMeasurementOverrides({
    rows: rateioDoTitular(),
    measurements: [medicao],
    demands: [INTERNA],
    participants: [{ demandId: 'DEM-900', instructorId: P2 }],
  });

  eq('duas linhas no export', out.length, 2);
  eq('soma = carga da demanda, não o dobro', soma(out.map(r => r.horas)), 16);
  eq('titular teve as horas SUBSTITUÍDAS pelo bloco', out.find(r => r.instructorId === TITULAR)?.horas, 8);
  eq('participante entrou com as horas do bloco', out.find(r => r.instructorId === P2)?.horas, 8);
  eq(
    'os dias do titular continuam vindo do rateio',
    out.find(r => r.instructorId === TITULAR)?.dias.join(','),
    '2026-03-10,2026-03-11'
  );

  // A implementação ERRADA (somar em vez de substituir), reproduzida.
  const somaErrada = 16 + 8 + 8;
  check('(errado) somar rateio + blocos daria 32h', somaErrada !== soma(out.map(r => r.horas)));
}

{
  // Bloco SEM horas não pode mexer no rateio do titular.
  const medicao = {
    demandId: 'DEM-900',
    expenses: {
      participantes: [
        { instructorId: TITULAR, papel: 'TITULAR' as const, valorHH: 100 },
        { instructorId: P2, papel: 'PARTICIPANTE' as const, valorHH: 90 },
      ],
    },
  };

  const out = applyMeasurementOverrides({
    rows: rateioDoTitular(),
    measurements: [medicao],
    demands: [INTERNA],
    participants: [{ demandId: 'DEM-900', instructorId: P2 }],
  });

  eq('titular mantém as 16h do rateio', out.find(r => r.instructorId === TITULAR)?.horas, 16);
  eq('participante cai no default de horas_previstas', out.find(r => r.instructorId === P2)?.horas, 16);
}

{
  // Sem `participantes`, o rateio passa intocado — é a garantia de que toda
  // demanda de cliente (que nunca terá bloco) sai exatamente como hoje.
  const out = applyMeasurementOverrides({
    rows: rateioDoTitular(),
    measurements: [{ demandId: 'DEM-900', expenses: { classHours: 16, hourRate: 100 } }],
    demands: [INTERNA],
  });
  eq('medição v1 não altera o rateio', out.length, 1);
  eq('e as horas continuam as mesmas', out[0].horas, 16);

  eq('sem medição nenhuma, idem', applyMeasurementOverrides({ rows: rateioDoTitular(), measurements: [], demands: [INTERNA] })[0].horas, 16);
}

{
  // Participante com período próprio: os dias da linha nova são o recorte.
  const medicao = {
    demandId: 'DEM-900',
    expenses: {
      participantes: [
        { instructorId: TITULAR, papel: 'TITULAR' as const, valorHH: 100 },
        { instructorId: P2, papel: 'PARTICIPANTE' as const, horas: 4, valorHH: 90 },
      ],
    },
  };
  const out = applyMeasurementOverrides({
    rows: rateioDoTitular(),
    measurements: [medicao],
    demands: [INTERNA],
    participants: [{ demandId: 'DEM-900', instructorId: P2, startDate: '2026-03-11', endDate: '2026-03-11' }],
  });
  eq('dias do participante saem do período próprio', out.find(r => r.instructorId === P2)?.dias.join(','), '2026-03-11');

  // ...e o recorte do período do export continua valendo.
  const fora = applyMeasurementOverrides({
    rows: [],
    measurements: [medicao],
    demands: [INTERNA],
    participants: [{ demandId: 'DEM-900', instructorId: P2, startDate: '2026-03-11', endDate: '2026-03-11' }],
    periodStart: '2026-04-01',
    periodEnd: '2026-04-30',
  });
  eq('participante fora da janela do export não gera linha', fora.length, 0);
}

/* ────────────────────────────────────────────────────────────────────────────
 * [4] O RATEIO CONTINUA SENDO A FONTE — nada de trocar a origem
 * ────────────────────────────────────────────────────────────────────────── */
console.log('\n[4] O rateio segue intacto para quem não tem bloco');
{
  const CLIENTE = { ...INTERNA, id: 'DEM-100', tipo: 'cliente', horasPrevistas: null };
  const rows: HoursRowLike[] = [
    { instructorId: TITULAR, demandId: 'DEM-100', horas: 12, dias: ['2026-03-10'], dividida: false },
    { instructorId: P2, demandId: 'DEM-100', horas: 4, dias: ['2026-03-11'], dividida: true },
  ];
  const out = applyMeasurementOverrides({ rows, measurements: [], demands: [CLIENTE] });
  eq('demanda de cliente sai idêntica', out.map(r => `${r.instructorId}:${r.horas}`).join('|'), `${TITULAR}:12|${P2}:4`);
  check('e a lista devolvida é nova (não muta a entrada)', out !== rows && out[0] !== rows[0]);
}

/* ────────────────────────────────────────────────────────────────────────────
 * [5] `horas` AUSENTE ≠ ZERO — as duas versões erradas têm de falhar
 * ────────────────────────────────────────────────────────────────────────── */
console.log('\n[5] Ausente não é zero');
{
  const semHoras = { instructorId: P2, papel: 'PARTICIPANTE' as const, valorHH: 90 };
  const medicao = {
    demandId: 'DEM-900',
    expenses: { participantes: [{ instructorId: TITULAR, papel: 'TITULAR' as const, valorHH: 100 }, semHoras] },
  };

  const out = applyMeasurementOverrides({
    rows: rateioDoTitular(),
    measurements: [medicao],
    demands: [INTERNA],
    participants: [{ demandId: 'DEM-900', instructorId: P2 }],
  });

  const doParticipante = out.find(r => r.instructorId === P2)?.horas;
  const doTitular = out.find(r => r.instructorId === TITULAR)?.horas;

  // (a) ERRADO: `?? 0` no participante -> pagamento zerado em silêncio.
  const comCoalesceZero = Number((semHoras as any).horas ?? 0);
  eq('(errado) ?? 0 daria zero', comCoalesceZero, 0);
  check('o correto é horas_previstas, não zero', doParticipante === 16 && doParticipante !== comCoalesceZero);

  eq('com o campo ausente, o titular mantém o rateio', doTitular, 16);

  // (b) ERRADO: gravar o default com avidez. O estrago NÃO aparece numa demanda
  //     com participante — lá 32h é o número certo, porque são duas pessoas que
  //     trabalharam 16h cada. Ele aparece na demanda DIVIDIDA entre dois
  //     instrutores por dias, onde o rateio dá 8h + 8h = as 16h da carga. Se o
  //     default `horas_previstas` = 16 fosse gravado nos dois blocos, cada um
  //     viraria 16h e a demanda pagaria 32h — o dobro do que ela vale. É o
  //     cenário "16h vira 32h" da análise, e é por isso que o campo tem de
  //     chegar ausente no JSON.
  const rateioDividido: HoursRowLike[] = [
    { instructorId: TITULAR, demandId: 'DEM-900', horas: 8, dias: ['2026-03-10'], dividida: true },
    { instructorId: P2, demandId: 'DEM-900', horas: 8, dias: ['2026-03-11'], dividida: true },
  ];

  const blocosSemHoras = {
    demandId: 'DEM-900',
    expenses: {
      participantes: [
        { instructorId: TITULAR, papel: 'TITULAR' as const, valorHH: 100 },
        { instructorId: P2, papel: 'PARTICIPANTE' as const, valorHH: 90 },
      ],
    },
  };
  const blocosComDefaultGravado = {
    demandId: 'DEM-900',
    expenses: {
      participantes: [
        { instructorId: TITULAR, papel: 'TITULAR' as const, horas: 16, valorHH: 100 },
        { instructorId: P2, papel: 'PARTICIPANTE' as const, horas: 16, valorHH: 90 },
      ],
    },
  };

  const dividida = (medicao: any) =>
    soma(
      applyMeasurementOverrides({
        rows: rateioDividido,
        measurements: [medicao],
        demands: [INTERNA],
      }).map(r => r.horas)
    );

  eq('ausente: a demanda dividida continua valendo 16h', dividida(blocosSemHoras), 16);
  eq('(errado) com o default gravado ela passaria a valer 32h', dividida(blocosComDefaultGravado), 32);
  check('ou seja: gravar o default DOBRA o pagamento', dividida(blocosSemHoras) !== dividida(blocosComDefaultGravado));

  // `0` DIGITADO é diferente de ausente: é uma decisão do usuário e vale.
  const comZeroDigitado = applyMeasurementOverrides({
    rows: rateioDoTitular(),
    measurements: [{
      demandId: 'DEM-900',
      expenses: { participantes: [{ instructorId: TITULAR, papel: 'TITULAR' as const, horas: 0, valorHH: 100 }] },
    }],
    demands: [INTERNA],
  });
  eq('zero digitado zera as horas do titular (é escolha, não ausência)', comZeroDigitado[0].horas, 0);

  // String vazia (input limpo na tela) conta como AUSENTE, não como zero.
  const blocoVazio = normalizeMeasurementBlocks(
    { expenses: { participantes: [{ instructorId: P2, horas: '', valorHH: 90 }] } },
    TITULAR
  )[0];
  check('input limpo ("") é ausente, não zero', !blocoVazio.horasInformadas);
  const blocoZero = normalizeMeasurementBlocks(
    { expenses: { participantes: [{ instructorId: P2, horas: 0, valorHH: 90 }] } },
    TITULAR
  )[0];
  check('zero digitado é informado', blocoZero.horasInformadas && blocoZero.horas === 0);
}

/* ────────────────────────────────────────────────────────────────────────────
 * [6] PAINEL — o que é novo fica ATRÁS DO GATE (item 7 do escopo)
 *
 * Medição de CLIENTE e de interna SEM participante têm de sair visual e
 * funcionalmente idênticas ao que eram. Tudo o que a F2 acrescenta na tela
 * está atrás de `temBlocosPorPessoa`, e é isso que este bloco prende — se
 * alguém remover o gate, a interna de uma pessoa passa a mostrar seção de
 * pessoa e o JSON de cliente ganha uma chave que nunca teve.
 * ────────────────────────────────────────────────────────────────────────── */
console.log('\n[6] Painel: o novo fica atrás do gate');
{
  const painel = ler('components/Measurement.tsx');

  // O gate: só existe bloco por pessoa quando há MAIS DE UMA pessoa.
  check(
    'o gate é a contagem de pessoas, não o tipo da demanda',
    painel.includes('const temBlocosPorPessoa = pessoasDaMedicao.length > 1;')
  );
  // Desde 09/2026 a lista de pessoas vem do DOMÍNIO (a mesma do dataset e do
  // Excel) e o gate é só a contagem: a cliente DIVIDIDA entre dois titulares
  // sem acompanhante abre em seções. Interna sem participante e cliente de um
  // titular só têm uma pessoa e continuam com o painel de sempre.
  check(
    'a lista de pessoas vem do domínio (resolveMeasurementPeople)',
    painel.includes('return resolveMeasurementPeople(_selDemand, instructorAllocations, demandParticipants, companionAllocations)')
  );
  check(
    'não existe mais corte por "sem acompanhante" — a dividida abre em seções',
    !painel.includes('if (acompanhantes.length === 0) return [];') && !painel.includes('if (participantes.length === 0) return [];')
  );

  // As seções por pessoa e o bloco de uma pessoa são MUTUAMENTE exclusivos —
  // dois lugares editando a mesma coisa seria pior que nenhum.
  check('as seções por pessoa só renderizam com o gate', painel.includes('{temBlocosPorPessoa && secoesPorPessoa.map(secao => ('));
  check('e o painel de uma pessoa some quando elas aparecem', painel.includes('{!temBlocosPorPessoa && ('));

  // A partição vem do domínio, não de um filtro reescrito na tela.
  check(
    'as seções usam a partição do domínio (resolvePersonBlocks, com a fatia viva)',
    painel.includes('} = resolvePersonBlocks(') &&
      painel.includes('{ horasRateio: fatiasVivas }') &&
      painel.includes('blockExpenseBreakdown(paraNormalizar as any, b)')
  );
  check(
    'o CategoryBlock recebe a lista JÁ particionada (não refiltra por dono)',
    painel.includes('attachments={secao.attachments as Attachment[]} ownerId={secao.instructorId}') &&
      !/relevantAttachments[\s\S]{0,200}instructorId/.test(painel)
  );

  // A lista de pessoas vem da DEMANDA, não do JSON — senão participante
  // adicionado depois do primeiro save nunca apareceria.
  // Titulares (instructor_allocations com fallback e principal primeiro),
  // acompanhantes deduplicados e participantes: tudo em resolveMeasurementPeople
  // (domain/measurementPeople.ts), coberto pelos blocos [13] e [17].
  check(
    'a tela não reimplementa a lista (sem cópia de resolveDemandInstructors nem do laço de companionAllocations)',
    !painel.includes('resolveDemandInstructors(') && !painel.includes('for (const ca of companionAllocations || []) {')
  );

  // O default de horas é PLACEHOLDER, nunca valor.
  // O placeholder passou a depender do PAPEL: titular e participante veem o
  // padrão da demanda; acompanhante abre vazio, com a sugestão na legenda.
  check(
    'o campo de horas usa placeholder para o default de quem tem default (acompanhante e híbrida abrem vazios)',
    painel.includes("placeholder={secao.papel === 'ACOMPANHANTE' || secao.hibrida ? '' : String(secao.horasPadrao)}")
  );
  check(
    'e a sugestão do acompanhante é TEXTO, não valor do campo',
    painel.includes("'Informe as horas (sugestão: ' + secao.horasPadrao + 'h, proporcional aos dias acompanhados)'")
  );
  check(
    'e o default é POR PESSOA (acompanhante tem carga proporcional)',
    painel.includes('horasPadrao: horasPadraoDaPessoa(b.instructorId, papel)') &&
      painel.includes('companionDefaultHours(cargaDaDemanda, diasDaDemanda.length, dias.length)') &&
      // A base é a mesma precedência do rateio: classHours informado manda.
      painel.includes('const cargaDaDemanda = classHours || trainingDefaultHours;')
  );
  check(
    'campo limpo volta a NÃO INFORMADO, não a zero',
    painel.includes("setCampoDoBloco(secao.instructorId, 'horas', raw === '' ? undefined : Number(raw))")
  );
  check(
    'e o setter APAGA a chave em vez de gravar 0',
    /if \(valor === undefined\) delete novo\[campo\];/.test(painel)
  );

  // Save: a chave `participantes` só existe quando há mais de uma pessoa.
  check(
    'o save só grava participantes atrás do gate',
    painel.includes('if (!temBlocosPorPessoa) return undefined;')
  );
  check(
    'e a chave nem aparece no JSON quando não há blocos',
    painel.includes('...(participantesParaGravar ? { participantes: participantesParaGravar } : {}),')
  );
  check(
    'horas só é gravada se estiver presente no estado',
    painel.includes('if (g && g.horas !== undefined && g.horas !== null) bloco.horas = Number(g.horas);')
  );

  // Itens novos só ganham dono no caminho multi-pessoa.
  check(
    'upload e lançamento avulso só marcam o dono quando ele existe',
    (painel.match(/\.\.\.\(instructorId \? \{ instructorId \} : \{\}\)/g) ?? []).length === 2
  );

  // Auditoria por bloco — sem isso o log fica cego na medição multi-pessoa.
  check('o diff de auditoria compara bloco a bloco', painel.includes('const _blocosB: any[] = _expB.participantes ?? [];'));
  check(
    'e distingue ausente de zero no log',
    painel.includes("const _h = (v: any) => (v === undefined || v === null ? '—' : String(v));")
  );

  // Word e WhatsApp.
  check('Word ganha uma seção por pessoa', painel.includes('💰 PAGAMENTO POR PESSOA'));
  // O recibo passou a seguir a resolução por papel do painel: titular e
  // participante saem com o padrão da demanda (dizendo de onde veio);
  // acompanhante, que é manual, continua saindo como "não informado" — e ali
  // isso é a verdade: ele não entra na planilha até alguém preencher.
  check(
    'o recibo imprime o padrão para quem tem padrão (e a fatia para o titular de dividida)',
    painel.includes('(padrão da demanda)') && painel.includes('(rateio por dias)') && painel.includes('blockPanelHours(b, ctxDocBlocos)')
  );
  check(
    'e diz "não informado" para o acompanhante, em vez de imprimir zero',
    painel.includes("b.papel === 'ACOMPANHANTE'") && painel.includes("? 'não informado'")
  );
  check('Word sem blocos mantém o parágrafo de sempre', painel.includes('💰 HORA/AULA'));
  check('WhatsApp ganha uma linha por pessoa', painel.includes('const porPessoa = temBlocosPorPessoa'));
  check("e sai vazio sem blocos (mensagem idêntica à de hoje)", /porPessoa = temBlocosPorPessoa[\s\S]{0,300}: '';/.test(painel));
}

/* ────────────────────────────────────────────────────────────────────────────
 * [7] EXCEL — o override entra entre o rateio e o workbook
 * ────────────────────────────────────────────────────────────────────────── */
console.log('\n[7] Fio do export de medição');
{
  const svc = ler('services/medicaoExportService.ts');

  check('o rateio continua sendo calculado primeiro', svc.includes('const hoursRowsDoRateio = computeInstructorHoursByDemand({'));
  check('e o override é aplicado sobre ele', svc.includes('const hoursRows = applyMeasurementOverrides({'));
  check(
    'nessa ordem (override DEPOIS do rateio, ANTES do workbook)',
    svc.indexOf('computeInstructorHoursByDemand({') < svc.indexOf('applyMeasurementOverrides({') &&
      // As linhas do override entram na lista final ANTES da montagem das abas;
      // a linha do acompanhante sem horas é acrescentada a essa lista, nunca
      // ao rateio nem ao override.
      svc.indexOf('applyMeasurementOverrides({') < svc.indexOf('const linhasPagamento = [') &&
      svc.indexOf('const linhasPagamento = [') < svc.indexOf('for (const row of linhasPagamento)')
  );
  check(
    'os participantes são buscados para recortar os dias da linha nova',
    svc.includes('fetchDemandParticipants()') && svc.includes('participants: (participantRows ?? []).map')
  );
  check('o período do export é repassado ao override', svc.includes('periodStart: dataInicio,') && svc.includes('periodEnd: dataFim,'));

  check(
    'os acompanhantes também (é deles que saem os dias e a proporção)',
    svc.includes('fetchCompanionAllocations()') && svc.includes('companions: (companionRows ?? []).map')
  );
  // O injetor de carga saiu: acompanhante sem horas não gera linha, então não
  // existe mais fallback para calcular no Excel. Se ele voltar, é sinal de que
  // alguém reintroduziu o "inventa horas" pela porta dos fundos.
  check(
    'o Excel não tem mais de onde inventar horas de acompanhante',
    !svc.includes('demandHours:') && !svc.includes('effectiveDemandHours')
  );

  // D4: a chave de tarifa GANHOU o papel — é a única mudança de chave da F3.
  const workbook = ler('services/medicaoWorkbook.ts');
  check(
    'a chave de tarifa ganhou o papel (D4)',
    workbook.includes("const chave = [linha.empresa, linha.tipo, linha.noturno ? '1' : '0', linha.papel].join('\\u0000');")
  );
  check(
    'e o SUMIFS cruza a coluna nova',
    workbook.includes('${TARIFA_COL_PAPEL}:$${TARIFA_COL_PAPEL},${DETAIL_COL_PAPEL}${rowIdx})')
  );
  check(
    'papel é obrigatório na linha de detalhe (chave vazia zera o valor em silêncio)',
    /papel: TarifaPapel;/.test(workbook) && !/papel\?: TarifaPapel/.test(workbook)
  );

  // D5: a aba Tarifas continua MANUAL — valorHH do bloco NÃO alimenta a planilha.
  check('e o valorHH do bloco não vaza para o workbook', !workbook.includes('valorHH') && !svc.includes('valorHH'));
}

/* ────────────────────────────────────────────────────────────────────────────
 * [8] F3 — ACOMPANHANTE DE CLIENTE NA MEDIÇÃO
 *
 * Acompanhante não está em `instructor_allocations` (de propósito: aquela
 * tabela modela DIVISÃO de dias e o rateio dividiria a carga entre quem
 * trabalha nos mesmos dias). Ele só existe na planilha pelo bloco da medição.
 *
 * E a regra dele é MANUAL OBRIGATÓRIO: ninguém sabe quantas HORAS ele fez, só
 * quantos DIAS acompanhou. Sem horas digitadas, o Excel NÃO GERA LINHA — não
 * gera com a proporção (erro caro) nem com zero (erro barato). A proporção é
 * sugestão de tela, e o painel avisa quem esqueceu.
 * ────────────────────────────────────────────────────────────────────────── */
console.log('\n[8] F3 — acompanhante de cliente');
{
  const DEMANDA_CLIENTE: any = {
    id: 'DEM-C',
    tipo: 'cliente',
    dateMode: 'CONTINUO',
    startDate: '2026-07-06T08:00',
    endDate: '2026-07-07T18:00',
    instructorId: 'TITULAR',
  };
  const D1 = '2026-07-06';
  const D2 = '2026-07-07';

  const medicao = (participantes: any[]) => ({
    demandId: 'DEM-C',
    attachments: [],
    expenses: { classHours: 8, hourRate: 100, participantes },
  });

  const rateioTitular: HoursRowLike[] = [
    { instructorId: 'TITULAR', demandId: 'DEM-C', horas: 8, dias: [D1, D2], dividida: false },
  ];

  const linhasDoAcomp = [{ demandId: 'DEM-C', instructorId: 'ACOMP', startDate: D1 + 'T08:00' }];

  /* ---- a SUGESTÃO (texto de tela, nunca pagamento) ---- */
  eq('1 dia de 2, demanda de 8h -> sugere 4h', companionDefaultHours(8, 2, 1), 4);
  eq('os 2 dias de 2 -> sugere a carga cheia', companionDefaultHours(8, 2, 2), 8);
  eq('1 dia de 3, demanda de 10h -> 3.33 (2 casas)', companionDefaultHours(10, 3, 1), 3.33);
  eq('sem carga conhecida não sugere nada', companionDefaultHours(0, 2, 1), 0);
  eq('sem dia acompanhado idem', companionDefaultHours(8, 2, 0), 0);
  eq('mais dias que a demanda não sugere mais que a carga', companionDefaultHours(8, 2, 5), 8);

  /* ---- os dias vêm das linhas dele (uma por dia) ---- */
  eq(
    'acompanhante de 1 dia tem 1 dia',
    companionDaysFromRows(linhasDoAcomp, [D1, D2]).join(','),
    D1
  );
  eq(
    'linha fora dos dias da demanda não conta (dado histórico)',
    companionDaysFromRows([{ demandId: 'DEM-C', instructorId: 'ACOMP', startDate: '2026-07-20T08:00' }], [D1, D2]).length,
    0
  );
  eq(
    'e dois registros do mesmo dia contam UM dia',
    companionDaysFromRows(
      [{ demandId: 'DEM-C', instructorId: 'ACOMP', startDate: D1 + 'T08:00' },
       { demandId: 'DEM-C', instructorId: 'ACOMP', startDate: D1 + 'T13:00' }],
      [D1, D2]
    ).length,
    1
  );

  /* ---- SEM horas digitadas: nenhuma linha ---- */
  {
    const rows = applyMeasurementOverrides({
      rows: rateioTitular,
      measurements: [medicao([
        { instructorId: 'TITULAR', papel: 'TITULAR' },
        { instructorId: 'ACOMP', papel: 'ACOMPANHANTE' },
      ])] as any,
      demands: [DEMANDA_CLIENTE],
      companions: linhasDoAcomp,
    });

    eq('o titular continua com o rateio intacto', rows.find(r => r.instructorId === 'TITULAR')?.horas, 8);
    eq('e continua com os dias do rateio', rows.find(r => r.instructorId === 'TITULAR')?.dias.join(','), [D1, D2].join(','));
    eq('acompanhante SEM horas não vira linha', rows.filter(r => r.instructorId === 'ACOMP').length, 0);
    eq('e a planilha fica só com o titular', rows.length, 1);

    // As duas versões erradas, lado a lado — nenhuma delas pode estar aqui:
    const proporcional = companionDefaultHours(8, 2, 1);
    check('(contraprova) a proporção existe...', proporcional === 4);
    check(
      '...mas NÃO virou linha de pagamento',
      !rows.some(r => r.instructorId === 'ACOMP' && r.horas === proporcional)
    );
    check(
      '...e nem uma linha de 0h entrou no lugar',
      !rows.some(r => r.instructorId === 'ACOMP' && r.horas === 0)
    );
  }

  /* ---- COM horas digitadas: entra com o que foi digitado ---- */
  {
    const rows = applyMeasurementOverrides({
      rows: rateioTitular,
      measurements: [medicao([
        { instructorId: 'TITULAR', papel: 'TITULAR' },
        { instructorId: 'ACOMP', papel: 'ACOMPANHANTE', horas: 4 },
      ])] as any,
      demands: [DEMANDA_CLIENTE],
      companions: linhasDoAcomp,
    });

    const acomp = rows.find(r => r.instructorId === 'ACOMP');
    eq('acompanhante COM horas entra na planilha', acomp?.horas, 4);
    eq('e só com o dia dele', acomp?.dias.join(','), D1);
    eq('marcado como ACOMPANHANTE (a 5a chave de tarifa)', acomp?.papel, 'ACOMPANHANTE');
    eq('o titular segue intacto ao lado', rows.find(r => r.instructorId === 'TITULAR')?.horas, 8);

    // Horas digitadas diferentes da sugestão continuam mandando.
    const outro = applyMeasurementOverrides({
      rows: rateioTitular,
      measurements: [medicao([
        { instructorId: 'TITULAR', papel: 'TITULAR' },
        { instructorId: 'ACOMP', papel: 'ACOMPANHANTE', horas: 6 },
      ])] as any,
      demands: [DEMANDA_CLIENTE],
      companions: linhasDoAcomp,
    });
    eq('o que foi digitado manda, não a sugestão', outro.find(r => r.instructorId === 'ACOMP')?.horas, 6);

    // Zero digitado é decisão de alguém: some da planilha, e não revive default.
    const comZero = applyMeasurementOverrides({
      rows: rateioTitular,
      measurements: [medicao([
        { instructorId: 'TITULAR', papel: 'TITULAR' },
        { instructorId: 'ACOMP', papel: 'ACOMPANHANTE', horas: 0 },
      ])] as any,
      demands: [DEMANDA_CLIENTE],
      companions: linhasDoAcomp,
    });
    eq('zero digitado é decisão, não ausência', comZero.filter(r => r.instructorId === 'ACOMP').length, 0);
  }

  /* ---- ITEM 7: cliente SEM acompanhante não muda nada ---- */
  {
    const rows = applyMeasurementOverrides({
      rows: rateioTitular,
      measurements: [{
        demandId: 'DEM-C',
        attachments: [],
        expenses: { classHours: 8, hourRate: 100 },   // v1: sem `participantes`
      }] as any,
      demands: [DEMANDA_CLIENTE],
    });
    eq('cliente sem acompanhante: uma linha só', rows.length, 1);
    eq('com as horas do rateio', rows[0].horas, 8);
    eq('e sem papel (a chave de tarifa continua a de sempre)', rows[0].papel, undefined);

    const blocos = normalizeMeasurementBlocks(
      { attachments: [], expenses: { classHours: 8, hourRate: 100 } } as any, 'TITULAR'
    );
    eq('e o painel dela continua com UM bloco', blocos.length, 1);
    eq('que é o classHours x hourRate de sempre', blockHoraAula(blocos[0], { demandDefaultHours: 0 }), 800);
  }

  /* ---- dois titulares por split + um acompanhante ---- */
  {
    // Demanda de 16h dividida por dias: cada titular 8h. A soma dos titulares
    // TEM de continuar sendo a carga — é a propriedade que o rateio garante e
    // que a inserção do acompanhante não pode contaminar.
    const rateioSplit: HoursRowLike[] = [
      { instructorId: 'T1', demandId: 'DEM-C', horas: 8, dias: [D1], dividida: true },
      { instructorId: 'T2', demandId: 'DEM-C', horas: 8, dias: [D2], dividida: true },
    ];

    const rows = applyMeasurementOverrides({
      rows: rateioSplit,
      measurements: [medicao([
        { instructorId: 'T1', papel: 'TITULAR' },
        { instructorId: 'T2', papel: 'TITULAR' },
        { instructorId: 'ACOMP', papel: 'ACOMPANHANTE', horas: 5 },
      ])] as any,
      demands: [DEMANDA_CLIENTE],
      companions: [{ demandId: 'DEM-C', instructorId: 'ACOMP', startDate: D2 + 'T08:00' }],
    });

    const dosTitulares = rows.filter(r => r.instructorId.startsWith('T'));
    eq('os dois titulares continuam na planilha', dosTitulares.length, 2);
    eq(
      'e a soma deles continua sendo a carga (16h, não 32h)',
      dosTitulares.reduce((acc, r) => acc + r.horas, 0),
      16
    );
    const acomp = rows.find(r => r.instructorId === 'ACOMP');
    eq('o acompanhante entra À PARTE, com as horas dele', acomp?.horas, 5);
    eq('e no dia dele', acomp?.dias.join(','), D2);
    eq('total de linhas: 2 titulares + 1 acompanhante', rows.length, 3);

    // Sem as horas dele, os titulares continuam iguais e ele não entra.
    const semHoras = applyMeasurementOverrides({
      rows: rateioSplit,
      measurements: [medicao([
        { instructorId: 'T1', papel: 'TITULAR' },
        { instructorId: 'T2', papel: 'TITULAR' },
        { instructorId: 'ACOMP', papel: 'ACOMPANHANTE' },
      ])] as any,
      demands: [DEMANDA_CLIENTE],
      companions: [{ demandId: 'DEM-C', instructorId: 'ACOMP', startDate: D2 + 'T08:00' }],
    });
    eq('sem horas dele sobram os 2 titulares', semHoras.length, 2);
    eq('ainda somando a carga', semHoras.reduce((acc, r) => acc + r.horas, 0), 16);
  }

  /* ---- D4: a mesma pessoa em dois papéis vira duas linhas distintas ---- */
  {
    const OUTRA: any = { ...DEMANDA_CLIENTE, id: 'DEM-D' };
    const rows = applyMeasurementOverrides({
      rows: [
        { instructorId: 'P', demandId: 'DEM-C', horas: 8, dias: [D1, D2], dividida: false },
        { instructorId: 'OUTRO', demandId: 'DEM-D', horas: 8, dias: [D1, D2], dividida: false },
      ],
      measurements: [
        medicao([{ instructorId: 'P', papel: 'TITULAR' }]),
        {
          demandId: 'DEM-D',
          attachments: [],
          expenses: {
            classHours: 8, hourRate: 100,
            participantes: [{ instructorId: 'OUTRO', papel: 'TITULAR' }, { instructorId: 'P', papel: 'ACOMPANHANTE', horas: 4 }],
          },
        },
      ] as any,
      demands: [DEMANDA_CLIENTE, OUTRA],
      companions: [{ demandId: 'DEM-D', instructorId: 'P', startDate: D1 + 'T08:00' }],
    });

    const daPessoa = rows.filter(r => r.instructorId === 'P');
    eq('a mesma pessoa aparece nas duas demandas', daPessoa.length, 2);
    eq(
      'com papéis diferentes — é o que separa as duas tarifas (D4)',
      daPessoa.map(r => r.papel ?? 'TITULAR').sort().join('|'),
      'ACOMPANHANTE|TITULAR'
    );
    eq('e ministrando ela mantém a carga cheia', daPessoa.find(r => r.demandId === 'DEM-C')?.horas, 8);
    eq('acompanhando, o que foi digitado', daPessoa.find(r => r.demandId === 'DEM-D')?.horas, 4);
  }

  /* ---- recorte de período vale para o acompanhante também ---- */
  {
    const rows = applyMeasurementOverrides({
      rows: rateioTitular,
      measurements: [medicao([
        { instructorId: 'TITULAR', papel: 'TITULAR' },
        { instructorId: 'ACOMP', papel: 'ACOMPANHANTE', horas: 4 },
      ])] as any,
      demands: [DEMANDA_CLIENTE],
      companions: [
        { demandId: 'DEM-C', instructorId: 'ACOMP', startDate: D1 + 'T08:00' },
        { demandId: 'DEM-C', instructorId: 'ACOMP', startDate: D2 + 'T08:00' },
      ],
      periodStart: D2,
      periodEnd: D2,
    });
    eq('fora do período sobra 1 dia', rows.find(r => r.instructorId === 'ACOMP')?.dias.join(','), D2);
    // As horas digitadas NÃO são rateadas pelo período: são o que a pessoa
    // informou para a demanda, igual ao override do titular.
    eq('e as horas digitadas não são recortadas', rows.find(r => r.instructorId === 'ACOMP')?.horas, 4);
  }

  /* ---- fora do período o acompanhante não aparece ---- */
  {
    const rows = applyMeasurementOverrides({
      rows: [],
      measurements: [medicao([
        { instructorId: 'TITULAR', papel: 'TITULAR' },
        { instructorId: 'ACOMP', papel: 'ACOMPANHANTE', horas: 4 },
      ])] as any,
      demands: [DEMANDA_CLIENTE],
      companions: linhasDoAcomp,
      periodStart: '2026-08-01',
      periodEnd: '2026-08-31',
    });
    eq('acompanhante de outro mês não entra no export', rows.length, 0);
  }
}

/* ────────────────────────────────────────────────────────────────────────────
 * [9] PAINEL vs EXCEL — o MESMO ausente, duas resoluções
 *
 * É a correção do relato da DEM-1552: o titular sem horas digitadas aparecia
 * com "Horas não informadas" e R$ 0,00, quando na v1 ele sempre valeu
 * `classHours × hourRate` — e classHours abre preenchido com a carga da demanda.
 *
 * O que NÃO podia acontecer para consertar isso é o Excel passar a usar o mesmo
 * default: a demanda dividida por dias tem rateio de 8h + 8h numa carga de 16h,
 * e resolver o ausente para a carga faria cada um valer 16h — 32h numa demanda
 * de 16h, o estrago que a F2 inteira existe para evitar.
 *
 * Por isso os dois lados são medidos NO MESMO TESTE, sobre o MESMO JSON.
 * ────────────────────────────────────────────────────────────────────────── */
console.log('\n[9] Painel resolve para o default; Excel resolve para o rateio');
{
  const DEMANDA: any = {
    id: 'DEM-1552',
    tipo: 'interna',
    dateMode: 'CONTINUO',
    startDate: '2026-07-06T08:00',
    endDate: '2026-07-07T18:00',
    instructorId: 'TITULAR',
    horasPrevistas: 16,
  };
  const CARGA = 16;
  const PAINEL = { demandDefaultHours: CARGA };

  // O JSON como o save grava: papel e valorHH, SEM horas (ninguém digitou).
  const medicaoSemHoras: any = {
    demandId: 'DEM-1552',
    attachments: [],
    expenses: {
      classHours: CARGA,
      hourRate: 100,
      participantes: [
        { instructorId: 'TITULAR', papel: 'TITULAR', valorHH: 100 },
        { instructorId: 'PART', papel: 'PARTICIPANTE', valorHH: 80 },
      ],
    },
  };

  const blocos = normalizeMeasurementBlocks(medicaoSemHoras, 'TITULAR');

  /* --- lado PAINEL --- */
  eq('titular sem horas conta o padrão da demanda', blockPanelHours(blocos[0], PAINEL), CARGA);
  eq('e o total dele é default x valorHH (não R$ 0,00)', blockHoraAula(blocos[0], PAINEL), 1600);
  eq('participante segue a MESMA regra (titular pleno)', blockPanelHours(blocos[1], PAINEL), CARGA);
  eq('com o valorHH dele', blockHoraAula(blocos[1], PAINEL), 1280);
  // Equivalência com a v1: era exatamente classHours × hourRate.
  eq(
    'o titular vale o mesmo que valia na v1 (classHours x hourRate)',
    blockHoraAula(blocos[0], PAINEL),
    CARGA * 100
  );
  check('e nada disso foi gravado no JSON', blocos.every(b => !b.horasInformadas));

  /* --- lado EXCEL, MESMO JSON --- */
  {
    // Rateio da demanda dividida por dias: 8h + 8h = a carga de 16h.
    const rows = applyMeasurementOverrides({
      rows: [
        { instructorId: 'TITULAR', demandId: 'DEM-1552', horas: 8, dias: ['2026-07-06'], dividida: true },
        { instructorId: 'OUTRO', demandId: 'DEM-1552', horas: 8, dias: ['2026-07-07'], dividida: true },
      ],
      measurements: [medicaoSemHoras],
      demands: [DEMANDA],
    });

    const titular = rows.find(r => r.instructorId === 'TITULAR');
    eq('o Excel NÃO usa o default do painel: mantém o rateio', titular?.horas, 8);
    eq(
      'e a soma continua sendo a carga (16h, não 32h)',
      rows.filter(r => r.demandId === 'DEM-1552' && r.instructorId !== 'PART')
        .reduce((acc, r) => acc + r.horas, 0),
      16
    );
    // A versão ERRADA reproduzida: se o Excel resolvesse ausente -> default.
    const erradoSeUsasseODefault = 2 * CARGA;
    check('(contraprova) usar o default no Excel daria 32h', erradoSeUsasseODefault === 32);
  }

  /* --- acompanhante: o inverso do titular nos dois lados --- */
  {
    const comAcomp: any = {
      demandId: 'DEM-C2',
      attachments: [{ category: 'HOSPEDAGEM', value: 300, instructorId: 'ACOMP' }],
      expenses: {
        classHours: 8,
        hourRate: 100,
        participantes: [
          { instructorId: 'TITULAR', papel: 'TITULAR', valorHH: 100 },
          { instructorId: 'ACOMP', papel: 'ACOMPANHANTE', valorHH: 90 },
        ],
      },
    };
    const bs = normalizeMeasurementBlocks(comAcomp, 'TITULAR');
    const acomp = bs.find(b => b.papel === 'ACOMPANHANTE')!;

    eq('acompanhante sem horas NÃO conta o default', blockPanelHours(acomp, { demandDefaultHours: 8 }), 0);
    eq('logo o hora/aula dele é zero...', blockHoraAula(acomp, { demandDefaultHours: 8 }), 0);
    // ...e o total da pessoa é SÓ despesas — que é o que o painel mostra.
    const despesasDele = blockExpenseBreakdown(comAcomp, acomp);
    eq('...e o total da pessoa é só as despesas dele', despesasDele.total + blockHoraAula(acomp, { demandDefaultHours: 8 }), 300);

    // O mesmo bloco no Excel: nenhuma linha.
    const rows = applyMeasurementOverrides({
      rows: [{ instructorId: 'TITULAR', demandId: 'DEM-C2', horas: 8, dias: ['2026-07-06'], dividida: false }],
      measurements: [comAcomp],
      demands: [{ ...DEMANDA, id: 'DEM-C2', tipo: 'cliente' }],
      companions: [{ demandId: 'DEM-C2', instructorId: 'ACOMP', startDate: '2026-07-06T08:00' }],
    });
    eq('e no Excel ele não gera linha', rows.filter(r => r.instructorId === 'ACOMP').length, 0);
  }

  /* --- horas digitadas vencem os dois lados --- */
  {
    const digitado: any = {
      ...medicaoSemHoras,
      expenses: {
        ...medicaoSemHoras.expenses,
        participantes: [
          { instructorId: 'TITULAR', papel: 'TITULAR', valorHH: 100, horas: 10 },
          { instructorId: 'PART', papel: 'PARTICIPANTE', valorHH: 80 },
        ],
      },
    };
    const bs = normalizeMeasurementBlocks(digitado, 'TITULAR');
    eq('painel: horas digitadas vencem o default', blockPanelHours(bs[0], PAINEL), 10);

    const rows = applyMeasurementOverrides({
      rows: [{ instructorId: 'TITULAR', demandId: 'DEM-1552', horas: 8, dias: ['2026-07-06'], dividida: true }],
      measurements: [digitado],
      demands: [DEMANDA],
    });
    eq('excel: horas digitadas SUBSTITUEM o rateio', rows.find(r => r.instructorId === 'TITULAR')?.horas, 10);
  }
}

/* ────────────────────────────────────────────────────────────────────────────
 * [10] ROUND-TRIP — gravar, reabrir, achar o mesmo
 *
 * O bug: o valorHH digitado não voltava. `handleOpenDetail` remontava
 * `expenses` como LISTA BRANCA e `participantes` não estava nela — o painel
 * reabria zerado e o save seguinte, reconstruindo os blocos a partir de uma
 * lista vazia, APAGAVA no banco o que estava gravado certo.
 *
 * A reabertura é reproduzida aqui nas duas versões, e a errada TEM de perder o
 * dado — senão este bloco passaria a ser verde sobre qualquer coisa.
 * ────────────────────────────────────────────────────────────────────────── */
console.log('\n[10] Round-trip de valorHH e horas por bloco');
{
  const gravado: any = {
    demandId: 'DEM-1552',
    attachments: [],
    expenses: {
      breakfast: '', lunch: '', dinner: '', transport: '', others: '',
      classHours: 16,
      hourRate: 0,
      participantes: [
        { instructorId: 'TITULAR', papel: 'TITULAR', valorHH: 100 },
        { instructorId: 'PART', papel: 'PARTICIPANTE', valorHH: 80, horas: 12 },
        { instructorId: 'ACOMP', papel: 'ACOMPANHANTE', valorHH: 90, horas: 4 },
      ],
    },
  };

  /** A reabertura ANTIGA: lista branca. É o bug. */
  const reabrirListaBranca = (m: any) => ({
    ...m,
    expenses: {
      breakfast: m.expenses?.breakfast ?? '',
      lunch: m.expenses?.lunch ?? '',
      dinner: m.expenses?.dinner ?? '',
      transport: m.expenses?.transport ?? '',
      others: m.expenses?.others ?? '',
      classHours: m.expenses?.classHours ?? 16,
      hourRate: m.expenses?.hourRate ?? undefined,
    },
  });

  /** A reabertura CORRIGIDA: o que existe sobrevive. */
  const reabrir = (m: any) => ({
    ...m,
    expenses: {
      ...(m.expenses ?? {}),
      breakfast: m.expenses?.breakfast ?? '',
      lunch: m.expenses?.lunch ?? '',
      dinner: m.expenses?.dinner ?? '',
      transport: m.expenses?.transport ?? '',
      others: m.expenses?.others ?? '',
      classHours: m.expenses?.classHours ?? 16,
      hourRate: m.expenses?.hourRate ?? undefined,
    },
  });

  // CONTRAPROVA: a versão antiga perde os blocos inteiros.
  eq(
    '(contraprova) a lista branca PERDE os blocos ao reabrir',
    reabrirListaBranca(gravado).expenses.participantes,
    undefined
  );
  eq(
    '(contraprova) e o painel reabriria com todo mundo zerado',
    normalizeMeasurementBlocks(reabrirListaBranca(gravado), 'TITULAR').length,
    1
  );

  // A versão corrigida devolve tudo, bloco a bloco.
  const relido = reabrir(gravado);
  const blocos = normalizeMeasurementBlocks(relido, 'TITULAR');

  eq('reabrir preserva os três blocos', blocos.length, 3);
  eq('valorHH do titular volta', blocos[0].valorHH, 100);
  eq('valorHH do participante volta', blocos[1].valorHH, 80);
  eq('valorHH do acompanhante volta', blocos[2].valorHH, 90);
  eq('horas manuais do participante voltam', blocos[1].horas, 12);
  check('e continuam marcadas como informadas', blocos[1].horasInformadas);
  eq('horas manuais do acompanhante voltam', blocos[2].horas, 4);
  check(
    'o titular continua SEM horas (é o que protege o rateio no Excel)',
    !blocos[0].horasInformadas
  );

  // Segundo ciclo: reabrir de novo não degrada nada (era aqui que o save
  // seguinte apagava o que estava gravado).
  const duasVoltas = normalizeMeasurementBlocks(reabrir(relido), 'TITULAR');
  eq(
    'reabrir duas vezes não perde nada',
    duasVoltas.map(b => [b.instructorId, b.valorHH, b.horas ?? '-'].join(':')).join('|'),
    'TITULAR:100:-|PART:80:12|ACOMP:90:4'
  );

  /* ---- guarda de fonte: a correção está mesmo na tela ---- */
  const painel = ler('components/Measurement.tsx');
  const abertura = painel.slice(
    painel.indexOf('const handleOpenDetail'),
    painel.indexOf('const handleSaveMeasurement')
  );
  check('handleOpenDetail existe', abertura.length > 0);
  check(
    'e preserva o expenses gravado em vez de remontá-lo por lista branca',
    abertura.includes('...(m.expenses ?? {}),')
  );
  check(
    'o campo de valor hora/aula não renderiza um zero literal ("0100")',
    painel.includes("value={secao.valorHH ? String(secao.valorHH) : ''}")
  );
  check(
    'e campo limpo volta a NÃO INFORMADO, não a zero',
    painel.includes("setCampoDoBloco(secao.instructorId, 'valorHH', raw === '' ? undefined : Number(raw))")
  );

  // O painel conta pelo domínio, não por uma soma crua do JSON (que dava zero
  // para o titular).
  check(
    'o total do painel resolve o ausente pelo domínio',
    painel.includes('const ctxPainel = { demandDefaultHours: cargaPadrao, hibrida: isHibrida(demandaDaMedicao) };') &&
      // ...acrescido de titularesNaMedicao (salvaguarda da dividida) antes de somar os blocos.
      painel.includes('const ctxBlocos = { ...ctxPainel, titularesNaMedicao: countTitulares(blocos) };') &&
      painel.includes('blockHoraAula(b, ctxBlocos)')
  );
  check(
    'e as seções também',
    painel.includes('horasContadas: blockPanelHours(comPapel, {')
  );
  check(
    'aviso (não bloqueio) para acompanhante com valor e sem horas',
    painel.includes('acompanhantesSemHoras') && !/return;[\s\S]{0,80}acompanhantesSemHoras/.test(painel)
  );
}

/* ────────────────────────────────────────────────────────────────────────────
 * [11] HÍBRIDA — o default de horas vira pergunta explícita
 *
 * DEM-1556: CIPA-Mineração 40h, híbrida, 2 dias presenciais alocados. O campo
 * Horas abria com 40h "Puxado do Treinamento" — mas 40h é a carga TOTAL, e o
 * split presencial/online varia por demanda. Quem esquecia de corrigir pagava
 * a carga cheia. Regra: em híbrida nenhum papel herda default; o total da
 * pessoa é só despesas até alguém digitar (mesma semântica do acompanhante).
 * PRESENCIAL/ONLINE: zero mudança.
 * ────────────────────────────────────────────────────────────────────────── */
console.log('\n[11] Híbrida: sem default de horas — pergunta explícita');
{
  const CARGA_TOTAL = 40;
  const HIBRIDA = { demandDefaultHours: CARGA_TOTAL, hibrida: true };
  const PRESENCIAL = { demandDefaultHours: CARGA_TOTAL };

  // O JSON como o save grava: valorHH preenchido, SEM horas (ninguém digitou).
  const medicaoHibrida: any = {
    demandId: 'DEM-1556',
    attachments: [
      { category: 'HOSPEDAGEM', value: 300 },
      { category: 'ALMOCO', value: 45, instructorId: 'ACOMP' },
    ],
    expenses: {
      // classHours AUSENTE: a abertura em híbrida não pré-preenche.
      hourRate: 100,
      participantes: [
        { instructorId: 'TITULAR', papel: 'TITULAR', valorHH: 100 },
        { instructorId: 'ACOMP', papel: 'ACOMPANHANTE', valorHH: 90 },
      ],
    },
  };
  const blocos = normalizeMeasurementBlocks(medicaoHibrida, 'TITULAR');
  const titular = blocos[0];
  const acomp = blocos[1];

  /* --- painel híbrido: sem default --- */
  eq('titular de híbrida sem horas NÃO herda a carga total', blockPanelHours(titular, HIBRIDA), 0);
  eq('logo o hora/aula dele é zero até digitar', blockHoraAula(titular, HIBRIDA), 0);
  eq(
    'e o total da pessoa é só as despesas dela',
    blockExpenseBreakdown(medicaoHibrida, titular).total + blockHoraAula(titular, HIBRIDA),
    300
  );
  eq('acompanhante continua manual (não mudou)', blockPanelHours(acomp, HIBRIDA), 0);

  /* --- horas digitadas: conta normal --- */
  const digitado: any = {
    ...medicaoHibrida,
    expenses: {
      ...medicaoHibrida.expenses,
      participantes: [
        { instructorId: 'TITULAR', papel: 'TITULAR', horas: 16, valorHH: 100 },
        { instructorId: 'ACOMP', papel: 'ACOMPANHANTE', valorHH: 90 },
      ],
    },
  };
  const blocoDigitado = normalizeMeasurementBlocks(digitado, 'TITULAR')[0];
  eq('horas presenciais digitadas vencem (16h)', blockPanelHours(blocoDigitado, HIBRIDA), 16);
  eq('e o hora/aula é 16 × valorHH', blockHoraAula(blocoDigitado, HIBRIDA), 1600);
  eq('um 0 digitado também é decisão, não ausência',
    blockPanelHours({ ...blocoDigitado, horas: 0, horasInformadas: true }, HIBRIDA), 0);

  /* --- v1 (uma pessoa) híbrida: classHours ausente => hora/aula zero --- */
  const v1Hibrida: any = { attachments: [{ category: 'LOCOMOCAO', value: 120 }], expenses: { hourRate: 100 } };
  eq('v1 híbrida sem classHours: hora/aula zero', computeMeasurementTotals(v1Hibrida).horaAula, 0);
  eq('e o total com hora/aula é só despesas', computeMeasurementTotals(v1Hibrida).totalComHoraAula, 120);

  /* --- REGRESSÃO ANCORADA: presencial idêntico ao comportamento atual --- */
  eq('presencial: titular sem horas conta a carga da demanda', blockPanelHours(titular, PRESENCIAL), CARGA_TOTAL);
  eq('presencial: hora/aula = carga × valorHH', blockHoraAula(titular, PRESENCIAL), 4000);
  eq('presencial: acompanhante segue manual', blockPanelHours(acomp, PRESENCIAL), 0);
  eq('hibrida: false explícito é o mesmo que presencial',
    blockPanelHours(titular, { demandDefaultHours: CARGA_TOTAL, hibrida: false }), CARGA_TOTAL);

  /* --- CONTRAPROVA: aplicar o default de presencial numa híbrida tem de FALHAR --- */
  const comoEraAntes = blockHoraAula(titular, PRESENCIAL);   // o painel antigo, na DEM-1556
  eq('(contraprova) o default de presencial paga a carga cheia à híbrida: R$ 4.000', comoEraAntes, 4000);
  check(
    '...que é exatamente a armadilha: 40h pagas por 2 dias presenciais',
    comoEraAntes !== blockHoraAula(titular, HIBRIDA) && blockHoraAula(titular, HIBRIDA) === 0
  );

  /* --- a regra de modalidade aceita as grafias do cadastro --- */
  eq("'HIBRIDO' é híbrida", isHybridModality('HIBRIDO'), true);
  eq("'Híbrido' (com acento) é híbrida", isHybridModality('Híbrido'), true);
  eq("'hibrido ' (minúsculo, espaço) é híbrida", isHybridModality('hibrido '), true);
  eq("'PRESENCIAL' não é", isHybridModality('PRESENCIAL'), false);
  eq("'ONLINE' não é", isHybridModality('ONLINE'), false);
  eq('ausente não é', isHybridModality(undefined), false);

  /* --- guarda de fonte: a tela aplica a regra nas quatro pontas --- */
  const painel = ler('components/Measurement.tsx');
  const abertura = painel.slice(
    painel.indexOf('const handleOpenDetail'),
    painel.indexOf('const handleSaveMeasurement')
  );
  check('a modalidade do TREINAMENTO prevalece sobre a da demanda', painel.includes('isHybridModality(t?.modality ?? d.modality)'));
  check(
    'abrir a medição de híbrida NÃO pré-preenche classHours',
    abertura.includes('const horasIniciais = isHibrida(d) ? undefined : trainingHours;') &&
      abertura.includes('classHours: m.expenses?.classHours ?? horasIniciais,')
  );
  check(
    'v1: sem placeholder de carga total em híbrida',
    painel.includes("placeholder={_selIsHibrida ? '' : String(trainingDefaultHours || 0)}")
  );
  check(
    'v1: aviso âmbar com a carga total só como informação',
    painel.includes('Demanda híbrida: informe as horas presenciais realizadas') &&
      painel.includes('(carga total do treinamento: ${trainingDefaultHours}h)')
  );
  check(
    'v1: o botão de restaurar não traz a carga cheia de volta em híbrida',
    painel.includes('!_selIsHibrida && classHours !== trainingDefaultHours')
  );
  check(
    'v2: as seções resolvem com o contexto de híbrida',
    /horasContadas: blockPanelHours\(comPapel, \{\s*demandDefaultHours: classHours \|\| trainingDefaultHours,\s*hibrida: _selIsHibrida,/.test(painel)
  );
  check(
    'v2: legenda informativa por bloco (titular e participante), com a carga total',
    painel.includes('(carga total do treinamento: ${secao.horasPadrao}h)')
  );
  check(
    'Salvar e Finalizar: confirmação (não bloqueio) para HH preenchido e horas vazias',
    painel.includes('o hora/aula desta pessoa ficará zerado. Continuar?') &&
      /const continuar = window\.confirm\([\s\S]{0,300}if \(!continuar\) return;/.test(painel)
  );
  check(
    'Word: híbrida sem horas sai "não informado" (v1 e por pessoa)',
    painel.includes("hibridaDoc && !classHours ? 'não informado' : String(classHours)") &&
      painel.includes("b.papel === 'ACOMPANHANTE' || hibridaDoc")
  );
  check(
    'WhatsApp: híbrida sem horas sai "horas: não informado"',
    painel.includes("'⏱️ Horas presenciais: não informado\\n'") &&
      painel.includes("(semHoras ? ' (horas: não informado)' : '')")
  );
  // Nada novo no JSON: nenhum campo gravado por causa da híbrida.
  const gravacao = painel.slice(
    painel.indexOf('const participantesParaGravar'),
    painel.indexOf('updateMeasurement(cleaned)')
  );
  check('o trecho que monta o JSON gravado existe', gravacao.length > 0);
  check(
    'nenhum campo novo é gravado no JSON por causa da híbrida',
    !/hibrid/i.test(gravacao) && !painel.includes('expenses.hibrida')
  );
  // PRESENCIAL/ONLINE intocados: a legenda antiga e o default antigo continuam lá.
  check(
    'presencial/online: "Puxado do Treinamento" e o default continuam',
    painel.includes("'Puxado da Demanda' : 'Puxado do Treinamento'") &&
      painel.includes('const trainingHours = getDemandDefaultHours(d) || undefined;')
  );

  // A tabela do domínio documenta a linha nova.
  const dominio = ler('domain/measurementTotals.ts');
  check('a tabela de resoluções ganhou a linha de HÍBRIDA', dominio.includes('| HÍBRIDA ×') && dominio.includes('SEM DEFAULT'));
  check('e registra que a divergência do rateio do titular foi resolvida na planilha (não no rateio)',
    dominio.includes('Divergência resolvida') && dominio.includes('applyHybridBlankHours') && !dominio.includes('Divergência conhecida'));
}

/* ────────────────────────────────────────────────────────────────────────────
 * [12] "PAGO PELO INSTRUTOR" — a segunda flag do item de despesa
 *
 * Independente do `reembolsavel` (que é a flag da Vale). Só `true` conta; o
 * recorte por pessoa sai do mesmo laço do painel (`blockExpenseBreakdown` com
 * predicado); item sem dono marcado vai para o titular na v1 e na v2; e o
 * custo (Dashboard) não muda com a flag.
 * ────────────────────────────────────────────────────────────────────────── */
console.log('\n[12] Pago pelo instrutor');
{
  /* ---- default e leitura estrita ---- */
  eq('item antigo (sem o campo) NÃO é pago pelo instrutor', isPagoPeloInstrutor({ value: 10 } as any), false);
  eq('null idem', isPagoPeloInstrutor({ pagoPeloInstrutor: null } as any), false);
  eq('false idem', isPagoPeloInstrutor({ pagoPeloInstrutor: false } as any), false);
  eq('a STRING "true" não conta (só o booleano)', isPagoPeloInstrutor({ pagoPeloInstrutor: 'true' } as any), false);
  eq('true conta', isPagoPeloInstrutor({ pagoPeloInstrutor: true } as any), true);

  /* ---- matriz das quatro combinações: Vale × pagamento ---- */
  const MATRIZ: TotalizableMeasurement = {
    expenses: {},
    otherExpenses: [],
    attachments: [
      { category: 'HOSPEDAGEM', value: 100 },                                            // Vale entra | Excel não
      { category: 'LOCOMOCAO', value: 20, pagoPeloInstrutor: true },                      // Vale entra | Excel entra
      { category: 'ALMOCO', value: 3, reembolsavel: false },                              // Vale fora  | Excel não
      { category: 'JANTAR', value: 0.4, reembolsavel: false, pagoPeloInstrutor: true },   // Vale fora  | Excel entra
    ],
  };
  const vale = computePanelExpenseBreakdown(MATRIZ, { itemFilter: a => !isNaoReembolsavel(a) });
  const excel = computePanelExpenseBreakdown(MATRIZ, { itemFilter: isPagoPeloInstrutor });
  const tudo = computePanelExpenseBreakdown(MATRIZ);
  check('Vale: entram as duas linhas reembolsáveis (100 + 20)', Math.abs(vale.total - 120) < 1e-9, String(vale.total));
  check('Excel: entram as duas pagas pelo instrutor (20 + 0.4)', Math.abs(excel.total - 20.4) < 1e-9, String(excel.total));
  check('custo cheio: as quatro (123.4)', Math.abs(tudo.total - 123.4) < 1e-9, String(tudo.total));
  check('os dois recortes se cruzam: 1 item em ambos, 1 em nenhum', vale.itens === 2 && excel.itens === 2 && tudo.itens === 4);
  check(
    'a flag nova não altera o custo (mesmo total com e sem ela)',
    Math.abs(
      computePanelExpenseBreakdown({
        ...MATRIZ,
        attachments: MATRIZ.attachments!.map(a => ({ ...a, pagoPeloInstrutor: undefined })),
      }).total - tudo.total
    ) < 1e-9
  );
  check(
    'nem o não reembolsável da Vale',
    computeMeasurementTotals(MATRIZ).naoReembolsavel === computeMeasurementTotals({
      ...MATRIZ,
      attachments: MATRIZ.attachments!.map(a => ({ ...a, pagoPeloInstrutor: undefined })),
    }).naoReembolsavel
  );

  /* ---- recorte por pessoa: mesmo laço do painel, um && a mais ---- */
  {
    const V2_PAGO: TotalizableMeasurement = {
      ...V2,
      attachments: V2.attachments!.map((a, i) => (i === 1 || i === 3 ? { ...a, pagoPeloInstrutor: true } : a)),
      // i=1: LOCOMOCAO 120 do titular; i=3: HOSPEDAGEM 280 do P2
    };
    const blocos = normalizeMeasurementBlocks(V2_PAGO, TITULAR);
    const reembolsoDe = (id: string) =>
      blockExpenseBreakdown(V2_PAGO, blocos.find(b => b.instructorId === id)!, { itemFilter: isPagoPeloInstrutor });
    eq('titular: só a locomoção marcada (120)', reembolsoDe(TITULAR).total, 120);
    eq('P2: só a hospedagem marcada (280)', reembolsoDe(P2).total, 280);
    eq('P3: nada marcado', reembolsoDe(P3).total, 0);
    eq(
      'Σ reembolso por pessoa = recorte sobre a medição inteira',
      soma(blocos.map(b => blockExpenseBreakdown(V2_PAGO, b, { itemFilter: isPagoPeloInstrutor }).total)),
      computePanelExpenseBreakdown(V2_PAGO, { itemFilter: isPagoPeloInstrutor }).total
    );
    // Compat: sem predicado extra a função devolve o que sempre devolveu — e a
    // flag não muda o total do bloco (cada medição normalizada com os SEUS itens;
    // a partição é por identidade de objeto).
    eq(
      'sem predicado extra, blockExpenseBreakdown continua igual (compat)',
      blockExpenseBreakdown(V2_PAGO, blocos[0]).total,
      blockExpenseBreakdown(V2, normalizeMeasurementBlocks(V2, TITULAR)[0]).total
    );
  }

  /* ---- item SEM DONO marcado como pago vai para o titular — v1 e v2 ---- */
  {
    const semDonoPago = { category: 'ALMOCO' as const, value: 55, pagoPeloInstrutor: true };

    // v1: medição mono-pessoa numa demanda dividida entre dois titulares.
    const v1: TotalizableMeasurement = { expenses: { classHours: 8, hourRate: 100 }, otherExpenses: [], attachments: [semDonoPago] };
    const pessoasV1 = [
      { instructorId: 'T-PRINCIPAL', papel: 'TITULAR' as const },
      { instructorId: 'T-SEGUNDO', papel: 'TITULAR' as const },
    ];
    // Desde 09/2026 a dividida entre dois titulares abre em v2: os dois têm
    // bloco, e o item sem dono continua no PRINCIPAL.
    const r1 = resolvePersonBlocks(v1, { instructorId: 'T-PRINCIPAL' }, pessoasV1);
    eq('dividida v1: caminho por pessoa (2 titulares)', r1.v2, true);
    eq('dividida v1: o titular principal tem bloco', r1.blocoDe('T-PRINCIPAL')?.instructorId, 'T-PRINCIPAL');
    eq('dividida v1: o segundo titular também tem bloco', r1.blocoDe('T-SEGUNDO')?.instructorId, 'T-SEGUNDO');
    eq('dividida v1: o reembolso do item sem dono vai para o titular principal', blockExpenseBreakdown(r1.paraNormalizar, r1.blocoDe('T-PRINCIPAL')!, { itemFilter: isPagoPeloInstrutor }).total, 55);
    eq('dividida v1: e nada para o segundo', blockExpenseBreakdown(r1.paraNormalizar, r1.blocoDe('T-SEGUNDO')!, { itemFilter: isPagoPeloInstrutor }).total, 0);
    // Medição de UMA pessoa só continua v1.
    const r1solo = resolvePersonBlocks(v1, { instructorId: 'T-PRINCIPAL' }, [pessoasV1[0]]);
    eq('titular único: caminho mono-pessoa', r1solo.v2, false);
    eq('titular único: o bloco é dele', r1solo.blocoDe('T-PRINCIPAL')?.instructorId, 'T-PRINCIPAL');

    // v2: cliente com acompanhante, sem nada gravado ainda — a segunda
    // categoria já força o caminho por pessoa.
    const v2: TotalizableMeasurement = { expenses: {}, otherExpenses: [], attachments: [semDonoPago, { category: 'LOCOMOCAO', value: 30, instructorId: 'ACOMP', pagoPeloInstrutor: true }] };
    const pessoasV2 = [
      { instructorId: 'TIT', papel: 'TITULAR' as const },
      { instructorId: 'ACOMP', papel: 'ACOMPANHANTE' as const },
    ];
    const r2 = resolvePersonBlocks(v2, { instructorId: 'TIT' }, pessoasV2);
    eq('v2: caminho por pessoa mesmo sem bloco gravado', r2.v2, true);
    eq('v2: dois blocos', r2.blocos.length, 2);
    eq('v2: item sem dono marcado vai para o titular', blockExpenseBreakdown(r2.paraNormalizar, r2.blocoDe('TIT')!, { itemFilter: isPagoPeloInstrutor }).total, 55);
    eq('v2: item do acompanhante fica com ele', blockExpenseBreakdown(r2.paraNormalizar, r2.blocoDe('ACOMP')!, { itemFilter: isPagoPeloInstrutor }).total, 30);
    eq('v2: papel do bloco do acompanhante vem da lista', r2.blocoDe('ACOMP')?.papel, 'ACOMPANHANTE');

    // v2 com bloco gravado: o gravado vence o vazio; dono removido cai no titular.
    const v2g: TotalizableMeasurement = {
      expenses: { participantes: [{ instructorId: 'TIT', papel: 'TITULAR', horas: 8, valorHH: 100 }, { instructorId: 'REMOVIDO', papel: 'ACOMPANHANTE', horas: 4 }] },
      otherExpenses: [],
      attachments: [{ category: 'CAFE', value: 7, instructorId: 'REMOVIDO', pagoPeloInstrutor: true }],
    };
    const r3 = resolvePersonBlocks(v2g, { instructorId: 'TIT' }, pessoasV2);
    eq('v2 gravado: horas do bloco gravado sobrevivem', r3.blocoDe('TIT')?.horas, 8);
    eq('v2 gravado: acompanhante do cadastro sem bloco gravado entra vazio', r3.blocoDe('ACOMP')?.horasInformadas, false);
    eq('v2 gravado: item de dono REMOVIDO do cadastro cai no titular', blockExpenseBreakdown(r3.paraNormalizar, r3.blocoDe('TIT')!, { itemFilter: isPagoPeloInstrutor }).total, 7);
  }

  /* ---- o dataset Medições usa o helper (uma regra só) ---- */
  const dataset = ler('domain/exports/datasets/medicoes.ts');
  check('o dataset Medições importa resolvePersonBlocks', dataset.includes("from '../../measurementPersonBlocks'"));
  check('e não tem mais a cópia local da decisão v1/v2', !dataset.includes('const temSegundaCategoria') && !dataset.includes('normalizeMeasurementBlocks('));
}

/* ────────────────────────────────────────────────────────────────────────────
 * [13] ACOMPANHANTE SEM HORAS NA PLANILHA + reembolso por pessoa + reconcile
 *
 * O override continua NÃO gerando linha para acompanhante sem horas (bloco [8],
 * intocado). Quem gera é a montagem do export, a partir do CADASTRO
 * (domain/paymentRows.ts): a pessoa aparece com Horas em branco, com ou sem
 * medição salva. Zero digitado continua fora. E o reconcile aprende a aceitar
 * essa linha só quando o export concorda com o motivo.
 * ────────────────────────────────────────────────────────────────────────── */
console.log('\n[13] Acompanhante sem horas gera linha (montagem do export)');
{
  const DEMANDA: any = {
    id: 'DEM-A', tipo: 'cliente', dateMode: 'CONTINUO',
    startDate: '2026-07-06T08:00', endDate: '2026-07-07T18:00', instructorId: 'TIT',
  };
  const D1 = '2026-07-06';
  const D2 = '2026-07-07';
  const alocTitular = [{ id: 'IA-1', demandId: 'DEM-A', instructorId: 'TIT', startDate: D1, endDate: D2 }];
  const acompDias = [
    { demandId: 'DEM-A', instructorId: 'ACOMP', startDate: D1 + 'T08:00' },
    { demandId: 'DEM-A', instructorId: 'ACOMP', startDate: D2 + 'T08:00' },
  ];
  const rateio = [{ demandId: 'DEM-A', instructorId: 'TIT' }];
  const base = {
    demands: [DEMANDA],
    eligibleDemandIds: new Set(['DEM-A']),
    instructorAllocations: alocTitular,
    participants: [],
    companions: acompDias,
    covered: rateio,
    periodStart: D1,
    periodEnd: D2,
  };

  /* ---- SEM medição salva: a pessoa aparece do mesmo jeito ---- */
  {
    const rows = buildCompanionRowsWithoutHours({ ...base, measurements: [] });
    eq('sem medição: uma linha para o acompanhante', rows.length, 1);
    eq('com horas NULL (não 0)', rows[0].horas, null);
    eq('e horasInformadas = false', rows[0].horasInformadas, false);
    eq('papel Acompanhante (chave de tarifa)', rows[0].papel, 'ACOMPANHANTE');
    eq('com os dias dele', rows[0].dias.join(','), [D1, D2].join(','));
    check('(contraprova) o override continua sem gerar essa linha',
      applyMeasurementOverrides({ rows: [], measurements: [], demands: [DEMANDA], companions: acompDias }).length === 0);
  }

  /* ---- COM medição salva e bloco sem horas: idem ---- */
  {
    const m = { demandId: 'DEM-A', attachments: [], otherExpenses: [], expenses: { participantes: [{ instructorId: 'TIT', papel: 'TITULAR' }, { instructorId: 'ACOMP', papel: 'ACOMPANHANTE', valorHH: 90 }] } };
    const rows = buildCompanionRowsWithoutHours({ ...base, measurements: [m as any] });
    eq('com medição e bloco sem horas: uma linha', rows.length, 1);
  }

  /* ---- horas digitadas > 0: o override já cobriu; aqui NÃO duplica ---- */
  {
    const m = { demandId: 'DEM-A', attachments: [], otherExpenses: [], expenses: { participantes: [{ instructorId: 'TIT', papel: 'TITULAR' }, { instructorId: 'ACOMP', papel: 'ACOMPANHANTE', horas: 4 }] } };
    const doOverride = applyMeasurementOverrides({
      rows: [{ instructorId: 'TIT', demandId: 'DEM-A', horas: 8, dias: [D1, D2], dividida: false }],
      measurements: [m as any], demands: [DEMANDA], companions: acompDias,
    });
    eq('(cenário) o override gerou a linha do acompanhante com 4h', doOverride.find(r => r.instructorId === 'ACOMP')?.horas, 4);
    const rows = buildCompanionRowsWithoutHours({ ...base, measurements: [m as any], covered: doOverride });
    eq('a montagem não duplica quem já tem linha', rows.length, 0);
  }

  /* ---- ZERO digitado: decisão, não ausência — continua fora ---- */
  {
    const m = { demandId: 'DEM-A', attachments: [], otherExpenses: [], expenses: { participantes: [{ instructorId: 'TIT', papel: 'TITULAR' }, { instructorId: 'ACOMP', papel: 'ACOMPANHANTE', horas: 0 }] } };
    const rows = buildCompanionRowsWithoutHours({ ...base, measurements: [m as any] });
    eq('zero digitado não vira linha em branco', rows.length, 0);
  }

  /* ---- recortes: elegibilidade, período, titular-que-também-acompanha, interna ---- */
  eq('demanda não elegível: nada', buildCompanionRowsWithoutHours({ ...base, measurements: [], eligibleDemandIds: new Set() }).length, 0);
  eq('fora do período: nada', buildCompanionRowsWithoutHours({ ...base, measurements: [], periodStart: '2026-08-01', periodEnd: '2026-08-31' }).length, 0);
  eq(
    'recorte parcial do período: só o dia dentro',
    buildCompanionRowsWithoutHours({ ...base, measurements: [], periodStart: D2, periodEnd: D2 })[0]?.dias.join(','),
    D2
  );
  eq(
    'quem já é titular na demanda não vira acompanhante',
    buildCompanionRowsWithoutHours({ ...base, measurements: [], companions: [{ demandId: 'DEM-A', instructorId: 'TIT', startDate: D1 }] }).length,
    0
  );
  eq(
    'interna não tem acompanhante (participante é titular pleno)',
    buildCompanionRowsWithoutHours({ ...base, measurements: [], demands: [{ ...DEMANDA, tipo: 'interna' }] }).length,
    0
  );

  /* ---- reembolso por pessoa ---- */
  {
    const pessoas = [{ instructorId: 'TIT', papel: 'TITULAR' as const }, { instructorId: 'ACOMP', papel: 'ACOMPANHANTE' as const }];
    const m = {
      demandId: 'DEM-A', otherExpenses: [{ id: 'O1' }], expenses: {},
      attachments: [
        { category: 'HOSPEDAGEM', value: 300, pagoPeloInstrutor: true },                       // sem dono -> titular
        { category: 'LOCOMOCAO', value: 80, instructorId: 'ACOMP', pagoPeloInstrutor: true },
        { category: 'ALMOCO', value: 40, instructorId: 'ACOMP' },                               // Colabor pagou: fora
        { category: 'OUTROS', value: 25, otherId: 'O1', instructorId: 'ACOMP', pagoPeloInstrutor: true, reembolsavel: false },
      ],
    };
    const t = reembolsoDaPessoa(m as any, DEMANDA, pessoas, 'TIT');
    const a = reembolsoDaPessoa(m as any, DEMANDA, pessoas, 'ACOMP');
    eq('titular: hospedagem sem dono marcada (300)', t.hospedagem, 300);
    eq('titular: total 300', t.total, 300);
    eq('acompanhante: locomoção 80', a.locomocao, 80);
    eq('acompanhante: outros 25 (não reembolsável pela Vale, mas pago por ele)', a.outros, 25);
    eq('acompanhante: almoço pago pela Colabor fica fora', a.alimentacao, 0);
    eq('acompanhante: total 105', a.total, 105);
    eq('sem medição: zero', reembolsoDaPessoa(undefined, DEMANDA, pessoas, 'TIT').total, 0);
    eq('pessoa sem bloco (2º titular v1): zero', reembolsoDaPessoa({ ...m, attachments: [m.attachments[0]] } as any, DEMANDA, [{ instructorId: 'TIT', papel: 'TITULAR' }, { instructorId: 'T2', papel: 'TITULAR' }], 'T2').total, 0);
  }

  /* ---- reconcile: a linha sem horas só passa com o motivo certo ---- */
  {
    const excel = [{
      instructorId: 'ACOMP', nome: 'Acompanhante',
      linhas: [{ demandId: 'DEM-A', horas: null, horasInformadas: false }],
    }, {
      instructorId: 'TIT', nome: 'Titular',
      linhas: [{ demandId: 'DEM-A', horas: 8, horasInformadas: true }],
    }];
    const exportRow = (over: Partial<any>) => ({
      demand: { id: 'DEM-A' }, instructorId: 'ACOMP', horasPagamento: null,
      origemHoras: ORIGEM_ACOMPANHANTE_SEM_HORAS, diasPagamento: '', elegivelPagamento: false, ...over,
    });
    const titularRow = { demand: { id: 'DEM-A' }, instructorId: 'TIT', horasPagamento: 8, origemHoras: 'Rateio da alocação', diasPagamento: '06/07/2026 a 07/07/2026', elegivelPagamento: true };

    const ok = compareExcelWithExport(excel, [exportRow({}), titularRow], D1, '2026-07-31');
    eq('export concorda (em branco + origem certa): sem-horas ok, 0 falhas', `${ok.semHoras}/${ok.iguais}/${ok.falhas}`, '1/1/0');

    const origemErrada = compareExcelWithExport(excel, [exportRow({ origemHoras: 'Sem horas de pagamento (> 0)' }), titularRow], D1, '2026-07-31');
    eq('origem diferente no export: FALHA', origemErrada.falhas, 1);

    const comHoras = compareExcelWithExport(excel, [exportRow({ horasPagamento: 4, origemHoras: 'Informada na medição' }), titularRow], D1, '2026-07-31');
    eq('export com horas onde o Excel não tem: FALHA', comHoras.falhas, 1);

    const semDataset = compareExcelWithExport(excel, [titularRow], D1, '2026-07-31');
    eq('sem linha no export (demanda sem medição): fora-do-dataset, não falha', `${semDataset.foraDoDataset}/${semDataset.falhas}`, '1/0');

    check('a linha sem horas não entra na soma do instrutor',
      ok.porInstrutor.find(p => p.nome === 'Acompanhante') === undefined || ok.porInstrutor.find(p => p.nome === 'Acompanhante')!.excel === 0);
  }

  /* ---- o service usa o módulo, com o MESMO recorte de elegibilidade ---- */
  const svc = ler('services/medicaoExportService.ts');
  check('o service monta a linha do acompanhante pelo módulo puro', svc.includes('buildCompanionRowsWithoutHours({'));
  check('com as linhas do override como já cobertas', svc.includes('covered: hoursRows,'));
  check('e o mesmo Set de elegíveis do override', svc.includes('const eligibleDemandIds = eligibleDemandIdsForPayment({') && (svc.match(/eligibleDemandIds,/g) ?? []).length >= 2);
  check('o reembolso por pessoa vem do módulo puro', svc.includes('reembolso: reembolsoDaPessoa('));
  check('horas null atravessam sem virar 0', svc.includes('horas: row.horas === null ? null :'));
  const runner = ler('scripts/reconcileExportacoes.ts');
  check('o reconcile usa o comparador puro', runner.includes("from './reconcileExportacoesCore'") && runner.includes('compareExcelWithExport(blocks, rows, start, end)'));
}

/* ────────────────────────────────────────────────────────────────────────────
 * [14] PAINEL — flag nova ao lado da antiga, totais e avisos
 * (guardas de fonte: o painel não roda em Node)
 * ────────────────────────────────────────────────────────────────────────── */
console.log('\n[14] Painel: "Pago pelo instrutor" ao lado de "Não reembolsa"');
{
  const item = ler('components/measurement/ExpenseItemRow.tsx');
  check('a linha do item lê as duas flags pelos helpers do domínio', item.includes('isNaoReembolsavel(a)') && item.includes('isPagoPeloInstrutor(a)'));
  check('rótulo da flag da Vale diz o estado', item.includes('Não reembolsa') && !item.includes("'Nao reemb.'"));
  check('rótulo da flag nova diz o estado', item.includes('Pago pelo instrutor'));
  check('tooltip da Vale', item.includes('Fica fora da medição da Vale'));
  check('tooltip do pagamento', item.includes('Entra no Excel de pagamento do instrutor'));
  check('ativa: âmbar (Vale) e azul (pagamento)', item.includes('bg-amber-100 text-amber-700') && item.includes('bg-blue-100 text-blue-700'));
  check('a flag nova só depende do handler (aparece em interna também)', item.includes('{onTogglePagoPeloInstrutor && (') && !/showPagoPeloInstrutor/.test(item));
  check('item sem dono marcado avisa para quem vai o reembolso', item.includes('o reembolso vai para {donoPadraoNome} (titular)'));
  const p = ler('components/Measurement.tsx');
  check('a regra do botão antigo não mudou (toggle de reembolsavel === false)', p.includes('a.id === id ? { ...a, reembolsavel: a.reembolsavel === false } : a'));
  check('o toggle novo inverte pelo helper (nunca grava a string "true")', p.includes('{ ...a, pagoPeloInstrutor: !isPagoPeloInstrutor(a) }'));
  // 13 desde 12/2026: o card Combustível entrou nas duas versões do painel.
  eq('o handler chega a todos os CategoryBlock (13: 6 por pessoa + 6 v1 + Outros)', (p.match(/onTogglePagoPeloInstrutor=\{handleTogglePagoPeloInstrutor\}/g) ?? []).length, 13);
  check('a flag nova NÃO é escondida em interna', !/onTogglePagoPeloInstrutor=\{!_selIsInterna/.test(p));
  check('seção da pessoa mostra "a reembolsar ao instrutor" pelo mesmo laço do painel',
    p.includes("reembolso: blockExpenseBreakdown(paraNormalizar as any, b, { itemFilter: isPagoPeloInstrutor }).total") &&
      p.includes('a reembolsar ao instrutor: {formatCurrency(secao.reembolso)}'));
  check('rodapé mostra o total a reembolsar', p.includes('A reembolsar ao instrutor') && p.includes('formatCurrency(reembolsoInstrutorTotal)'));
  check('WhatsApp idem (por pessoa e total)', p.includes('a reembolsar ao instrutor: ${formatCurrency(x.reembolso)}') && p.includes('💸 A reembolsar ao instrutor:'));
  check('alerta do acompanhante sem horas diz que ele SAI na planilha (em branco), não que fica de fora',
    p.includes('Horas em branco (célula amarela)') && !p.includes('NÃO entra na planilha de pagamento'));
  // A dividida passou a abrir em seções por pessoa (09/2026): o aviso "reembolso
  // atribuído a X" saiu porque cada titular lança o que pagou na própria seção.
  check('demanda dividida abre em seções: o aviso de atribuição ao principal saiu',
    !p.includes('reembolsoAtribuidoA') && !p.includes('titularesDaDemanda'));
  check('titular de dividida vê a legenda "Rateio por dias: X de Y"',
    p.includes('Rateio por dias: {secao.rateioLegenda.dias} de {secao.rateioLegenda.total}'));
  check('o placeholder do titular de dividida é a fatia (horasPadraoDaPessoa lê fatiasVivas)',
    p.includes("if (papel === 'TITULAR' && fatiasVivas[instructorId] !== undefined) return fatiasVivas[instructorId];"));
  check('abrir uma v1 em demanda com 2+ pessoas materializa os blocos (valorHH = hourRate, fatia viva) só no estado',
    p.includes('if (pessoas.length > 1 && gravados.length === 0) {') && p.includes('const { blocos } = resolvePersonBlocks(next as any, d, pessoas, { horasRateio: fatias });'));
  check('o salvar regrava a fatia viva em horasRateio (nunca em horas)',
    p.includes('if (fatia !== undefined) bloco.horasRateio = fatia;') && !p.includes('bloco.horas = fatia'));
  check('WhatsApp diz "(rateio por dias)" para o titular de dividida sem horas digitadas',
    p.includes("x.rateioLegenda ? ' (rateio por dias)' : ''"));
  check('totais do topo, seções e Word passam titularesNaMedicao (salvaguarda de N cargas)',
    (p.match(/titularesNaMedicao/g) ?? []).length >= 4);
  check('o titular das seções recebe donoPadraoNome (aviso de item sem dono) — nas 6 categorias por pessoa', (p.match(/donoPadraoNome=\{secao\.titular \? secao\.nome : undefined\}/g) ?? []).length === 6);
}

/* ────────────────────────────────────────────────────────────────────────────
 * [15] BLINDAGEM — "Híbrido" com acento é híbrida no rateio de pagamento
 *
 * O rateio tinha um normalizador local SEM remoção de acento: um treinamento
 * gravado como "Híbrido" cairia na carga cheia em vez das horas práticas. O
 * banco hoje só tem HIBRIDO em caixa alta (conferido em 09/2026) — isto prende
 * o comportamento para o dia em que alguém digitar com acento.
 * ────────────────────────────────────────────────────────────────────────── */
console.log('\n[15] Blindagem: grafias de "híbrido" no rateio de pagamento');
{
  const GRAFIAS = ['Híbrido', 'hibrido', 'HÍBRIDA', 'Hibrida', 'HIBRIDO', 'híbrido ', 'Hí-brido'];
  const horasRateio = (modality: string) => {
    const rows = computeInstructorHoursByDemand({
      demands: [{ id: 'D-H', trainingId: 'T-H', modality: 'PRESENCIAL', dateMode: 'CONTINUO', startDate: '2026-03-02T08:00', endDate: '2026-03-06T17:00', status: 'CONCLUIDA' }] as any,
      instructorAllocations: [{ id: 'a', demandId: 'D-H', instructorId: 'A', startDate: '2026-03-06', endDate: '2026-03-06' }],
      trainings: [{ id: 'T-H', name: 'CIPA', hours: 40, practicalHours: 8, modality }] as any,
      measurements: [],
      periodStart: '2026-03-01',
      periodEnd: '2026-03-31',
    });
    return rows.find(r => r.instructorId === 'A')?.horas ?? null;
  };
  for (const g of GRAFIAS) {
    eq(`rateio: "${g}" paga as horas práticas (8h), não a carga cheia`, horasRateio(g), 8);
    eq(`isHybridModality("${g}")`, isHybridModality(g), true);
  }
  eq('(contraprova) PRESENCIAL paga a carga cheia (40h)', horasRateio('PRESENCIAL'), 40);
  eq('(contraprova) isHybridModality("PRESENCIAL") = false', isHybridModality('PRESENCIAL'), false);

  const ih = ler('domain/instructorHours.ts');
  check('instructorHours usa a normalização única do projeto (canonicalModality)', ih.includes("import { canonicalModality, MODALITY_UNSET } from './modalityOptions';"));
  check('e não tem mais normalizador local', !ih.includes('const normalizeModality'));
  const mr = ler('domain/modalityRules.ts');
  check('isHybridModality também usa canonicalModality', mr.includes("canonicalModality(m) === 'HIBRIDO'"));
}

/* ────────────────────────────────────────────────────────────────────────────
 * [16] HÍBRIDA SEM HORAS PRESENCIAIS NO EXCEL — Horas em branco, não o rateio
 *
 * O rateio (instructorHours) continua devolvendo as horas práticas: o
 * Dashboard depende dele. Quem apaga as horas da LINHA DA PLANILHA é
 * `applyHybridBlankHours`, pelo mesmo critério do painel (`horasInformadasDe`).
 * ────────────────────────────────────────────────────────────────────────── */
console.log('\n[16] Híbrida sem horas presenciais informadas: Horas em branco no Excel');
{
  const T_HIB = { id: 'T-HIB', modality: 'HIBRIDO' };
  const T_PRE = { id: 'T-PRE', modality: 'PRESENCIAL' };
  const DEM_HIB: any = { id: 'D-HIB', tipo: 'cliente', trainingId: 'T-HIB', modality: 'PRESENCIAL', instructorId: 'TIT', dateMode: 'CONTINUO', startDate: '2026-07-06T08:00', endDate: '2026-07-07T18:00' };
  const DEM_PRE: any = { ...DEM_HIB, id: 'D-PRE', trainingId: 'T-PRE' };
  const DEM_INT: any = { id: 'D-INT', tipo: 'interna', modality: 'HIBRIDO', instructorId: 'TIT', dateMode: 'CONTINUO', startDate: '2026-07-06T08:00', endDate: '2026-07-06T18:00' };
  const aloc = [
    { id: 'a1', demandId: 'D-HIB', instructorId: 'TIT', startDate: '2026-07-06', endDate: '2026-07-06' },
    { id: 'a2', demandId: 'D-HIB', instructorId: 'T2', startDate: '2026-07-07', endDate: '2026-07-07' },
    { id: 'a3', demandId: 'D-PRE', instructorId: 'TIT', startDate: '2026-07-06', endDate: '2026-07-07' },
  ];
  const linha = (demandId: string, instructorId: string, horas: number) =>
    ({ demandId, instructorId, horas, horasInformadas: true, dias: ['2026-07-06'], dividida: false });
  const base = { demands: [DEM_HIB, DEM_PRE, DEM_INT], trainings: [T_HIB, T_PRE], instructorAllocations: aloc, participants: [], companions: [] };
  const aplicar = (rows: any[], measurements: any[]) => applyHybridBlankHours(rows, { ...base, measurements });
  const semHoras = (r: any) => r.horas === null && r.horasInformadas === false && r.motivoSemHoras === 'HIBRIDA';

  /* --- sem medição salva: ninguém informou -> em branco --- */
  {
    const out = aplicar([linha('D-HIB', 'TIT', 4), linha('D-PRE', 'TIT', 16)], []);
    check('híbrida sem medição: Horas em branco, motivo HIBRIDA', semHoras(out[0]));
    eq('presencial: intacta (16h)', out[1].horas, 16);
    eq('presencial: continua informada', out[1].horasInformadas, true);
  }

  /* --- v1 de titular ÚNICO: classHours informado mantém o rateio --- */
  {
    const alocSolo = [{ id: 'a1', demandId: 'D-HIB', instructorId: 'TIT', startDate: '2026-07-06', endDate: '2026-07-07' }];
    const v1Informada = { demandId: 'D-HIB', attachments: [], otherExpenses: [], expenses: { classHours: 8, hourRate: 100 } };
    const out = applyHybridBlankHours([linha('D-HIB', 'TIT', 8)], { ...base, instructorAllocations: alocSolo, measurements: [v1Informada] });
    eq('v1 titular único com classHours: mantém o rateio (8h)', out[0].horas, 8);

    const v1Vazia = { demandId: 'D-HIB', attachments: [], otherExpenses: [], expenses: { hourRate: 100 } };
    const out2 = applyHybridBlankHours([linha('D-HIB', 'TIT', 8)], { ...base, instructorAllocations: alocSolo, measurements: [v1Vazia] });
    check('v1 titular único sem classHours: em branco', semHoras(out2[0]));
  }

  /* --- híbrida DIVIDIDA com medição v1: MUDANÇA DE COMPORTAMENTO (09/2026) --- */
  // A dividida abre em v2, e no v2 o `classHours` é a carga da demanda, não as
  // horas presenciais de alguém: os dois titulares saem em branco até digitar.
  // Aceito no parecer; registrado no MANUAL e no README_reembolso.
  {
    const v1Informada = { demandId: 'D-HIB', attachments: [], otherExpenses: [], expenses: { classHours: 8, hourRate: 100 } };
    const out = aplicar([linha('D-HIB', 'TIT', 4), linha('D-HIB', 'T2', 4)], [v1Informada]);
    check('híbrida dividida v1 (classHours gravado): os DOIS titulares em branco até digitar', semHoras(out[0]) && semHoras(out[1]));
  }

  /* --- v2: o bloco de CADA pessoa decide --- */
  {
    const v2 = {
      demandId: 'D-HIB', attachments: [], otherExpenses: [],
      expenses: { participantes: [{ instructorId: 'TIT', papel: 'TITULAR', horas: 6, valorHH: 100 }, { instructorId: 'T2', papel: 'TITULAR', valorHH: 100 }] },
    };
    const out = aplicar([linha('D-HIB', 'TIT', 6), linha('D-HIB', 'T2', 4)], [v2]);
    eq('v2: quem digitou mantém (6h, já via override)', out[0].horas, 6);
    check('v2: quem não digitou fica em branco', semHoras(out[1]));

    const v2Zero = { ...v2, expenses: { participantes: [{ instructorId: 'TIT', papel: 'TITULAR', horas: 0, valorHH: 100 }] } };
    const out2 = aplicar([linha('D-HIB', 'TIT', 0)], [v2Zero]);
    eq('v2: zero digitado é informado — não vira branco', out2[0].horasInformadas, true);
  }

  /* --- fora do alcance: interna, acompanhante já sem horas --- */
  {
    const out = aplicar([linha('D-INT', 'TIT', 8)], []);
    eq('interna nunca é híbrida para pagamento (8h intactas)', out[0].horas, 8);
    const acomp: any = { demandId: 'D-HIB', instructorId: 'ACOMP', horas: null, horasInformadas: false, motivoSemHoras: 'ACOMPANHANTE', dias: [], dividida: true, papel: 'ACOMPANHANTE' };
    eq('acompanhante sem horas mantém o motivo dele', aplicar([acomp], [])[0].motivoSemHoras, 'ACOMPANHANTE');
    check('não muta a lista de entrada', (() => { const r = [linha('D-HIB', 'TIT', 4)]; aplicar(r, []); return r[0].horas === 4; })());
  }

  /* --- o critério é o do painel: isHibridaParaPagamento aceita as grafias --- */
  eq('treinamento "Híbrido" (acento) é híbrida', isHibridaParaPagamento(DEM_HIB, { id: 'x', modality: 'Híbrido' }), true);
  eq('treinamento manda sobre a demanda (demanda HIBRIDO, treinamento PRESENCIAL)', isHibridaParaPagamento({ ...DEM_HIB, modality: 'HIBRIDO' }, T_PRE), false);
  eq('sem treinamento, vale a modalidade da demanda', isHibridaParaPagamento({ ...DEM_HIB, modality: 'HIBRIDO' }, undefined), true);

  /* --- reconcile aceita a origem da híbrida (e só ela ou a do acompanhante) --- */
  {
    const excel = [{ instructorId: 'TIT', nome: 'Titular', linhas: [{ demandId: 'D-HIB', horas: null, horasInformadas: false }] }];
    const row = (origemHoras: string, horasPagamento: number | null = null) => ({
      demand: { id: 'D-HIB' }, instructorId: 'TIT', horasPagamento, origemHoras, diasPagamento: '06/07/2026', elegivelPagamento: true,
    });
    eq('origem "Híbrida sem horas presenciais informadas": sem-horas ok', compareExcelWithExport(excel, [row(ORIGEM_HIBRIDA_SEM_HORAS)], '2026-07-01', '2026-07-31').semHoras, 1);
    eq('origem de rateio com Excel em branco: FALHA', compareExcelWithExport(excel, [row('Rateio da alocação', 4)], '2026-07-01', '2026-07-31').falhas, 1);
  }

  /* --- guardas de fonte --- */
  const svc = ler('services/medicaoExportService.ts');
  check('o service aplica applyHybridBlankHours sobre as linhas do override, antes do workbook',
    svc.includes('...applyHybridBlankHours(') && svc.indexOf('applyHybridBlankHours(') < svc.indexOf('for (const row of linhasPagamento)'));
  const ds = ler('domain/exports/datasets/medicoes.ts');
  check('o dataset Medições usa o MESMO critério (horasInformadasDe) e a origem nova',
    ds.includes('!horasInformadasDe(pessoa.instructorId)') && ds.includes("'Híbrida sem horas presenciais informadas'"));
  const totals = ler('domain/measurementTotals.ts');
  check('computeMeasurementTotals documenta que ignora hibrida de propósito (Dashboard = carga total)',
    totals.includes('`ctx.hibrida` é IGNORADO aqui DE PROPÓSITO'));
}

/* ────────────────────────────────────────────────────────────────────────────
 * [17] CLIENTE DIVIDIDA ENTRE DOIS TITULARES — seções por pessoa
 *
 *   • `rateioDaDemanda` extraída: as linhas de computeInstructorHoursByDemand
 *     são a composição dela (DEM-359 e split), byte a byte;
 *   • `horasRateio`: a fatia do titular sem horas; Σ blocos = total da v1 em
 *     computeMeasurementTotals, aggregateMeasurements e a quebra de despesas;
 *   • salvaguarda: 2 titulares sem fatia gravada → carga ÷ 2, nunca inteira;
 *   • precedência do titular: id do principal ANTES do papel;
 *   • Excel idêntico sem horas digitadas (o override não lê horasRateio);
 *   • Vale e BM não leem horasRateio.
 * ────────────────────────────────────────────────────────────────────────── */
console.log('\n[17] Cliente dividida: fatia por titular, Σ blocos = v1, Excel idêntico');
{
  const DEM: any = { id: 'D-SPL', tipo: 'cliente', trainingId: 'T-PRE', modality: 'PRESENCIAL', instructorId: 'CLAYTON', dateMode: 'CONTINUO', startDate: '2026-03-09T08:00', endDate: '2026-03-12T17:00', status: 'CONCLUIDA' };
  const T_PRE = { id: 'T-PRE', name: 'NR 35', hours: 16, practicalHours: null, modality: 'PRESENCIAL' };
  const ALOC = [
    // Ademilson começa antes: sem a regra do principal, ele seria o primeiro.
    { id: 'a', demandId: 'D-SPL', instructorId: 'ADEMILSON', startDate: '2026-03-09', endDate: '2026-03-10' },
    { id: 'b', demandId: 'D-SPL', instructorId: 'CLAYTON', startDate: '2026-03-11', endDate: '2026-03-12' },
  ];
  const V1: any = {
    demandId: 'D-SPL', otherExpenses: [{ id: 'O1' }],
    expenses: { classHours: 16, hourRate: 100 },
    attachments: [
      { category: 'HOSPEDAGEM', value: 300 },                                   // sem dono -> principal
      { category: 'LOCOMOCAO', value: 120, pagoPeloInstrutor: true },           // sem dono -> principal
      { category: 'OUTROS', value: 30, otherId: 'O1', instructorId: 'ADEMILSON', pagoPeloInstrutor: true },
    ],
  };

  /* ---- rateioDaDemanda: identidade com computeInstructorHoursByDemand ---- */
  {
    const rows = computeInstructorHoursByDemand({ demands: [DEM], instructorAllocations: ALOC as any, trainings: [T_PRE] as any, measurements: [V1], periodStart: '2026-03-01', periodEnd: '2026-03-31' });
    const r = rateioDaDemanda(DEM, ALOC, 16, '2026-03-01', '2026-03-31')!;
    eq('split: 2 linhas nos dois', `${rows.length}/${r.linhas.length}`, '2/2');
    for (const l of r.linhas) {
      const row = rows.find(x => x.instructorId === l.instructorId)!;
      eq(`split ${l.instructorId}: horas idênticas`, row.horas, l.horas);
      eq(`split ${l.instructorId}: dias idênticos`, row.dias.join(','), l.dias.join(','));
      eq(`split ${l.instructorId}: dividida`, row.dividida, r.dividida);
    }
    eq('split: 8h + 8h', soma(rows.map(x => x.horas)), 16);

    // DEM-359: híbrido, 5 dias cadastrados, 1 alocado -> practicalHours inteiras.
    const HIB: any = { id: 'D-359', trainingId: 'T-H', modality: 'HIBRIDO', dateMode: 'CONTINUO', startDate: '2026-03-02', endDate: '2026-03-06', status: 'CONCLUIDA' };
    const T_H = { id: 'T-H', name: 'NR 20', hours: 12, practicalHours: 4, modality: 'HIBRIDO' };
    const a359 = [{ id: 'x', demandId: 'D-359', instructorId: 'A', startDate: '2026-03-06', endDate: '2026-03-06' }];
    const rows359 = computeInstructorHoursByDemand({ demands: [HIB], instructorAllocations: a359 as any, trainings: [T_H] as any, measurements: [], periodStart: '2026-03-01', periodEnd: '2026-03-31' });
    const r359 = rateioDaDemanda(HIB, a359, 4, '2026-03-01', '2026-03-31')!;
    eq('DEM-359: 4h nos dois', `${rows359[0]?.horas}/${r359.linhas[0]?.horas}`, '4/4');
    eq('DEM-359: dia único nos dois', `${rows359[0]?.dias.join()}/${r359.linhas[0]?.dias.join()}`, '2026-03-06/2026-03-06');
    eq('DEM-359: não dividida', `${rows359[0]?.dividida}/${r359.dividida}`, 'false/false');
    eq('rateioDaDemanda: fora do período -> null', rateioDaDemanda(DEM, ALOC, 16, '2026-05-01', '2026-05-31'), null);
    eq('rateioDaDemanda: carga zero -> null', rateioDaDemanda(DEM, ALOC, 0), null);
    eq('rateioDaDemanda: sem status na conta (demanda não concluída também rateia)', rateioDaDemanda({ ...DEM, status: 'ALOCADA', endDate: '2099-01-01T17:00', startDate: '2099-01-01T08:00' }, [{ ...ALOC[0], startDate: '2099-01-01', endDate: '2099-01-01' }], 8)?.linhas[0]?.horas, 8);
  }

  /* ---- fatias por titular + pessoas com o principal primeiro ---- */
  const pessoas = resolveMeasurementPeople(DEM, ALOC, [], []);
  eq('pessoas: principal (Clayton) primeiro, mesmo alocado depois', pessoas.map(p => p.instructorId).join(','), 'CLAYTON,ADEMILSON');
  const fatias = horasRateioPorTitular(DEM, ALOC, 16);
  eq('fatias: 8h para cada', `${fatias.CLAYTON}/${fatias.ADEMILSON}`, '8/8');
  eq('titular único: sem fatia (carga cheia é o default de sempre)', Object.keys(horasRateioPorTitular(DEM, [ALOC[1]], 16)).length, 0);

  /* ---- v1 aberta em v2: tarifa semeada, fatia viva, Σ = v1 ---- */
  const totalV1 = computeMeasurementTotals(V1);
  eq('(cenário) v1: hora/aula = 16 × 100', totalV1.horaAula, 1600);
  const r = resolvePersonBlocks(V1, DEM, pessoas, { horasRateio: fatias });
  eq('v2: dois blocos, principal primeiro', r.blocos.map(b => b.instructorId).join(','), 'CLAYTON,ADEMILSON');
  eq('v2: valorHH semeado da hourRate nos dois', r.blocos.map(b => b.valorHH).join(','), '100,100');
  eq('v2: fatia viva nos dois', r.blocos.map(b => b.horasRateio).join(','), '8,8');
  eq('v2: ninguém tem horas informadas', r.blocos.some(b => b.horasInformadas), false);
  const ctx = { demandDefaultHours: 16, titularesNaMedicao: countTitulares(r.blocos) };
  eq('painel: cada titular conta a fatia (8h), não a carga', r.blocos.map(b => blockPanelHours(b, ctx)).join(','), '8,8');
  eq('Σ hora/aula dos blocos = v1 (1600)', soma(r.blocos.map(b => blockHoraAula(b, ctx))), 1600);
  eq('despesas: item sem dono -> principal (300 + 120)', blockExpenseBreakdown(r.paraNormalizar, r.blocoDe('CLAYTON')!).total, 420);
  eq('despesas: item com dono -> dono (30)', blockExpenseBreakdown(r.paraNormalizar, r.blocoDe('ADEMILSON')!).total, 30);
  eq('Σ despesas dos blocos = total v1 (450)', soma(r.blocos.map(b => blockExpenseBreakdown(r.paraNormalizar, b).total)), computePanelExpenseBreakdown(V1).total);
  eq('reembolso ao instrutor por dono: 120 no principal, 30 no Ademilson', r.blocos.map(b => blockExpenseBreakdown(r.paraNormalizar, b, { itemFilter: isPagoPeloInstrutor }).total).join(','), '120,30');

  // O que o painel GRAVA ao salvar (blocos com fatia e tarifa, sem `horas`), lido de volta pelo Dashboard sem contexto.
  const V2_SALVA: any = {
    ...V1,
    expenses: { classHours: 16, hourRate: 100, participantes: r.blocos.map(b => ({ instructorId: b.instructorId, papel: b.papel, valorHH: b.valorHH, horasRateio: b.horasRateio })) },
  };
  eq('Dashboard (sem contexto): hora/aula igual à v1 (1600)', computeMeasurementTotals(V2_SALVA).horaAula, 1600);
  eq('Dashboard: total com hora/aula igual', computeMeasurementTotals(V2_SALVA).totalComHoraAula, totalV1.totalComHoraAula);
  eq('aggregateMeasurements igual', aggregateMeasurements([V2_SALVA]).total, aggregateMeasurements([V1]).total);
  eq('quebra de despesas igual', computePanelExpenseBreakdown(V2_SALVA).total, computePanelExpenseBreakdown(V1).total);
  eq('itens preservados na conversão', V2_SALVA.attachments.length, V1.attachments.length);

  /* ---- salvaguarda: 2 titulares SEM fatia gravada -> carga ÷ 2 ---- */
  const V2_SEM_FATIA: any = { ...V1, expenses: { classHours: 16, participantes: [{ instructorId: 'CLAYTON', papel: 'TITULAR', valorHH: 100 }, { instructorId: 'ADEMILSON', papel: 'TITULAR', valorHH: 100 }] } };
  eq('sem horasRateio: cada titular vale 8h (16 ÷ 2), nunca 16', normalizeMeasurementBlocks(V2_SEM_FATIA, 'CLAYTON').map(b => blockPanelHours(b, { demandDefaultHours: 16, titularesNaMedicao: 2 })).join(','), '8,8');
  eq('sem horasRateio: Dashboard soma 1600, não 3200', computeMeasurementTotals(V2_SEM_FATIA).horaAula, 1600);
  eq('titular único sem horasRateio: carga cheia (comportamento de sempre)', blockPanelHours(normalizeMeasurementBlocks({ expenses: { participantes: [{ instructorId: 'X', papel: 'TITULAR' }, { instructorId: 'A', papel: 'ACOMPANHANTE' }] } } as any, 'X')[0], { demandDefaultHours: 16, titularesNaMedicao: 1 }), 16);
  eq('interna: participante continua valendo a carga cheia (não é titular)', blockPanelHours({ instructorId: 'P', papel: 'PARTICIPANTE', horasInformadas: false, valorHH: 0, attachments: [], titular: false }, { demandDefaultHours: 16, titularesNaMedicao: 1 }), 16);
  eq('horas digitadas vencem a fatia', blockPanelHours({ instructorId: 'C', papel: 'TITULAR', horas: 3, horasInformadas: true, horasRateio: 8, valorHH: 0, attachments: [], titular: true }, ctx), 3);
  eq('zero digitado vence a fatia (é decisão)', blockPanelHours({ instructorId: 'C', papel: 'TITULAR', horas: 0, horasInformadas: true, horasRateio: 8, valorHH: 0, attachments: [], titular: true }, ctx), 0);
  eq('híbrida: fatia não entra (zero até digitar)', blockPanelHours({ instructorId: 'C', papel: 'TITULAR', horasInformadas: false, horasRateio: 8, valorHH: 0, attachments: [], titular: true }, { ...ctx, hibrida: true }), 0);

  /* ---- precedência do titular: id do principal ANTES do papel ---- */
  {
    const m: any = { expenses: { participantes: [{ instructorId: 'ADEMILSON', papel: 'TITULAR' }, { instructorId: 'CLAYTON', papel: 'TITULAR' }] }, attachments: [{ category: 'CAFE', value: 7 }] };
    const bs = normalizeMeasurementBlocks(m, 'CLAYTON');
    eq('principal em SEGUNDO no array: o item sem dono vai para ele mesmo assim', bs.find(b => b.instructorId === 'CLAYTON')?.attachments.length, 1);
    eq('e o primeiro do array (não principal) fica sem o item', bs.find(b => b.instructorId === 'ADEMILSON')?.attachments.length, 0);
    eq('sem id do principal: vale o primeiro de papel TITULAR', normalizeMeasurementBlocks(m)[0].titular, true);
  }

  /* ---- Excel: idêntico sem horas digitadas; digitado em um deles muda só ele ---- */
  {
    const rateio = computeInstructorHoursByDemand({ demands: [DEM], instructorAllocations: ALOC as any, trainings: [T_PRE] as any, measurements: [V1], periodStart: '2026-03-01', periodEnd: '2026-03-31' });
    const excelV1 = applyMeasurementOverrides({ rows: rateio, measurements: [V1], demands: [DEM] });
    const excelV2 = applyMeasurementOverrides({ rows: rateio, measurements: [V2_SALVA], demands: [DEM] });
    eq('Excel: mesmas linhas (id, horas, dias) com a v1 e com a v2 salva sem horas digitadas',
      JSON.stringify(excelV2.map(x => [x.instructorId, x.horas, x.dias])),
      JSON.stringify(excelV1.map(x => [x.instructorId, x.horas, x.dias])));
    const V2_DIGITADA: any = { ...V2_SALVA, expenses: { ...V2_SALVA.expenses, participantes: V2_SALVA.expenses.participantes.map((p: any) => p.instructorId === 'ADEMILSON' ? { ...p, horas: 6 } : p) } };
    const excelDig = applyMeasurementOverrides({ rows: rateio, measurements: [V2_DIGITADA], demands: [DEM] });
    eq('Excel: horas digitadas no Ademilson valem (6h)', excelDig.find(x => x.instructorId === 'ADEMILSON')?.horas, 6);
    eq('Excel: Clayton segue o rateio (8h)', excelDig.find(x => x.instructorId === 'CLAYTON')?.horas, 8);
    const rb = resolvePersonBlocks(V2_DIGITADA, DEM, pessoas, { horasRateio: fatias });
    eq('reembolso por pessoa no Excel: principal 120, Ademilson 30', pessoas.map(p => reembolsoDaPessoa(V2_DIGITADA, DEM, pessoas, p.instructorId).total).join(','), '120,30');
    eq('painel com um digitado: 6h + 8h', rb.blocos.map(b => blockPanelHours(b, ctx)).join(','), '8,6');
  }

  /* ---- guardas de fonte ---- */
  const ih = ler('domain/instructorHours.ts');
  check('computeInstructorHoursByDemand chama rateioDaDemanda (uma conta só)', ih.includes('const rateio = rateioDaDemanda(demand, allocsForDemand, horasTotais, periodStart, periodEnd);'));
  check('measurementOverrides não lê horasRateio (Excel só muda com horas digitadas)', !ler('domain/measurementOverrides.ts').includes('horasRateio'));
  check('Medição Vale e BM não leem horasRateio',
    !ler('domain/exports/datasets/medicaoVale.ts').includes('horasRateio') && !ler('domain/exports/datasets/medicaoValeBm.ts').includes('horasRateio'));
}

console.log(
  falhas === 0 ? '\n✅ SMOKE MEDICAO BLOCOS: OK' : `\n❌ SMOKE MEDICAO BLOCOS: ${falhas} falha(s)`
);
process.exit(falhas === 0 ? 0 : 1);
