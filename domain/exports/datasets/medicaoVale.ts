/**
 * DATASET MEDIÇÃO POR TEMPLATE (Vale) — uma linha por DEMANDA
 *
 * Alimenta a aba "Turmas Realizadas" do template da empresa (templates/vale.ts)
 * e o painel de pendências. Regras aprovadas na Etapa 2:
 *
 *   • Entram as demandas de CLIENTE cuja empresa casa com o template (a Vale
 *     por nome, como o formulário faz em Demands.tsx `isValeSelected`).
 *     Interna com empresa Vale entra na lista com BLOQUEIO, para o painel
 *     avisar, e nunca na aba Turmas.
 *   • TODA turma da empresa que termina no período vira linha da aba
 *     (pedido de 17/11/2026: "puxar todas as turmas do período"). Só a
 *     CANCELADA (e a interna, acima) é bloqueio de fato. Status da medição
 *     NÃO bloqueia — é filtro na tela (multi-seleção, com "Sem medição").
 *     O que antes tirava a linha virou AVISO, e a linha entra com o que tem
 *     (carga contratada, preço HH, despesas lançadas, consultor alocado):
 *       – não concluída (status calculado ≠ CONCLUIDA): aviso no painel,
 *         `naoConcluida` na linha — a tela lista, marca na prévia e pede
 *         confirmação ao gerar; nada marcado no XLSX;
 *       – sem instrutor titular: ONLINE (EAD) não exige titular — entra sem
 *         aviso e com o Consultor em branco, NÃO amarelo; as demais
 *         modalidades (presencial, híbrida, online ao vivo, e qualquer outra
 *         ou nenhuma) avisam "Sem instrutor titular" e o Consultor sai
 *         amarelo (`conferir: people.titulares`);
 *       – online sem titular que só virou concluída porque a data passou
 *         (status GRAVADO ≠ CONCLUIDA — o app grava CONCLUIDA ao registrar a
 *         medição): aviso "Online sem conclusão registrada — confirme que a
 *         turma aconteceu", sem célula amarela.
 *   • DESPESAS: `computeClientMeasurementExpenses` (domain/measurementTotals.ts),
 *     a porta ÚNICA da regra "item NÃO REEMBOLSA nunca entra na medição do
 *     cliente": os quatro buckets do painel só com os itens que entram
 *     (`entraNaMedicaoDoCliente`), em qualquer categoria, notinha ou valor
 *     avulso, v1 ou v2 (o dono do item não importa aqui: a soma é da demanda).
 *     O que ficou fora vai para `naoReembolsavelExcluido`, para o painel
 *     avisar. Órfãos de Outros fora, como no painel. O BM não refaz nada disso:
 *     lê as células desta mesma linha. COMBUSTÍVEL (12/2026): os itens do card
 *     Combustível saem da locação (`despesas.locomocaoSemCombustivel`) e vão
 *     para `despesas.combustivel`, que a coluna digitável de combustível lê
 *     quando a turma não tem valor > 0 digitado (0 salvo ou vazio = medição;
 *     ver `fallbackSource` em templates/types.ts). Na híbrida, só na linha
 *     presencial, como as outras despesas.
 *   • DATA INÍCIO = primeiro dia; DATA FIM = último dia REAL (`getDemandLastDay`,
 *     o mesmo dia que o filtro de período usa); HORÁRIOS = hora de parede do
 *     primeiro e do último dia, lidos CRUS (`getDayHorario*Raw`): a demanda
 *     sem horário gravado sai com '' — célula amarela e aviso no painel —,
 *     nunca com o 08:00/17:00 que a agenda inventa para não ficar sem card.
 *     CARGA = training.hours, inclusive híbrida.
 *   • CONSULTOR = titulares do rateio (`resolveDemandInstructors`), nomes
 *     unidos por " / " quando a demanda foi dividida.
 *
 * O período (data de TÉRMINO da turma dentro do intervalo), corredor, site,
 * status da medição e canceladas são FILTROS aplicados pela tela (filters.ts),
 * não aqui.
 *
 * REGRA DO PERÍODO (Micaelle, 23/09/2026): a turma entra na medição do mês em
 * que TERMINA, mesmo que tenha começado antes. O caso que mostrou isso foi a
 * DEM-1418 (dias 19, 20, 21 e 25/08), que sumia da medição 20/08–21/09 porque
 * o critério antigo olhava a data de início. A garantia que motivou o critério
 * antigo continua de pé: cada turma tem UMA data de fim, então cai em
 * exatamente uma medição — nunca em duas.
 */
import type {
  Demand,
  DemandStatus,
  Measurement,
  Training,
  InstructorAllocation,
} from '../../../types';
import {
  computeClientMeasurementExpenses,
  entraNaMedicaoDoCliente,
  EXPENSE_CATEGORY_LABELS,
  PANEL_EXPENSE_LABELS,
  type PanelExpenseBucket,
} from '../../measurementTotals';
import { avisosDeValor, listExpenseValueIssues, type ExpenseValueIssue } from '../../expenseValueIssues';
import { resolveDemandInstructors } from '../../demandInstructors';
import { buildTrainingsById } from '../../modalityOptions';
import { getDemandTitle, isInternalDemand } from '../../demandLabel';
import { getDemandDays, getDayHorarioInicioRaw, getDayHorarioFimRaw, getDemandLastDay } from '../../demandDays';
import { resolveDemandModality } from '../../modalityOptions';
import { splitHybridHours, type HybridSplit } from '../../hybridHours';
import { resolveCalculatedStatus, resolveCompanyLabel, statusLabel, toBrDate } from '../shared';
import { cancellationBlockText } from '../../demandCancellation';
import { DEFAULT_OPTIONS, type ExportOptions } from '../options';
import { TITULARES_SEPARATOR, type SourceField, type TemplateRowInput } from '../templates/sourceFields';
import type { ManualRefs, RowsSheetInput } from '../templates/resolve';
import type { HybridPart, MeasurementTemplate, TemplateCompanyMatch } from '../templates/types';
import type { TemplateValuesIndex } from '../templates/values';
import type { FilterableRow } from '../types';

/* ────────────────────────────── entrada ────────────────────────────── */

export interface MedicaoValeSource {
  template: MeasurementTemplate;
  demands: Demand[];
  measurements: Measurement[];
  trainings: Training[];
  instructors: { id: string; name: string }[];
  companies: { id: string; name: string }[];
  instructorAllocations: InstructorAllocation[];
  templateValues: TemplateValuesIndex;
  regionNameById?: Map<string, string>;
  now?: Date;
  options?: ExportOptions;
}

/* ─────────────────────────────── linha ─────────────────────────────── */

export interface MedicaoValeRow extends FilterableRow {
  demand: Demand;
  measurement?: Measurement;
  /** O que o template lê (SOURCE_FIELDS). */
  input: TemplateRowInput;
  /** Referências para os valores manuais (preço por treinamento / por demanda). */
  refs: ManualRefs;
  companyName: string;
  trainingId: string;
  /**
   * Último dia REAL da turma — é por ele que o filtro de período escolhe a
   * medição (`periodoFim` em filters.ts). Em dias específicos pode ser
   * diferente do campo de data fim, por isso vem de `getDemandLastDay`.
   */
  ultimoDia: string;
  titularIds: string[];
  statusCalculado: DemandStatus;
  cancelada: boolean;
  interna: boolean;
  medicaoStatus: string;
  /** Todas as despesas (reembolsáveis ou não), como o painel mostra. */
  despesasTotalTodas: number;
  /** O que ficou fora das colunas da Vale por estar marcado como não reembolsável. */
  naoReembolsavelExcluido: number;
  itensDespesa: number;
  /**
   * Fatos que tiram a demanda da aba Turmas: só cancelada e interna com a
   * empresa do modelo. Vazio = elegível.
   */
  bloqueios: string[];
  elegivelTurmas: boolean;
  /**
   * Turma que ENTRA na aba (elegível) sem estar concluída pelo status
   * calculado — a data de término ainda não passou. Não é bloqueio: a tela
   * lista essas turmas acima da prévia, marca a linha da prévia e pede
   * confirmação ao gerar. Nada disso vai para o XLSX.
   */
  naoConcluida: boolean;
  /**
   * Avisos que o DATASET já sabe (a linha sai, o painel avisa): horário que a
   * demanda não tem, turma não concluída, sem instrutor titular. `source` é o
   * campo do catálogo que a célula lê — o painel acha a coluna por ele para
   * dizer a letra, e um modelo que não mapeia esse campo não recebe o aviso
   * (salvo `mesmoSemColuna`).
   */
  avisos: DatasetAviso[];
  /**
   * Treinamento HÍBRIDO (modalidade do treinamento): a divisão presencial /
   * online pelo cadastro (`practicalHours`), ou o motivo de ela não existir.
   * `null` nas demais modalidades. A linha continua UMA por demanda; é na
   * saída para a planilha (`toRowsSheetInput`) que a híbrida vira duas.
   */
  hibrida: HybridSplit | null;
  /**
   * Itens que ENTRAM na medição do cliente com valor a conferir — sem valor
   * (0/ausente, o dado antigo zerado), suspeito (3+ casas, negativo) ou
   * ilegível (domain/expenseValueIssues.ts). A turma continua na planilha com
   * o número de sempre; a categoria sai amarela e o painel avisa. O BM lê
   * este campo para pintar a linha de despesas da mina.
   */
  valoresAConferir: ExpenseValueIssue[];
}

export interface DatasetAviso {
  texto: string;
  source?: SourceField;
  /**
   * Outras colunas que servem para achar a letra quando o modelo não mapeia
   * `source` (ex.: modelo do banco só com `expenses.total`).
   */
  fontes?: SourceField[];
  /** A parte que VARIA (contagem, valor): vai no parêntese final, junto da célula. */
  detalhe?: string;
  /**
   * Como a célula é citada: 'vazia' (padrão — "(célula H em branco)") ou
   * 'destaque' ("(célula L)": a célula tem número, sai amarela para conferir).
   */
  celula?: 'vazia' | 'destaque';
  /**
   * O aviso vale mesmo quando o modelo não tem coluna que leia `source`: sai
   * sem a letra. Para o que não é sobre uma célula, e sim sobre a turma (sem
   * instrutor titular) — um modelo sem coluna de consultor não pode deixar a
   * turma entrar sem titular em silêncio.
   */
  mesmoSemColuna?: boolean;
}

/** Textos dos avisos de turma — o painel, a tela e o smoke leem daqui. */
export const AVISO_SEM_TITULAR = 'Sem instrutor titular';
export const AVISO_ONLINE_SEM_CONCLUSAO = 'Online sem conclusão registrada — confirme que a turma aconteceu';
export const avisoNaoConcluida = (statusCalculado: string): string => `Demanda não concluída (${statusLabel(statusCalculado)})`;

/**
 * A turma exige instrutor titular na Medição? Só a ONLINE (EAD) não exige —
 * a modalidade já vem canônica (`resolveDemandModality`: treinamento
 * primeiro). Qualquer outra, inclusive desconhecida ou em branco, exige: na
 * dúvida o painel avisa, nunca deixa passar em silêncio.
 */
export const medicaoExigeTitular = (modalidadeCanonica: string): boolean => modalidadeCanonica !== 'ONLINE';

/** Categoria do painel → campo do catálogo que a coluna de despesa lê. */
const FONTE_DO_BUCKET: Record<PanelExpenseBucket, SourceField> = {
  locomocao: 'expenses.locomocao',
  alimentacao: 'expenses.alimentacao',
  hospedagem: 'expenses.hospedagem',
  outros: 'expenses.outros',
};

/**
 * Para onde vai o aviso de item sem valor / suspeito / ilegível. Um grupo por
 * bucket do painel, na ordem do card — salvo Locomoção, que sai em DOIS
 * (12/2026): card Locomoção (coluna de locação) e card Combustível (coluna de
 * combustível). `fontes` acha a letra num modelo que só tem "locomoção
 * (inclui combustível)" ou só o total; `conferir` pinta a coluna do card e a
 * de "locomoção (inclui)", que também soma o item.
 */
interface GrupoDeValor {
  label: string;
  source: SourceField;
  fontes: SourceField[];
  conferir: SourceField[];
  casa: (i: ExpenseValueIssue) => boolean;
}
const GRUPOS_DE_VALOR: GrupoDeValor[] = PANEL_EXPENSE_LABELS.flatMap(({ key, label }): GrupoDeValor[] =>
  key !== 'locomocao'
    ? [{ label, source: FONTE_DO_BUCKET[key], fontes: ['expenses.total'], conferir: [FONTE_DO_BUCKET[key]], casa: i => i.bucket === key }]
    : [
        {
          label,
          source: 'expenses.locomocaoSemCombustivel',
          fontes: ['expenses.locomocao', 'expenses.total'],
          conferir: ['expenses.locomocao', 'expenses.locomocaoSemCombustivel'],
          casa: i => i.bucket === 'locomocao' && i.categoria !== 'COMBUSTIVEL',
        },
        {
          label: EXPENSE_CATEGORY_LABELS.COMBUSTIVEL,
          source: 'expenses.combustivel',
          fontes: ['expenses.locomocao', 'expenses.total'],
          conferir: ['expenses.locomocao', 'expenses.combustivel'],
          casa: i => i.categoria === 'COMBUSTIVEL',
        },
      ]
);

/* ─────────────────────────── empresa do template ─────────────────────────── */

export function matchesTemplateCompany(
  match: TemplateCompanyMatch,
  company: { id: string; name: string } | undefined
): boolean {
  if (!company) return false;
  if (match.id) return company.id === match.id;
  if (match.nameIncludes) return company.name.toUpperCase().includes(match.nameIncludes.toUpperCase());
  return false;
}

/* ─────────────────────────── construção ─────────────────────────── */

export function buildMedicaoValeRows(src: MedicaoValeSource): MedicaoValeRow[] {
  const now = src.now ?? new Date();
  void (src.options ?? DEFAULT_OPTIONS); // canceladas e demais opções agem no filtro, não aqui
  const trainingsById = buildTrainingsById(src.trainings);
  const companiesById = new Map(src.companies.map(c => [c.id, c]));
  const measurementByDemand = new Map(src.measurements.map(m => [m.demandId, m]));
  const nameOf = (id: string) => src.instructors.find(i => i.id === id)?.name ?? `Instrutor ${id}`;

  const rows: MedicaoValeRow[] = [];

  for (const demand of src.demands) {
    const company = demand.companyId ? companiesById.get(demand.companyId) : undefined;
    if (!matchesTemplateCompany(src.template.company, company)) continue;

    const interna = isInternalDemand(demand);
    const training = trainingsById.get(String(demand.trainingId)) as Training | undefined;
    const statusCalculado = resolveCalculatedStatus(demand, trainingsById, now);
    const cancelada = statusCalculado === 'CANCELADA';
    const m = measurementByDemand.get(demand.id);

    const titularIds = [
      ...new Set(
        resolveDemandInstructors(demand.id, demand.instructorId, src.instructorAllocations).map(t => t.instructorId)
      ),
    ];

    // O que entra na medição do cliente (colunas da Vale, base do acréscimo) e
    // o que ficou fora por "não reembolsa" — a regra mora no domínio, aqui só se lê.
    const despesasCliente = computeClientMeasurementExpenses(m as any);
    const reembolsaveis = despesasCliente.entram;
    // Dos itens que ENTRAM, os que estão sem valor / suspeitos / ilegíveis:
    // aviso + célula amarela, nunca bloqueio (decisão 9). O número não muda.
    const valoresAConferir = listExpenseValueIssues(m as any, { itemFilter: entraNaMedicaoDoCliente });

    const dias = getDemandDays(demand);
    const primeiroDia = dias[0] ?? String(demand.startDate ?? '').slice(0, 10);
    const ultimoDia = getDemandLastDay(demand);
    const cargaHoraria = interna
      ? Number(demand.horasPrevistas) > 0 ? Number(demand.horasPrevistas) : null
      : typeof training?.hours === 'number' && training.hours > 0 ? training.hours : null;

    // Modalidade do TREINAMENTO (a da demanda só quando ele não a tem), já canônica.
    const modalidade = interna ? '' : resolveDemandModality(demand, trainingsById);

    // FATOS: só o que tira a turma da planilha. Não concluída e sem titular
    // deixaram de tirar (17/11/2026) — viraram avisos, logo abaixo.
    const bloqueios: string[] = [];
    if (interna) bloqueios.push('Demanda interna com empresa Vale — não entra na medição da Vale');
    // Cancelada depois do fim real da turma: o texto diz a data — sinal de que uma medição já enviada pode precisar de ajuste.
    if (cancelada) bloqueios.push(cancellationBlockText(demand.cancelledAt, ultimoDia));
    const entra = bloqueios.length === 0;
    const naoConcluida = entra && statusCalculado !== 'CONCLUIDA';
    const semTitular = titularIds.length === 0;

    const avisos: DatasetAviso[] = [];
    const conferir: SourceField[] = [];
    // AVISOS da turma — só de quem entra: a cancelada e a interna já estão
    // no painel pelo fato, e repetir aqui contaria "não concluída" que não sai.
    if (naoConcluida) avisos.push({ texto: avisoNaoConcluida(statusCalculado) });
    if (entra && semTitular && medicaoExigeTitular(modalidade)) {
      avisos.push({ texto: AVISO_SEM_TITULAR, source: 'people.titulares', mesmoSemColuna: true });
      conferir.push('people.titulares');
    }
    // Online sem titular que só está "concluída" porque a data passou: ninguém
    // registrou a conclusão (o status GRAVADO vira CONCLUIDA quando a medição é
    // registrada — components/Measurement.tsx). Só aviso: a linha entra e
    // nenhuma célula fica amarela.
    if (entra && semTitular && !medicaoExigeTitular(modalidade) && statusCalculado === 'CONCLUIDA' && demand.status !== 'CONCLUIDA') {
      avisos.push({ texto: AVISO_ONLINE_SEM_CONCLUSAO });
    }

    const horarioInicio = getDayHorarioInicioRaw(demand, primeiroDia);
    const horarioFim = getDayHorarioFimRaw(demand, ultimoDia);
    if (!horarioInicio) avisos.push({ texto: 'Sem horário de início', source: 'demand.horarioInicio' });
    if (!horarioFim) avisos.push({ texto: 'Sem horário de término', source: 'demand.horarioFim' });

    // Híbrida: a divisão pelo cadastro. Inválida = aviso (a turma sai, com a
    // carga em branco nas duas linhas — ver toRowsSheetInput).
    const hibrida = !interna && modalidade === 'HIBRIDO' ? splitHybridHours(training) : null;
    if (hibrida && hibrida.ok === false) avisos.push({ texto: hibrida.texto });

    let temDespesaAConferir = false;
    for (const g of GRUPOS_DE_VALOR) {
      const doGrupo = valoresAConferir.filter(g.casa);
      if (doGrupo.length === 0) continue;
      temDespesaAConferir = true;
      for (const f of g.conferir) if (!conferir.includes(f)) conferir.push(f);
      for (const a of avisosDeValor(doGrupo, g.label)) {
        avisos.push({ texto: a.texto, detalhe: a.detalhe, source: g.source, fontes: g.fontes, celula: 'destaque' });
      }
    }
    if (temDespesaAConferir) conferir.push('expenses.total');

    const input: TemplateRowInput = {
      demandId: demand.id,
      clientDemandId: (demand.clientDemandId ?? '').trim(),
      companyName: resolveCompanyLabel(demand, src.companies),
      trainingId: String(demand.trainingId ?? ''),
      trainingName: getDemandTitle(demand, src.trainings as any, '—'),
      modalidade,
      cargaHoraria,
      local: (demand.trainingLocal ?? '').trim(),
      corredor: demand.corredor ?? '',
      uf: (demand.demandState ?? '').trim().toUpperCase(),
      dataInicio: primeiroDia,
      dataFim: ultimoDia,
      horarioInicio,
      horarioFim,
      nDias: dias.length,
      statusCalculado,
      titulares: titularIds.map(nameOf),
      despesas: {
        locomocao: reembolsaveis.locomocao,
        locomocaoSemCombustivel: despesasCliente.locomocaoSemCombustivel,
        combustivel: despesasCliente.combustivel,
        alimentacao: reembolsaveis.alimentacao,
        hospedagem: reembolsaveis.hospedagem,
        outros: reembolsaveis.outros,
        total: reembolsaveis.total,
      },
      medicaoStatus: m?.status ?? '',
      temMedicao: !!m,
      ...(conferir.length > 0 ? { conferir } : {}),
    };

    rows.push({
      demand,
      measurement: m,
      input,
      refs: { trainingId: input.trainingId, demandId: demand.id },
      companyName: input.companyName,
      trainingId: input.trainingId,
      ultimoDia,
      titularIds,
      statusCalculado,
      cancelada,
      interna,
      medicaoStatus: m?.status ?? '',
      despesasTotalTodas: despesasCliente.todas.total,
      naoReembolsavelExcluido: despesasCliente.naoReembolsavelExcluido,
      itensDespesa: despesasCliente.todas.itens,
      bloqueios,
      elegivelTurmas: entra,
      naoConcluida,
      avisos,
      hibrida,
      valoresAConferir,
    });
  }

  // Ordem da planilha: data de início crescente, depois id — a Vale lê o mês em ordem.
  rows.sort(
    (a, b) => a.input.dataInicio.localeCompare(b.input.dataInicio) || a.demand.id.localeCompare(b.demand.id)
  );
  return rows;
}

/* ──────────────── turmas que vieram do período anterior ──────────────── */

/**
 * As turmas do recorte que COMEÇARAM antes do início do período e terminam
 * dentro dele. Não é defeito nem bloqueio: é o efeito esperado da regra de
 * seleção pela data de término. A tela mostra como aviso informativo para
 * quem compara com a medição do mês passado entender por que a turma está
 * aqui — e não some sem explicação.
 */
export function turmasComecaramAntes(rows: MedicaoValeRow[], dataInicio?: string): MedicaoValeRow[] {
  if (!dataInicio) return [];
  return rows.filter(r => r.input.dataInicio && r.input.dataInicio < dataInicio);
}

/** "dd/mm" — o formato curto que os avisos de período usam. */
const diaMes = (iso: string): string => {
  const [a, m, d] = String(iso ?? '').slice(0, 10).split('-');
  return d && m ? `${d}/${m}` : String(iso ?? '');
};

/** O aviso da barra: uma linha para todas as turmas herdadas do mês anterior. */
export function avisoComecaramAntes(quantas: number, dataInicio: string): string {
  return `${quantas} turma(s) começaram antes de ${diaMes(dataInicio)} e terminam neste período — entram nesta medição`;
}

/** O mesmo fato, na linha da turma no painel de pendências. */
export function avisoTurmaComecouAntes(row: MedicaoValeRow): string {
  return `Começou em ${diaMes(row.input.dataInicio)}, antes do início do período — entra nesta medição porque termina em ${diaMes(row.ultimoDia)}`;
}

/** Sufixo da coluna Treinamento em cada parte da híbrida (travessão, como a Vale lê). */
export const HYBRID_SUFFIX: Record<HybridPart, string> = {
  PRESENCIAL: ' – Presencial',
  ONLINE: ' – Online',
};

const DESPESAS_ZERO: TemplateRowInput['despesas'] = {
  locomocao: 0, locomocaoSemCombustivel: 0, combustivel: 0, alimentacao: 0, hospedagem: 0, outros: 0, total: 0,
};

/**
 * As linhas que entram na aba de turmas, no formato do resolvedor.
 *
 * Com `template.hybridSplit`, a turma de treinamento HÍBRIDO vira DUAS linhas
 * adjacentes — presencial e depois online — com:
 *   • Treinamento com o sufixo da parte;
 *   • carga = horas práticas / carga − práticas (domain/hybridHours.ts); com a
 *     divisão inválida as duas saem em branco (amarelas), e o aviso já está
 *     na linha do dataset;
 *   • despesas só na presencial (a online nasce zerada — e o template zera
 *     também o combustível, que é manual);
 *   • `refs.parte`, que escolhe o preço HH da parte e o zero das despesas.
 * Tudo o mais (anexo, ID, datas, horários, consultor, observação) repete.
 * Sem o flag (modelos do banco), uma linha por demanda, como sempre.
 */
export function toRowsSheetInput(
  rows: MedicaoValeRow[],
  template?: Pick<MeasurementTemplate, 'hybridSplit'>
): RowsSheetInput[] {
  const divide = template?.hybridSplit === true;
  const out: RowsSheetInput[] = [];
  for (const r of rows) {
    if (!r.elegivelTurmas) continue;
    if (!divide || !r.hibrida) {
      out.push({ input: r.input, refs: r.refs });
      continue;
    }
    const h = r.hibrida;
    const nome = r.input.trainingName;
    out.push({
      input: { ...r.input, trainingName: `${nome}${HYBRID_SUFFIX.PRESENCIAL}`, cargaHoraria: h.ok === true ? h.presencial : null },
      refs: { ...r.refs, parte: 'PRESENCIAL' },
    });
    out.push({
      input: { ...r.input, trainingName: `${nome}${HYBRID_SUFFIX.ONLINE}`, cargaHoraria: h.ok === true ? h.online : null, despesas: DESPESAS_ZERO, conferir: semDespesas(r.input.conferir) },
      refs: { ...r.refs, parte: 'ONLINE' },
    });
  }
  return out;
}

/**
 * O `conferir` da parte ONLINE da híbrida: as despesas saíram na presencial
 * (a online vale 0), então o amarelo de despesa não vai junto; o resto (o
 * Consultor sem titular) repete, como a célula repete.
 */
function semDespesas(conferir: SourceField[] | undefined): SourceField[] | undefined {
  const resto = (conferir ?? []).filter(f => !f.startsWith('expenses.'));
  return resto.length > 0 ? resto : undefined;
}

/* ─────────────── turmas não concluídas que entram na planilha ─────────────── */

/** As turmas que entram na planilha (ou no BM) sem estar concluídas. */
export function turmasNaoConcluidas(rows: MedicaoValeRow[]): MedicaoValeRow[] {
  return rows.filter(r => r.elegivelTurmas && r.naoConcluida);
}

/**
 * A AMOSTRA da conferência do mapeamento de um modelo por empresa
 * (components/exportacoes/modelos/ModelosMedicao.tsx, `turmasParaConferencia`):
 * só as turmas CONCLUÍDAS que entrariam na planilha, na ordem em que sairiam.
 * A regra "todas as turmas do período" (17/11/2026) vale para a planilha
 * GERADA, não para a amostra — a conferência não tem período e listaria
 * turmas futuras (pedido de 17/11/2026).
 */
export function linhasDaConferenciaDoModelo(rows: MedicaoValeRow[]): RowsSheetInput[] {
  return toRowsSheetInput(rows.filter(r => r.elegivelTurmas && !r.naoConcluida));
}

export type DocumentoDaMedicao = 'planilha' | 'BM';

/** Uma turma não concluída como a tela lista: DEM, treinamento, data de término, status. */
export interface TurmaNaoConcluidaItem {
  demandId: string;
  treinamento: string;
  /** dd/mm/yyyy — o último dia real (o mesmo do filtro de período). */
  termino: string;
  /** Rótulo do status calculado ("Alocada", "Em Andamento"…). */
  status: string;
}

export function itensNaoConcluidas(rows: MedicaoValeRow[]): TurmaNaoConcluidaItem[] {
  return turmasNaoConcluidas(rows).map(r => ({
    demandId: r.demand.id,
    treinamento: r.input.trainingName,
    termino: toBrDate(r.ultimoDia),
    status: statusLabel(r.statusCalculado),
  }));
}

/** O título do aviso acima da prévia: "3 turmas ainda não concluídas entram nesta planilha". */
export function avisoNaoConcluidas(quantas: number, documento: DocumentoDaMedicao = 'planilha'): string {
  const onde = documento === 'BM' ? 'no BM' : 'nesta planilha';
  return quantas === 1
    ? `1 turma ainda não concluída entra ${onde}`
    : `${quantas} turmas ainda não concluídas entram ${onde}`;
}

/** Quantas turmas a confirmação lista por extenso — o resto fica no aviso acima da prévia. */
export const LIMITE_LISTA_CONFIRMACAO = 20;

/**
 * O texto do `window.confirm` ao Gerar — o mesmo mecanismo do "cabeçalho
 * incompleto" do BM: lista as turmas e pergunta "gerar mesmo assim?".
 */
export function confirmacaoNaoConcluidas(rows: MedicaoValeRow[], documento: DocumentoDaMedicao = 'planilha'): string {
  const itens = itensNaoConcluidas(rows);
  const linhas = itens.slice(0, LIMITE_LISTA_CONFIRMACAO).map(i => `${i.demandId} · ${i.treinamento} · termina ${i.termino} · ${i.status}`);
  const resto = itens.length - linhas.length;
  if (resto > 0) linhas.push(`… e mais ${resto} (lista completa no aviso acima da prévia)`);
  return `${avisoNaoConcluidas(itens.length, documento)}:\n\n${linhas.join('\n')}\n\n${itens.length === 1 ? 'Ainda não concluída' : 'Ainda não concluídas'} — gerar mesmo assim?`;
}

export { TITULARES_SEPARATOR };
