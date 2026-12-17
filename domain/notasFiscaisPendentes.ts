/**
 * NOTAS FISCAIS PENDENTES — Hospedagem e Locomoção (regra pura, fonte única)
 *
 * As seções "Notas fiscais: Hospedagem" e "Notas fiscais: Locomoção" da aba
 * Notificações são uma pendência DERIVADA: calculada na leitura, a partir da
 * logística e da medição, sem flag gravada em tabela nenhuma (nada de
 * write-back em `logistic_allocations`). Some sozinha quando a nota é anexada
 * na medição ou quando a logística é corrigida — não há botão de dispensar.
 *
 * ---------------------------------------------------------------------------
 * A regra
 * ---------------------------------------------------------------------------
 * Uma demanda entra numa seção quando as três condições valem:
 *   1. status calculado CONCLUIDA (cancelada, inclusive No-Show, fica fora);
 *   2. a logística prevê a categoria para alguém:
 *        hospedagem — bloco com `lodging_mode = 'PRECISA_HOTEL'` ("Hotel
 *                     Requerido" no formulário);
 *        locomoção  — bloco com `transport_mode` em MODOS_LOCOMOCAO_COM_NOTA;
 *   3. essa pessoa não tem nota da categoria NA MEDIÇÃO.
 *
 * "Nota" = item de `measurements.attachments` da categoria, sem `otherId`, que
 * é ARQUIVO — inclusive o "Arquivo não vinculado" (`temArquivo`, o mesmo
 * critério do aviso de valor do painel). Valor avulso não resolve. Valor vazio
 * ou zero não importa. Forma de pagamento (Faturado ou não) não importa.
 *
 * A "Nota Fiscal do Hotel" / "Nota Fiscal" anexada no formulário de LOGÍSTICA
 * (bucket `evidences`, `hotel_receipt_urls` / `receipt_url`) é outro arquivo,
 * sem ligação com a medição, e NÃO resolve. Ela só acende a dica
 * DICA_NF_SO_NA_LOGISTICA no card, para quem anexou lá entender por que a
 * pendência não sumiu.
 *
 * Contagem POR PESSOA (titular, participante de interna, acompanhante): cada
 * pessoa com a categoria prevista precisa da própria nota. Vários blocos da
 * mesma pessoa são uma exigência só. O card continua sendo UM por demanda, com
 * os nomes de quem falta.
 *
 * ---------------------------------------------------------------------------
 * Dono do bloco e dono da nota
 * ---------------------------------------------------------------------------
 * Pessoas da demanda: `resolveMeasurementPeople` (a lista do cadastro).
 *
 * Dono da NOTA: a regra da medição, sem cópia — `resolvePersonBlocks`. No v2
 * o item é de quem o `instructorId` aponta se essa pessoa está na lista; sem
 * dono, ou com dono fora da lista, é do titular principal. No v1 todo item é
 * do titular. Esse "titular que absorve" é o ABSORVENTE abaixo; no v1 sem
 * titular (só um participante, por exemplo) ele é a única pessoa da lista,
 * senão a nota dela nunca resolveria nada.
 *
 * Dono do BLOCO: `logistic_blocks.instructor_id`, quando a pessoa está na
 * lista. Os outros blocos são SEM DONO: anônimo (o normal enquanto a demanda
 * tem uma pessoa só), só com nome digitado, de quem saiu da demanda, ou a
 * linha legada de `logistic_allocations`. O nome digitado NUNCA vira vínculo:
 * entra só como dica no card.
 *
 * Bloco sem dono — regra TOLERANTE (decisão de 30/11/2026):
 *   a exigência fica com o absorvente, e é resolvida pela nota dele OU pela de
 *   qualquer pessoa da demanda que não tem bloco próprio da categoria.
 * O motivo é a demanda dividida: o segundo titular nunca ganha bloco
 * identificado (a alocação não cria bloco) e o formulário não deixa escolher o
 * dono de um bloco — então o hotel dele mora num bloco anônimo, enquanto a nota
 * dele vai para a seção DELE na medição. Exigir a nota do titular ali criaria
 * pendência insolúvel. O preço é contar a menos: vários blocos sem dono viram
 * uma exigência só, porque não há como saber se são da mesma pessoa.
 * Quando o absorvente TEM bloco próprio previsto, a exigência dele continua
 * estrita (só a nota dele resolve) e os blocos sem dono se somam a ela.
 *
 * Linha legada (`logistic_allocations`): só para demanda de CLIENTE e só
 * quando a demanda não tem bloco nenhum daquele tipo — é exatamente quando o
 * formulário de cliente monta o bloco a partir dela. O formulário de interna
 * não a lê.
 *
 * ---------------------------------------------------------------------------
 * O que este módulo NÃO faz
 * ---------------------------------------------------------------------------
 * Não busca nem grava nada. Recebe o status já calculado (o mesmo de
 * `calculateDemandStatus` que os outros blocos de Notificações usam) e as
 * listas já carregadas; devolve a pendência. Sem import de React ou Supabase:
 * roda no smoke em Node (npm run smoke:notas-fiscais).
 */
import type { Demand } from '../types';
import { isInternalDemand } from './demandLabel';
import { toDemandDateInput } from './demandDateTime';
import type { InstructorAllocationLike } from './demandInstructors';
import {
  resolveMeasurementPeople,
  type CompanionLike,
  type MeasurementPerson,
  type ParticipantLike,
} from './measurementPeople';
import { resolvePersonBlocks } from './measurementPersonBlocks';
import type { MeasurementRole, TotalizableAttachment, TotalizableMeasurement } from './measurementTotals';
import type { AttachmentLike } from './measurementAttachment';
import { temArquivo } from './expenseValueIssues';

/* ────────────────────────────────────────────────────────────────────────────
 * PARÂMETROS DA REGRA — mudar aqui, e só aqui
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * Data de corte ('YYYY-MM-DD'): só entram demandas que terminam neste dia ou
 * depois — o próprio dia entra. `null` = sem corte (todo o histórico).
 *
 * 21/11/2026, decidido em 30/11/2026 a partir da consulta 1 do SQL de corte
 * (demandas e pessoas sem nota por mês de término).
 *
 * O "dia de término" é o dia DIGITADO no formulário (`toDemandDateInput`):
 * `end_date` guarda horário de parede, não instante (ver
 * domain/demandDateTime.ts). É o mesmo dia que a consulta lê em UTC.
 */
export const NOTAS_FISCAIS_CORTE: string | null = '2026-11-21';

/**
 * Modos de locomoção que geram nota fiscal (valores de `transport_mode`).
 *
 * Táxi, Aplicativo e Outros — os três para os quais o formulário de logística
 * já pede "Nota Fiscal". Decidido em 30/11/2026 a partir da consulta 2 do SQL
 * de corte. Ficam fora, pela mesma decisão, CARRO_ALUGADO e CARRO_PROPRIO
 * (este nem tem nota de locomoção: a pendência nunca sumiria). NA,
 * NAO_NECESSARIO (online) e vazio nunca geram.
 */
export const MODOS_LOCOMOCAO_COM_NOTA: readonly string[] = ['TAXI', 'CARRO_APLICATIVO', 'OUTROS'];

/** "Hotel Requerido" no formulário (`dbLodgingToUI`). */
export const MODO_HOSPEDAGEM_COM_NOTA = 'PRECISA_HOTEL';

/** Dica do card quando a NF foi anexada só no formulário de logística. */
export const DICA_NF_SO_NA_LOGISTICA = 'NF anexada na Logística, anexe na Medição';

/* ────────────────────────────────────────────────────────────────────────────
 * TIPOS
 * ──────────────────────────────────────────────────────────────────────────── */

export type CategoriaNotaFiscal = 'HOSPEDAGEM' | 'LOCOMOCAO';

/** Só o que a regra lê de uma demanda. */
export type NotaFiscalDemandLike = Pick<Demand, 'id' | 'tipo'> &
  Partial<Pick<Demand, 'status' | 'instructorId' | 'endDate'>>;

/** Só o que a regra lê de uma medição. */
export interface NotaFiscalMeasurementLike extends TotalizableMeasurement {
  demandId: string;
  attachments?: (TotalizableAttachment & AttachmentLike)[] | null;
}

/** Só o que a regra lê de uma linha de `logistic_blocks` (aceita a linha crua). */
export interface NotaFiscalLogisticBlockLike {
  demand_id: string;
  block_type: string | null;
  instructor_id?: string | null;
  instructor_name?: string | null;
  transport_mode?: string | null;
  lodging_mode?: string | null;
  receipt_url?: string[] | string | null;
  hotel_receipt_urls?: string[] | string | null;
}

/** Só o que a regra lê de uma linha de `logistic_allocations` (aceita a linha crua). */
export interface NotaFiscalLegacyLogisticLike {
  demand_id: string;
  transport_mode?: string | null;
  lodging_mode?: string | null;
}

export interface NotasFiscaisInput<D extends NotaFiscalDemandLike = NotaFiscalDemandLike> {
  /** Cada demanda com o status de `calculateDemandStatus` (o real, não o da coluna). */
  demandas: { demand: D; status: string }[];
  medicoes: NotaFiscalMeasurementLike[];
  blocos: NotaFiscalLogisticBlockLike[];
  logisticaLegada: NotaFiscalLegacyLogisticLike[];
  alocacoes: InstructorAllocationLike[];
  participantes: ParticipantLike[];
  acompanhantes: CompanionLike[];
}

export interface NotasFiscaisOptions {
  /** Sobrescreve NOTAS_FISCAIS_CORTE (`null` = sem corte). Para o smoke. */
  corte?: string | null;
  /** Sobrescreve MODOS_LOCOMOCAO_COM_NOTA. Para o smoke. */
  modosLocomocao?: readonly string[];
}

/** De onde veio a exigência de uma pessoa. */
export type OrigemExigencia =
  /** bloco com `instructor_id` desta pessoa */
  | 'bloco'
  /** bloco sem dono atribuído ao absorvente (regra tolerante) */
  | 'bloco_sem_dono'
  /** linha legada de `logistic_allocations` (cliente sem bloco do tipo) */
  | 'legado';

export interface PessoaSemNota {
  /** '' = demanda sem ninguém no cadastro ("Titular não definido"). */
  instructorId: string;
  /** Papel na lista do cadastro; `null` quando a pessoa não está nela (''). */
  papel: MeasurementRole | null;
  origens: OrigemExigencia[];
  /** `instructor_name` dos blocos sem dono — só dica, nunca vínculo. */
  nomesDigitados: string[];
  /** Algum bloco que gerou a exigência tem NF anexada na Logística. */
  nfNaLogistica: boolean;
}

export interface NotaFiscalPendente<D extends NotaFiscalDemandLike = NotaFiscalDemandLike> {
  demand: D;
  categoria: CategoriaNotaFiscal;
  /** Quem está sem nota, na ordem da lista do cadastro ('' por último). */
  pessoas: PessoaSemNota[];
  /** A demanda não tem linha de medição. */
  semMedicao: boolean;
}

export interface NotasFiscaisPendentes<D extends NotaFiscalDemandLike = NotaFiscalDemandLike> {
  hospedagem: NotaFiscalPendente<D>[];
  locomocao: NotaFiscalPendente<D>[];
}

/* ────────────────────────────────────────────────────────────────────────────
 * REGRA
 * ──────────────────────────────────────────────────────────────────────────── */

const CATEGORIAS: CategoriaNotaFiscal[] = ['HOSPEDAGEM', 'LOCOMOCAO'];

const norm = (v: unknown) => String(v ?? '').trim().toUpperCase();

/** Mesma normalização de id que Notifications.tsx usa nos seus mapas. */
const normId = (v: unknown) => String(v ?? '').trim().replace(/^#/, '');

const temAlgumArquivo = (v: string[] | string | null | undefined): boolean =>
  Array.isArray(v) ? v.some(s => String(s ?? '').trim() !== '') : typeof v === 'string' && v.trim() !== '';

/** A demanda está no universo da regra (concluída, não cancelada, dentro do corte)? */
function entraNaRegra(demand: NotaFiscalDemandLike, status: string, corte: string | null): boolean {
  if (status === 'CANCELADA' || demand.status === 'CANCELADA') return false;
  if (status !== 'CONCLUIDA') return false;
  if (corte) {
    // Dia de parede, por string — nunca por `new Date()` (ver NOTAS_FISCAIS_CORTE).
    const fim = toDemandDateInput(demand.endDate);
    if (!fim || fim < corte) return false;
  }
  return true;
}

/** Quem é dono de cada nota da medição — a regra de `resolvePersonBlocks`. */
function donosDasNotas(
  demand: NotaFiscalDemandLike,
  medicao: NotaFiscalMeasurementLike | undefined,
  pessoas: MeasurementPerson[]
) {
  // resolvePersonBlocks não aceita medição nula: sem medição, ninguém tem nota.
  const m: TotalizableMeasurement = medicao ?? { attachments: [], expenses: {} };
  const r = resolvePersonBlocks(m, demand, pessoas);

  // No v1 o bloco único fica com `titularId`, que é '' quando a lista não tem
  // titular (interna só com participante). A pessoa da lista assume — senão a
  // nota dela cairia num dono '' e nunca resolveria a exigência dela.
  const absorvente = r.v2
    ? (r.blocos.find(b => b.titular)?.instructorId ?? '')
    : (r.titularId || pessoas[0]?.instructorId || '');

  // Os blocos guardam os MESMOS objetos de `m.attachments` (uma partição), então
  // o item continua tendo url/type/bucket/path para `temArquivo`.
  type Item = TotalizableAttachment & AttachmentLike;
  const itensDe = new Map<string, Item[]>();
  if (r.v2) {
    for (const b of r.blocos) {
      itensDe.set(b.instructorId, [...(itensDe.get(b.instructorId) ?? []), ...(b.attachments as Item[])]);
    }
  } else {
    itensDe.set(absorvente, (r.blocos[0]?.attachments ?? []) as Item[]);
  }

  // Categoria por IGUALDADE, de propósito: a notinha do card Combustível
  // (12/2026) não resolve "Notas fiscais: Locomoção" — a exigência é a nota do
  // táxi/aplicativo do bloco de logística, não o cupom do posto — e também não
  // cria pendência (só bloco de logística cria). Preso em smoke:notas-fiscais [4].
  const temNota = (instructorId: string, categoria: CategoriaNotaFiscal): boolean =>
    (itensDe.get(instructorId) ?? []).some(
      a => !!a && norm(a.category) === categoria && !a.otherId && temArquivo(a)
    );

  return { absorvente, temNota };
}

function pessoasSemNota(
  categoria: CategoriaNotaFiscal,
  blocosDaDemanda: NotaFiscalLogisticBlockLike[],
  legado: NotaFiscalLegacyLogisticLike | undefined,
  pessoas: MeasurementPerson[],
  donos: ReturnType<typeof donosDasNotas>,
  modosLocomocao: Set<string>
): PessoaSemNota[] {
  const preve = (modo: unknown) =>
    categoria === 'HOSPEDAGEM' ? norm(modo) === MODO_HOSPEDAGEM_COM_NOTA : modosLocomocao.has(norm(modo));
  const modoDo = (b: { transport_mode?: string | null; lodging_mode?: string | null }) =>
    categoria === 'HOSPEDAGEM' ? b.lodging_mode : b.transport_mode;
  const nfNaLogistica = (b: NotaFiscalLogisticBlockLike) =>
    temAlgumArquivo(categoria === 'HOSPEDAGEM' ? b.hotel_receipt_urls : b.receipt_url);
  const nomes = (bs: NotaFiscalLogisticBlockLike[]) => [
    ...new Set(bs.map(b => String(b.instructor_name ?? '').trim()).filter(Boolean)),
  ];

  const naLista = new Set(pessoas.map(p => p.instructorId));
  const doTipo = blocosDaDemanda.filter(b => norm(b.block_type) === categoria);

  // Bloco próprio = qualquer bloco do tipo com dono na lista, previsto ou não:
  // quem tem logística própria declarada não é candidato a dono do anônimo.
  const comBlocoProprio = new Set(
    doTipo.map(b => b.instructor_id ?? '').filter(id => !!id && naLista.has(id))
  );

  const identificados = new Map<string, NotaFiscalLogisticBlockLike[]>();
  const semDono: NotaFiscalLogisticBlockLike[] = [];
  for (const b of doTipo) {
    if (!preve(modoDo(b))) continue;
    const dono = b.instructor_id ?? '';
    if (dono && naLista.has(dono)) identificados.set(dono, [...(identificados.get(dono) ?? []), b]);
    else semDono.push(b);
  }
  const legadoExige = doTipo.length === 0 && !!legado && preve(modoDo(legado));

  const { absorvente, temNota } = donos;
  const faltam = new Map<string, PessoaSemNota>();

  for (const [id, bs] of identificados) {
    if (temNota(id, categoria)) continue;
    // O absorvente com bloco próprio: exigência estrita, com os sem dono somados.
    const extras = id === absorvente ? semDono : [];
    faltam.set(id, {
      instructorId: id,
      papel: null,
      origens: extras.length ? ['bloco', 'bloco_sem_dono'] : ['bloco'],
      nomesDigitados: nomes(extras),
      nfNaLogistica: [...bs, ...extras].some(nfNaLogistica),
    });
  }

  if ((semDono.length > 0 || legadoExige) && !identificados.has(absorvente)) {
    const candidatos = [absorvente, ...pessoas.map(p => p.instructorId).filter(id => !comBlocoProprio.has(id))];
    if (!candidatos.some(id => temNota(id, categoria))) {
      const origens: OrigemExigencia[] = [];
      if (semDono.length > 0) origens.push('bloco_sem_dono');
      if (legadoExige) origens.push('legado');
      faltam.set(absorvente, {
        instructorId: absorvente,
        papel: null,
        origens,
        nomesDigitados: nomes(semDono),
        nfNaLogistica: semDono.some(nfNaLogistica),
      });
    }
  }

  // Ordem da lista do cadastro; quem não está nela ('') vai por último.
  const ordenadas: PessoaSemNota[] = [];
  for (const p of pessoas) {
    const f = faltam.get(p.instructorId);
    if (f) ordenadas.push({ ...f, papel: p.papel });
  }
  for (const [id, f] of faltam) if (!naLista.has(id)) ordenadas.push(f);
  return ordenadas;
}

/**
 * As duas seções. Cada demanda aparece no máximo uma vez por seção, com as
 * pessoas sem nota; demanda sem ninguém faltando não aparece. A ordem é a de
 * `input.demandas` — quem exibe ordena.
 */
export function notasFiscaisPendentes<D extends NotaFiscalDemandLike>(
  input: NotasFiscaisInput<D>,
  opts: NotasFiscaisOptions = {}
): NotasFiscaisPendentes<D> {
  const corte = opts.corte === undefined ? NOTAS_FISCAIS_CORTE : opts.corte;
  const modosLocomocao = new Set((opts.modosLocomocao ?? MODOS_LOCOMOCAO_COM_NOTA).map(norm));

  // Um por demanda: medição e linha legada são 1:1 com a demanda (fica a primeira).
  const medicaoPor = new Map<string, NotaFiscalMeasurementLike>();
  for (const m of input.medicoes) {
    const k = normId(m?.demandId);
    if (k && !medicaoPor.has(k)) medicaoPor.set(k, m);
  }
  const legadoPor = new Map<string, NotaFiscalLegacyLogisticLike>();
  for (const l of input.logisticaLegada) {
    const k = normId(l?.demand_id);
    if (k && !legadoPor.has(k)) legadoPor.set(k, l);
  }
  const blocosPor = new Map<string, NotaFiscalLogisticBlockLike[]>();
  for (const b of input.blocos) {
    const k = normId(b?.demand_id);
    if (k) blocosPor.set(k, [...(blocosPor.get(k) ?? []), b]);
  }

  const out: NotasFiscaisPendentes<D> = { hospedagem: [], locomocao: [] };

  for (const { demand, status } of input.demandas) {
    if (!demand || !entraNaRegra(demand, status, corte)) continue;

    const id = normId(demand.id);
    const blocos = blocosPor.get(id) ?? [];
    const legado = isInternalDemand(demand) ? undefined : legadoPor.get(id);
    if (blocos.length === 0 && !legado) continue;

    const pessoas = resolveMeasurementPeople(demand, input.alocacoes, input.participantes, input.acompanhantes);
    const medicao = medicaoPor.get(id);
    const donos = donosDasNotas(demand, medicao, pessoas);

    for (const categoria of CATEGORIAS) {
      const faltam = pessoasSemNota(categoria, blocos, legado, pessoas, donos, modosLocomocao);
      if (faltam.length === 0) continue;
      const item: NotaFiscalPendente<D> = { demand, categoria, pessoas: faltam, semMedicao: !medicao };
      (categoria === 'HOSPEDAGEM' ? out.hospedagem : out.locomocao).push(item);
    }
  }

  return out;
}

/* ────────────────────────────────────────────────────────────────────────────
 * TEXTO DO CARD — o que a linha da demanda mostra abaixo do período
 * ──────────────────────────────────────────────────────────────────────────── */

/** Quem falta numa demanda sem ninguém no cadastro (instructorId ''). */
export const ROTULO_SEM_TITULAR = 'Titular não definido';

/** Id que não está mais em `instructors` (cadastro apagado). */
export const ROTULO_INSTRUTOR_DESCONHECIDO = 'Instrutor não encontrado';

/** Dica do card quando a demanda não tem linha de medição. */
export const DICA_SEM_MEDICAO = 'Medição não aberta';

/** Prefixo da dica com os nomes digitados nos blocos sem dono. */
export const DICA_BLOCO_SEM_DONO = 'Bloco de logística sem dono:';

const PAPEL_ROTULO: Record<MeasurementRole, string> = {
  TITULAR: 'titular',
  PARTICIPANTE: 'participante',
  ACOMPANHANTE: 'acompanhante',
};

export interface ResumoNotaFiscal {
  /** "Sem nota: Ana Souza, Caio Lima (acompanhante)". */
  semNota: string;
  /** Dicas, na ordem em que o card as mostra. Vazio = nenhuma. */
  dicas: string[];
}

/**
 * O texto de uma demanda pendente. `nomeDe` resolve o nome pelo id (o
 * cadastro de instrutores vem do contexto da tela).
 *
 * O papel só aparece para quem não é titular: numa demanda dividida os dois
 * titulares saem só com o nome, como no resto do app. O nome digitado num
 * bloco sem dono aparece como dica, nunca como a pessoa que falta — ele não
 * é vínculo (ver o cabeçalho deste módulo).
 */
export function resumoNotaFiscal(
  p: NotaFiscalPendente<any>,
  nomeDe: (instructorId: string) => string | null | undefined
): ResumoNotaFiscal {
  const nomes = p.pessoas.map(x => {
    if (!x.instructorId) return ROTULO_SEM_TITULAR;
    const nome = String(nomeDe(x.instructorId) ?? '').trim() || ROTULO_INSTRUTOR_DESCONHECIDO;
    return x.papel && x.papel !== 'TITULAR' ? `${nome} (${PAPEL_ROTULO[x.papel]})` : nome;
  });

  const dicas: string[] = [];
  if (p.semMedicao) dicas.push(DICA_SEM_MEDICAO);
  if (p.pessoas.some(x => x.nfNaLogistica)) dicas.push(DICA_NF_SO_NA_LOGISTICA);
  const digitados = [...new Set(p.pessoas.flatMap(x => x.nomesDigitados))];
  if (digitados.length > 0) dicas.push(`${DICA_BLOCO_SEM_DONO} ${digitados.join(', ')}`);

  return { semNota: `Sem nota: ${nomes.join(', ')}`, dicas };
}
