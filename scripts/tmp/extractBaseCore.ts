/**
 * EXTRAÇÃO DESCARTÁVEL — base analítica jul–dez/2026. NÃO COMMITAR.
 *
 * Núcleo sem I/O: recebe as linhas como o banco as devolve e monta as duas
 * saídas com AS MESMAS funções do Dashboard (domain/*). Nada de rateio, período
 * ou status é reimplementado aqui; o que vive dentro de components/Dashboard.tsx
 * sem estar exportado (getCalculatedStatus, hoursOf, limites do mês, lista de
 * regiões) foi copiado literalmente, com o número da linha de origem ao lado.
 */
import { demandIntersectsRange, getDemandBounds, getDemandDays, toDateKey } from '../../domain/demandDays';
import { calculateDemandStatus } from '../../domain/demandStatus';
import { computeInstructorHours, computeInstructorHoursByDemand } from '../../domain/instructorHours';
import { computeVolume } from '../../domain/dashboardVolume';
import { resolveDemandInstructorIds } from '../../domain/demandInstructors';
import { isNoShowCancellation } from '../../domain/demandCancellation';
import { buildTrainingsById, getModalityLabel, resolveDemandModality } from '../../domain/modalityOptions';
import { buildCsv } from '../../domain/exports/csv';
import type { CellValue, ExportTable } from '../../domain/exports/types';
import { mapAllocation, mapDemand, mapMeasurement, mapTraining } from '../../services/medicaoExportService';
import { MOCK_REGIONS } from '../../constants';
import type { Demand, InstructorAllocation, Measurement, Training } from '../../types';

/** Instante do relatório de referência: o status "CONCLUIDA" depende do relógio. */
export const AGORA_RELATORIO = '2026-11-06T10:52:00-03:00';

export const MESES = ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];

/**
 * Relógio da previsão. `computeInstructorHoursByDemand` só rateia demanda
 * CONCLUIDA e lê o status pelo relógio; com ele lá na frente, toda demanda aberta
 * passa por esse filtro e a conta continua sendo a do app (carga medida, prática
 * de híbrida, dias ÷ união), sem copiar `effectiveDemandHours`, que não é
 * exportada. Quem é "aberta" é decidido antes, no relógio do relatório.
 */
const RELOGIO_PREVISAO = '2100-01-01T00:00:00-03:00';

/* ───────────────────────────── entrada ───────────────────────────── */

export interface LinhasDoBanco {
  demandRows: any[];
  trainingRows: any[];
  measurementRows: any[];
  instructorRows: any[];
  companyRows: any[];
  allocationRows: any[];
  companionRows: any[];
  /** `operational_bases_items` com base_key = 'regioes'. */
  regioes: string[];
}

export interface DadosOrigem {
  demands: Demand[];
  trainings: Training[];
  measurements: Measurement[];
  instructorAllocations: InstructorAllocation[];
  companions: { demandId: string; instructorId: string; startDate: string; endDate: string }[];
  instructors: { id: string; name: string; ativo: boolean }[];
  companies: { id: string; name: string }[];
  regions: { id: string; name: string }[];
}

/**
 * Linha do banco → domínio. Usa os mappers exportados do Excel de pagamento e
 * completa o que difere de `mapDemandFromDb` (App.tsx:1266): local nulo vira
 * 'N/A' (o status lê isso), corredor e motivo de cancelamento.
 *
 * CPF, e-mail e endereço do instrutor e os valores da medição param aqui: só
 * `classHours` segue adiante, porque é o único campo que o rateio lê.
 */
export function mapearOrigem(b: LinhasDoBanco): DadosOrigem {
  return {
    demands: b.demandRows.map(row => ({
      ...mapDemand(row),
      trainingLocal: row.training_local ?? 'N/A',
      corredor: row.corredor ?? undefined,
      cancelReason: row.cancel_reason ?? undefined,
    } as Demand)),
    trainings: b.trainingRows.map(mapTraining),
    measurements: b.measurementRows.map(row => {
      const m = mapMeasurement(row);
      return {
        ...m,
        attachments: [],
        otherExpenses: [],
        expenses: { classHours: (m.expenses as any)?.classHours },
      } as unknown as Measurement;
    }),
    instructorAllocations: b.allocationRows.map(mapAllocation),
    companions: b.companionRows.map(c => ({
      demandId: c.demand_id,
      instructorId: c.instructor_id,
      startDate: c.start_date,
      endDate: c.end_date,
    })),
    instructors: b.instructorRows.map(r => ({
      id: r.id,
      name: r.full_name,
      ativo: r.is_active === true, // App.tsx:1035
    })),
    companies: b.companyRows.map(c => ({ id: c.id, name: c.name || '' })),
    // App.tsx:775
    regions: b.regioes.length > 0
      ? b.regioes.map(name => {
          const r = MOCK_REGIONS.find(x => x.name === name);
          return r ? { id: r.id, name: r.name } : { id: name, name };
        })
      : MOCK_REGIONS.filter(r => r.status === 'ATIVO').map(r => ({ id: r.id, name: r.name })),
  };
}

/* ───────────────────────────── relógio ───────────────────────────── */

/**
 * Roda `fn` com `new Date()` e `Date.now()` fixos em `iso`. `computeInstructorHours`
 * não recebe "agora" por parâmetro; trocar o Date global SÓ durante a conta (o
 * login e as leituras já terminaram) mantém o caminho de código idêntico ao da
 * tela. `null` = relógio real.
 */
export function comAgoraFixo<T>(iso: string | null, fn: () => T): T {
  if (!iso) return fn();
  const Real = globalThis.Date;
  const fixo = Real.parse(iso);
  if (Number.isNaN(fixo)) throw new Error(`Instante inválido: ${iso}`);
  class Congelado extends Real {
    constructor(...args: any[]) {
      if (args.length === 0) super(fixo);
      else super(...(args as [any]));
    }
    static now() {
      return fixo;
    }
  }
  (globalThis as any).Date = Congelado;
  try {
    return fn();
  } finally {
    (globalThis as any).Date = Real;
  }
}

/* ───────────────────────── cópias do Dashboard ───────────────────── */

/** Dashboard.tsx:611 */
const normalizeModality = (raw: any) =>
  String(raw ?? '').trim().toUpperCase().replaceAll('-', '').replaceAll(' ', '');

/** Dashboard.tsx:497 — mês fechado do seletor. */
export function limitesDoMes(mes: string): { inicio: string; fim: string } {
  const [year, month] = mes.split('-').map(Number);
  const m = String(month).padStart(2, '0');
  return {
    inicio: `${year}-${m}-01`,
    fim: `${year}-${m}-${String(new Date(year, month, 0).getDate()).padStart(2, '0')}`,
  };
}

/** Dashboard.tsx:806 */
export const formatarHoras = (v: number) => {
  const r = Math.round((v + Number.EPSILON) * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
};

/* ───────────────────────────── saída ─────────────────────────────── */

export interface ResumoMes {
  mes: string;
  demandas: number;
  totalHoras: number;
  concluidas: number;
  horasConcluidas: number;
  canceladas: number;
  /** Quanto de "Total de Horas" vem de demanda cancelada. */
  horasCanceladas: number;
  /** Concluída que entra com 0h em "Horas Concluídas" (sem alocação ou carga). */
  concluidasSemHoras: number;
  porRegiao: Record<string, number>;
  semRegiao: number;
  /** A regra do ranking "Carga Horária por Instrutor": só ATIVO (Dashboard.tsx:1181). */
  horasPorInstrutorAtivo: Map<string, number>;
  /** Horas de instrutor INATIVO: somam no KPI, não aparecem no ranking. */
  horasInativos: number;
  /** Σ horas_proporcionais_mes. Fora da conferência. */
  horasProporcionais: number;
  /** Demandas sem nenhum dia válido: horas_proporcionais_mes fica em branco. */
  semDias: number;
  /** Σ horas_previstas_rateio. Fora da conferência. */
  horasPrevistas: number;
  /** Abertas sem rateio neste mês (sem alocação, ou alocada só em outro mês): fora da previsão. */
  abertasSemPrevisao: number;
  /** Carga nominal dessas abertas. */
  horasAbertasSemPrevisao: number;
}

export interface LinhaBase {
  mes_ref: string;
  numero: string;
  status: string;
  tipo: string;
  empresa: string;
  treinamento: string;
  modalidade: string;
  carga_horaria_treinamento: number;
  horas_dashboard: number;
  horas_concluidas_dashboard: number;
  regiao: string | null;
  uf: string | null;
  corredor: string | null;
  local: string | null;
  instrutores_titulares: string;
  data_inicio: string | null;
  data_fim: string | null;
  cancelada_no_show: 's' | 'n';
  /** Carga × dias da demanda no mês ÷ dias totais; soma o semestre sem repetir demanda. Em branco sem dias válidos. */
  horas_proporcionais_mes: number | null;
}

export interface LinhaInstrutor {
  mes_ref: string;
  numero: string;
  instrutor: string;
  papel: 'titular' | 'acompanhante';
  horas: number;
  status: string;
  treinamento: string;
  regiao: string | null;
  instrutor_ativo: 's' | 'n';
  /** Rateio planejado, só em demanda não concluída e não cancelada. Em branco no resto (não se aplica). */
  horas_previstas_rateio: number | null;
}

export interface Extracao {
  base: LinhaBase[];
  instrutores: LinhaInstrutor[];
  resumos: ResumoMes[];
  /** Demandas contadas em mais de um mês e as horas repetidas por isso. */
  emVariosMeses: { demandas: number; horasRepetidas: number };
}

/** 4 casas: as somas no Excel fecham com o card, que mostra 1 casa. */
const arred4 = (n: number) => Math.round((n + Number.EPSILON) * 10000) / 10000;

const numeroDe = (id: string) => Number(String(id).replace(/\D/g, '')) || 0;

const dataBr = (key: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : null;
};

export function montarBase(dados: DadosOrigem): Extracao {
  const { demands, trainings, measurements, instructorAllocations, companions, instructors, companies, regions } = dados;

  // Dashboard.tsx:383 — o corte das internas é na entrada, para tudo.
  const clientes = demands.filter(d => d.tipo !== 'interna');

  const trainingsById = buildTrainingsById(trainings);
  const treinamentoDe = (d: Demand) => trainingsById.get(String(d.trainingId));

  // Dashboard.tsx:769/776
  const hoursOf = (d: Demand) => treinamentoDe(d)?.hours || 0;

  // Dashboard.tsx:618/630
  const statusDe = (d: Demand) =>
    calculateDemandStatus({
      startDate: d.startDate,
      endDate: d.endDate,
      instructorId: d.instructorId,
      cancelled: d.status === 'CANCELADA',
      trainingLocal: d.trainingLocal,
      modality: normalizeModality(treinamentoDe(d)?.modality ?? d.modality),
    } as any);

  const instrutorPorId = new Map(instructors.map(i => [i.id, i]));
  const nomeInstrutor = (id: string) => instrutorPorId.get(id)?.name || id; // Dashboard.tsx:779
  const empresaPorId = new Map(companies.map(c => [c.id, c.name]));
  const regiaoDe = (d: Demand) => regions.find(r => r.id === d.regionId)?.name ?? null;

  const alocacoesPorDemanda = new Map<string, InstructorAllocation[]>();
  for (const a of instructorAllocations) {
    const lista = alocacoesPorDemanda.get(a.demandId) ?? [];
    lista.push(a);
    alocacoesPorDemanda.set(a.demandId, lista);
  }
  const acompanhantesPorDemanda = new Map<string, typeof companions>();
  for (const c of companions) {
    const lista = acompanhantesPorDemanda.get(c.demandId) ?? [];
    lista.push(c);
    acompanhantesPorDemanda.set(c.demandId, lista);
  }

  const base: LinhaBase[] = [];
  const linhasInstrutor: LinhaInstrutor[] = [];
  const resumos: ResumoMes[] = [];
  const mesesPorDemanda = new Map<string, number>();

  for (const mes of MESES) {
    const { inicio, fim } = limitesDoMes(mes);
    const sobrepoeMes = (x: { startDate: string; endDate: string }) =>
      toDateKey(x.startDate) <= fim && toDateKey(x.endDate) >= inicio;

    // Dashboard.tsx:647 — interseção: quem toca o mês conta inteiro nele.
    const doMes = clientes.filter(d => demandIntersectsRange(d, inicio, fim));

    // Dashboard.tsx:940 — a MESMA entrada de "Horas Concluídas".
    const entradaHoras = {
      demands: doMes,
      instructorAllocations,
      trainings,
      measurements,
      periodStart: inicio,
      periodEnd: fim,
    };
    const horasPorPar = new Map<string, number>();
    const horasPorDemanda = new Map<string, number>();
    for (const l of computeInstructorHoursByDemand(entradaHoras)) {
      horasPorPar.set(`${l.demandId}|${l.instructorId}`, l.horas);
      horasPorDemanda.set(l.demandId, (horasPorDemanda.get(l.demandId) ?? 0) + l.horas);
    }
    const mapaHoras = computeInstructorHours(entradaHoras);

    const abertas = doMes.filter(d => {
      const s = statusDe(d);
      return s !== 'CONCLUIDA' && s !== 'CANCELADA';
    });
    const previstaPorPar = new Map<string, number>();
    const comPrevisao = new Set<string>();
    let horasPrevistas = 0;
    const linhasPrevistas = comAgoraFixo(RELOGIO_PREVISAO, () =>
      computeInstructorHoursByDemand({ ...entradaHoras, demands: abertas }),
    );
    for (const l of linhasPrevistas) {
      previstaPorPar.set(`${l.demandId}|${l.instructorId}`, l.horas);
      comPrevisao.add(l.demandId);
      horasPrevistas += l.horas;
    }
    let horasProporcionais = 0;
    let semDias = 0;

    const horasPorInstrutorAtivo = new Map<string, number>();
    let horasInativos = 0;
    let horasConcluidas = 0;
    for (const [id, e] of mapaHoras) {
      horasConcluidas += e.horas; // Dashboard.tsx:1073
      const inst = instrutorPorId.get(id);
      if (inst?.ativo) horasPorInstrutorAtivo.set(inst.name, e.horas);
      else horasInativos += e.horas;
    }

    const porRegiao: Record<string, number> = {};
    for (const r of regions) {
      porRegiao[r.name] = doMes.filter(d => d.regionId === r.id).length; // Dashboard.tsx:1160
    }

    const ordenadas = [...doMes].sort((a, b) => numeroDe(a.id) - numeroDe(b.id));
    for (const d of ordenadas) {
      mesesPorDemanda.set(d.id, (mesesPorDemanda.get(d.id) ?? 0) + 1);
      const status = statusDe(d);
      const treinamento = treinamentoDe(d)?.name || 'N/A';
      const regiao = regiaoDe(d);
      const alocacoes = alocacoesPorDemanda.get(d.id) ?? [];
      const titulares = resolveDemandInstructorIds(d.id, d.instructorId, alocacoes);
      const { startKey, endKey } = getDemandBounds(d);

      const diasDaDemanda = getDemandDays(d);
      const diasNoMes = diasDaDemanda.filter(dia => dia >= inicio && dia <= fim).length;
      const proporcional = diasDaDemanda.length > 0 ? (hoursOf(d) * diasNoMes) / diasDaDemanda.length : null;
      if (proporcional === null) semDias += 1;
      else horasProporcionais += proporcional;

      base.push({
        mes_ref: mes,
        numero: d.id,
        status,
        tipo: d.tipo ?? 'cliente',
        empresa: empresaPorId.get(d.companyId) || 'N/A',
        treinamento,
        modalidade: getModalityLabel(resolveDemandModality(d, trainingsById)),
        carga_horaria_treinamento: treinamentoDe(d)?.hours || 0,
        horas_dashboard: hoursOf(d),
        horas_concluidas_dashboard: arred4(horasPorDemanda.get(d.id) ?? 0),
        regiao,
        uf: d.demandState || null,
        corredor: d.corredor || null,
        local: d.trainingLocal || null,
        instrutores_titulares: titulares.map(nomeInstrutor).join(' + '),
        data_inicio: dataBr(startKey),
        data_fim: dataBr(endKey),
        cancelada_no_show: isNoShowCancellation(d as any) ? 's' : 'n',
        horas_proporcionais_mes: proporcional === null ? null : arred4(proporcional),
      });

      const linha = (instructorId: string, papel: LinhaInstrutor['papel'], horas: number, prevista?: number): LinhaInstrutor => ({
        mes_ref: mes,
        numero: d.id,
        instrutor: nomeInstrutor(instructorId),
        papel,
        horas: arred4(horas),
        status,
        treinamento,
        regiao,
        instrutor_ativo: instrutorPorId.get(instructorId)?.ativo ? 's' : 'n',
        horas_previstas_rateio: prevista === undefined ? null : arred4(prevista),
      });

      for (const instructorId of titulares) {
        const horas = horasPorPar.get(`${d.id}|${instructorId}`);
        if (horas === undefined) {
          // Split em que esta pessoa só tem dias em outro mês: não há linha aqui.
          const dela = alocacoes.filter(a => a.instructorId === instructorId);
          if (dela.length > 0 && !dela.some(sobrepoeMes)) continue;
        }
        linhasInstrutor.push(linha(instructorId, 'titular', horas ?? 0, previstaPorPar.get(`${d.id}|${instructorId}`)));
      }

      // Acompanhante não entra no card (o rateio só lê instructor_allocations):
      // a linha existe para deixar isso visível e leva 0h.
      const acompanhantes = new Set(
        (acompanhantesPorDemanda.get(d.id) ?? []).filter(sobrepoeMes).map(c => c.instructorId),
      );
      for (const instructorId of acompanhantes) linhasInstrutor.push(linha(instructorId, 'acompanhante', 0));
    }

    const canceladasDoMes = doMes.filter(d => d.status === 'CANCELADA');
    const concluidasDoMes = doMes.filter(d => statusDe(d) === 'CONCLUIDA');
    const abertasSemPrevisao = abertas.filter(d => !comPrevisao.has(d.id));
    resumos.push({
      mes,
      demandas: computeVolume(doMes, hoursOf).count,
      totalHoras: computeVolume(doMes, hoursOf).hours,
      concluidas: concluidasDoMes.length,
      horasConcluidas,
      canceladas: canceladasDoMes.length,
      horasCanceladas: computeVolume(canceladasDoMes, hoursOf).hours,
      concluidasSemHoras: concluidasDoMes.filter(d => !horasPorDemanda.get(d.id)).length,
      porRegiao,
      semRegiao: doMes.filter(d => !regions.some(r => r.id === d.regionId)).length,
      horasPorInstrutorAtivo,
      horasInativos,
      horasProporcionais,
      semDias,
      horasPrevistas,
      abertasSemPrevisao: abertasSemPrevisao.length,
      horasAbertasSemPrevisao: computeVolume(abertasSemPrevisao, hoursOf).hours,
    });
  }

  let demandasRepetidas = 0;
  let horasRepetidas = 0;
  for (const d of clientes) {
    const k = mesesPorDemanda.get(d.id) ?? 0;
    if (k > 1) {
      demandasRepetidas += 1;
      horasRepetidas += (k - 1) * hoursOf(d);
    }
  }

  return {
    base,
    instrutores: linhasInstrutor,
    resumos,
    emVariosMeses: { demandas: demandasRepetidas, horasRepetidas },
  };
}

/* ───────────────────────────── CSV ───────────────────────────────── */

const paraTabela = <T extends object>(linhas: T[], colunas: [keyof T & string, 'text' | 'number' | 'date'][]): ExportTable => ({
  columns: colunas.map(([key, kind]) => ({ key, header: key, kind })),
  rows: linhas.map(l => colunas.map(([key]) => (l[key] as unknown as CellValue) ?? null)),
});

/** Mesmo formato dos exports do app: `;`, decimal com vírgula, BOM, CRLF. */
export const csvBase = (linhas: LinhaBase[]) =>
  buildCsv(paraTabela(linhas, [
    ['mes_ref', 'text'], ['numero', 'text'], ['status', 'text'], ['tipo', 'text'], ['empresa', 'text'],
    ['treinamento', 'text'], ['modalidade', 'text'], ['carga_horaria_treinamento', 'number'],
    ['horas_dashboard', 'number'], ['horas_concluidas_dashboard', 'number'], ['regiao', 'text'], ['uf', 'text'],
    ['corredor', 'text'], ['local', 'text'], ['instrutores_titulares', 'text'], ['data_inicio', 'date'],
    ['data_fim', 'date'], ['cancelada_no_show', 'text'], ['horas_proporcionais_mes', 'number'],
  ]));

export const csvInstrutores = (linhas: LinhaInstrutor[]) =>
  buildCsv(paraTabela(linhas, [
    ['mes_ref', 'text'], ['numero', 'text'], ['instrutor', 'text'], ['papel', 'text'], ['horas', 'number'],
    ['status', 'text'], ['treinamento', 'text'], ['regiao', 'text'], ['instrutor_ativo', 'text'],
    ['horas_previstas_rateio', 'number'],
  ]));

/* ─────────────────────────── conferência ─────────────────────────── */

export interface Referencia {
  meses: Record<string, { demandas: number; totalHoras: number; concluidas: number; horasConcluidas: number; canceladas: number }>;
  /** Demandas por região, jul→dez. */
  regioes: Record<string, number[]>;
  amostra: { mes: string; horas: Record<string, number> };
}

/** Os números do relatório de 06/11/2026 10:52. */
export const REFERENCIA: Referencia = {
  meses: {
    '2026-07': { demandas: 218, totalHoras: 2842, concluidas: 59, horasConcluidas: 734, canceladas: 159 },
    '2026-08': { demandas: 171, totalHoras: 2172, concluidas: 136, horasConcluidas: 1538, canceladas: 34 },
    '2026-09': { demandas: 233, totalHoras: 3259, concluidas: 191, horasConcluidas: 2276, canceladas: 42 },
    '2026-10': { demandas: 156, totalHoras: 2293, concluidas: 126, horasConcluidas: 1686, canceladas: 29 },
    '2026-11': { demandas: 200, totalHoras: 2796, concluidas: 26, horasConcluidas: 232, canceladas: 15 },
    '2026-12': { demandas: 76, totalHoras: 1108, concluidas: 0, horasConcluidas: 0, canceladas: 0 },
  },
  regioes: {
    Sudeste: [125, 120, 167, 106, 136, 48],
    Norte: [55, 43, 45, 31, 39, 26],
    Nordeste: [38, 8, 21, 19, 25, 2],
  },
  amostra: {
    mes: '2026-07',
    horas: {
      'Donisvaldo da Silva Coutinho': 76,
      'Aurimar Lemos de Freitas': 64,
      'Solange Flauzina Ferreira': 50,
      'Deimeson De Aviz Teixeira': 48,
    },
  },
};

const igual = (a: number, b: number) => formatarHoras(a) === formatarHoras(b);

/** Lista vazia = bateu tudo. Inclui a coerência entre os CSVs e os totais do Dashboard. */
export function conferir(ext: Extracao, ref: Referencia = REFERENCIA): string[] {
  const out: string[] = [];

  ext.resumos.forEach((r, i) => {
    const e = ref.meses[r.mes];
    if (e) {
      const campos: [string, number, number][] = [
        ['demandas', r.demandas, e.demandas],
        ['total horas', r.totalHoras, e.totalHoras],
        ['concluídas', r.concluidas, e.concluidas],
        ['horas concluídas', r.horasConcluidas, e.horasConcluidas],
        ['canceladas', r.canceladas, e.canceladas],
      ];
      for (const [nome, obtido, esperado] of campos) {
        if (!igual(obtido, esperado)) out.push(`${r.mes} · ${nome}: obtido ${formatarHoras(obtido)}, relatório ${formatarHoras(esperado)}`);
      }
    }
    for (const [regiao, valores] of Object.entries(ref.regioes)) {
      const obtido = r.porRegiao[regiao] ?? 0;
      if (valores[i] !== undefined && obtido !== valores[i]) {
        out.push(`${r.mes} · região ${regiao}: obtido ${obtido}, relatório ${valores[i]}`);
      }
    }
    if (r.semRegiao > 0) out.push(`${r.mes} · ${r.semRegiao} demanda(s) sem região reconhecida`);

    // Os CSVs precisam fechar com os totais calculados pelas funções do Dashboard.
    const base = ext.base.filter(l => l.mes_ref === r.mes);
    const soma = (ns: number[]) => ns.reduce((a, n) => a + n, 0);
    if (base.length !== r.demandas) out.push(`${r.mes} · CSV base com ${base.length} linhas, esperado ${r.demandas}`);
    if (!igual(soma(base.map(l => l.horas_dashboard)), r.totalHoras)) out.push(`${r.mes} · Σ horas_dashboard não fecha com ${r.totalHoras}`);
    if (!igual(soma(base.map(l => l.horas_concluidas_dashboard)), r.horasConcluidas)) out.push(`${r.mes} · Σ horas_concluidas_dashboard não fecha com ${formatarHoras(r.horasConcluidas)}`);
    const pessoas = ext.instrutores.filter(l => l.mes_ref === r.mes);
    if (!igual(soma(pessoas.map(l => l.horas)), r.horasConcluidas)) out.push(`${r.mes} · Σ horas do CSV de instrutores não fecha com ${formatarHoras(r.horasConcluidas)}`);
  });

  const resumoAmostra = ext.resumos.find(r => r.mes === ref.amostra.mes);
  for (const [nome, esperado] of Object.entries(ref.amostra.horas)) {
    const obtido = resumoAmostra?.horasPorInstrutorAtivo.get(nome) ?? 0;
    if (!igual(obtido, esperado)) out.push(`${ref.amostra.mes} · ${nome}: obtido ${formatarHoras(obtido)}h, relatório ${esperado}h`);
  }
  return out;
}

/** O relatório de conferência, em Markdown (vai para a tela e para conferencia.md). */
export function renderConferencia(
  ext: Extracao,
  divergencias: string[],
  agora: string | null,
  alteradasDepois: Map<string, string[]> | null,
  ref: Referencia = REFERENCIA,
): string {
  const l: string[] = [];
  l.push(`# Conferência — relógio ${agora ?? 'real (agora)'}`, '');
  l.push('| mês | demandas | total horas | concluídas | horas concluídas | canceladas |', '|---|---|---|---|---|---|');
  for (const r of ext.resumos) {
    l.push(`| ${r.mes} | ${r.demandas} | ${formatarHoras(r.totalHoras)} | ${r.concluidas} | ${formatarHoras(r.horasConcluidas)} | ${r.canceladas} |`);
  }
  l.push('', `Demandas por região (jul→dez): ${Object.keys(ref.regioes).map(n => `${n} ${ext.resumos.map(r => r.porRegiao[n] ?? 0).join('/')}`).join(' · ')}`);
  const amostra = ext.resumos.find(r => r.mes === ref.amostra.mes);
  l.push(`Horas por instrutor em ${ref.amostra.mes}: ${Object.keys(ref.amostra.horas).map(n => `${n} ${formatarHoras(amostra?.horasPorInstrutorAtivo.get(n) ?? 0)}`).join(' · ')}`);

  l.push('', divergencias.length === 0 ? '## Resultado: BATEU COM O RELATÓRIO' : `## Resultado: ${divergencias.length} DIVERGÊNCIA(S)`);
  for (const d of divergencias) l.push(`- ${d}`);
  if (divergencias.length > 0 && alteradasDepois) {
    l.push('', `### Demandas com demanda/medição/alocação gravada depois de ${AGORA_RELATORIO}`, 'Candidatas a explicar a diferença. Demanda APAGADA depois do relatório não aparece aqui.');
    for (const mes of MESES) {
      const ids = alteradasDepois.get(mes) ?? [];
      l.push(`- ${mes}: ${ids.length}${ids.length ? ` (${ids.slice(0, 30).join(', ')}${ids.length > 30 ? ', …' : ''})` : ''}`);
    }
  }

  l.push('', '## Leitura dos números');
  l.push('| mês | horas de canceladas dentro do total | concluídas com 0h | horas de instrutor inativo (no KPI, fora do ranking) |', '|---|---|---|---|');
  for (const r of ext.resumos) {
    l.push(`| ${r.mes} | ${formatarHoras(r.horasCanceladas)} | ${r.concluidasSemHoras} | ${formatarHoras(r.horasInativos)} |`);
  }
  l.push('', `Demandas contadas em mais de um mês: ${ext.emVariosMeses.demandas} (${formatarHoras(ext.emVariosMeses.horasRepetidas)}h repetidas ao somar os meses de horas_dashboard).`);

  l.push('', '## Colunas novas (fora da conferência)');
  l.push('| mês | horas_proporcionais_mes | horas_previstas_rateio | abertas fora da previsão | carga dessas abertas |', '|---|---|---|---|---|');
  for (const r of ext.resumos) {
    l.push(`| ${r.mes} | ${formatarHoras(r.horasProporcionais)} | ${formatarHoras(r.horasPrevistas)} | ${r.abertasSemPrevisao} | ${formatarHoras(r.horasAbertasSemPrevisao)} |`);
  }
  const semDias = ext.resumos.reduce((a, r) => a + r.semDias, 0);
  if (semDias > 0) l.push('', `Linhas sem dias válidos (horas_proporcionais_mes em branco): ${semDias}.`);
  return l.join('\n') + '\n';
}
