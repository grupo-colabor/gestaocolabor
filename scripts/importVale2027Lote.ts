/**
 * IMPORTAÇÃO — lista Vale 2027 · OS DADOS DO LOTE
 *
 * 53 turmas da Vale em Carajás (jan–mai/2027), "Em Cotação" na Vale: sem
 * instrutor, sem logística, sem CTM e sem ID SAP (a turma ainda não tem ID de
 * turma no VES). Só o registro básico do treinamento.
 *
 * Este arquivo é só dado. Nenhuma regra mora aqui — as regras são as do
 * formulário "Nova Demanda", copiadas em `importVale2027Copias.ts` e conferidas
 * contra o código-fonte por `npm run smoke:import-vale-2027`.
 *
 * ⚠️ Horário: sempre HORA DE PAREDE, como string ("2027-02-03 19:00"). Nunca
 * `Date` do JS — ver domain/demandDateTime.ts.
 */

/** Marca do lote. Vai na observação de cada demanda e no fim do texto da auditoria. */
export const NOME_DO_LOTE = 'Importação lista Vale 2027';

/** Acrescentado ao texto de auditoria do formulário (decisão do usuário). */
export const SUFIXO_AUDITORIA = ` | ${NOME_DO_LOTE}`;

/** Acrescentado ao texto de auditoria da exclusão, no --undo. */
export const SUFIXO_AUDITORIA_DESFAZER = ' | Desfazer importação lista Vale 2027';

/** VALE (companies.id). O nome é conferido no pré-voo: tem de conter "VALE". */
export const EMPRESA_ID = '3d37fe14-e484-4b02-91f2-88e05f99f4f3';

/** Local digitado no formulário. A grafia gravada é a que o banco devolver. */
export const LOCAL_DO_LOTE = 'Carajás';

/**
 * O que a cascata Local → Corredor / Estado / Região TEM de devolver para
 * Carajás (copiado da DEM-2460). Se o banco devolver outra coisa, o script
 * aborta — não grava valor fixo por cima do cadastro.
 */
export const ESPERADO_DO_LOCAL = {
  corredor: 'Serra Norte',
  uf: 'PA',
  regionId: '2',
} as const;

/** Modalidade que o cadastro dos 7 treinamentos tem de ter (o form herda a do treinamento). */
export const MODALIDADE_ESPERADA = 'PRESENCIAL';

/** Observação gravada em cada demanda — a marca do lote. */
export const observacaoDaTurma = (acaoVes: string) =>
  `${NOME_DO_LOTE} – em cotação – Ação VES ${acaoVes}`;

export type Sigla = 'HID' | 'HIDRI' | 'INT' | 'LUB' | 'LUBUS' | 'BRIT' | 'PNEU';

export interface TreinamentoDoLote {
  sigla: Sigla;
  /** trainings.id */
  id: string;
  /** Nome informado pelo usuário — só para conferir contra o cadastro. */
  nome: string;
  /** Carga horária da lista da Vale (h). Tem de bater com trainings.hours. */
  carga: number;
  /** "ID da Ação no VES" — vai na observação. REPETE entre turmas do mesmo treinamento. */
  acaoVes: string;
  /** Quantas turmas deste treinamento o lote tem de ter. */
  turmasEsperadas: number;
}

export const TREINAMENTOS: Record<Sigla, TreinamentoDoLote> = {
  HID: { sigla: 'HID', id: '9aead965-30a1-4fab-b2c8-876f30d50a7e', nome: 'Hidráulica - Básica', carga: 16, acaoVes: '1024015', turmasEsperadas: 6 },
  HIDRI: { sigla: 'HIDRI', id: 'fbbe2335-3d25-4f3d-aa05-8fa8e6bf1faf', nome: 'Hidráulica Industrial Operação de Usina de Beneficiamento', carga: 8, acaoVes: '1076995', turmasEsperadas: 12 },
  INT: { sigla: 'INT', id: 'c6a53a57-fee7-4e59-8564-844405ba020a', nome: 'Introdução ao Tratamento De Minérios', carga: 8, acaoVes: '1022541', turmasEsperadas: 10 },
  LUB: { sigla: 'LUB', id: '84316e14-7493-4352-a370-fb7f314be4f5', nome: 'Lubrificação - Básico', carga: 16, acaoVes: '1018908', turmasEsperadas: 5 },
  LUBUS: { sigla: 'LUBUS', id: '809a283f-0746-4ecb-871d-91d4ca92345c', nome: 'Lubrificação Industrial básica para Operação de Usina de Beneficiamento', carga: 4, acaoVes: '1073213', turmasEsperadas: 2 },
  BRIT: { sigla: 'BRIT', id: '99414711-9613-435d-ba6f-9300d6587b32', nome: 'Operação De Britadores', carga: 8, acaoVes: '1075048', turmasEsperadas: 12 },
  PNEU: { sigla: 'PNEU', id: 'b71693d5-2d88-4be4-94c7-99bc4ef567c8', nome: 'Pneumática Industrial', carga: 16, acaoVes: '1021649', turmasEsperadas: 6 },
};

export const SIGLAS: Sigla[] = ['HID', 'HIDRI', 'INT', 'LUB', 'LUBUS', 'BRIT', 'PNEU'];

export const TOTAL_ESPERADO = 53;

export interface TurmaDoLote {
  /** Posição na lista (1..53) — só para mensagens. */
  n: number;
  sigla: Sigla;
  /** "YYYY-MM-DD" e "HH:mm" separados: o formulário também recebe data e hora em campos distintos. */
  dataInicio: string;
  horaInicio: string;
  dataFim: string;
  horaFim: string;
  /** Coluna "Período" da lista da Vale: D (diurno) ou N (noturno). Só para conferência. */
  periodo: 'D' | 'N';
}

type Linha = [Sigla, string, string, 'D' | 'N'];

/** "YYYY-MM-DD HH:mm" → [data, hora], sem passar por Date. */
const partir = (v: string): [string, string] => {
  const [data, hora] = v.trim().split(' ');
  return [data ?? '', hora ?? ''];
};

const montar = (linhas: Linha[], primeiroN = 1): TurmaDoLote[] =>
  linhas.map(([sigla, inicio, fim, periodo], i) => {
    const [dataInicio, horaInicio] = partir(inicio);
    const [dataFim, horaFim] = partir(fim);
    return { n: primeiroN + i, sigla, dataInicio, horaInicio, dataFim, horaFim, periodo };
  });

/** As 53 turmas — hora de parede, na ordem da lista da Vale. */
export const TURMAS: TurmaDoLote[] = montar([
  ['HID', '2027-01-06 08:00', '2027-01-07 17:00', 'D'],
  ['HID', '2027-01-21 08:00', '2027-01-22 17:00', 'D'],
  ['HID', '2027-02-11 08:00', '2027-02-12 17:00', 'D'],
  ['HID', '2027-03-04 08:00', '2027-03-05 17:00', 'D'],
  ['HID', '2027-02-03 19:00', '2027-02-05 03:00', 'N'],
  ['HID', '2027-02-23 19:00', '2027-02-25 03:00', 'N'],
  ['HIDRI', '2027-02-01 08:00', '2027-02-01 17:00', 'D'],
  ['HIDRI', '2027-02-08 08:00', '2027-02-08 17:00', 'D'],
  ['HIDRI', '2027-03-03 08:00', '2027-03-03 17:00', 'D'],
  ['HIDRI', '2027-03-22 08:00', '2027-03-22 17:00', 'D'],
  ['HIDRI', '2027-04-12 08:00', '2027-04-12 17:00', 'D'],
  ['HIDRI', '2027-04-27 08:00', '2027-04-27 17:00', 'D'],
  ['HIDRI', '2027-02-02 19:00', '2027-02-03 04:00', 'N'],
  ['HIDRI', '2027-02-24 19:00', '2027-02-25 04:00', 'N'],
  ['HIDRI', '2027-03-10 19:00', '2027-03-11 04:00', 'N'],
  ['HIDRI', '2027-03-31 19:00', '2027-04-01 04:00', 'N'],
  ['HIDRI', '2027-04-21 19:00', '2027-04-22 04:00', 'N'],
  ['HIDRI', '2027-05-06 19:00', '2027-05-07 04:00', 'N'],
  ['INT', '2027-01-27 08:00', '2027-01-27 17:00', 'D'],
  ['INT', '2027-02-05 08:00', '2027-02-05 17:00', 'D'],
  ['INT', '2027-02-22 08:00', '2027-02-22 17:00', 'D'],
  ['INT', '2027-03-01 08:00', '2027-03-01 17:00', 'D'],
  ['INT', '2027-03-12 08:00', '2027-03-12 17:00', 'D'],
  ['INT', '2027-03-25 08:00', '2027-03-25 17:00', 'D'],
  ['INT', '2027-02-01 19:00', '2027-02-02 03:00', 'N'],
  ['INT', '2027-02-22 19:00', '2027-02-23 03:00', 'N'],
  ['INT', '2027-03-25 19:00', '2027-03-26 03:00', 'N'],
  ['INT', '2027-04-15 19:00', '2027-04-16 03:00', 'N'],
  ['LUB', '2027-01-25 08:00', '2027-01-26 17:00', 'D'],
  ['LUB', '2027-02-15 08:00', '2027-02-16 17:00', 'D'],
  ['LUB', '2027-02-23 08:00', '2027-02-24 17:00', 'D'],
  ['LUB', '2027-03-10 08:00', '2027-03-11 17:00', 'D'],
  ['LUB', '2027-01-28 19:00', '2027-01-30 04:00', 'N'],
  ['LUBUS', '2027-02-05 19:00', '2027-02-05 23:00', 'N'],
  ['LUBUS', '2027-03-04 19:00', '2027-03-04 23:00', 'N'],
  ['BRIT', '2027-01-27 07:30', '2027-01-27 16:30', 'D'],
  ['BRIT', '2027-02-11 07:30', '2027-02-11 16:30', 'D'],
  ['BRIT', '2027-02-26 07:30', '2027-02-26 16:30', 'D'],
  ['BRIT', '2027-03-09 07:30', '2027-03-09 16:30', 'D'],
  ['BRIT', '2027-03-22 07:30', '2027-03-22 16:30', 'D'],
  ['BRIT', '2027-04-06 07:30', '2027-04-06 16:30', 'D'],
  ['BRIT', '2027-04-27 07:30', '2027-04-27 16:30', 'D'],
  ['BRIT', '2027-02-12 19:00', '2027-02-13 04:00', 'N'],
  ['BRIT', '2027-03-05 19:00', '2027-03-06 04:00', 'N'],
  ['BRIT', '2027-03-26 19:00', '2027-03-27 04:00', 'N'],
  ['BRIT', '2027-04-09 19:00', '2027-04-10 04:00', 'N'],
  ['BRIT', '2027-04-30 19:00', '2027-05-01 04:00', 'N'],
  ['PNEU', '2027-02-08 08:00', '2027-02-09 17:00', 'D'],
  ['PNEU', '2027-02-18 08:00', '2027-02-19 17:00', 'D'],
  ['PNEU', '2027-03-08 08:00', '2027-03-09 17:00', 'D'],
  ['PNEU', '2027-03-22 08:00', '2027-03-23 17:00', 'D'],
  ['PNEU', '2027-03-11 19:00', '2027-03-13 04:00', 'N'],
  ['PNEU', '2027-04-06 19:00', '2027-04-08 04:00', 'N'],
]);

/**
 * FORA do lote — aguardando confirmação da Vale (datas parecem erradas na
 * lista). Ficam aqui só para o smoke provar que a validação do script as
 * recusaria: o formulário do app aceitaria as duas sem aviso.
 */
export const FORA_DO_LOTE: Array<TurmaDoLote & { motivo: string }> = [
  { ...montar([['BRIT', '2027-01-21 19:00', '2027-02-22 04:00', 'N']], 101)[0], motivo: 'fim provável: 2027-01-22 04:00 (a lista traz 32 dias para 8h)' },
  { ...montar([['LUB', '2027-02-25 19:00', '2027-02-26 04:00', 'N']], 102)[0], motivo: '16h em uma noite; fim provável: 2027-02-27 04:00' },
];
