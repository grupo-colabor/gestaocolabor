/**
 * TOTAIS DE MEDIÇÃO — fonte única
 *
 * Extraído do `getMeasurementTotals` que vivia solto dentro de
 * `Measurement.tsx`. O card "Custo das Demandas Internas" (Dashboard, aba
 * INTERNAS) e o card "Despesas Não Reembolsáveis" (aba CUSTOS) precisam da
 * mesma conta — reimplementá-la em três lugares era pedir divergência, do
 * mesmo jeito que aconteceu com a prontidão logística.
 *
 * ---------------------------------------------------------------------------
 * Como uma despesa é armazenada (o achado do diagnóstico)
 * ---------------------------------------------------------------------------
 * NÃO existe tabela de despesas nem "valor avulso" separado da notinha. TODO
 * item de despesa é um elemento de `measurements.attachments` (jsonb), com
 * `category`, `value` e — nas despesas de OUTROS — um `otherId` ligando à linha
 * correspondente em `other_expenses`.
 *
 * `measurements.expenses` guarda apenas campos legados (breakfast, lunch, ...)
 * mais `classHours`/`hourRate`, que formam a parcela de Hora/Aula. As linhas de
 * `other_expenses` são rótulos: o `value` delas é referência e NÃO entra na
 * soma — quem soma são os attachments com aquele `otherId`. Preservado como
 * estava.
 *
 * ---------------------------------------------------------------------------
 * `reembolsavel`
 * ---------------------------------------------------------------------------
 * A medição existe porque o cliente reembolsa as despesas; algumas ele não
 * reembolsa (Uber do instrutor até a locadora, almoço acima do teto) e a
 * Colabor absorve. A flag mora no próprio item, em jsonb — sem migration.
 *
 * Ausente = reembolsável. Todo item já gravado continua valendo como
 * reembolsável sem backfill: a leitura é `!== false`, nunca `=== true`.
 *
 * O item marcado CONTINUA no total e na sua categoria — ele foi gasto de
 * verdade. "Não reembolsável" é um recorte à parte, não uma subtração.
 *
 * ---------------------------------------------------------------------------
 * `pagoPeloInstrutor`
 * ---------------------------------------------------------------------------
 * Segunda flag, INDEPENDENTE da primeira: o instrutor pagou a despesa do
 * próprio bolso e a Colabor precisa reembolsá-lo. É o único recorte que entra
 * nas colunas de despesa do Excel de pagamento. As duas se cruzam livremente:
 *
 *   | reembolsavel (Vale) | pagoPeloInstrutor | Medição Vale / BM | Excel pagamento |
 *   |---------------------|-------------------|-------------------|-----------------|
 *   | sim (ausente)       | não (ausente)     | entra             | não entra       |
 *   | sim (ausente)       | sim               | entra             | entra           |
 *   | não (false)         | não (ausente)     | fora              | não entra       |
 *   | não (false)         | sim               | fora              | entra           |
 *
 * Ausente = false, leitura `=== true` (o inverso do `reembolsavel`, que lê
 * `=== false`): nenhum item antigo vira reembolso ao instrutor sem alguém
 * marcar. Também não altera o custo: Dashboard e card de custo somam o item
 * independentemente de quem pagou.
 */

// O ÚNICO import do módulo: o parser pt-BR, também puro e sem imports — os
// smokes continuam rodando este arquivo sem React nem cliente de banco.
import { lerCampoNumerico, parseMoneyBR } from './moneyBR';

export type ExpenseCategoryKey = 'HOSPEDAGEM' | 'LOCOMOCAO' | 'COMBUSTIVEL' | 'CAFE' | 'ALMOCO' | 'JANTAR' | 'OUTROS';

/**
 * COMBUSTÍVEL (12/2026) — card próprio no painel, ao lado de Locomoção.
 *
 * Só a Medição Vale (coluna "combustível") e os modelos por empresa que
 * pedirem o campo separam combustível de locomoção. Em TODO o resto —
 * buckets do painel, `computeMeasurementTotals().locomocao`, Dashboard,
 * Excel de pagamento, dataset Medições — combustível CONTA COMO LOCOMOÇÃO:
 * mover uma notinha de um card para o outro não muda total nenhum.
 *
 * As categorias que somam como Locomoção, nesta ordem. Quem soma "Locomoção"
 * por categoria lê esta lista, nunca a string 'LOCOMOCAO' sozinha.
 */
export const CATEGORIAS_LOCOMOCAO: readonly ExpenseCategoryKey[] = ['LOCOMOCAO', 'COMBUSTIVEL'];

/**
 * O destino do botão "Mover para …" do painel: só entre Locomoção e
 * Combustível, nos dois sentidos (lançamento antigo de combustível feito em
 * Locomoção, ou o contrário). As demais categorias não têm botão (null).
 * Mover troca só a categoria: arquivo, valor, marcações e dono ficam.
 */
export const categoriaParaMover = (categoria: string | null | undefined): ExpenseCategoryKey | null =>
  categoria === 'LOCOMOCAO' ? 'COMBUSTIVEL' : categoria === 'COMBUSTIVEL' ? 'LOCOMOCAO' : null;

/** Só o que a conta lê de um item de despesa. */
export interface TotalizableAttachment {
  category?: string | null;
  value?: number | string | null;
  otherId?: string | null;
  /** Ausente = reembolsável. Ver cabeçalho. */
  reembolsavel?: boolean | null;
  /** Ausente = não foi o instrutor que pagou. Ver cabeçalho. */
  pagoPeloInstrutor?: boolean | null;
  /**
   * Dono do item (v2 — medição multi-pessoa). AUSENTE = item do TITULAR.
   *
   * É um ÍNDICE sobre o array plano, não um aninhamento: todos os leitores de
   * hoje percorrem `attachments` direto, e mover os itens para dentro de cada
   * bloco quebraria os sete de uma vez. Como campo opcional, `computeMeasurementTotals`
   * simplesmente o ignora e continua devolvendo o total da demanda.
   */
  instructorId?: string | null;
  /**
   * O texto como a pessoa DIGITOU (gravado pelo Salvar desde 13/11/2026), só
   * para auditoria. Nenhuma conta lê: quem soma é `value`. Ausente em todo
   * item antigo — que continua lendo igual.
   */
  valorDigitado?: string | null;
}

/** Papel da pessoa dentro da medição. Ver `MeasurementParticipant`. */
export type MeasurementRole = 'TITULAR' | 'PARTICIPANTE' | 'ACOMPANHANTE';

/**
 * Uma pessoa no bloco de pagamento da medição (v2).
 *
 * ⚠️ `horas` é OPCIONAL e a ausência dele NÃO é zero — é "não informado", e
 * resolve diferente conforme quem é a pessoa (ver `normalizeMeasurementBlocks`
 * e o cabeçalho de `applyMeasurementOverrides`). Gravar o default aqui faria
 * toda interna com bloco trocar rateio por horas-por-pessoa no dia do deploy.
 */
export interface MeasurementParticipant {
  instructorId: string;
  papel?: MeasurementRole | null;
  /** Ausente = não informado. NUNCA confundir com 0. */
  horas?: number | string | null;
  valorHH?: number | string | null;
  /**
   * A FATIA do rateio por dias deste titular numa demanda DIVIDIDA (cliente
   * com 2+ titulares em `instructor_allocations`), gravada pelo painel ao
   * salvar. É o que o titular vale SEM ninguém digitar — o mesmo número que o
   * Excel paga pelo rateio. NÃO é "horas informadas": `horasInformadas`
   * continua lendo só `horas`, e por isso o Excel não muda com este campo.
   * Envelhece se os dias forem redivididos depois: o painel mostra sempre a
   * fatia viva e regrava ao salvar; o Dashboard acompanha no próximo salvar.
   */
  horasRateio?: number | string | null;
}

/** Só o que a conta lê de uma medição. */
export interface TotalizableMeasurement {
  attachments?: TotalizableAttachment[] | null;
  otherExpenses?: { id: string }[] | null;
  expenses?: {
    classHours?: number | string | null;
    hourRate?: number | string | null;
    /** v2 — ausente/vazio = medição mono-pessoa (todo o histórico). */
    participantes?: MeasurementParticipant[] | null;
  } | null;
}

/**
 * Item marcado como NÃO reembolsável? Ausência do campo significa
 * reembolsável — é o que mantém os itens antigos corretos sem backfill.
 */
export const isNaoReembolsavel = (a: TotalizableAttachment): boolean => a?.reembolsavel === false;

/**
 * Item pago pelo INSTRUTOR (a Colabor reembolsa a ele)? Só o booleano `true`
 * conta: ausência, `null` e a string `"true"` são "não" — nenhum item antigo
 * entra no Excel de pagamento por acidente.
 */
export const isPagoPeloInstrutor = (a: TotalizableAttachment): boolean => a?.pagoPeloInstrutor === true;

/**
 * O valor de um ITEM de despesa como número — invólucro do parser pt-BR.
 *
 *   • NÚMERO passa intacto. É o formato de produção (o Salvar sempre gravou
 *     número), e é isso que garante que nenhum valor já gravado muda em
 *     superfície nenhuma.
 *   • TEXTO vai para `parseMoneyBR` (domain/moneyBR.ts): "1.234,56" é 1234,56
 *     (a leitura antiga dava 1,234) e "R$ 10,00" é 10 (dava 0).
 *   • Texto recusado (ambíguo, letras, negativo...) ou vazio soma ZERO, como
 *     sempre somou — mas NÃO em silêncio: o aviso sai por
 *     domain/expenseValueIssues.ts em cada superfície.
 *
 * Só para valor de ITEM. Horas, valor hora/aula e valor HH (inputs
 * type="number") ficam no caminho numérico: `lerCampoNumerico`.
 */
export function parseExpenseValue(v: number | string | null | undefined): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v !== 'string') return 0;
  const r = parseMoneyBR(v);
  return r.ok ? r.valor : 0;
}

export interface MeasurementTotals {
  hospedagem: number;
  /** Locomoção COM combustível (`CATEGORIAS_LOCOMOCAO`) — o que o painel sempre chamou de Locomoção. */
  locomocao: number;
  /**
   * Só os itens do card Combustível — JÁ INCLUÍDOS em `locomocao`.
   * Informativo (auditoria do Salvar); não somar de novo.
   */
  combustivel: number;
  cafe: number;
  almoco: number;
  jantar: number;
  outros: number;
  /** Soma das despesas (sem Hora/Aula) — o que o `total` antigo devolvia. */
  total: number;
  /**
   * A parcela de Hora/Aula da medição.
   *
   * v1: `classHours × hourRate`, como sempre foi.
   * v2 (com `participantes`): a SOMA dos blocos, cada um com o seu par
   * horas × valorHH e o ausente resolvido por papel (`blockHoraAula`).
   *
   * Não é detalhe de exibição: quem lê isto é o card "Custo das Internas" do
   * Dashboard. Enquanto a conta era só `classHours × hourRate`, TODA medição
   * multi-pessoa entrava no Dashboard valendo zero de hora/aula — o valor dela
   * mora em `participantes[].valorHH`, e `hourRate` fica em branco.
   */
  horaAula: number;
  /** despesas + Hora/Aula: o custo cheio da medição. */
  totalComHoraAula: number;
  /** Recorte: quanto das despesas o cliente NÃO reembolsa. */
  naoReembolsavel: number;
  /** Quantos itens de despesa estão marcados. */
  itensNaoReembolsaveis: number;
  /** O não reembolsável quebrado por categoria. */
  naoReembolsavelPorCategoria: Record<ExpenseCategoryKey, number>;
}

const CATEGORIAS: ExpenseCategoryKey[] = ['HOSPEDAGEM', 'LOCOMOCAO', 'COMBUSTIVEL', 'CAFE', 'ALMOCO', 'JANTAR', 'OUTROS'];

const zeroPorCategoria = (): Record<ExpenseCategoryKey, number> =>
  CATEGORIAS.reduce((acc, c) => { acc[c] = 0; return acc; }, {} as Record<ExpenseCategoryKey, number>);

/**
 * Os totais de uma medição. As somas por categoria são idênticas às do
 * `getMeasurementTotals` original, incluindo a regra de OUTROS: só entram os
 * attachments cujo `otherId` bate com uma linha existente em `otherExpenses`
 * (um anexo órfão, apontando para linha apagada, continua fora da conta).
 */
export function computeMeasurementTotals(
  m: TotalizableMeasurement | null | undefined,
  ctx?: PanelHoursContext
): MeasurementTotals {
  const attachments = m?.attachments ?? [];
  const outrosIds = new Set((m?.otherExpenses ?? []).map(o => o.id));

  // Aceita uma lista de categorias: Locomoção soma LOCOMOCAO e COMBUSTIVEL num
  // percurso só, na ordem dos itens — a mesma soma, bit a bit, de quando todos
  // estavam em LOCOMOCAO (dois `sum` somados poderiam diferir no último bit).
  const sum = (cats: ExpenseCategoryKey | readonly ExpenseCategoryKey[], oid?: string) => {
    const lista: readonly string[] = typeof cats === 'string' ? [cats] : cats;
    return attachments
      .filter(a => lista.includes(a?.category as string) && (oid ? a.otherId === oid : !a?.otherId))
      .reduce((acc, a) => acc + parseExpenseValue(a?.value), 0);
  };

  const hospedagem = sum('HOSPEDAGEM');
  const locomocao = sum(CATEGORIAS_LOCOMOCAO);
  const combustivel = sum('COMBUSTIVEL');
  const cafe = sum('CAFE');
  const almoco = sum('ALMOCO');
  const jantar = sum('JANTAR');
  const outros = [...outrosIds].reduce((acc, id) => acc + sum('OUTROS', id), 0);

  const total = hospedagem + locomocao + cafe + almoco + jantar + outros;

  // Hora/Aula: v1 pela fórmula de sempre, v2 pela soma dos blocos.
  //
  // A carga padrão (para o titular sem horas digitadas) sai do `classHours` da
  // própria medição quando o chamador não injeta uma — e não é um chute: o
  // painel grava `classHours` com a carga da demanda em toda abertura, então é
  // o MESMO número que ele usa para resolver o bloco na tela. `ctx` existe para
  // quem tiver a demanda em mãos e quiser ser explícito.
  //
  // ⚠️ `ctx.hibrida` é IGNORADO aqui DE PROPÓSITO. Esta função alimenta o
  // Dashboard (custo das internas, custos), que trabalha com a CARGA TOTAL da
  // demanda: a diferença presencial/online só importa no pagamento do
  // instrutor — e lá quem decide é o painel (`blockPanelHours` com `hibrida`)
  // e a planilha (`applyHybridBlankHours`). Passar `hibrida` para cá zeraria o
  // custo de toda híbrida sem horas digitadas no Dashboard. Preso em
  // smoke:custos.
  const horaAula = (() => {
    const temBlocos = (m?.expenses?.participantes ?? []).length > 0;
    if (!temBlocos) {
      return lerCampoNumerico(m?.expenses?.classHours) * lerCampoNumerico(m?.expenses?.hourRate);
    }
    const demandDefaultHours =
      ctx?.demandDefaultHours ?? lerCampoNumerico(m?.expenses?.classHours);
    const blocos = normalizeMeasurementBlocks(m);
    // Demanda dividida: cada titular vale a sua fatia (`horasRateio`); sem a
    // fatia gravada, partes iguais — Σ dos titulares nunca passa da carga.
    const titularesNaMedicao = countTitulares(blocos);
    return blocos.reduce(
      (acc, b) => acc + blockHoraAula(b, { demandDefaultHours, titularesNaMedicao }),
      0
    );
  })();

  // Recorte do não reembolsável, por categoria EXATA (COMBUSTIVEL tem a sua
  // chave; Σ das chaves = `naoReembolsavel`). Percorre os MESMOS itens que entraram acima:
  // um anexo de OUTROS órfão não conta aqui também, senão o recorte poderia
  // ficar maior que o total.
  const naoReembolsavelPorCategoria = zeroPorCategoria();
  let naoReembolsavel = 0;
  let itensNaoReembolsaveis = 0;

  for (const a of attachments) {
    if (!a || !isNaoReembolsavel(a)) continue;
    const cat = a.category as ExpenseCategoryKey;
    if (!CATEGORIAS.includes(cat)) continue;
    if (cat === 'OUTROS') { if (!a.otherId || !outrosIds.has(a.otherId)) continue; }
    else if (a.otherId) continue;

    const v = parseExpenseValue(a.value);
    naoReembolsavelPorCategoria[cat] += v;
    naoReembolsavel += v;
    itensNaoReembolsaveis += 1;
  }

  return {
    hospedagem, locomocao, combustivel, cafe, almoco, jantar, outros,
    total,
    horaAula,
    totalComHoraAula: total + horaAula,
    naoReembolsavel,
    itensNaoReembolsaveis,
    naoReembolsavelPorCategoria,
  };
}

export interface MeasurementsAggregate {
  /** Nº de medições consideradas. */
  medicoes: number;
  despesas: number;
  horaAula: number;
  total: number;
  naoReembolsavel: number;
  itensNaoReembolsaveis: number;
  /** Medições que têm ao menos um item não reembolsável. */
  medicoesComNaoReembolsavel: number;
  naoReembolsavelPorCategoria: Record<ExpenseCategoryKey, number>;
}

/** Agrega várias medições. Usado pelos dois cards do Dashboard. */
export function aggregateMeasurements(
  ms: (TotalizableMeasurement | null | undefined)[],
  ctx?: PanelHoursContext
): MeasurementsAggregate {
  const acc: MeasurementsAggregate = {
    medicoes: 0, despesas: 0, horaAula: 0, total: 0,
    naoReembolsavel: 0, itensNaoReembolsaveis: 0, medicoesComNaoReembolsavel: 0,
    naoReembolsavelPorCategoria: zeroPorCategoria(),
  };

  for (const m of ms ?? []) {
    if (!m) continue;
    const t = computeMeasurementTotals(m, ctx);
    acc.medicoes += 1;
    acc.despesas += t.total;
    acc.horaAula += t.horaAula;
    acc.total += t.totalComHoraAula;
    acc.naoReembolsavel += t.naoReembolsavel;
    acc.itensNaoReembolsaveis += t.itensNaoReembolsaveis;
    if (t.itensNaoReembolsaveis > 0) acc.medicoesComNaoReembolsavel += 1;
    for (const c of CATEGORIAS) acc.naoReembolsavelPorCategoria[c] += t.naoReembolsavelPorCategoria[c];
  }

  return acc;
}


/* ─────────────── SOMAS POR CATEGORIA DO DASHBOARD (aba CUSTOS) ───────────────
 *
 * Extraídas de Dashboard.tsx em 12/2026, SEM mudar a regra, para a categoria
 * Combustível poder ser presa em smoke: pizza "Mix de despesas", quebra por
 * categoria, comparação entre períodos, barras por período e a aba Custos do
 * Excel liam cada uma a sua cópia destas duas funções.
 *
 * A regra é a do Dashboard, não a do painel (de propósito, como sempre foi):
 * categoria comparada sem caixa e sem espaço nas pontas, TODO item da
 * categoria entra (inclusive órfão de Outros), valor por `parseExpenseValue`.
 * Locomoção é chamada com `CATEGORIAS_LOCOMOCAO`.
 */

type MedicaoComItens = { attachments?: TotalizableAttachment[] | null };

const categoriaDoDashboard = (c: unknown): string => String(c ?? '').toUpperCase().trim();
const valorDoDashboard = (v: TotalizableAttachment['value']): number => Number(parseExpenseValue(v)) || 0;
const listaDeCategorias = (cats: string | readonly string[]): string[] =>
  (typeof cats === 'string' ? [cats] : [...cats]).map(c => c.toUpperCase());

/** Σ dos itens das categorias `cats` em todas as medições (Dashboard, aba CUSTOS). */
export function somaPorCategoriaDashboard(ms: MedicaoComItens[], cats: string | readonly string[]): number {
  const lista = listaDeCategorias(cats);
  return ms.reduce((acc, m) =>
    acc + (m.attachments ?? [])
      .filter(a => lista.includes(categoriaDoDashboard(a?.category)))
      .reduce((s, a) => s + valorDoDashboard(a?.value), 0),
  0);
}

/** Quantas medições têm ao menos um item > 0 das categorias `cats` (a média por categoria do Dashboard). */
export function medicoesComCategoriaDashboard(ms: MedicaoComItens[], cats: string | readonly string[]): number {
  const lista = listaDeCategorias(cats);
  return ms.filter(m =>
    (m.attachments ?? []).some(a => lista.includes(categoriaDoDashboard(a?.category)) && valorDoDashboard(a?.value) > 0)
  ).length;
}


/* ───────────────────────── QUEBRA POR CATEGORIA DO PAINEL ─────────────────────────
 *
 * O JSON guarda SETE categorias (ver `ExpenseCategoryKey`), mas o Painel de
 * Medição sempre mostrou QUATRO grupos: as três de comida aparecem somadas como
 * "Alimentação" (Measurement.tsx — resumo por demanda, resumo WhatsApp e o
 * quadro de totais, todos com `cafe + almoco + jantar`), e Combustível
 * (12/2026) soma em Locomoção — ver `CATEGORIAS_LOCOMOCAO`. O card "Custo das
 * Demandas Internas" discrimina as despesas com o MESMO agrupamento, para o
 * gestor não ver quatro linhas no painel e outras seis no Dashboard.
 *
 * ---------------------------------------------------------------------------
 * Por que esta função re-percorre os attachments em vez de somar os campos de
 * `computeMeasurementTotals`
 * ---------------------------------------------------------------------------
 * Porque `h + l + (c+a+j) + o` daquela função NÃO cobre todo o JSON: um item
 * com `category` ausente ou fora das sete não casa com nenhum `sum()` e some
 * da conta sem deixar rastro. Aqui ele cai em OUTROS — a quebra é uma
 * PARTIÇÃO dos itens, e `total` é a soma das quatro por construção. É o que
 * permite o card afirmar que os quatro sublabels fecham com o valor principal.
 *
 * A ÚNICA exclusão preservada é o anexo de OUTROS órfão (aponta para linha de
 * `other_expenses` apagada). Ela não é uma perda: no painel, apagar a linha É
 * apagar a despesa, e o mesmo anexo já está fora de `computeMeasurementTotals`.
 * Trazê-lo para cá faria a interna divergir do próprio painel. Para não ser
 * silencioso, ele volta contado em `itensOrfaos`.
 */

/** Os quatro buckets que o Painel de Medição exibe. */
export type PanelExpenseBucket = 'hospedagem' | 'locomocao' | 'alimentacao' | 'outros';

/** 7 categorias do JSON → 4 buckets do painel. Sem strings soltas nos componentes. */
const BUCKET_POR_CATEGORIA: Record<ExpenseCategoryKey, PanelExpenseBucket> = {
  HOSPEDAGEM: 'hospedagem',
  LOCOMOCAO: 'locomocao',
  COMBUSTIVEL: 'locomocao',
  CAFE: 'alimentacao',
  ALMOCO: 'alimentacao',
  JANTAR: 'alimentacao',
  OUTROS: 'outros',
};

/** Rótulos das sete categorias, como o painel as chama (sem o emoji). */
export const EXPENSE_CATEGORY_LABELS: Record<ExpenseCategoryKey, string> = {
  HOSPEDAGEM: 'Hospedagem',
  LOCOMOCAO: 'Locomoção',
  COMBUSTIVEL: 'Combustível',
  CAFE: 'Café da manhã',
  ALMOCO: 'Almoço',
  JANTAR: 'Jantar',
  OUTROS: 'Outras despesas',
};

/**
 * Bucket do painel de uma categoria. Desconhecida/ausente → 'outros' — a
 * MESMA regra de `computePanelExpenseBreakdown`, exposta para o dataset
 * Despesas rotular a linha sem copiar o mapa.
 */
export const panelBucketOf = (category: string | null | undefined): PanelExpenseBucket =>
  Object.prototype.hasOwnProperty.call(BUCKET_POR_CATEGORIA, String(category ?? ''))
    ? BUCKET_POR_CATEGORIA[category as ExpenseCategoryKey]
    : 'outros';

/**
 * Órfão de OUTROS: anexo de Outros apontando para linha de `other_expenses`
 * inexistente. É a exclusão de `computeMeasurementTotals`, repetida em
 * `computePanelExpenseBreakdown` para a interna não divergir do painel — e
 * agora num predicado só, que o dataset Despesas também lê (o item sai
 * listado como órfão, fora do total).
 */
export const isOrfaoOutrosIds = (a: TotalizableAttachment, outrosIds: Set<string>): boolean =>
  a?.category === 'OUTROS' && (!a.otherId || !outrosIds.has(a.otherId));

export const isOrfaoOutros = (m: TotalizableMeasurement | null | undefined, a: TotalizableAttachment): boolean =>
  isOrfaoOutrosIds(a, new Set((m?.otherExpenses ?? []).map(o => o.id)));

/** Rótulos como aparecem no painel — a ordem é a de exibição no card. */
export const PANEL_EXPENSE_LABELS: { key: PanelExpenseBucket; label: string }[] = [
  { key: 'hospedagem', label: 'Hospedagem' },
  { key: 'locomocao', label: 'Locomoção' },
  { key: 'alimentacao', label: 'Alimentação' },
  { key: 'outros', label: 'Outros' },
];

export interface PanelExpenseBreakdown extends Record<PanelExpenseBucket, number> {
  /** Soma dos quatro buckets. É o total de despesas da quebra. */
  total: number;
  /** Itens de despesa que entraram em algum bucket. */
  itens: number;
  /**
   * Anexos de OUTROS apontando para linha de `other_expenses` inexistente:
   * fora do total, como no painel — mas contados, nunca silenciosos.
   */
  itensOrfaos: number;
}

/** Agregado de várias medições: a quebra mais quantas medições contribuíram. */
export interface AggregatedPanelExpenseBreakdown extends PanelExpenseBreakdown {
  /** Medições com ao menos um item dentro do recorte (ver `itemFilter`). */
  medicoes: number;
}

export interface PanelExpenseBreakdownOptions {
  /**
   * Recorte por item. Ausente = todo item entra (o caso do card "Custo das
   * Demandas Internas", que quer o gasto cheio).
   *
   * O card "Despesas Não Reembolsáveis" passa `isNaoReembolsavel` e recebe a
   * MESMA quebra, restrita aos itens marcados. É o que evita uma segunda
   * função com o mapa 6→4 e o tratamento de órfão copiados — os dois cards
   * percorrem exatamente este laço.
   *
   * O filtro roda ANTES do teste de órfão, de propósito: assim `itensOrfaos`
   * conta os órfãos DO RECORTE, e não órfãos que nem pertenciam a ele.
   */
  itemFilter?: (a: TotalizableAttachment) => boolean;
}

const zeroBreakdown = (): PanelExpenseBreakdown => ({
  hospedagem: 0, locomocao: 0, alimentacao: 0, outros: 0,
  total: 0, itens: 0, itensOrfaos: 0,
});

/**
 * Quebra as despesas de UMA medição nos quatro buckets do painel.
 *
 * Todo item do JSON cai em exatamente um bucket; `category` ausente ou fora
 * das sete conhecidas vai para OUTROS. Único fora da partição: o órfão de
 * OUTROS descrito no cabeçalho, devolvido em `itensOrfaos`.
 *
 * Com `opts.itemFilter`, tudo isso vale igual — só que sobre o subconjunto de
 * itens que passam no predicado.
 */
export function computePanelExpenseBreakdown(
  m: TotalizableMeasurement | null | undefined,
  opts: PanelExpenseBreakdownOptions = {}
): PanelExpenseBreakdown {
  const acc = zeroBreakdown();
  const outrosIds = new Set((m?.otherExpenses ?? []).map(o => o.id));
  const { itemFilter } = opts;

  for (const a of m?.attachments ?? []) {
    if (!a) continue;
    if (itemFilter && !itemFilter(a)) continue;

    const cat = a.category as ExpenseCategoryKey;
    const conhecida = Object.prototype.hasOwnProperty.call(BUCKET_POR_CATEGORIA, cat);

    // Órfão de OUTROS: mesma exclusão de `computeMeasurementTotals`, para a
    // interna não divergir do painel. Contado, não sumido. (`conhecida` é
    // redundante para 'OUTROS', que está no mapa; o predicado é o único.)
    if (isOrfaoOutrosIds(a, outrosIds)) {
      acc.itensOrfaos += 1;
      continue;
    }

    // Categoria desconhecida/ausente cai em OUTROS em vez de evaporar.
    const bucket: PanelExpenseBucket = conhecida ? BUCKET_POR_CATEGORIA[cat] : 'outros';
    acc[bucket] += parseExpenseValue(a.value);
    acc.itens += 1;
  }

  acc.total = acc.hospedagem + acc.locomocao + acc.alimentacao + acc.outros;
  return acc;
}

/**
 * Soma a quebra de várias medições, já recortadas pelos filtros do Dashboard.
 * Lista vazia / null / medição sem attachments devolvem os quatro zerados.
 *
 * Dois consumidores, o mesmo percurso:
 *   • "Custo das Demandas Internas" (aba INTERNAS) — sem `itemFilter`.
 *   • "Despesas Não Reembolsáveis" (aba CUSTOS) — `itemFilter: isNaoReembolsavel`.
 */
export function aggregatePanelExpenseBreakdown(
  ms: (TotalizableMeasurement | null | undefined)[] | null | undefined,
  opts: PanelExpenseBreakdownOptions = {}
): AggregatedPanelExpenseBreakdown {
  const acc: AggregatedPanelExpenseBreakdown = { ...zeroBreakdown(), medicoes: 0 };

  for (const m of ms ?? []) {
    if (!m) continue;
    const b = computePanelExpenseBreakdown(m, opts);
    acc.hospedagem += b.hospedagem;
    acc.locomocao += b.locomocao;
    acc.alimentacao += b.alimentacao;
    acc.outros += b.outros;
    acc.itens += b.itens;
    acc.itensOrfaos += b.itensOrfaos;
    // Medição só conta se contribuiu com item DO RECORTE. Sem o filtro isso é
    // "tem despesa"; com `isNaoReembolsavel`, é "tem item marcado" — que é o
    // "em N medições" do card.
    if (b.itens > 0) acc.medicoes += 1;
  }

  acc.total = acc.hospedagem + acc.locomocao + acc.alimentacao + acc.outros;
  return acc;
}


/* ─────────────────── MEDIÇÃO DO CLIENTE (Medição Vale e BM) ───────────────────
 *
 * REGRA (11/2026): item de despesa marcado "NÃO REEMBOLSA" no Painel de Medição
 * NUNCA entra na medição que vai para o cliente:
 *   • Medição Vale — fora das colunas de despesa reembolsável, fora da base do
 *     acréscimo de 20% e fora do total da linha;
 *   • BM Vale — fora da linha de despesas, do acréscimo e do total do boletim.
 * Só o item marcado sai; os demais itens da mesma demanda continuam entrando.
 *
 * ---------------------------------------------------------------------------
 * Por que aqui, e por que UMA porta
 * ---------------------------------------------------------------------------
 * `entraNaMedicaoDoCliente` é a única decisão "este item entra?", e
 * `computeClientMeasurementExpenses` é o único lugar que a aplica. Quem chama:
 *
 *   • `buildMedicaoValeRows` (domain/exports/datasets/medicaoVale.ts), uma vez
 *     por demanda — vira `input.despesas` (colunas L, M, N, O, P) e
 *     `naoReembolsavelExcluido` (o aviso do painel);
 *   • o BM NÃO lê anexo nenhum: os números dele saem das células da MESMA
 *     resolução da aba Turmas (`turmasNumeros` em medicaoValeBm.ts), e o
 *     excluído por mina é a soma dos `naoReembolsavelExcluido` das turmas.
 *
 * Por isso o filtro não existe em dois lugares, e Σ BM = Σ Medição Vale continua
 * valendo por construção.
 *
 * O predicado é `isNaoReembolsavel` NEGADO — o mesmo que o card "Despesas Não
 * Reembolsáveis" do Dashboard usa — e o percurso é `computePanelExpenseBreakdown`
 * (mesmo mapa 6 → 4, mesmo órfão de OUTROS fora). Não há segunda leitura da flag.
 *
 * O que isto NÃO muda (de propósito):
 *   • Painel de Medição: o item marcado continua no Subtotal Final e na
 *     categoria — no painel "não reembolsável" é recorte, não subtração;
 *   • Excel de pagamento: quem manda lá é `isPagoPeloInstrutor`;
 *   • Dashboard e os datasets Despesas / Medições: leem o próprio recorte.
 *
 * Valor digitado em Campos manuais (measurement_template_values — na Vale, o
 * combustível e o % de despesa) não passa por aqui: é número digitado para a
 * turma, sem item por trás.
 *
 * COMBUSTÍVEL (12/2026): o card Combustível entra aqui como qualquer item —
 * `combustivel` abaixo, com a mesma regra do "não reembolsa". Na Vale, a
 * coluna de combustível lê esse número quando a turma não tem valor > 0
 * digitado (0 salvo ou vazio = usa a medição; só > 0 sobrescreve — ver
 * `resolveManualValue`), e a coluna de locação lê `locomocaoSemCombustivel`.
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * O item entra na medição do CLIENTE (Medição Vale / BM)? Ausência da flag =
 * entra, como em `isNaoReembolsavel` — item antigo continua valendo sem backfill.
 */
export const entraNaMedicaoDoCliente = (a: TotalizableAttachment): boolean => !isNaoReembolsavel(a);

export interface ClientMeasurementExpenses {
  /**
   * Os quatro buckets do painel só com os itens que ENTRAM — o que vai para
   * as colunas de despesa da Vale e para a base do acréscimo.
   */
  entram: PanelExpenseBreakdown;
  /**
   * Σ dos itens marcados como não reembolsáveis: o que ficou FORA. É a mesma
   * quebra do card do Dashboard (`itemFilter: isNaoReembolsavel`), arredondada
   * em centavos para o aviso.
   */
  naoReembolsavelExcluido: number;
  /** Quantos itens ficaram fora. */
  itensExcluidos: number;
  /**
   * O bucket Locomoção de `entram` partido pelos dois cards (12/2026), cada
   * parte somada DIRETO dos itens (nunca por subtração, que criaria resto de
   * ponto flutuante): card Locomoção e card Combustível. Na Vale, colunas de
   * locação e de combustível. Sem item de Combustível, `locomocaoSemCombustivel`
   * é `entram.locomocao` bit a bit (os mesmos itens, na mesma ordem).
   */
  locomocaoSemCombustivel: number;
  combustivel: number;
  /** Todos os itens, como o painel soma (referência para conferência). */
  todas: PanelExpenseBreakdown;
}

/** Centavos, sem helper externo (este módulo só importa o parser puro de moneyBR.ts). */
const centavos = (v: number): number => Math.round((v + Number.EPSILON) * 100) / 100;

/**
 * As despesas de UMA medição como a medição do cliente as vê. Medição ausente
 * devolve tudo zerado — é a demanda sem medição aberta, que o painel de
 * pendências já avisa ("Sem medição aberta"); não é erro engolido.
 *
 * `entram` e o excluído são uma PARTIÇÃO dos itens de `todas` (órfão de OUTROS
 * fora dos três), então `entram.total + naoReembolsavelExcluido = todas.total`
 * a menos de arredondamento.
 */
export function computeClientMeasurementExpenses(
  m: TotalizableMeasurement | null | undefined
): ClientMeasurementExpenses {
  const entram = computePanelExpenseBreakdown(m, { itemFilter: entraNaMedicaoDoCliente });
  const fora = computePanelExpenseBreakdown(m, { itemFilter: isNaoReembolsavel });
  const todas = computePanelExpenseBreakdown(m);
  // Locomoção por card: o MESMO percurso e o mesmo filtro de "entra", com a
  // categoria a mais. Só LOCOMOCAO e COMBUSTIVEL caem no bucket locomocao.
  const doCard = (combustivel: boolean) =>
    computePanelExpenseBreakdown(m, {
      itemFilter: a => entraNaMedicaoDoCliente(a) && (a?.category === 'COMBUSTIVEL') === combustivel,
    }).locomocao;
  return {
    entram,
    naoReembolsavelExcluido: centavos(fora.total),
    itensExcluidos: fora.itens,
    locomocaoSemCombustivel: doCard(false),
    combustivel: doCard(true),
    todas,
  };
}


/* ─────────────────────── BLOCOS POR PESSOA (medição v2) ─────────────────────
 *
 * Toda medição gravada até aqui é implicitamente MONO-PESSOA: uma linha por
 * demanda, um par classHours × hourRate. A v2 acrescenta
 * `expenses.participantes` (um bloco por pessoa) e `attachments[].instructorId`
 * (o dono do item) — os dois OPCIONAIS, sem migração de dado e sem backfill,
 * no mesmo espírito do `reembolsavel`.
 *
 * ---------------------------------------------------------------------------
 * Por que ÍNDICE e não ANINHAMENTO
 * ---------------------------------------------------------------------------
 * O instinto seria `participantes: [{ ..., attachments: [...] }]`. Não: todo
 * leitor de hoje percorre o array plano — as duas somas deste arquivo, o
 * CategoryBlock do painel, o Word, o upload. Com o dono no ITEM, as funções
 * antigas ignoram um campo que não conhecem e continuam devolvendo o total da
 * demanda; a fatia por pessoa sai pelo `itemFilter` que já existe, sem
 * traversal novo. E a soma dos blocos fecha com o total POR CONSTRUÇÃO, porque
 * os blocos são uma partição dos mesmos itens.
 *
 * ---------------------------------------------------------------------------
 * `horas` ausente ≠ zero
 * ---------------------------------------------------------------------------
 * A ausência é preservada aqui de propósito (`horasInformadas: false`) em vez
 * de virar um número. Quem decide o fallback é quem tem o contexto:
 *
 *   • TITULAR sem horas  → mantém o rateio de instructor_allocations;
 *   • PARTICIPANTE sem horas → `horas_previstas` da demanda.
 *
 * São fallbacks DIFERENTES para o mesmo campo vazio, então resolvê-lo aqui com
 * um `?? 0` (ou com qualquer default único) quebraria um dos dois em silêncio,
 * em cima de pagamento. Ver `applyMeasurementOverrides`.
 *
 * ---------------------------------------------------------------------------
 * DUAS resoluções do mesmo ausente: PAINEL e EXCEL
 * ---------------------------------------------------------------------------
 * Não são a mesma conta, e a diferença é deliberada:
 *
 *   | papel        | PAINEL (esta função)        | EXCEL (applyMeasurementOverrides) |
 *   |--------------|-----------------------------|-----------------------------------|
 *   | TITULAR      | carga padrão da demanda     | mantém o rateio da alocação       |
 *   | TITULAR de   | a FATIA do rateio por dias  | mantém o rateio da alocação (o    |
 *   | dividida     | (`horasRateio`, gravada ao  | mesmo número — `horasRateio` NÃO  |
 *   | (2+ titul.)  | salvar; sem ela, carga ÷ n) | conta como horas informadas)      |
 *   | PARTICIPANTE | carga padrão da demanda     | `horas_previstas` (carga cheia)   |
 *   | ACOMPANHANTE | ZERO (manual obrigatório)   | não gera linha nenhuma            |
 *   | HÍBRIDA ×    | SEM DEFAULT: ZERO até       | linha com Horas EM BRANCO         |
 *   | qualquer     | digitar (mesma semântica do | (amarela) até digitar — o rateio  |
 *   | papel        | acompanhante)               | não é o que a planilha paga       |
 *
 * A linha de HÍBRIDA (`PanelHoursContext.hibrida`) existe porque ali o default
 * é armadilha: `training.hours` é a carga TOTAL (ex.: 40h), mas o split
 * presencial/online varia por demanda (8+32, 16+24...) e só quem mede sabe as
 * horas presenciais realizadas. Um campo que abre com "40h — Puxado do
 * Treinamento" tem cara de oficial, e quem esquece de corrigir paga a carga
 * cheia (DEM-1556: CIPA-Mineração 40h, 2 dias presenciais). Então em híbrida
 * nenhum papel herda default: a carga total vira TEXTO informativo ao lado do
 * campo e o total da pessoa é só despesas até alguém digitar.
 *
 * Divergência resolvida (09/2026): o titular de híbrida com linha em
 * `instructor_allocations` saía no Excel pelo rateio (`effectiveDemandHours`:
 * `practicalHours`, senão `hours`) enquanto o painel mostrava R$ 0,00. Agora a
 * planilha segue o painel — Horas em branco/amarela até digitarem
 * (domain/paymentRows.ts, `applyHybridBlankHours`). O rateio em si continua
 * igual, porque o DASHBOARD trabalha com ele — ver `computeMeasurementTotals`.
 *
 * A MEDIÇÃO VALE E O BM SÃO OUTRA COISA (20/10/2026): lá a híbrida sai em
 * duas linhas, presencial e online, divididas pelo CADASTRO do treinamento
 * (`practicalHours` / `hours − practicalHours`, domain/hybridHours.ts),
 * porque a Vale cobra pela carga contratada, não pelas horas realizadas. O
 * pagamento do instrutor continua seguindo a medição, como esta tabela diz.
 *
 * O painel PRECISA mostrar um número: uma medição de titular sem horas digitadas
 * exibindo "R$ 0,00" é a v1 quebrada — lá o valor sempre foi
 * `classHours × hourRate`, e classHours abre preenchido com a carga da demanda.
 *
 * O Excel NÃO pode usar esse mesmo default: a demanda dividida por dias tem
 * rateio de 8h + 8h numa carga de 16h, e resolver o ausente para a carga faria
 * cada um valer 16h — 32h numa demanda de 16h. Por isso lá o ausente do titular
 * é "mantenha o rateio", que é o único lugar que conhece a divisão.
 *
 * E o ACOMPANHANTE é o oposto dos dois: ninguém sabe quantas horas ele fez, só
 * quantos dias acompanhou. Inventar horas para ele erra na direção cara, então
 * o painel mostra a sugestão proporcional como TEXTO e o Excel se recusa a
 * gerar linha até alguém digitar.
 *
 * A carga entra por INJEÇÃO (`PanelHoursContext`) e não por leitura de campo:
 * este módulo só importa o parser puro de moneyBR.ts, e é isso que deixa os smokes rodarem sem
 * montar React nem cliente de banco.
 * ────────────────────────────────────────────────────────────────────────── */

/** Um bloco de pagamento já resolvido: a pessoa, o que ela recebe e os itens dela. */
export interface MeasurementPersonBlock {
  instructorId: string;
  papel: MeasurementRole;
  /** Ausente no JSON = não informado. Ver `horasInformadas`. */
  horas?: number;
  /** `false` quando o JSON não trazia `horas` — o chamador decide o fallback. */
  horasInformadas: boolean;
  /** Fatia do rateio por dias (titular de demanda dividida). Ver `MeasurementParticipant`. */
  horasRateio?: number;
  valorHH: number;
  /** Itens deste bloco: uma partição de `m.attachments`. */
  attachments: TotalizableAttachment[];
  /** `true` no bloco que absorve os itens sem `instructorId`. */
  titular: boolean;
}

/**
 * Os blocos de pagamento de uma medição, v1 e v2 pela mesma porta.
 *
 * SEM `participantes` (todo o histórico) devolve UM bloco de titular com
 * `classHours`/`hourRate` e TODOS os attachments — cujo `horas × valorHH` é
 * exatamente o `classHours × hourRate` que `computeMeasurementTotals` calcula
 * hoje. É esse o contrato de compatibilidade, e ele é verificável.
 *
 * `titularInstructorId` entra por PARÂMETRO, e não por import de `Demand`:
 * este módulo só importa o parser puro de moneyBR.ts, e é isso que deixa os smokes rodarem sem
 * montar React nem cliente de banco.
 */
export function normalizeMeasurementBlocks(
  m: TotalizableMeasurement | null | undefined,
  titularInstructorId?: string | null
): MeasurementPersonBlock[] {
  const attachments = m?.attachments ?? [];
  const participantes = m?.expenses?.participantes ?? [];

  // ---- v1: mono-pessoa ----
  if (participantes.length === 0) {
    const classHours = m?.expenses?.classHours;
    return [
      {
        instructorId: titularInstructorId || '',
        papel: 'TITULAR',
        horas: naoInformado(classHours) ? undefined : lerCampoNumerico(classHours),
        horasInformadas: !naoInformado(classHours),
        valorHH: lerCampoNumerico(m?.expenses?.hourRate),
        attachments: [...attachments],
        titular: true,
      },
    ];
  }

  // ---- v2: um bloco por entrada ----
  //
  // O bloco TITULAR PRINCIPAL é quem absorve os itens sem dono. Com demanda
  // dividida há DOIS blocos de papel TITULAR, então o id do principal
  // (`demands.instructor_id`) decide PRIMEIRO; só sem ele vale o primeiro
  // bloco de papel TITULAR; e se nenhuma entrada for titular (dado torto, ou
  // uma medição só de acompanhantes na F3), o primeiro bloco assume o papel —
  // assim nenhum item de despesa evapora da conta, que é a propriedade que faz
  // "soma dos blocos = total" valer sempre.
  const idxTitular = (() => {
    if (titularInstructorId) {
      const porId = participantes.findIndex(p => p?.instructorId === titularInstructorId);
      if (porId >= 0) return porId;
    }
    const porPapel = participantes.findIndex(p => p?.papel === 'TITULAR');
    if (porPapel >= 0) return porPapel;
    return 0;
  })();

  const donosConhecidos = new Set(
    participantes.map(p => p?.instructorId).filter((id): id is string => !!id)
  );

  return participantes.map((p, i) => {
    const ehTitular = i === idxTitular;

    // Item entra no bloco do dono; sem dono — ou com um dono que não está mais
    // na lista (participante removido depois do lançamento) — cai no titular.
    // Órfão nenhum fica de fora: o total tem de continuar fechando.
    const doBloco = attachments.filter(a => {
      const dono = a?.instructorId;
      if (!dono) return ehTitular;
      if (!donosConhecidos.has(dono)) return ehTitular;
      return dono === p?.instructorId;
    });

    return {
      instructorId: p?.instructorId || '',
      papel: (p?.papel as MeasurementRole) || (ehTitular ? 'TITULAR' : 'PARTICIPANTE'),
      horas: naoInformado(p?.horas) ? undefined : lerCampoNumerico(p?.horas),
      horasInformadas: !naoInformado(p?.horas),
      horasRateio: naoInformado(p?.horasRateio) ? undefined : lerCampoNumerico(p?.horasRateio),
      valorHH: lerCampoNumerico(p?.valorHH),
      attachments: doBloco,
      titular: ehTitular,
    };
  });
}

/** Quantos blocos de papel TITULAR há na lista — a salvaguarda de `blockPanelHours` lê isto. */
export function countTitulares(blocos: { papel: MeasurementRole }[]): number {
  return blocos.filter(b => b.papel === 'TITULAR').length;
}

/**
 * Ausente de verdade: `undefined`, `null` ou string vazia.
 *
 * `0` NÃO é ausente — alguém pode ter digitado zero de propósito, e tratar isso
 * como "não informado" faria o fallback sobrescrever uma decisão do usuário.
 */
function naoInformado(v: number | string | null | undefined): boolean {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

/** O que o painel precisa injetar para resolver um bloco sem `horas`. */
export interface PanelHoursContext {
  /**
   * Carga padrão da demanda — o que o titular vale sem ninguém digitar.
   * Cliente: horas do treinamento (ou o `classHours` já informado na medição).
   * Interna: `horas_previstas`.
   */
  demandDefaultHours: number;
  /**
   * Demanda HÍBRIDA: NENHUM papel herda `demandDefaultHours`. A carga total do
   * treinamento é só informação de tela; o bloco vale ZERO até alguém digitar
   * as horas presenciais realizadas. Ver a linha de HÍBRIDA na tabela.
   *
   * Ausente = comportamento de sempre (PRESENCIAL / ONLINE: zero mudança).
   */
  hibrida?: boolean;
  /**
   * Quantos blocos de papel TITULAR a medição tem (demanda dividida = 2+).
   * SALVAGUARDA: titular sem `horas` e sem `horasRateio` numa medição com 2+
   * titulares recebe a carga dividida em partes iguais — nunca a carga
   * inteira, que somaria duas cargas no Dashboard. Ausente ou 1 = titular
   * único, carga cheia como sempre.
   */
  titularesNaMedicao?: number;
}

/**
 * As horas que o PAINEL conta para um bloco. Ver a tabela no cabeçalho da
 * seção: o Excel resolve o mesmo ausente de outro jeito, e de propósito.
 *
 * Horas informadas sempre vencem — inclusive um 0 digitado, que é decisão de
 * alguém e não ausência. Titular de demanda DIVIDIDA sem horas vale a fatia
 * do rateio (`horasRateio`), o mesmo número que o Excel paga.
 */
export function blockPanelHours(b: MeasurementPersonBlock, ctx: PanelHoursContext): number {
  if (b.horasInformadas && b.horas !== undefined) return b.horas;
  // Acompanhante é manual obrigatório: a sugestão proporcional é texto na tela,
  // nunca um número que entra na conta sem alguém ter olhado.
  if (b.papel === 'ACOMPANHANTE') return 0;
  // Híbrida: a mesma semântica do acompanhante para TODO papel — a carga total
  // do treinamento não é o que foi ministrado presencialmente.
  if (ctx.hibrida) return 0;
  if (b.papel === 'TITULAR') {
    // Demanda dividida: a fatia do rateio por dias, gravada pelo painel.
    if (b.horasRateio !== undefined) return b.horasRateio;
    // Salvaguarda: 2+ titulares e nenhuma fatia gravada (bloco de cliente
    // antigo) → partes iguais, nunca a carga inteira para cada um.
    const n = ctx.titularesNaMedicao ?? 1;
    if (n > 1) return ctx.demandDefaultHours / n;
  }
  return ctx.demandDefaultHours;
}

/**
 * A parcela de Hora/Aula de um bloco NO PAINEL.
 *
 * O contexto é OBRIGATÓRIO — e um objeto, não um número solto, justamente para
 * que `blocos.map(blockHoraAula)` não compile: o índice do `map` entraria como
 * carga da demanda e o erro seria silencioso, em cima de pagamento.
 */
export function blockHoraAula(b: MeasurementPersonBlock, ctx: PanelHoursContext): number {
  return blockPanelHours(b, ctx) * b.valorHH;
}

/**
 * As despesas de um bloco, nos quatro buckets do painel.
 *
 * Reusa `computePanelExpenseBreakdown` com o `itemFilter` que já existia — sem
 * percurso novo, e com o mesmo tratamento de órfão de OUTROS. É por isso que a
 * soma dos blocos fecha com o total da medição.
 *
 * `opts.itemFilter` é um recorte ADICIONAL dentro do bloco: os itens da pessoa
 * que também passam no predicado. É como o dataset Medições tira o "não
 * reembolsável" por pessoa e como o Excel de pagamento tira o "pago pelo
 * instrutor" por pessoa — o mesmo laço, com um `&&` a mais.
 */
export function blockExpenseBreakdown(
  m: TotalizableMeasurement | null | undefined,
  block: MeasurementPersonBlock,
  opts: PanelExpenseBreakdownOptions = {}
): PanelExpenseBreakdown {
  const doBloco = new Set(block.attachments);
  const extra = opts.itemFilter;
  return computePanelExpenseBreakdown(m, {
    itemFilter: a => doBloco.has(a) && (!extra || extra(a)),
  });
}
