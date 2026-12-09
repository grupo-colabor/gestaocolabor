/**
 * IMPORTAÇÃO — lista Vale 2027 · O FLUXO (pré-voo, aplicar, desfazer)
 *
 * Tudo aqui é regra do SCRIPT (validação do lote, idempotência, ordem dos
 * passos, manifesto, desfazer). As regras do FORMULÁRIO estão copiadas em
 * `importVale2027Copias.ts`.
 *
 * Nenhum acesso a banco neste arquivo: leitura e escrita entram por "portas"
 * (PortasDeLeitura / PortasDeEscrita). A linha de comando liga as portas aos
 * serviços do app; o smoke liga a um banco de mentira e prova a ordem dos
 * passos, a parada no primeiro erro, a idempotência e as recusas do desfazer
 * sem tocar em produção.
 *
 * O pré-voo só recebe PortasDeLeitura — por construção, o dry-run não tem
 * como alocar número nem gravar.
 */
import { getDemandDays, isNightDemand } from '../domain/demandDays';
import { toDemandDateTimeInput } from '../domain/demandDateTime';
import { isValeCompanyName } from '../domain/demandLocalRules';
import { canPerformDemandAction } from '../domain/demandPermissions';
import { calculateDemandStatus } from '../domain/demandStatus';
import {
  findLocationAssociation,
  normalizeLocationName,
  type LocationAssociationLike,
} from '../domain/locationCorridor';
import * as C from './importVale2027Copias';
import {
  EMPRESA_ID,
  ESPERADO_DO_LOCAL,
  FORA_DO_LOTE,
  LOCAL_DO_LOTE,
  MODALIDADE_ESPERADA,
  NOME_DO_LOTE,
  SIGLAS,
  SUFIXO_AUDITORIA,
  SUFIXO_AUDITORIA_DESFAZER,
  TOTAL_ESPERADO,
  TREINAMENTOS,
  TURMAS,
  observacaoDaTurma,
  type Sigla,
  type TreinamentoDoLote,
  type TurmaDoLote,
} from './importVale2027Lote';

// ═══════════════════════════════════════════════════════════════════════════
// 1. VALIDAÇÃO DAS TURMAS (regra do script — o formulário não confere carga)
// ═══════════════════════════════════════════════════════════════════════════

const RE_DATA = /^\d{4}-\d{2}-\d{2}$/;
const RE_HORA = /^\d{2}:\d{2}$/;

/**
 * Dia de calendário → número de dias desde a época. Aritmética de CALENDÁRIO
 * (em UTC, sem fuso): serve só para contar dias. O horário da demanda nunca
 * passa por Date — ele segue como string do começo ao fim.
 */
function diaOrdinal(data: string): number | null {
  if (!RE_DATA.test(data)) return null;
  const [y, m, d] = data.split('-').map(Number);
  const t = Date.UTC(y, m - 1, d);
  const dt = new Date(t);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return Math.round(t / 86_400_000);
}

function minutosDoDia(hora: string): number | null {
  if (!RE_HORA.test(hora)) return null;
  const [h, m] = hora.split(':').map(Number);
  if (h > 23 || m > 59) return null;
  return h * 60 + m;
}

export interface Duracao {
  /** Quantos encontros (dias ou noites) a turma tem. */
  sessoes: number;
  minutosPorSessao: number;
  totalMinutos: number;
  /** A sessão atravessa a meia-noite (hora de fim ≤ hora de início). */
  viraODia: boolean;
}

/**
 * Como a turma se distribui:
 *   • hora de fim  > hora de início → um encontro por DIA de calendário
 *     (06/01 08:00 → 07/01 17:00 = 2 dias de 9h);
 *   • hora de fim ≤ hora de início → um encontro por NOITE
 *     (03/02 19:00 → 05/02 03:00 = 2 noites de 8h).
 * `null` quando data ou hora não são válidas.
 */
export function duracaoDaTurma(t: TurmaDoLote): Duracao | null {
  const d0 = diaOrdinal(t.dataInicio);
  const d1 = diaOrdinal(t.dataFim);
  const h0 = minutosDoDia(t.horaInicio);
  const h1 = minutosDoDia(t.horaFim);
  if (d0 === null || d1 === null || h0 === null || h1 === null) return null;

  const viraODia = h1 <= h0;
  const sessoes = viraODia ? d1 - d0 : d1 - d0 + 1;
  const minutosPorSessao = viraODia ? 24 * 60 - h0 + h1 : h1 - h0;
  return { sessoes, minutosPorSessao, totalMinutos: sessoes * minutosPorSessao, viraODia };
}

const horas = (min: number) => {
  const h = min / 60;
  return Number.isInteger(h) ? `${h}h` : `${h.toFixed(1).replace('.', ',')}h`;
};

/** Tolerância por encontro: o intervalo de refeição (a lista traz 9h de relógio para 8h de carga). */
export const FOLGA_POR_SESSAO_MIN = 60;

/**
 * Teto de UM encontro (um dia ou uma noite de aula). O maior da lista tem 9h de
 * relógio; acima de 10h é erro de data ou de hora (ex.: 16h numa noite só).
 */
export const TETO_POR_SESSAO_MIN = 10 * 60;

/** Problemas da turma (vazio = passa). Regra do script, mais dura que a do formulário. */
export function validarTurma(t: TurmaDoLote, cargaHoras: number): string[] {
  const problemas: string[] = [];

  if (diaOrdinal(t.dataInicio) === null) problemas.push(`data de início inválida: "${t.dataInicio}"`);
  if (diaOrdinal(t.dataFim) === null) problemas.push(`data de fim inválida: "${t.dataFim}"`);
  if (minutosDoDia(t.horaInicio) === null) problemas.push(`hora de início inválida: "${t.horaInicio}"`);
  if (minutosDoDia(t.horaFim) === null) problemas.push(`hora de fim inválida: "${t.horaFim}"`);
  if (problemas.length > 0) return problemas;

  const inicio = `${t.dataInicio}T${t.horaInicio}`;
  const fim = `${t.dataFim}T${t.horaFim}`;
  if (!(inicio < fim)) {
    problemas.push(`o início (${inicio}) não é antes do fim (${fim})`);
    return problemas;
  }

  const d = duracaoDaTurma(t)!;
  if (d.sessoes < 1) {
    problemas.push(`não dá para contar os encontros entre ${inicio} e ${fim}`);
    return problemas;
  }
  const carga = cargaHoras * 60;
  const teto = carga + FOLGA_POR_SESSAO_MIN * d.sessoes;
  if (d.totalMinutos < carga || d.totalMinutos > teto) {
    const como = `${d.sessoes} ${d.viraODia ? (d.sessoes === 1 ? 'noite' : 'noites') : (d.sessoes === 1 ? 'dia' : 'dias')} de ${horas(d.minutosPorSessao)}`;
    problemas.push(
      `duração incompatível com a carga: ${como} = ${horas(d.totalMinutos)}, para uma carga de ${cargaHoras}h ` +
      `(aceito de ${horas(carga)} a ${horas(teto)})`
    );
  }
  if (d.minutosPorSessao > TETO_POR_SESSAO_MIN) {
    problemas.push(
      `encontro de ${horas(d.minutosPorSessao)} ${d.viraODia ? 'numa noite só' : 'num dia só'} ` +
      `(o teto é ${horas(TETO_POR_SESSAO_MIN)}) — confira a data e a hora de fim`
    );
  }
  return problemas;
}

// ═══════════════════════════════════════════════════════════════════════════
// 2. CHAVE DE IDEMPOTÊNCIA — empresa + treinamento + início + fim
// ═══════════════════════════════════════════════════════════════════════════

/** O que o banco devolve ("2027-02-03T19:00:00+00:00") → hora de parede ("2027-02-03T19:00"), pelo leitor do app. */
export const horaDeParede = (v: unknown): string => toDemandDateTimeInput(v == null ? '' : String(v));

export const chaveDe = (companyId: string, trainingId: string, inicio: string, fim: string): string =>
  [companyId, trainingId, inicio, fim].join('|');

/** O mínimo que o script lê de uma linha de `demands`. */
export interface LinhaDeDemanda {
  id: string;
  number?: number | null;
  company_id: string | null;
  training_id: string | null;
  status?: string | null;
  start_date: string | null;
  end_date: string | null;
  training_local?: string | null;
  observations?: string | null;
}

/**
 * O app daria esta demanda por CONCLUÍDA em `agora`? O motor de status é o do
 * app (calculateDemandStatus); o que muda é o texto do horário que chega a ele:
 * a tela de detalhe usa o texto CRU do banco ("…T17:00:00+00:00", lido como
 * UTC), o formulário usa a hora de parede ("…T17:00"). Num computador em
 * Brasília as duas leituras diferem em 3 horas — por isso valem as duas:
 * basta UMA dar CONCLUÍDA.
 */
export function concluidaNoApp(
  d: { inicios: string[]; fins: string[]; instructorId?: string | null; cancelada?: boolean; trainingLocal?: string | null; modality?: string | null },
  agora: Date
): boolean {
  return d.fins.some(
    (fim, i) =>
      calculateDemandStatus(
        {
          startDate: d.inicios[i] ?? d.inicios[0],
          endDate: fim,
          instructorId: d.instructorId ?? null,
          cancelled: d.cancelada === true,
          trainingLocal: d.trainingLocal ?? undefined,
          modality: d.modality ?? undefined,
        },
        agora
      ) === 'CONCLUIDA'
  );
}

/** A hora de parede do lote ("2027-01-07T17:00") como o banco a devolveria se a coluna tem fuso ("…T17:00:00+00:00"). */
export const comoOBancoDevolveria = (parede: string): string => `${parede}:00+00:00`;

/** A demanda carrega a marca do lote na observação? */
export const ehDoLote = (d: { observations?: string | null }): boolean =>
  String(d.observations ?? '').startsWith(NOME_DO_LOTE);

export interface Existente {
  id: string;
  status: string;
  fim: string;
  doLote: boolean;
  /** training_local da demanda, como está no banco. A chave aprovada NÃO olha o local; ele entra só nas mensagens. */
  local: string;
}

/**
 * O local é, SABIDAMENTE, outro que não o do lote? (compara como o app: sem
 * acento, caixa e espaços.) Demanda sem local não é "outro local": na dúvida,
 * conta como possível mesma turma.
 */
export const emOutroLocal = (local: string | null | undefined): boolean => {
  const n = normalizeLocationName(String(local ?? ''));
  return n !== '' && n !== normalizeLocationName(LOCAL_DO_LOTE);
};

/** " — em OUTRO local ("Cauê")" quando a demanda não é do local do lote; vazio quando é. */
const notaDoLocal = (e: Existente): string => (emOutroLocal(e.local) ? ` — em OUTRO local ("${e.local || 'sem local'}")` : '');

/**
 * Compara uma turma com as demandas da Vale que já existem:
 *   • mesma chave (treinamento + início + fim) → já existe, o --apply pula;
 *   • mesmo treinamento e mesmo início, fim diferente → conflito, o --apply aborta.
 */
export function procurarExistentes(
  trainingId: string,
  inicio: string,
  fim: string,
  demandasDaVale: LinhaDeDemanda[]
): { iguais: Existente[]; conflitos: Existente[] } {
  const iguais: Existente[] = [];
  const conflitos: Existente[] = [];
  for (const d of demandasDaVale) {
    if (d.company_id !== EMPRESA_ID) continue;
    if (d.training_id !== trainingId) continue;
    if (horaDeParede(d.start_date) !== inicio) continue;
    const e: Existente = {
      id: d.id,
      status: String(d.status ?? ''),
      fim: horaDeParede(d.end_date),
      doLote: ehDoLote(d),
      local: String(d.training_local ?? ''),
    };
    if (e.fim === fim) iguais.push(e);
    else conflitos.push(e);
  }
  return { iguais, conflitos };
}

// ═══════════════════════════════════════════════════════════════════════════
// 3. O FORMULÁRIO PREENCHIDO — uma turma, do estado inicial ao "Salvar"
// ═══════════════════════════════════════════════════════════════════════════

export type AssocDoLocal = LocationAssociationLike & { id?: string };

/** Os cadastros que o formulário teria em mãos. */
export interface ContextoDoLote {
  companies: C.EmpresaDoApp[];
  trainings: C.TreinamentoDoApp[];
  associacoes: AssocDoLocal[];
  regions: C.RegiaoDoApp[];
  /** O local com a grafia EXATA do banco (o que o formulário gravaria ao escolher a opção). */
  localGravado: string;
}

/** Os mesmos gestos do usuário no "Nova Demanda", na mesma ordem dos campos. */
export function preencherFormulario(
  turma: TurmaDoLote,
  ctx: ContextoDoLote,
  gerarId: () => string
): C.FormDemand {
  const treino = TREINAMENTOS[turma.sigla];
  let f = C.initialDemandState(gerarId);
  f = C.aplicarEmpresa(f, EMPRESA_ID);
  // ID SAP: não é tocado (a turma está "Em Cotação" e ainda não tem ID de turma).
  f = C.aplicarTreinamento(f, treino.id, ctx.trainings);
  f = C.aplicarLocal(f, ctx.localGravado, ctx.associacoes, ctx.regions).form;
  // Solicitante: não é tocado.
  f = C.aplicarData(f, 'startDate', turma.dataInicio);
  f = C.aplicarHora(f, 'startDate', turma.horaInicio);
  f = C.aplicarData(f, 'endDate', turma.dataFim);
  f = C.aplicarHora(f, 'endDate', turma.horaFim);
  f = C.aplicarObservacoes(f, observacaoDaTurma(treino.acaoVes));
  // Instrutor, logística, CTM, aprovador, analista e matriculador: não são tocados.
  return f;
}

export interface PlanoDaTurma {
  turma: TurmaDoLote;
  treinamento: TreinamentoDoLote;
  /** "YYYY-MM-DDTHH:mm" — exatamente a string que vai para o banco. */
  inicio: string;
  fim: string;
  chave: string;
  /** A regra do app (domain/demandDays.isNightDemand) marcaria esta turma como noturna? */
  noturna: boolean;
  duracao: Duracao | null;
  formDemand: C.FormDemand | null;
  /** O `sanitizedDemand` do handleSave, ainda SEM id (o id nasce no --apply). */
  sanitizedDemand: C.FormDemand | null;
  blocoIds: string[];
  problemas: string[];
}

export function montarPlano(
  turma: TurmaDoLote,
  ctx: ContextoDoLote | null,
  gerarId: () => string
): PlanoDaTurma {
  const treinamento = TREINAMENTOS[turma.sigla];
  const inicio = `${turma.dataInicio}T${turma.horaInicio}`;
  const fim = `${turma.dataFim}T${turma.horaFim}`;
  const problemas = validarTurma(turma, treinamento.carga);

  const plano: PlanoDaTurma = {
    turma,
    treinamento,
    inicio,
    fim,
    chave: chaveDe(EMPRESA_ID, treinamento.id, inicio, fim),
    noturna: isNightDemand({ dateMode: 'CONTINUO', startDate: inicio, endDate: fim }),
    duracao: duracaoDaTurma(turma),
    formDemand: null,
    sanitizedDemand: null,
    blocoIds: [],
    problemas,
  };

  if ((turma.periodo === 'N') !== plano.noturna) {
    problemas.push(
      `a lista da Vale diz "${turma.periodo}", mas a regra do app (fim ≥ 19:00 ou hora de fim < hora de início) ` +
      `marcaria a turma como ${plano.noturna ? 'noturna' : 'diurna'}`
    );
  }

  if (!ctx || problemas.length > 0) return plano;

  const form = preencherFormulario(turma, ctx, gerarId);
  plano.formDemand = form;
  plano.blocoIds = [
    ...(form.logisticasLocomocao ?? []).map((b: any) => b.id),
    ...(form.logisticasHospedagem ?? []).map((b: any) => b.id),
  ];

  if (form.startDate !== inicio || form.endDate !== fim) {
    problemas.push(`o formulário montaria ${form.startDate} → ${form.endDate}, diferente da lista (${inicio} → ${fim})`);
  }

  const empresa = ctx.companies.find(c => c.id === form.companyId);
  const recusa = C.motivoQueOFormularioRecusa(form, isValeCompanyName(empresa?.name));
  if (recusa) {
    problemas.push(`o formulário não deixaria salvar: ${recusa}`);
    return plano;
  }

  const s = C.montarSanitizedDemand(form);
  if (s.ok === false) {
    problemas.push(`o formulário não deixaria salvar: ${s.motivo}`);
    return plano;
  }
  plano.sanitizedDemand = s.sanitizedDemand;
  return plano;
}

// ═══════════════════════════════════════════════════════════════════════════
// 4. O QUE VAI PARA AS 5 TABELAS
// ═══════════════════════════════════════════════════════════════════════════

export interface Nomes {
  empresa: (id: string) => string;
  treinamento: (id: string) => string;
}

export interface Gravacoes {
  demandId: string;
  number: number;
  /** 1) demands */
  linhaDemands: Record<string, any>;
  /** 2) audit_logs — o argumento do logAction, com o sufixo do lote na descrição */
  auditoria: { modulo: 'Demandas'; acao: 'Criar'; descricao: string; dadosDepois: C.FormDemand };
  /** 3) logistic_allocations — o patch do upsertLogisticByDemandId (o serviço põe id LOG-DEM-N) */
  patchLogistica: Record<string, any>;
  logisticaId: string;
  /** 4) logistic_blocks — as 2 linhas vazias (LOCOMOCAO e HOSPEDAGEM) */
  blocos: Array<Record<string, any>>;
  /** 5) measurements — criada pelo ensureMeasurementForDemand */
  medicaoId: string;
  /** O `sanitizedDemand` com o id — é o dados_depois da auditoria. */
  dadosDepois: C.FormDemand;
}

/**
 * Monta, na ordem do handleSave (ramo CREATE), tudo o que o formulário
 * gravaria para esta turma depois de receber o número.
 */
export function montarGravacoes(plano: PlanoDaTurma, demandId: string, number: number, nomes: Nomes): Gravacoes {
  if (!plano.formDemand || !plano.sanitizedDemand) {
    throw new Error(`turma nº ${plano.turma.n} não tem plano válido: ${plano.problemas.join('; ')}`);
  }
  // addDemand(sanitizedDemand): a demanda chega SEM id; o id e o número vêm da sequence.
  const linhaDemands = C.montarLinhaDemands(plano.sanitizedDemand, demandId, number);

  // sanitizedDemand.id = created.id;
  const dadosDepois: C.FormDemand = { ...plano.sanitizedDemand, id: demandId };

  const base = C.montarAuditoriaCriar(dadosDepois, nomes.empresa, nomes.treinamento);
  const auditoria = { ...base, descricao: `${base.descricao}${SUFIXO_AUDITORIA}` };

  return {
    demandId,
    number,
    linhaDemands,
    auditoria,
    patchLogistica: C.montarPatchLogistica(dadosDepois),
    logisticaId: `LOG-${demandId}`,
    blocos: C.montarLinhasDeBloco(plano.formDemand, dadosDepois),
    medicaoId: `MEA-${demandId}`,
    dadosDepois,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 5. PRÉ-VOO
// ═══════════════════════════════════════════════════════════════════════════

export interface DadosDoPreVoo {
  usuario: { id: string; email?: string | null } | null;
  /** A linha de `profiles` do usuário logado — lida direto, sem criar perfil. */
  perfil: { role?: string | null; full_name?: string | null; email?: string | null } | null;
  /** Linhas cruas de companies / trainings (o script mapeia como o App). */
  empresas: any[];
  treinamentos: any[];
  /** location_associations do contexto 'cliente'. */
  associacoes: AssocDoLocal[];
  /** operational_bases_items com base_key = 'regioes' (só os valores). */
  regioesDaBase: string[];
  /** Todas as demandas (o script filtra as da Vale). */
  demandas: LinhaDeDemanda[];
  /**
   * "Agora" (ISO), lido uma vez junto com os dados. Serve para avisar de turma
   * que já terminou. Ausente = a conferência não é feita (o fluxo nunca lê o
   * relógio por conta própria).
   */
  agora?: string;
}

/** O que o pré-voo recebe além dos dados do banco. */
export interface ExtrasDoPreVoo {
  /**
   * As entradas do manifesto em uso. `undefined` = sem manifesto na jogada (as
   * conferências manifesto × banco não são feitas); `[]` = manifesto vazio.
   */
  registro?: EntradaDoManifesto[];
}

/**
 *   criar      — não existe: o --apply cria
 *   ja-existe  — mesma chave no banco: pula
 *   remarcada  — este manifesto já criou a turma e a demanda segue no banco com
 *                outra data (alterada no app): pula, não cria de novo
 *   excluida   — este manifesto já criou a turma e a demanda foi excluída no
 *                app: NÃO recria (para recriar, desfaça a entrada no manifesto)
 *   conflito   — mesmo treinamento e início, outro fim: aborta
 *   invalida   — a turma não passa na validação: aborta
 */
export type Situacao = 'criar' | 'ja-existe' | 'remarcada' | 'excluida' | 'conflito' | 'invalida';

export interface SituacaoDaTurma {
  plano: PlanoDaTurma;
  situacao: Situacao;
  existentes: Existente[];
  /** Só em 'remarcada' e 'excluida': a demanda que o manifesto registra para a turma. */
  doManifesto?: { demandId: string; inicioAtual?: string; fimAtual?: string };
}

export interface LinhaDeContagem {
  sigla: Sigla;
  esperado: number;
  noLote: number;
  /** 'ja-existe' + 'remarcada'. */
  jaExistem: number;
  /** 'excluida': criadas por este manifesto e excluídas no app. */
  excluidas: number;
  aCriar: number;
}

export interface ResultadoPreVoo {
  ok: string[];
  avisos: string[];
  erros: string[];
  contexto: ContextoDoLote | null;
  nomes: Nomes;
  situacoes: SituacaoDaTurma[];
  contagem: LinhaDeContagem[];
  diurnas: number;
  noturnas: number;
}

const rotuloDaTurma = (p: PlanoDaTurma) => `Turma nº ${p.turma.n} (${p.turma.sigla} ${p.inicio} → ${p.fim})`;

/** Avaliação pura do pré-voo: recebe o que foi lido do banco (e o manifesto em uso) e devolve o veredito. */
export function avaliarPreVoo(
  dados: DadosDoPreVoo,
  gerarId: () => string = C.generateId,
  extra: ExtrasDoPreVoo = {}
): ResultadoPreVoo {
  const ok: string[] = [];
  const avisos: string[] = [];
  const erros: string[] = [];

  // ── papel ────────────────────────────────────────────────────────────────
  const role = dados.perfil?.role || undefined;
  const quem = dados.perfil?.full_name || dados.perfil?.email || dados.usuario?.email || '(sem nome)';
  if (!dados.usuario) {
    erros.push('Sem sessão: o login não devolveu usuário.');
  } else if (!dados.perfil) {
    erros.push('O usuário logado não tem linha em profiles — o app não o deixaria criar demanda.');
  } else if (!canPerformDemandAction(role, 'create_demand')) {
    erros.push(`Papel "${role ?? '(vazio)'}" não pode criar demanda — o formulário só libera para admin e analista.`);
  } else {
    ok.push(`Usuário: ${quem} — papel "${role}" (pode criar demanda)`);
  }

  // ── empresa ──────────────────────────────────────────────────────────────
  const companies = dados.empresas.map(C.mapCompanyFromDb);
  const trainings = dados.treinamentos.map(C.mapTrainingFromDb);
  const nomes: Nomes = {
    empresa: C.nomeDaEmpresa(companies),
    treinamento: C.nomeDoTreinamento(trainings),
  };

  const empresa = companies.find(c => c.id === EMPRESA_ID);
  if (!empresa) {
    erros.push(`Empresa ${EMPRESA_ID} não existe em companies.`);
  } else if (!isValeCompanyName(empresa.name)) {
    erros.push(`Empresa ${EMPRESA_ID} chama-se "${empresa.name}" — o nome não contém "VALE".`);
  } else {
    ok.push(`Empresa: "${empresa.name}" (${EMPRESA_ID}) — o nome contém "VALE"`);
  }

  // ── os 7 treinamentos ────────────────────────────────────────────────────
  let treinamentosOk = true;
  const linhasDeTreino: string[] = [];
  for (const sigla of SIGLAS) {
    const esperado = TREINAMENTOS[sigla];
    const t = trainings.find(x => x.id === esperado.id);
    if (!t) {
      erros.push(`Treinamento ${sigla} (${esperado.id}, "${esperado.nome}") não existe em trainings.`);
      treinamentosOk = false;
      continue;
    }
    if (t.modality !== MODALIDADE_ESPERADA) {
      erros.push(`Treinamento ${sigla} "${t.name}": modalidade no cadastro é "${t.modality}", esperado "${MODALIDADE_ESPERADA}".`);
      treinamentosOk = false;
    }
    if (Number(t.hours) !== esperado.carga) {
      erros.push(`Treinamento ${sigla} "${t.name}": carga no cadastro é ${t.hours}h, a lista da Vale traz ${esperado.carga}h.`);
      treinamentosOk = false;
    }
    if (String(t.status ?? '') !== 'ATIVO') {
      avisos.push(`Treinamento ${sigla} "${t.name}" está com status "${t.status}" no cadastro.`);
    }
    if (String(t.name ?? '').trim() !== esperado.nome) {
      avisos.push(`Treinamento ${sigla}: o cadastro chama "${t.name}"; o pedido do lote dizia "${esperado.nome}". Vale o do cadastro.`);
    }
    linhasDeTreino.push(`${sigla.padEnd(5)} ${t.modality}, ${t.hours}h — "${t.name}"`);
  }
  if (treinamentosOk) {
    ok.push(`Treinamentos: os 7 existem, todos ${MODALIDADE_ESPERADA} e com a carga da lista`);
    for (const l of linhasDeTreino) ok.push(`   ${l}`);
  }

  // ── local → corredor / estado / região ───────────────────────────────────
  const regions = C.regioesDoApp(dados.regioesDaBase);
  const assoc = findLocationAssociation(LOCAL_DO_LOTE, dados.associacoes);
  let localGravado: string | null = null;
  if (!assoc) {
    erros.push(`Local "${LOCAL_DO_LOTE}" não está em location_associations (contexto cliente) — o formulário não preencheria corredor, estado e região.`);
  } else {
    const { form } = C.aplicarLocal({}, assoc.local, dados.associacoes, regions);
    const difs: string[] = [];
    if (form.corredor !== ESPERADO_DO_LOCAL.corredor) difs.push(`corredor "${form.corredor ?? ''}" (esperado "${ESPERADO_DO_LOCAL.corredor}")`);
    if (form.demandState !== ESPERADO_DO_LOCAL.uf) difs.push(`estado "${form.demandState ?? ''}" (esperado "${ESPERADO_DO_LOCAL.uf}")`);
    if (form.regionId !== ESPERADO_DO_LOCAL.regionId) {
      difs.push(`região id "${form.regionId ?? ''}" a partir de "${assoc.regiao ?? ''}" (esperado "${ESPERADO_DO_LOCAL.regionId}")`);
    }
    if (difs.length > 0) {
      erros.push(`O cadastro de local devolve para "${assoc.local}": ${difs.join('; ')}. Nada é gravado por cima do cadastro.`);
    } else {
      localGravado = assoc.local;
      ok.push(
        `Local: training_local = "${assoc.local}" (grafia do banco) → corredor "${form.corredor}" · ` +
        `estado "${form.demandState}" · região "${form.regionId}" (${assoc.regiao})`
      );
    }
    if (assoc.local !== LOCAL_DO_LOTE) {
      avisos.push(`O banco grafa o local como "${assoc.local}" (o pedido dizia "${LOCAL_DO_LOTE}"). Vai a grafia do banco.`);
    }
    // Grafias já usadas em demandas existentes: divergência aqui quebra filtro e agrupamento por local.
    const chaveLocal = normalizeLocationName(LOCAL_DO_LOTE);
    const grafias = new Map<string, number>();
    for (const d of dados.demandas) {
      const g = String(d.training_local ?? '');
      if (!g || normalizeLocationName(g) !== chaveLocal) continue;
      grafias.set(g, (grafias.get(g) ?? 0) + 1);
    }
    for (const [g, n] of grafias) {
      if (g !== assoc.local) avisos.push(`${n} demanda(s) existente(s) usam a grafia "${g}" para o local — diferente de "${assoc.local}".`);
    }
  }

  // ── o lote ───────────────────────────────────────────────────────────────
  if (TURMAS.length !== TOTAL_ESPERADO) {
    erros.push(`O lote tem ${TURMAS.length} turmas; o esperado é ${TOTAL_ESPERADO}.`);
  }

  const contexto: ContextoDoLote | null =
    empresa && treinamentosOk && localGravado
      ? { companies, trainings, associacoes: dados.associacoes, regions, localGravado }
      : null;

  const planos = TURMAS.map(t => montarPlano(t, contexto, gerarId));

  const vistas = new Map<string, number>();
  for (const p of planos) {
    const antes = vistas.get(p.chave);
    if (antes !== undefined) erros.push(`${rotuloDaTurma(p)}: repete a turma nº ${antes} (mesmo treinamento, início e fim).`);
    else vistas.set(p.chave, p.turma.n);
  }

  let invalidas = 0;
  for (const p of planos) {
    if (p.problemas.length === 0) continue;
    invalidas++;
    for (const prob of p.problemas) erros.push(`${rotuloDaTurma(p)}: ${prob}.`);
  }
  if (invalidas === 0) {
    ok.push(`Lote: ${planos.length} turmas — em todas o início é antes do fim e a duração é compatível com a carga`);
    if (contexto) ok.push(`Formulário: as ${planos.length} passariam pela validação do "Nova Demanda" (empresa, treinamento, datas com hora, local, estado)`);
  }

  const noturnas = planos.filter(p => p.noturna).length;
  const diurnas = planos.length - noturnas;
  const dnBate = planos.every(p => (p.turma.periodo === 'N') === p.noturna);
  if (dnBate) {
    ok.push(`Diurno/noturno: ${diurnas} diurnas e ${noturnas} noturnas — a regra do app bate com a coluna "Período" da lista em todas`);
  }
  // O app conta os dias de CALENDÁRIO do início ao fim (domain/demandDays): a
  // turma que vira a meia-noite ocupa um dia a mais que o nº de encontros. É o
  // mesmo para a demanda criada pelo formulário; aqui só fica dito.
  const diasNoApp = (p: PlanoDaTurma) => getDemandDays({ dateMode: 'CONTINUO', startDate: p.inicio, endDate: p.fim }).length;
  const comDiaAMais = planos.filter(p => p.duracao && p.problemas.length === 0 && diasNoApp(p) !== p.duracao.sessoes);
  if (comDiaAMais.length > 0) {
    const ex = comDiaAMais[0];
    ok.push(
      `Dias no app: ${comDiaAMais.length} turma(s) viram a meia-noite e o app as mostra em 1 dia de calendário a mais que o nº de encontros ` +
      `(ex.: nº ${ex.turma.n}, ${ex.inicio} → ${ex.fim}: ${ex.duracao!.sessoes} noite(s), ${diasNoApp(ex)} dias na agenda e nas exportações) — ` +
      'é como o app conta qualquer demanda com esses horários, também a do formulário; a carga horária não muda'
    );
  }

  // ── o que ESTE manifesto já criou ────────────────────────────────────────
  // A chave de idempotência (empresa + treinamento + início + fim) só enxerga a
  // demanda enquanto ninguém muda a data dela. O manifesto cobre o resto: turma
  // que ele já criou não é criada de novo, mesmo remarcada ou excluída no app.
  const registro = extra.registro ?? [];
  /** A entrada "ok" (criada e não desfeita) de cada turma — a mais recente vale. */
  const criadaPor = new Map<string, EntradaDoManifesto>();
  for (const e of registro) if (e.status === 'ok') criadaPor.set(e.chave, e);
  /** Tudo o que o manifesto registra e não foi desfeito (inclui o que parou no meio). */
  const vivasDoManifesto = new Map(registro.filter(e => e.status !== 'desfeito').map(e => [e.demandId, e] as [string, EntradaDoManifesto]));
  const idsDoManifesto = new Set(vivasDoManifesto.keys());
  const porId = new Map(dados.demandas.map(d => [d.id, d]));

  for (const e of registro) {
    if (e.status !== 'parcial') continue;
    erros.push(
      `O manifesto registra ${e.demandId} (turma nº ${e.n}) pela metade — ${descreverPassos(e.passos)}${e.erro ? ` — ${e.erro}` : ''}. ` +
      `Desfaça só ela antes de continuar: --undo <manifesto> --demanda ${e.demandId} (simula; com --apply, apaga).`
    );
  }

  // ── cadastros paralelos ──────────────────────────────────────────────────
  // A conferência de duplicidade olha UMA empresa e os 7 ids de treinamento.
  // Se o cadastro tem outra empresa "VALE…" ou treinamento com o mesmo nome, a
  // mesma turma lançada à mão sob o outro cadastro não seria vista.
  const semAcento = (s: unknown) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const outrasVale = companies.filter(c => c.id !== EMPRESA_ID && isValeCompanyName(c.name));
  const homonimos = new Map<Sigla, C.TreinamentoDoApp[]>();
  for (const sigla of SIGLAS) {
    const t = trainings.find(x => x.id === TREINAMENTOS[sigla].id);
    if (!t) continue;
    const mesmos = trainings.filter(x => x.id !== t.id && semAcento(x.name) !== '' && semAcento(x.name) === semAcento(t.name));
    if (mesmos.length > 0) homonimos.set(sigla, mesmos);
  }
  if (outrasVale.length > 0) {
    avisos.push(
      `Cadastro: há ${outrasVale.length} outra(s) empresa(s) com "VALE" no nome (${outrasVale.map(c => `"${c.name}" ${c.id}`).join(', ')}). ` +
      `O lote é criado em ${EMPRESA_ID}; demandas das outras só entram na conferência de duplicidade pelo mesmo início (abaixo).`
    );
  }
  for (const [sigla, ts] of homonimos) {
    avisos.push(
      `Cadastro: o treinamento ${sigla} tem ${ts.length} homônimo(s) (${ts.map(t => t.id).join(', ')}). ` +
      `O lote usa ${TREINAMENTOS[sigla].id}; demandas dos homônimos só entram na conferência de duplicidade pelo mesmo início (abaixo).`
    );
  }
  const idsVale = new Set([EMPRESA_ID, ...outrasVale.map(c => c.id)]);
  /** Demandas com o mesmo início desta turma lançadas sob um cadastro PARALELO (outra empresa "VALE…" ou treinamento homônimo). */
  const noCadastroParalelo = (plano: PlanoDaTurma): LinhaDeDemanda[] => {
    const treinos = new Set([plano.treinamento.id, ...(homonimos.get(plano.turma.sigla) ?? []).map(t => t.id)]);
    return dados.demandas.filter(
      d =>
        idsVale.has(String(d.company_id ?? '')) &&
        treinos.has(String(d.training_id ?? '')) &&
        !(d.company_id === EMPRESA_ID && d.training_id === plano.treinamento.id) &&
        horaDeParede(d.start_date) === plano.inicio
    );
  };

  // ── demandas da Vale que já existem ──────────────────────────────────────
  const daVale = dados.demandas.filter(d => d.company_id === EMPRESA_ID);
  const situacoes: SituacaoDaTurma[] = planos.map(plano => {
    if (plano.problemas.length > 0 || !plano.sanitizedDemand) {
      return { plano, situacao: 'invalida' as const, existentes: [] };
    }
    const { iguais, conflitos } = procurarExistentes(plano.treinamento.id, plano.inicio, plano.fim, daVale);
    const entrada = criadaPor.get(plano.chave);
    const atual = entrada ? porId.get(entrada.demandId) : undefined;

    // A demanda que este manifesto criou para a turma, com o fim alterado no
    // app, não é "conflito" da turma com ela mesma — é a turma remarcada.
    const conflitosDeFora = conflitos.filter(c => !(entrada && c.id === entrada.demandId));
    const descreverConflitos = () => conflitosDeFora.map(c => `${c.id} (fim ${c.fim}, status ${c.status})${notaDoLocal(c)}`).join(', ');
    // A turma já tem a demanda DELA (mesma chave, ou a que este manifesto criou e
    // segue no banco)? Então não há nada a criar para ela, e uma segunda demanda
    // parecida não pode travar as outras turmas: vira aviso.
    const jaTemADela = iguais.length > 0 || Boolean(entrada && atual);
    // "Mesmo início, outro fim" só é sinal de ser ESTA turma quando o local é o
    // do lote. Em outro local é outra turma da Vale: avisa e segue.
    const conflitosAqui = conflitosDeFora.filter(c => !emOutroLocal(c.local));
    if (conflitosAqui.length > 0 && !jaTemADela) {
      erros.push(
        `${rotuloDaTurma(plano)}: já existe demanda Vale com o mesmo treinamento e o mesmo início, mas outro fim — ${descreverConflitos()}. ` +
        'Pode ser esta mesma turma com outro fim: o script não cria por cima. Acerte no app antes de continuar — ' +
        'se for esta turma, corrija o fim (ela passa a "já existe"); se for engano, exclua-a.'
      );
      return { plano, situacao: 'conflito' as const, existentes: conflitosDeFora };
    }
    if (conflitosDeFora.length > 0) {
      avisos.push(
        jaTemADela
          ? `${rotuloDaTurma(plano)}: além da demanda desta turma, há outra da Vale com o mesmo treinamento e o mesmo início, mas outro fim — ${descreverConflitos()}. Nada é criado para esta turma; confira se a outra é duplicata.`
          : `${rotuloDaTurma(plano)}: há demanda da Vale com o mesmo treinamento e o mesmo início, mas outro fim e em outro local — ${descreverConflitos()}. É tratada como outra turma: a de ${LOCAL_DO_LOTE} será criada.`
      );
    }
    if (iguais.length > 0) {
      const doLote = iguais.filter(i => i.doLote);
      if (doLote.length > 1) {
        // Duas demandas com a marca do lote para a mesma turma: o script nunca faz isso numa execução só.
        erros.push(
          `${rotuloDaTurma(plano)}: há ${doLote.length} demandas DO LOTE para a mesma turma (${doLote.map(i => i.id).join(', ')}) — duplicadas (duas execuções ao mesmo tempo?). ` +
          'Deixe só uma antes de continuar: --undo <manifesto> --demanda <id> para a que estiver no manifesto, ou o botão Excluir do app.'
        );
      } else if (iguais.length > 1) {
        avisos.push(`${rotuloDaTurma(plano)}: há ${iguais.length} demandas iguais no banco (${iguais.map(i => i.id).join(', ')}).`);
      }
      for (const i of iguais) {
        if (!i.doLote) {
          avisos.push(
            emOutroLocal(i.local)
              ? `${rotuloDaTurma(plano)}: ${i.id} tem o mesmo treinamento, início e fim, mas é em OUTRO local ("${i.local || 'sem local'}") e não tem a marca do lote. ` +
                `Pela chave do lote (empresa + treinamento + início + fim) ela conta como esta turma: a de ${LOCAL_DO_LOTE} NÃO será criada pelo script. Se são turmas diferentes, crie a de ${LOCAL_DO_LOTE} pelo formulário.`
              : `${rotuloDaTurma(plano)}: ${i.id} já existe e NÃO tem a marca do lote na observação (criada pelo formulário?). Será pulada.`
          );
        }
        if (i.status === 'CANCELADA') avisos.push(`${rotuloDaTurma(plano)}: ${i.id} já existe e está CANCELADA. Será pulada.`);
        // A demanda que "é" esta turma foi criada, por este manifesto, para OUTRA turma (e depois remarcada no app).
        const reg = vivasDoManifesto.get(i.id);
        if (reg && reg.status === 'ok' && reg.chave !== plano.chave) {
          avisos.push(
            `${rotuloDaTurma(plano)}: ${i.id} foi criada por este manifesto para a turma nº ${reg.n} (${reg.inicio} → ${reg.fim}) e hoje ocupa o horário desta. ` +
            `As duas turmas contam como existentes com UMA demanda só — o script não cria nenhuma das duas; se faltar uma, crie-a pelo formulário.`
          );
        }
      }
      return { plano, situacao: 'ja-existe' as const, existentes: iguais };
    }
    if (entrada && atual) {
      const inicioAtual = horaDeParede(atual.start_date);
      const fimAtual = horaDeParede(atual.end_date);
      avisos.push(
        `${rotuloDaTurma(plano)}: já foi criada como ${entrada.demandId}, que hoje está no banco com ${inicioAtual} → ${fimAtual}` +
        `${atual.status === 'CANCELADA' ? ' (CANCELADA)' : ''} — foi alterada no app. Não será criada de novo.`
      );
      return {
        plano,
        situacao: 'remarcada' as const,
        existentes: [{ id: atual.id, status: String(atual.status ?? ''), fim: fimAtual, doLote: ehDoLote(atual), local: String(atual.training_local ?? '') }],
        doManifesto: { demandId: entrada.demandId, inicioAtual, fimAtual },
      };
    }
    if (entrada) {
      avisos.push(
        `${rotuloDaTurma(plano)}: já foi criada como ${entrada.demandId} e a demanda não existe mais no banco — foi excluída no app. ` +
        `NÃO será recriada. Para recriar: --undo <manifesto> --demanda ${entrada.demandId} --apply (registra a exclusão no manifesto) e rode de novo.`
      );
      return { plano, situacao: 'excluida' as const, existentes: [], doManifesto: { demandId: entrada.demandId } };
    }
    const paralelas = noCadastroParalelo(plano);
    if (paralelas.length > 0) {
      const lista = paralelas
        .map(d => `${d.id} (empresa "${nomes.empresa(String(d.company_id ?? ''))}", treinamento ${d.training_id}, fim ${horaDeParede(d.end_date)}, local "${d.training_local ?? ''}")`)
        .join(', ');
      const aqui = paralelas.filter(d => !emOutroLocal(d.training_local));
      if (aqui.length > 0) {
        erros.push(
          `${rotuloDaTurma(plano)}: já existe demanda com o mesmo início sob um cadastro PARALELO (outra empresa "VALE…" ou treinamento homônimo) — ${lista}. ` +
          'Pode ser esta mesma turma lançada à mão: criar duplicaria. Acerte no app antes de continuar (passe a demanda para a empresa e o treinamento do lote, ou exclua-a).'
        );
        return {
          plano,
          situacao: 'conflito' as const,
          existentes: paralelas.map(d => ({ id: d.id, status: String(d.status ?? ''), fim: horaDeParede(d.end_date), doLote: ehDoLote(d), local: String(d.training_local ?? '') })),
        };
      }
      avisos.push(`${rotuloDaTurma(plano)}: há demanda com o mesmo início sob um cadastro paralelo, em outro local — ${lista}. É tratada como outra turma: a de ${LOCAL_DO_LOTE} será criada.`);
    }
    return { plano, situacao: 'criar' as const, existentes: [] };
  });

  const jaExistem = situacoes.filter(s => s.situacao === 'ja-existe' || s.situacao === 'remarcada').length;
  const conflitos = situacoes.filter(s => s.situacao === 'conflito').length;
  if (conflitos === 0) {
    ok.push(
      jaExistem === 0
        ? `Duplicidade: nenhuma demanda Vale existente com o mesmo treinamento e o mesmo início (${daVale.length} demandas da Vale conferidas)`
        : `Duplicidade: ${jaExistem} turma(s) já existem e serão puladas; nenhum conflito (${daVale.length} demandas da Vale conferidas)`
    );
  }

  // ── demanda com a marca do lote que não é nenhuma turma da lista ─────────
  // Sem o manifesto para dizer de qual turma ela é, pode ser uma turma do lote
  // remarcada no app: criar a turma "que falta" duplicaria a demanda.
  const chavesDoLote = new Set(planos.map(p => p.chave));
  const siglaDoTreino = new Map<string, Sigla>(SIGLAS.map(s => [TREINAMENTOS[s].id, s] as [string, Sigla]));
  // O manifesto EXPLICA a demanda que ele criou para uma turma que segue na
  // lista (é a "remarcada" acima) e a que parou no meio (já é erro acima). A
  // que ele criou para uma turma que NÃO está mais na lista (a lista foi
  // editada depois da criação) não tem explicação: é órfã como as outras.
  const explicadas = new Set<string>();
  for (const e of criadaPor.values()) if (chavesDoLote.has(e.chave)) explicadas.add(e.demandId);
  for (const e of registro) if (e.status === 'parcial') explicadas.add(e.demandId);
  for (const d of dados.demandas) {
    const reg = vivasDoManifesto.get(d.id);
    if (!ehDoLote(d) && !reg) continue;
    const inicio = horaDeParede(d.start_date);
    const fim = horaDeParede(d.end_date);
    if (chavesDoLote.has(chaveDe(String(d.company_id ?? ''), String(d.training_id ?? ''), inicio, fim))) continue;
    if (explicadas.has(d.id)) continue;
    const sigla = siglaDoTreino.get(String(d.training_id ?? ''));
    const faltam = sigla ? situacoes.filter(s => s.plano.turma.sigla === sigla && s.situacao === 'criar').length : 0;
    const onde = `${sigla ?? 'treinamento fora do lote'}, ${inicio} → ${fim}, status ${d.status ?? '?'}`;
    if (reg) {
      const quem =
        `${d.id} foi criada por este manifesto para a turma nº ${reg.n} (${reg.inicio} → ${reg.fim}), e a lista não tem mais turma com essas datas; ` +
        `a demanda segue no banco (${onde})`;
      if (faltam > 0) {
        erros.push(
          `${quem}. Criar as ${faltam} turma(s) de ${sigla} que faltam poderia duplicá-la. Se a data da turma mudou, acerte a data da ${d.id} no app ` +
          `(em vez de mudar a lista) ou desfaça-a antes: --undo <manifesto> --demanda ${d.id}.`
        );
      } else {
        avisos.push(`${quem}.`);
      }
      continue;
    }
    const quem = `${d.id} tem a marca do lote na observação (${onde}) mas não corresponde a nenhuma turma da lista`;
    if (faltam > 0) {
      erros.push(
        `${quem}. Pode ser uma turma do lote remarcada no app: criar as ${faltam} turma(s) de ${sigla} que faltam poderia duplicá-la. ` +
        `Rode com o manifesto da criação (--manifesto <arquivo>) ou, se ela não é do lote, tire "${NOME_DO_LOTE}" do início da observação dela.`
      );
    } else {
      avisos.push(`${quem}.`);
    }
  }

  // ── demanda do lote fora do manifesto em uso ─────────────────────────────
  if (extra.registro !== undefined) {
    const fora = situacoes
      .filter(s => s.situacao === 'ja-existe')
      .flatMap(s => s.existentes.filter(e => e.doLote && !idsDoManifesto.has(e.id)).map(e => e.id));
    if (fora.length > 0) {
      avisos.push(
        `${fora.length} demanda(s) do lote já existem no banco e não estão no manifesto em uso ` +
        `(${fora.slice(0, 5).join(', ')}${fora.length > 5 ? ', …' : ''}) — o --undo deste manifesto não as alcança.`
      );
    }
  }

  // ── turma que já terminou ────────────────────────────────────────────────
  const agora = dados.agora ? new Date(dados.agora) : null;
  if (agora && !Number.isNaN(agora.getTime())) {
    const vencidas = situacoes.filter(
      s =>
        s.situacao === 'criar' &&
        concluidaNoApp(
          {
            inicios: [s.plano.inicio, comoOBancoDevolveria(s.plano.inicio)],
            fins: [s.plano.fim, comoOBancoDevolveria(s.plano.fim)],
            trainingLocal: localGravado ?? LOCAL_DO_LOTE,
            modality: MODALIDADE_ESPERADA,
          },
          agora
        )
    );
    if (vencidas.length > 0) {
      avisos.push(
        `${vencidas.length} turma(s) a criar já terminaram (nº ${vencidas.map(s => s.plano.turma.n).join(', ')}): nasceriam CONCLUÍDAS no app, ` +
        'contariam como realizadas na medição, e o --undo as recusaria (o app não exclui demanda concluída).'
      );
    }
  }

  // ── contagem por treinamento ─────────────────────────────────────────────
  const contagem: LinhaDeContagem[] = SIGLAS.map(sigla => {
    const doTreino = situacoes.filter(s => s.plano.turma.sigla === sigla);
    return {
      sigla,
      esperado: TREINAMENTOS[sigla].turmasEsperadas,
      noLote: doTreino.length,
      jaExistem: doTreino.filter(s => s.situacao === 'ja-existe' || s.situacao === 'remarcada').length,
      excluidas: doTreino.filter(s => s.situacao === 'excluida').length,
      aCriar: doTreino.filter(s => s.situacao === 'criar').length,
    };
  });
  const contagemBate = contagem.every(c => c.noLote === c.esperado);
  for (const c of contagem) {
    if (c.noLote !== c.esperado) erros.push(`Contagem ${c.sigla}: o lote tem ${c.noLote} turmas, o esperado é ${c.esperado}.`);
  }
  if (contagemBate) {
    ok.push(`Contagem por treinamento: ${contagem.map(c => `${c.sigla} ${c.noLote}`).join(', ')} — bate com o esperado`);
  }

  return { ok, avisos, erros, contexto, nomes, situacoes, contagem, diurnas, noturnas };
}

// ── completude das que já existem ──────────────────────────────────────────

/** Filhos das demandas que já existem (lidos em lote, só os que interessam). */
export interface Complementos {
  logisticas: Array<{ demand_id: string }>;
  blocos: Array<{ demand_id: string }>;
  medicoes: Array<{ demand_id: string }>;
  /** audit_logs de criação gravados pelo lote (descrição termina no sufixo do lote). */
  auditoriasDoLote: Array<{ descricao?: string | null }>;
}

/**
 * Uma demanda DO LOTE que já existe tem de estar inteira (auditoria, logística,
 * blocos, medição). Se o --apply anterior parou no meio, a re-execução não pode
 * tratá-la como "já existe, tudo certo": vira erro e o --apply aborta.
 * Demanda igual criada FORA do lote não é conferida aqui — só é pulada.
 */
export function avaliarCompletude(pre: ResultadoPreVoo, comp: Complementos, registro?: EntradaDoManifesto[]): void {
  const conta = (linhas: Array<{ demand_id: string }>, id: string) => linhas.filter(l => l.demand_id === id).length;
  const noManifesto = new Set((registro ?? []).filter(e => e.status !== 'desfeito').map(e => e.demandId));
  /** O que fazer com a demanda incompleta — depende de o manifesto em uso a registrar. */
  const saida = (id: string): string => {
    if (registro === undefined) return `Desfaça só ela antes de continuar: --undo <manifesto> --demanda ${id} (simula; com --apply, apaga).`;
    if (noManifesto.has(id)) {
      return (
        `Desfaça só ela antes de continuar: --undo <manifesto> --demanda ${id} (simula; com --apply, apaga). ` +
        'Se o --undo a recusar por ter sido editada no app, a saída é pelo app: exclua-a por lá.'
      );
    }
    return (
      `Ela NÃO está no manifesto em uso, então o --undo dele não a alcança: rode com o manifesto da criação (--manifesto <arquivo>). ` +
      `Se ela foi criada à mão no app, tire "${NOME_DO_LOTE}" do início da observação dela (passa a ser só pulada) ou exclua-a pelo app.`
    );
  };
  let conferidas = 0;
  let incompletas = 0;

  for (const s of pre.situacoes) {
    if (s.situacao !== 'ja-existe') continue;
    for (const e of s.existentes) {
      if (!e.doLote) continue;
      conferidas++;
      const faltas: string[] = [];
      const criada = new RegExp(`^Demanda ${e.id} criada\\b`);
      if (!comp.auditoriasDoLote.some(a => criada.test(String(a.descricao ?? '')))) faltas.push('registro de auditoria da criação');
      if (conta(comp.logisticas, e.id) === 0) faltas.push('logistic_allocations');
      if (conta(comp.blocos, e.id) === 0) faltas.push('logistic_blocks');
      if (conta(comp.medicoes, e.id) === 0) faltas.push('measurements');
      if (faltas.length > 0) {
        incompletas++;
        pre.erros.push(`${rotuloDaTurma(s.plano)}: ${e.id} existe mas está INCOMPLETA — falta ${faltas.join(', ')}. ${saida(e.id)}`);
      }
    }
  }
  if (conferidas > 0 && incompletas === 0) {
    pre.ok.push(`Completude: as ${conferidas} demanda(s) do lote que já existem têm auditoria, logística, blocos e medição`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 6. PORTAS
// ═══════════════════════════════════════════════════════════════════════════

/** Tudo o que existe no banco para uma demanda. */
export interface Gravado {
  demandas: any[];
  logisticas: any[];
  blocos: any[];
  medicoes: any[];
  /**
   * evidences da demanda. O app cria a linha VAZIA sozinho quando alguém clica
   * em "Visualizar" na tela Evidências — por isso o desfazer lê a linha em vez
   * de só contar: vazia não é "mexida"; com conteúdo, é.
   */
  evidencias: any[];
  /** audit_logs cuja descrição cita o id (o script confirma por limite de palavra). */
  auditorias: any[];
}

/** Tabelas que só ganham linha quando alguém MEXE na demanda depois de criada. */
export const TABELAS_DE_VINCULO = [
  'instructor_allocations',
  'companion_allocations',
  'resource_allocations',
  'demand_participants',
  'demand_documents',
  'agenda_items',
  'measurement_template_values',
] as const;

export interface PortasDeLeitura {
  carregarDados(): Promise<DadosDoPreVoo>;
  lerComplementos(demandIds: string[]): Promise<Complementos>;
  /** Leitura FRESCA das demandas da Vale de um treinamento (rechecagem antes de alocar número). */
  demandasDaVale(trainingId: string): Promise<LinhaDeDemanda[]>;
  lerGravado(demandId: string): Promise<Gravado>;
  /** Contagem de linhas por tabela de vínculo. */
  contarVinculos(demandId: string): Promise<Record<string, number>>;
}

export interface PortasDeEscrita {
  /** RPC allocate_demand_number — QUEIMA número; só no --apply. */
  alocarNumero(): Promise<{ id: string; number: number }>;
  inserirDemanda(linha: Record<string, any>): Promise<void>;
  registrarAuditoria(params: { modulo: string; acao: string; descricao: string; dadosAntes?: unknown; dadosDepois?: unknown }): Promise<void>;
  gravarLogistica(demandId: string, patch: Record<string, any>): Promise<void>;
  gravarBlocos(demandId: string, blocos: Array<Record<string, any>>): Promise<void>;
  garantirMedicao(demandId: string): Promise<void>;
  // ── só no --undo --apply ──
  /** Todas devolvem quantas linhas apagaram — 0 com linha existente = RLS barrou em silêncio. */
  apagarBlocos(demandId: string): Promise<number>;
  apagarEvidencias(demandId: string): Promise<number>;
  apagarMedicao(demandId: string): Promise<number>;
  apagarLogistica(demandId: string): Promise<number>;
  apagarDemanda(demandId: string): Promise<number>;
  /** Marca os registros de auditoria da demanda como "demanda excluída"; devolve quantos marcou. */
  marcarAuditoriaExcluida(demandId: string): Promise<number>;
}

export interface Ambiente {
  log(linha: string): void;
  pausar(ms: number): Promise<void>;
  /** Carimbo para o manifesto (metadado; não é horário de demanda). */
  agora(): string;
  salvarManifesto(m: Manifesto): void;
}

export async function executarPreVoo(
  leitura: PortasDeLeitura,
  gerarId: () => string = C.generateId,
  extra: ExtrasDoPreVoo = {}
): Promise<ResultadoPreVoo> {
  const dados = await leitura.carregarDados();
  const pre = avaliarPreVoo(dados, gerarId, extra);
  const ids = pre.situacoes
    .filter(s => s.situacao === 'ja-existe')
    .flatMap(s => s.existentes.filter(e => e.doLote).map(e => e.id));
  if (ids.length > 0) {
    let comp: Complementos | null = null;
    try {
      comp = await leitura.lerComplementos(ids);
    } catch (e: any) {
      // Erro do pré-voo, não exceção solta: o relatório do dry-run sai inteiro e o --apply não começa.
      pre.erros.push(
        `Completude: não consegui ler logística, blocos, medição e auditoria das ${ids.length} demanda(s) do lote que já existem — ${mensagemDoErro(e)}. ` +
        'Sem isso não dá para saber se estão inteiras.'
      );
    }
    if (comp) avaliarCompletude(pre, comp, extra.registro);
  }
  await ensaiarReleitura(pre, dados, leitura);
  return pre;
}

/**
 * Ensaio da releitura: roda, numa demanda que JÁ existe, as mesmas consultas
 * que o --apply faz depois de criar cada demanda (e que o --undo faz antes de
 * apagar). Só leitura. Serve para o dry-run acusar coluna que não existe ou
 * leitura barrada ANTES de a primeira demanda ser criada — sem ele, isso só
 * apareceria na releitura da 1ª demanda, com ela já gravada.
 */
export async function ensaiarReleitura(pre: ResultadoPreVoo, dados: DadosDoPreVoo, leitura: PortasDeLeitura): Promise<void> {
  const comNumero = dados.demandas.filter(d => typeof d.number === 'number');
  const alvo = (comNumero.length > 0 ? comNumero : dados.demandas).reduce<LinhaDeDemanda | null>(
    (melhor, d) => (!melhor || Number(d.number ?? 0) > Number(melhor.number ?? 0) ? d : melhor),
    null
  );
  if (!alvo) {
    pre.ok.push('Releitura: não há demanda no banco para ensaiar as consultas de conferência (elas rodam pela 1ª vez depois da 1ª criação)');
    return;
  }
  try {
    const lido = await leitura.lerGravado(alvo.id);
    const vinculos = await leitura.contarVinculos(alvo.id);
    const faltando = TABELAS_DE_VINCULO.filter(t => typeof vinculos[t] !== 'number');
    if (faltando.length > 0) throw new Error(`a contagem não voltou para: ${faltando.join(', ')}`);
    if (lido.demandas.length !== 1) {
      pre.avisos.push(`Releitura (ensaio em ${alvo.id}): a consulta de demands devolveu ${lido.demandas.length} linha(s) para uma demanda que acabou de ser listada.`);
      return;
    }
    const logs = auditoriasDaDemanda(alvo.id, lido.auditorias).length;
    pre.ok.push(
      `Releitura: as consultas de conferência funcionam (ensaiadas em ${alvo.id}, só leitura — demands 1, logistic_allocations ${lido.logisticas.length}, ` +
      `logistic_blocks ${lido.blocos.length}, measurements ${lido.medicoes.length}, evidences ${lido.evidencias.length}, audit_logs ${logs}, ` +
      `${TABELAS_DE_VINCULO.length} tabelas de vínculo contadas)`
    );
    if (logs === 0) {
      pre.avisos.push(
        `Releitura (ensaio em ${alvo.id}): não li nenhum registro de auditoria dessa demanda. Pode ser demanda sem registro; ` +
        'mas, se for leitura de audit_logs barrada para o seu usuário, o --apply pararia na releitura da 1ª demanda, com ela já criada (e desfazível).'
      );
    }
  } catch (e: any) {
    pre.erros.push(
      `Releitura (ensaio em ${alvo.id}): as consultas que o --apply usa para conferir cada demanda criada falharam — ${mensagemDoErro(e)}. ` +
      'Sem elas nada seria conferível; corrija antes de aplicar.'
    );
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 7. MANIFESTO
// ═══════════════════════════════════════════════════════════════════════════

export const PASSOS = [
  'numero',
  'demands',
  'audit_logs',
  'logistic_allocations',
  'logistic_blocks',
  'measurements',
  'releitura',
] as const;
export type Passo = (typeof PASSOS)[number];

export interface EntradaDoManifesto {
  /** Posição da turma na lista (1..53). */
  n: number;
  sigla: Sigla;
  chave: string;
  inicio: string;
  fim: string;
  demandId: string;
  number: number;
  empresaNome: string;
  treinamentoNome: string;
  blocoIds: string[];
  /** A linha ENVIADA a `demands`. */
  linhaDemands: Record<string, any>;
  /**
   * A linha como o banco a DEVOLVEU na releitura, logo depois de criada. É
   * contra ela que o --undo decide se a demanda foi mexida: assim, se a
   * releitura acusou diferença (ex.: hora deslocada por fuso), a mesma
   * diferença não impede o desfazer. Ausente quando a criação parou antes da
   * releitura — aí o --undo compara com a linha enviada.
   */
  linhaLida?: Record<string, any> | null;
  /**
   * Logística, blocos e medição como o banco os devolveu na mesma releitura —
   * mesma ideia de `linhaLida`: o --undo compara banco × banco, para que um
   * default do banco que reprovou a releitura não trave também o desfazer.
   */
  retrato?: { logisticas: any[]; blocos: any[]; medicoes: any[] } | null;
  /** O dados_depois da auditoria (o sanitizedDemand do formulário, com id). */
  dadosDepois: Record<string, any>;
  descricaoAuditoria: string;
  passos: Record<Passo, boolean>;
  status: 'parcial' | 'ok' | 'desfeito';
  erro?: string;
  criadoEm: string;
  atualizadoEm: string;
  desfeitoEm?: string;
  /**
   * Depois de desfeita: a exclusão já está na auditoria? 'pendente' = a demanda
   * foi apagada mas o registro não foi gravado; o --undo seguinte tenta de novo.
   */
  auditoriaDoDesfazer?: 'pendente' | 'ok';
}

export interface Manifesto {
  lote: string;
  versao: 1;
  criadoEm: string;
  entradas: EntradaDoManifesto[];
}

export const novoManifesto = (agora: string): Manifesto => ({ lote: NOME_DO_LOTE, versao: 1, criadoEm: agora, entradas: [] });

/** Confere o formato do arquivo lido. Lança com mensagem clara. */
export function validarManifesto(obj: unknown): Manifesto {
  const m = obj as Manifesto;
  if (!m || typeof m !== 'object' || !Array.isArray(m.entradas)) throw new Error('arquivo não é um manifesto desta importação (falta "entradas")');
  if (m.lote !== NOME_DO_LOTE) throw new Error(`manifesto de outro lote: "${String(m.lote)}"`);
  if (m.versao !== 1) throw new Error(`versão de manifesto desconhecida: ${String(m.versao)}`);
  for (const e of m.entradas) {
    if (!e || typeof e.demandId !== 'string' || !/^DEM-\d+$/.test(e.demandId)) throw new Error('manifesto com entrada sem demandId válido');
    if (!e.linhaDemands || !e.dadosDepois || !Array.isArray(e.blocoIds)) throw new Error(`manifesto: entrada ${e.demandId} incompleta`);
  }
  return m;
}

export const entradasParciais = (m: Manifesto): EntradaDoManifesto[] => m.entradas.filter(e => e.status === 'parcial');

/**
 * O texto do arquivo → manifesto. Tira o BOM (o Bloco de Notas e o
 * `Out-File -Encoding utf8` do PowerShell 5.1 põem um) e diz o que fazer
 * quando o arquivo não abre: ele é o único rastro do que já foi criado.
 */
export function interpretarManifesto(texto: string): Manifesto {
  const limpo = texto.charCodeAt(0) === 0xfeff ? texto.slice(1) : texto;
  let obj: unknown;
  try {
    obj = JSON.parse(limpo);
  } catch (e: any) {
    throw new Error(
      `o arquivo não é um JSON inteiro (${e?.message ?? e}). Ele é o ÚNICO rastro do que já foi criado: não apague nem troque de arquivo — ` +
      'abra-o num editor, confira se está completo e salvo em UTF-8, e rode de novo'
    );
  }
  return validarManifesto(obj);
}

// ── trava: uma execução que grava por vez ───────────────────────────────────

/** Quem segura a trava. */
export interface DonoDaTrava {
  pid: number;
  desde: string;
  comando: string;
}

/** O arquivo de trava, visto pelo fluxo (a linha de comando liga ao disco; o smoke, a um disco de mentira). */
export interface PortasDaTrava {
  /** Cria o arquivo SÓ se ele não existir; se existir, lança erro com code 'EEXIST'. */
  criar(texto: string): void;
  /** O texto do arquivo, ou null se não existe. */
  ler(): string | null;
  apagar(): void;
  /** Existe processo com este pid neste computador? */
  pidVivo(pid: number): boolean;
}

export type ResultadoDaTrava =
  | { ok: true; /** Trava antiga, de processo que não existe mais, que foi assumida. */ assumida: DonoDaTrava | null }
  | { ok: false; /** null = o arquivo existe mas não deu para ler quem o criou. */ dono: DonoDaTrava | null };

function lerDono(texto: string | null): DonoDaTrava | null {
  if (!texto) return null;
  try {
    const o = JSON.parse(texto);
    return o && Number.isInteger(o.pid) && o.pid > 0 ? { pid: o.pid, desde: String(o.desde ?? ''), comando: String(o.comando ?? '') } : null;
  } catch {
    return null;
  }
}

/** Quem está gravando agora (null = ninguém: sem arquivo, arquivo ilegível ou processo que já morreu). */
export function quemSeguraATrava(p: PortasDaTrava): DonoDaTrava | null {
  const dono = lerDono(p.ler());
  return dono && p.pidVivo(dono.pid) ? dono : null;
}

/**
 * Pega a trava para um --apply (da importação ou do --undo). Duas execuções
 * gravando ao mesmo tempo duplicariam demandas e uma apagaria do manifesto as
 * entradas da outra — por isso a segunda NÃO começa. Trava de processo que não
 * existe mais (terminal fechado, queda de energia) é assumida.
 */
export function adquirirTrava(p: PortasDaTrava, eu: DonoDaTrava): ResultadoDaTrava {
  const texto = JSON.stringify(eu);
  const tentar = (): boolean => {
    try {
      p.criar(texto);
      return true;
    } catch (e: any) {
      if (e?.code === 'EEXIST') return false;
      throw e;
    }
  };
  if (tentar()) return { ok: true, assumida: null };
  const dono = lerDono(p.ler());
  if (!dono || p.pidVivo(dono.pid)) return { ok: false, dono };
  // O dono morreu sem liberar: a trava é assumida. Se outro processo a pegar neste instante, o `criar` falha e é ele quem segue.
  p.apagar();
  if (tentar()) return { ok: true, assumida: dono };
  return { ok: false, dono: lerDono(p.ler()) };
}

/** Solta a trava — só se ela ainda é deste processo. */
export function liberarTrava(p: PortasDaTrava, eu: DonoDaTrava): void {
  const dono = lerDono(p.ler());
  if (dono && dono.pid === eu.pid) p.apagar();
}

// ── gravador do manifesto ───────────────────────────────────────────────────

/** O arquivo do manifesto, visto pelo fluxo. */
export interface DiscoDoManifesto {
  /** O texto em disco, ou null se o arquivo não existe. */
  ler(): string | null;
  /** Grava o arquivo inteiro (temporário + troca). */
  gravar(texto: string): void;
}

/**
 * O gravador do manifesto. Antes de cada gravação confere que o arquivo em
 * disco ainda é o que ESTA execução leu ou gravou por último; se outro
 * processo (ou uma edição à mão) mexeu nele, PARA em vez de gravar por cima —
 * gravar por cima apagaria do rastro as demandas que o outro registrou.
 */
export function criarGravadorDeManifesto(
  disco: DiscoDoManifesto,
  textoInicial: string | null,
  esperar: (ms: number) => void
): (m: Manifesto) => void {
  let ultimo = textoInicial;
  return m => {
    const texto = JSON.stringify(m, null, 2);
    let jaTentou = false;
    gravarComNovasTentativas(() => {
      const noDisco = disco.ler();
      // Nova tentativa depois de um erro passageiro: a anterior pode ter chegado a trocar o arquivo antes de falhar.
      // (Na 1ª tentativa grava sempre, mesmo com o texto igual: é a prova de que o arquivo aceita escrita.)
      const jaGravado = jaTentou && noDisco === texto;
      if (!jaGravado) {
        if (noDisco !== ultimo) {
          throw new Error(
            'o manifesto em disco foi alterado por fora desta execução (outro terminal rodando? edição à mão?) — não gravo por cima, para não apagar o que o outro registrou'
          );
        }
        jaTentou = true;
        disco.gravar(texto);
      }
      ultimo = texto;
    }, esperar);
  };
}

/** Erros de arquivo que costumam passar sozinhos: outro programa (antivírus, indexador, backup) segurou o arquivo por um instante. */
export const ERROS_PASSAGEIROS_DE_ARQUIVO = ['EPERM', 'EBUSY', 'EACCES'];

/**
 * Roda `gravar`; se falhar com erro passageiro de arquivo, espera e tenta de
 * novo — no máximo `tentativas` vezes. Qualquer outro erro sobe na hora, e o
 * último erro passageiro sobe como veio. Síncrono de propósito: o passo
 * seguinte só começa com o manifesto no disco.
 */
export function gravarComNovasTentativas(gravar: () => void, esperar: (ms: number) => void, tentativas = 5): void {
  for (let tentativa = 1; ; tentativa++) {
    try {
      gravar();
      return;
    } catch (e: any) {
      const passageiro = ERROS_PASSAGEIROS_DE_ARQUIVO.includes(e?.code);
      if (!passageiro || tentativa >= tentativas) throw e;
      esperar(200 * tentativa);
    }
  }
}

const passosVazios = (): Record<Passo, boolean> => ({
  numero: false,
  demands: false,
  audit_logs: false,
  logistic_allocations: false,
  logistic_blocks: false,
  measurements: false,
  releitura: false,
});

/** "número FEITO · demands FEITO · audit_logs FALHOU · logistic_allocations não feito · …" */
export function descreverPassos(passos: Record<Passo, boolean>, falhou?: Passo): string {
  return PASSOS.map(p => `${p === 'numero' ? 'número' : p} ${passos[p] ? 'FEITO' : p === falhou ? 'FALHOU' : 'não feito'}`).join(' · ');
}

// ═══════════════════════════════════════════════════════════════════════════
// 8. RELEITURA — o que foi gravado é o que foi enviado?
// ═══════════════════════════════════════════════════════════════════════════

const j = (v: unknown) => JSON.stringify(v ?? null);
const igualSolto = (a: unknown, b: unknown) => j(a) === j(b);

/** JSON com as chaves em ordem — o banco devolve jsonb com as chaves reordenadas, então a comparação não pode depender da ordem. */
const ordenado = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(ordenado);
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return Object.fromEntries(Object.keys(o).sort().map(k => [k, ordenado(o[k])]));
  }
  return v;
};
/** Iguais como JSON, sem olhar a ordem das chaves (undefined some, como some ao gravar). */
export const mesmoJson = (a: unknown, b: unknown): boolean =>
  JSON.stringify(ordenado(JSON.parse(JSON.stringify(a ?? null)))) === JSON.stringify(ordenado(JSON.parse(JSON.stringify(b ?? null))));

export const mensagemDoErro = (e: any): string => {
  if (!e) return 'erro desconhecido';
  const partes = [e.message ?? String(e)];
  if (e.code) partes.push(`código ${e.code}`);
  if (e.details) partes.push(String(e.details));
  if (e.hint) partes.push(String(e.hint));
  return partes.join(' — ');
};

/** Linha de `demands` lida × linha enviada. Início e fim comparam por HORA DE PAREDE. */
export function compararLinhaDemands(enviada: Record<string, any>, lida: Record<string, any>): string[] {
  const difs: string[] = [];
  for (const k of Object.keys(enviada)) {
    const e = enviada[k];
    const l = lida[k];
    if (k === 'start_date' || k === 'end_date') {
      const parede = horaDeParede(l);
      if (parede !== e) difs.push(`demands.${k}: enviado "${e}", o banco devolveu "${l}" (o app mostraria "${parede}")`);
      continue;
    }
    if (!igualSolto(e, l)) difs.push(`demands.${k}: enviado ${j(e)}, no banco ${j(l)}`);
  }
  return difs;
}

function compararLogistica(g: { demandId: string; logisticaId: string; patchLogistica: Record<string, any> }, linhas: any[]): string[] {
  if (linhas.length !== 1) return [`logistic_allocations: esperada 1 linha, há ${linhas.length}`];
  const l = linhas[0];
  const difs: string[] = [];
  if (l.id !== g.logisticaId) difs.push(`logistic_allocations.id: esperado "${g.logisticaId}", no banco "${l.id}"`);
  for (const k of Object.keys(g.patchLogistica)) {
    const e = g.patchLogistica[k];
    const lido = k === 'start_date' || k === 'end_date' ? (l[k] == null ? null : String(l[k]).slice(0, 10)) : l[k];
    if (!igualSolto(e, lido)) difs.push(`logistic_allocations.${k}: enviado ${j(e)}, no banco ${j(l[k])}`);
  }
  for (const k of ['has_material', 'has_release_pdf', 'has_class_list_pdf']) {
    if (l[k]) difs.push(`logistic_allocations.${k}: esperado false, no banco ${j(l[k])}`);
  }
  return difs;
}

function compararBlocos(g: { demandId: string; blocos: Array<Record<string, any>> }, linhas: any[]): string[] {
  const difs: string[] = [];
  if (linhas.length !== g.blocos.length) difs.push(`logistic_blocks: esperadas ${g.blocos.length} linhas, há ${linhas.length}`);
  for (const b of g.blocos) {
    const l = linhas.find(x => x.id === b.id);
    if (!l) {
      difs.push(`logistic_blocks: a linha ${b.block_type} (${b.id}) não está no banco`);
      continue;
    }
    if (l.demand_id !== g.demandId) difs.push(`logistic_blocks ${b.block_type}.demand_id: no banco "${l.demand_id}"`);
    for (const k of Object.keys(b)) {
      if (!igualSolto(b[k], l[k])) difs.push(`logistic_blocks ${b.block_type}.${k}: enviado ${j(b[k])}, no banco ${j(l[k])}`);
    }
  }
  return difs;
}

function compararMedicao(g: { demandId: string; medicaoId: string }, linhas: any[]): string[] {
  if (linhas.length !== 1) return [`measurements: esperada 1 linha, há ${linhas.length}`];
  const m = linhas[0];
  const difs: string[] = [];
  if (m.id !== g.medicaoId) difs.push(`measurements.id: esperado "${g.medicaoId}", no banco "${m.id}"`);
  if (m.status !== 'NAO_INICIADA') difs.push(`measurements.status: esperado "NAO_INICIADA", no banco ${j(m.status)}`);
  if (!igualSolto(m.expenses, {})) difs.push(`measurements.expenses: esperado {}, no banco ${j(m.expenses)}`);
  if (!igualSolto(m.attachments, [])) difs.push(`measurements.attachments: esperado [], no banco ${j(m.attachments)}`);
  if (!igualSolto(m.other_expenses, [])) difs.push(`measurements.other_expenses: esperado [], no banco ${j(m.other_expenses)}`);
  return difs;
}

/** Só os registros de auditoria que citam EXATAMENTE este id (DEM-63 não casa DEM-631). */
export function auditoriasDaDemanda(demandId: string, logs: any[]): any[] {
  const idExato = new RegExp(`\\b${demandId}\\b`);
  return logs.filter(l => idExato.test(String(l?.descricao ?? '')));
}

/** Diferenças entre o que foi enviado e o que o banco devolveu (vazio = igual). */
export function conferirGravado(g: Gravacoes, lido: Gravado): string[] {
  const difs: string[] = [];

  if (lido.demandas.length !== 1) difs.push(`demands: esperada 1 linha com id ${g.demandId}, há ${lido.demandas.length}`);
  else difs.push(...compararLinhaDemands(g.linhaDemands, lido.demandas[0]));

  const logs = auditoriasDaDemanda(g.demandId, lido.auditorias);
  if (logs.length !== 1) {
    difs.push(`audit_logs: esperado 1 registro da demanda, há ${logs.length}`);
  } else {
    const a = logs[0];
    if (a.modulo !== g.auditoria.modulo || a.acao !== g.auditoria.acao) difs.push(`audit_logs: esperado ${g.auditoria.modulo}/${g.auditoria.acao}, no banco ${a.modulo}/${a.acao}`);
    if (a.descricao !== g.auditoria.descricao) difs.push(`audit_logs.descricao: enviado ${j(g.auditoria.descricao)}, no banco ${j(a.descricao)}`);
    if (!a.user_name || a.user_name === 'Usuário desconhecido') difs.push('audit_logs.user_name: o registro ficou sem o nome do usuário');
    // O "depois" da trilha é o retrato da demanda criada; a tela de auditoria o mostra.
    if (!('dados_depois' in a)) difs.push('audit_logs.dados_depois: a releitura não trouxe a coluna');
    else if (!mesmoJson(a.dados_depois, g.auditoria.dadosDepois)) {
      const enviado = (g.auditoria.dadosDepois ?? {}) as Record<string, unknown>;
      const lido = (a.dados_depois ?? {}) as Record<string, unknown>;
      const chaves = a.dados_depois && typeof a.dados_depois === 'object'
        ? [...new Set([...Object.keys(enviado), ...Object.keys(lido)])].filter(k => !mesmoJson(enviado[k], lido[k]))
        : [];
      difs.push(
        `audit_logs.dados_depois: o banco não devolveu o que foi enviado${chaves.length > 0 ? ` — difere em ${chaves.slice(0, 8).join(', ')}` : ` — no banco ${j(a.dados_depois).slice(0, 80)}`}`
      );
    }
  }

  difs.push(...compararLogistica(g, lido.logisticas));
  difs.push(...compararBlocos(g, lido.blocos));
  difs.push(...compararMedicao(g, lido.medicoes));
  return difs;
}

// ═══════════════════════════════════════════════════════════════════════════
// 9. APLICAR — uma demanda por vez, na ordem do formulário
// ═══════════════════════════════════════════════════════════════════════════

export interface Parada {
  n: number;
  rotulo: string;
  demandId: string | null;
  /** 'manifesto' = os passos do banco deram certo até ali; o que falhou foi gravar o arquivo. */
  passo: Passo | 'rechecagem' | 'manifesto';
  erro: string;
  passos: Record<Passo, boolean>;
  /** O manifesto EM DISCO registra esta demanda (ao menos como parcial)? */
  noManifesto: boolean;
  /** A última gravação do manifesto deu certo (o disco tem o estado final desta demanda)? */
  manifestoEmDia: boolean;
  /**
   * A demanda ficou INTEIRA no banco (todos os passos e a releitura); o que
   * falhou foi só a gravação final do manifesto. Não há o que desfazer.
   */
  completa: boolean;
}

export interface ResultadoAplicar {
  criadas: Array<{ n: number; demandId: string; number: number }>;
  puladas: Array<{ n: number; motivo: string }>;
  parou: Parada | null;
  /** Turmas que ficaram para a próxima execução (por causa do --limit). */
  restantes: number;
  /** Nem começou: o manifesto não pôde ser gravado ANTES da 1ª escrita no banco. */
  abortou: string | null;
}

export interface OpcoesDeAplicar {
  /** Só as turmas com situação "criar", na ordem da lista. */
  planos: PlanoDaTurma[];
  nomes: Nomes;
  /** Máximo de demandas a CRIAR nesta execução (null = todas). */
  limite: number | null;
  pausaMs: number;
  manifesto: Manifesto;
  leitura: PortasDeLeitura;
  escrita: PortasDeEscrita;
  amb: Ambiente;
}

/** O --apply pode começar? Decisão pura, usada pela linha de comando e exercitada no smoke. */
export type Prontidao =
  | { pode: false; motivo: 'erros-no-pre-voo'; erros: string[] }
  | { pode: false; motivo: 'demanda-pela-metade'; parciais: EntradaDoManifesto[] }
  | { pode: false; motivo: 'nada-a-criar' }
  | { pode: true; planos: PlanoDaTurma[] };

export function prontidaoParaAplicar(pre: ResultadoPreVoo, manifesto: Manifesto): Prontidao {
  if (pre.erros.length > 0) return { pode: false, motivo: 'erros-no-pre-voo', erros: pre.erros };
  const parciais = entradasParciais(manifesto);
  if (parciais.length > 0) return { pode: false, motivo: 'demanda-pela-metade', parciais };
  const planos = pre.situacoes.filter(s => s.situacao === 'criar').map(s => s.plano);
  if (planos.length === 0) return { pode: false, motivo: 'nada-a-criar' };
  return { pode: true, planos };
}

/** A gravação do manifesto falhou (os passos do banco, não). */
class FalhaDeManifesto extends Error {}

export async function aplicar(o: OpcoesDeAplicar): Promise<ResultadoAplicar> {
  const { planos, nomes, limite, pausaMs, manifesto, leitura, escrita, amb } = o;
  const res: ResultadoAplicar = { criadas: [], puladas: [], parou: null, restantes: 0, abortou: null };
  if (planos.length === 0) return res;

  // Prova de escrita: se o manifesto não pode ser gravado, nada vai para o banco.
  try {
    amb.salvarManifesto(manifesto);
  } catch (e: any) {
    res.abortou = `não consegui gravar o manifesto (${mensagemDoErro(e)})`;
    res.restantes = planos.length;
    return res;
  }

  for (let i = 0; i < planos.length; i++) {
    if (limite !== null && res.criadas.length >= limite) {
      res.restantes = planos.length - i;
      break;
    }

    // Pausa ENTRE criações: cada insert dispara recarga nos navegadores abertos.
    if (res.criadas.length > 0 && pausaMs > 0) await amb.pausar(pausaMs);

    const plano = planos[i];
    const rotulo = rotuloDaTurma(plano);
    const passos = passosVazios();
    let passo: Passo | 'rechecagem' = 'rechecagem';
    let entrada: EntradaDoManifesto | null = null;
    let noManifesto = false;
    let manifestoEmDia = true;

    /** Grava o manifesto; a falha sobe como FalhaDeManifesto, para não ser confundida com falha do passo. */
    const anotar = () => {
      if (entrada) entrada.atualizadoEm = amb.agora();
      try {
        amb.salvarManifesto(manifesto);
        noManifesto = true;
        manifestoEmDia = true;
      } catch (e: any) {
        manifestoEmDia = false;
        throw new FalhaDeManifesto(mensagemDoErro(e));
      }
    };

    try {
      // Rechecagem fresca: outra sessão (ou uma execução anterior) pode ter criado esta turma.
      const frescas = await leitura.demandasDaVale(plano.treinamento.id);
      const { iguais, conflitos } = procurarExistentes(plano.treinamento.id, plano.inicio, plano.fim, frescas);
      // Mesma regra do pré-voo: só trava o conflito no local do lote, e só se a turma ainda não tem a demanda dela.
      const conflitosAqui = conflitos.filter(c => !emOutroLocal(c.local));
      if (conflitosAqui.length > 0 && iguais.length === 0) {
        throw new Error(
          `apareceu demanda com o mesmo treinamento e início, mas outro fim: ${conflitosAqui.map(c => `${c.id} (fim ${c.fim})`).join(', ')}`
        );
      }
      if (iguais.length > 0) {
        const motivo = `já existe: ${iguais.map(e => e.id).join(', ')}`;
        res.puladas.push({ n: plano.turma.n, motivo });
        amb.log(`[${i + 1}/${planos.length}] ${rotulo} — PULADA (${motivo})`);
        continue;
      }

      // 1) número (sequence do banco)
      passo = 'numero';
      const { id, number } = await escrita.alocarNumero();
      passos.numero = true;

      const g = montarGravacoes(plano, id, number, nomes);
      const agora = amb.agora();
      entrada = {
        n: plano.turma.n,
        sigla: plano.turma.sigla,
        chave: plano.chave,
        inicio: plano.inicio,
        fim: plano.fim,
        demandId: id,
        number,
        empresaNome: nomes.empresa(EMPRESA_ID),
        treinamentoNome: nomes.treinamento(plano.treinamento.id),
        blocoIds: plano.blocoIds,
        linhaDemands: g.linhaDemands,
        dadosDepois: g.dadosDepois,
        descricaoAuditoria: g.auditoria.descricao,
        passos,
        status: 'parcial',
        criadoEm: agora,
        atualizadoEm: agora,
      };

      // A entrada vai para o disco ANTES do insert: se o processo morrer com o
      // insert em voo, o manifesto já aponta para a demanda e o --undo a alcança.
      manifesto.entradas.push(entrada);
      anotar();

      // 2) demands
      passo = 'demands';
      await escrita.inserirDemanda(g.linhaDemands);
      passos.demands = true;
      anotar();

      // 3) audit_logs
      passo = 'audit_logs';
      await escrita.registrarAuditoria(g.auditoria);
      passos.audit_logs = true;
      anotar();

      // 4) logistic_allocations
      passo = 'logistic_allocations';
      await escrita.gravarLogistica(id, g.patchLogistica);
      passos.logistic_allocations = true;
      anotar();

      // 5) logistic_blocks
      passo = 'logistic_blocks';
      await escrita.gravarBlocos(id, g.blocos);
      passos.logistic_blocks = true;
      anotar();

      // 6) measurements
      passo = 'measurements';
      await escrita.garantirMedicao(id);
      passos.measurements = true;
      anotar();

      // 7) releitura
      passo = 'releitura';
      const lido = await leitura.lerGravado(id);
      // Cópias: o manifesto guarda o retrato do momento, não uma referência viva.
      const copia = <T>(v: T): T => JSON.parse(JSON.stringify(v));
      entrada.linhaLida = lido.demandas[0] ? copia(lido.demandas[0]) : null;
      entrada.retrato = copia({ logisticas: lido.logisticas, blocos: lido.blocos, medicoes: lido.medicoes });
      const difs = conferirGravado(g, lido);
      if (difs.length > 0) throw new Error(`o banco não devolveu o que foi enviado:\n      - ${difs.join('\n      - ')}`);
      passos.releitura = true;
      entrada.status = 'ok';
      anotar();

      res.criadas.push({ n: plano.turma.n, demandId: id, number });
      amb.log(`[${i + 1}/${planos.length}] ${rotulo} — CRIADA ${id}: ${descreverPassos(passos)}`);
    } catch (e: any) {
      const doManifesto = e instanceof FalhaDeManifesto;
      const erro = doManifesto
        ? `não consegui gravar o manifesto depois do passo "${passo === 'numero' ? 'número' : passo}" (${e.message}) — o passo em si deu certo`
        : mensagemDoErro(e);
      // Só a gravação FINAL falhou: a demanda está inteira e já conta como criada.
      // A entrada segue "ok", sem erro anotado — não há nada a desfazer.
      const completa = entrada?.status === 'ok';
      if (entrada && completa) res.criadas.push({ n: plano.turma.n, demandId: entrada.demandId, number: entrada.number });
      if (entrada) {
        if (!completa) entrada.erro = doManifesto ? `manifesto: ${erro}` : `${passo}: ${erro}`;
        entrada.atualizadoEm = amb.agora();
        try {
          amb.salvarManifesto(manifesto);
          noManifesto = true;
          manifestoEmDia = true;
        } catch (e2: any) {
          manifestoEmDia = false;
          amb.log(`ATENÇÃO: não consegui gravar o manifesto (${mensagemDoErro(e2)}). Anote à mão: ${entrada.demandId}.`);
        }
      }
      res.parou = {
        n: plano.turma.n,
        rotulo,
        demandId: entrada?.demandId ?? null,
        passo: doManifesto ? 'manifesto' : passo,
        erro,
        passos,
        noManifesto,
        manifestoEmDia,
        completa,
      };
      res.restantes = planos.length - i - (passos.demands ? 1 : 0);
      return res;
    }
  }

  return res;
}

// ═══════════════════════════════════════════════════════════════════════════
// 10. DESFAZER
// ═══════════════════════════════════════════════════════════════════════════

/** Chaves que a releitura confere em measurements (as mesmas de compararMedicao). */
const CHAVES_DA_MEDICAO = ['id', 'status', 'expenses', 'attachments', 'other_expenses'];
/** Além das chaves do patch enviado (as mesmas de compararLogistica). */
const CHAVES_FIXAS_DA_LOGISTICA = ['id', 'has_material', 'has_release_pdf', 'has_class_list_pdf'];

/** Banco × banco: o que mudou, nas chaves conferidas, entre o retrato da criação e agora. */
function compararComRetrato(tabela: string, antes: any[], agora: any[], chaves: string[]): string[] {
  const difs: string[] = [];
  if (antes.length !== agora.length) difs.push(`${tabela}: esperadas ${antes.length} linhas, há ${agora.length}`);
  for (const a of antes) {
    const l = agora.find(x => x.id === a.id);
    if (!l) {
      difs.push(`${tabela}: a linha ${a.id} não está no banco`);
      continue;
    }
    for (const k of chaves) {
      if (!igualSolto(a[k], l[k])) difs.push(`${tabela}.${k}: na importação ${j(a[k])}, agora ${j(l[k])}`);
    }
  }
  return difs;
}

/**
 * O que a linha de evidences tem além do que o app grava sozinho ao abrir a
 * demanda na tela Evidências (status PENDENTE, listas vazias, anotação vazia).
 * Vazio = é a linha vazia, que o desfazer pode apagar junto.
 */
export function conteudoDaEvidencia(linhas: any[]): string[] {
  if (linhas.length === 0) return [];
  if (linhas.length > 1) return [`há ${linhas.length} linhas em evidences`];
  const e = linhas[0];
  const vazia = (v: unknown) => v == null || (Array.isArray(v) && v.length === 0);
  const tem: string[] = [];
  if (!vazia(e.attendance_list)) tem.push('lista de presença');
  if (!vazia(e.certificates)) tem.push('certificado');
  if (!vazia(e.photos)) tem.push('foto');
  if (String(e.notes ?? '').trim() !== '') tem.push('anotação');
  if (e.status != null && e.status !== 'PENDENTE') tem.push(`status ${j(e.status)}`);
  return tem;
}

/** A trilha tem o registro "Demanda <id> excluída" (do app ou de um desfazer anterior)? */
export function temRegistroDeExclusao(demandId: string, logs: any[]): boolean {
  const excluida = new RegExp(`^Demanda ${demandId} excluída(\\s|$)`);
  return auditoriasDaDemanda(demandId, logs).some(a => a.acao === 'Cancelar' && excluida.test(String(a.descricao ?? '')));
}

/**
 * Por que NÃO apagar esta demanda (vazio = pode apagar).
 * `agora`: quando vem, aplica também a guarda do app que não deixa excluir
 * demanda CONCLUÍDA — só para entrada "ok"; a que parou no meio da criação
 * (parcial) pode sempre ser limpa.
 */
export function motivosParaNaoDesfazer(
  entrada: EntradaDoManifesto,
  lido: Gravado,
  vinculos: Record<string, number>,
  agora?: Date
): string[] {
  const motivos: string[] = [];
  const id = entrada.demandId;
  const existe = lido.demandas.length > 0;

  if (lido.demandas.length > 1) motivos.push(`há ${lido.demandas.length} linhas em demands com este id`);
  if (existe) {
    const atual = lido.demandas[0];
    const antes = entrada.linhaLida;
    // Com a linha relida na criação em mãos, a comparação é banco × banco, nas
    // colunas que o script enviou. Sem ela, é enviado × banco.
    const difs = antes
      ? Object.keys(entrada.linhaDemands)
          .filter(k => !igualSolto(antes[k], atual[k]))
          .map(k => `demands.${k}: na importação ${j(antes[k])}, agora ${j(atual[k])}`)
      : compararLinhaDemands(entrada.linhaDemands, atual);
    for (const d of difs) motivos.push(`demanda alterada depois da importação — ${d}`);

    // A mesma guarda do botão Excluir do app (handleDeleteDemand): concluída não se exclui.
    // O botão lê o horário CRU do banco; o formulário, a hora de parede. Basta uma das leituras dar CONCLUÍDA.
    if (agora && entrada.status === 'ok') {
      const fim = horaDeParede(atual.end_date);
      const concluida = concluidaNoApp(
        {
          inicios: [String(atual.start_date ?? ''), horaDeParede(atual.start_date)],
          fins: [String(atual.end_date ?? ''), fim],
          instructorId: atual.instructor_id,
          cancelada: atual.status === 'CANCELADA',
          trainingLocal: atual.training_local,
          modality: atual.modality,
        },
        agora
      );
      if (concluida) {
        motivos.push(`o app não deixa excluir demanda CONCLUÍDA, e esta já terminou (fim em ${fim}) — o desfazer segue a mesma regra`);
      }
    }
  }

  for (const t of TABELAS_DE_VINCULO) {
    const n = vinculos[t];
    if (n === undefined) motivos.push(`não consegui contar ${t}`);
    else if (n > 0) motivos.push(`tem ${n} linha(s) em ${t}`);
  }
  const evidencia = conteudoDaEvidencia(lido.evidencias);
  if (evidencia.length > 0) motivos.push(`tem evidência lançada — ${evidencia.join(', ')}`);

  // Com o retrato da criação em mãos, logística, blocos e medição também são
  // comparados banco × banco; sem ele (criação parada antes da releitura), com
  // o que foi enviado.
  // Só enquanto a demanda EXISTE: se ela já foi excluída no app, o que sobrou
  // (o app não apaga logistic_blocks) é linha órfã — editada ou não, não é
  // trabalho de ninguém a proteger, e recusar aqui fecharia a única saída para
  // recriar a turma.
  const retrato = entrada.retrato ?? null;
  if (existe && lido.medicoes.length > 0) {
    const difs = retrato
      ? compararComRetrato('measurements', retrato.medicoes, lido.medicoes, CHAVES_DA_MEDICAO)
      : compararMedicao({ demandId: id, medicaoId: `MEA-${id}` }, lido.medicoes);
    for (const d of difs) motivos.push(`medição mexida — ${d}`);
  }
  if (existe && lido.logisticas.length > 0) {
    const patch = C.montarPatchLogistica(entrada.dadosDepois);
    const difs = retrato
      ? compararComRetrato('logistic_allocations', retrato.logisticas, lido.logisticas, [...CHAVES_FIXAS_DA_LOGISTICA, ...Object.keys(patch)])
      : compararLogistica({ demandId: id, logisticaId: `LOG-${id}`, patchLogistica: patch }, lido.logisticas);
    for (const d of difs) motivos.push(`logística mexida — ${d}`);
  }
  if (existe && lido.blocos.length > 0) {
    const blocos = C.montarLinhasDeBloco(entrada.dadosDepois, entrada.dadosDepois);
    const chaves = ['demand_id', ...new Set(blocos.flatMap(b => Object.keys(b)))];
    const difs = retrato
      ? compararComRetrato('logistic_blocks', retrato.blocos, lido.blocos, chaves)
      : compararBlocos({ demandId: id, blocos }, lido.blocos);
    for (const d of difs) motivos.push(`blocos de logística mexidos — ${d}`);
  }

  // Com a demanda no banco, qualquer registro de auditoria além do "Criar" do lote é sinal de mexida.
  if (existe) {
    const outros = auditoriasDaDemanda(id, lido.auditorias).filter(
      a => !(a.acao === 'Criar' && a.descricao === entrada.descricaoAuditoria)
    );
    if (outros.length > 0) {
      motivos.push(`há ${outros.length} outro(s) registro(s) de auditoria desta demanda (${outros.map(a => a.acao).join(', ')}) — alguém mexeu nela`);
    }
  }
  return motivos;
}

/** As entradas que um `--demanda DEM-1,DEM-2` alcança, e os ids que o manifesto não tem. */
export function selecionarEntradas(manifesto: Manifesto, ids: string[] | null): { entradas: EntradaDoManifesto[]; desconhecidas: string[] } {
  if (!ids) return { entradas: [...manifesto.entradas], desconhecidas: [] };
  const pedidas = new Set(ids);
  return {
    entradas: manifesto.entradas.filter(e => pedidas.has(e.demandId)),
    desconhecidas: ids.filter(id => !manifesto.entradas.some(e => e.demandId === id)),
  };
}

export interface ResultadoDesfazer {
  simulacao: boolean;
  desfeitas: string[];
  /** Já não havia nada no banco. */
  ausentes: string[];
  recusadas: Array<{ demandId: string; motivos: string[] }>;
  jaDesfeitas: string[];
  avisos: string[];
  /**
   * `apagada`: a linha de demands desta entrada já não está no banco (apagada
   * nesta execução, ou já não existia) — importa quando o que falhou foi só o
   * manifesto ou a auditoria.
   */
  parou: { demandId: string; passo: string; erro: string; feitos: string[]; apagada: boolean } | null;
  /** Nem começou: o manifesto não pôde ser gravado ANTES da 1ª exclusão. */
  abortou: string | null;
}

export interface OpcoesDeDesfazer {
  manifesto: Manifesto;
  /** false = só simula (leitura). true = apaga. */
  executar: boolean;
  /** Só estas demandas (`--demanda`). null/ausente = todas as do manifesto. */
  somente?: string[] | null;
  leitura: PortasDeLeitura;
  escrita: PortasDeEscrita;
  amb: Ambiente;
}

/**
 * Desfaz o que o manifesto registra (ou só as demandas pedidas), da última
 * para a primeira. Recusa demanda mexida (e segue para as outras). Ordem:
 * evidência vazia, se houver → blocos → medição → logística → demanda; depois
 * fecha a auditoria como o app: marca a trilha que existia como "demanda
 * excluída" e registra a exclusão.
 */
export async function desfazer(o: OpcoesDeDesfazer): Promise<ResultadoDesfazer> {
  const { manifesto, executar, leitura, escrita, amb } = o;
  const res: ResultadoDesfazer = {
    simulacao: !executar,
    desfeitas: [],
    ausentes: [],
    recusadas: [],
    jaDesfeitas: [],
    avisos: [],
    parou: null,
    abortou: null,
  };
  const agora = new Date(amb.agora());
  const alcance = selecionarEntradas(manifesto, o.somente ?? null).entradas;

  /** Grava o manifesto; a falha sobe como FalhaDeManifesto, para não ser confundida com falha do passo. */
  const anotar = () => {
    try {
      amb.salvarManifesto(manifesto);
    } catch (e: any) {
      throw new FalhaDeManifesto(mensagemDoErro(e));
    }
  };

  // Prova de escrita, como no --apply: sem poder gravar o manifesto, nada é apagado.
  const haTrabalho = alcance.some(e => e.status !== 'desfeito' || e.auditoriaDoDesfazer === 'pendente');
  if (executar && haTrabalho) {
    try {
      amb.salvarManifesto(manifesto);
    } catch (e: any) {
      res.abortou = `não consegui gravar o manifesto (${mensagemDoErro(e)})`;
      return res;
    }
  }

  /** Quantas linhas o DELETE apagou × quantas tinham sido lidas. */
  const conferirApagadas = (n: number, esperado: number) => {
    if (!Number.isInteger(n)) throw new Error('a exclusão não devolveu quantas linhas apagou — sem isso não dá para conferir');
    if (n < esperado) throw new Error(`apagou ${n} de ${esperado} linha(s) — o banco barrou a exclusão (permissão/RLS)?`);
    if (n > esperado) throw new Error(`apagou ${n} linha(s), mas tinham sido lidas ${esperado} — alguém mexeu na demanda durante o desfazer`);
  };

  /**
   * Fecha a trilha de uma demanda já apagada. Na ordem que deixa o banco como
   * o app deixa: 1º marca os registros que já existiam; 2º registra a exclusão
   * (que fica SEM a marca, como a do app). Falha na marca é só aviso — o app
   * também não a confere; falha no registro PARA, e a entrada fica com a
   * auditoria "pendente" para o --undo seguinte tentar de novo.
   */
  const fecharAuditoria = async (entrada: EntradaDoManifesto, logsAntes: any[]) => {
    const id = entrada.demandId;
    const esperadas = auditoriasDaDemanda(id, logsAntes).length;
    try {
      const marcadas = await escrita.marcarAuditoriaExcluida(id);
      if (marcadas < esperadas) {
        res.avisos.push(
          `${id}: só ${marcadas} de ${esperadas} registro(s) de auditoria ficaram marcados como "demanda excluída" — ` +
          'o banco deixa este usuário atualizar audit_logs? A trilha segue aparecendo como de demanda viva.'
        );
      }
    } catch (e: any) {
      res.avisos.push(`${id}: apagada, mas não consegui marcar os registros de auditoria como "demanda excluída" (${mensagemDoErro(e)}).`);
    }
    const base = C.montarAuditoriaExcluir(entrada.dadosDepois, () => entrada.empresaNome, () => entrada.treinamentoNome);
    await escrita.registrarAuditoria({ ...base, descricao: `${base.descricao}${SUFIXO_AUDITORIA_DESFAZER}` });
    entrada.auditoriaDoDesfazer = 'ok';
    entrada.atualizadoEm = amb.agora();
    anotar();
  };

  for (const entrada of [...alcance].reverse()) {
    const id = entrada.demandId;
    const feitos: string[] = [];
    let passo = 'leitura';
    /** A linha de demands desta entrada já não está no banco? */
    let apagada = entrada.status === 'desfeito';

    try {
      if (entrada.status === 'desfeito') {
        res.jaDesfeitas.push(id);
        // A demanda foi apagada numa execução anterior, mas a exclusão não chegou à auditoria.
        if (entrada.auditoriaDoDesfazer === 'pendente') {
          const lido = await leitura.lerGravado(id);
          if (temRegistroDeExclusao(id, lido.auditorias)) {
            if (executar) {
              entrada.auditoriaDoDesfazer = 'ok';
              entrada.atualizadoEm = amb.agora();
              anotar();
            }
          } else if (!executar) {
            amb.log(`${id} — já desfeita; falta o registro da exclusão na auditoria (seria gravado)`);
          } else {
            passo = 'audit_logs';
            await fecharAuditoria(entrada, lido.auditorias);
            amb.log(`${id} — já desfeita; o registro da exclusão que faltava foi gravado na auditoria`);
          }
        }
        continue;
      }

      const lido = await leitura.lerGravado(id);
      const vinculos = await leitura.contarVinculos(id);
      const motivos = motivosParaNaoDesfazer(entrada, lido, vinculos, agora);
      if (motivos.length > 0) {
        res.recusadas.push({ demandId: id, motivos });
        amb.log(`${id} — RECUSADA: ${motivos.join('; ')}`);
        continue;
      }

      const existe = lido.demandas.length === 1;
      apagada = !existe;
      const sobras = lido.evidencias.length + lido.blocos.length + lido.medicoes.length + lido.logisticas.length;
      const oQue = [
        lido.evidencias.length > 0 ? `${lido.evidencias.length} evidência vazia` : '',
        `${lido.blocos.length} bloco(s)`,
        `${lido.medicoes.length} medição`,
        `${lido.logisticas.length} logística`,
        `${lido.demandas.length} demanda`,
      ].filter(Boolean).join(', ');
      const ordem = `${lido.evidencias.length > 0 ? 'evidência vazia → ' : ''}blocos → medição → logística → demanda`;

      // O "Criar" do lote está na trilha e a exclusão não: a auditoria precisa ser fechada.
      const logs = auditoriasDaDemanda(id, lido.auditorias);
      const criadaPeloLote = logs.some(a => a.acao === 'Criar' && a.descricao === entrada.descricaoAuditoria);
      const faltaExclusao = criadaPeloLote && !temRegistroDeExclusao(id, logs);

      if (!existe && sobras === 0) {
        res.ausentes.push(id);
        amb.log(
          `${id} — nada no banco (já não existe)` +
          (faltaExclusao ? `; a auditoria não tem o registro da exclusão — ${executar ? 'será gravado' : 'seria gravado'}` : '')
        );
        if (executar) {
          entrada.status = 'desfeito';
          entrada.desfeitoEm = amb.agora();
          entrada.atualizadoEm = entrada.desfeitoEm;
          entrada.auditoriaDoDesfazer = faltaExclusao ? 'pendente' : 'ok';
          anotar();
          if (faltaExclusao) {
            passo = 'audit_logs';
            await fecharAuditoria(entrada, logs);
          }
        }
        continue;
      }

      // A demanda já tinha sido excluída no app, que não apaga os blocos de logística: o que sobrou é linha órfã.
      if (!existe) {
        res.avisos.push(
          `${id}: a demanda já não existe no banco (excluída no app), mas sobraram linhas dela (${oQue.replace(/, 0 demanda$/, '')}) — ` +
          `órfãs, que o app não mostra em lugar nenhum. ${executar ? 'Foram apagadas' : 'Seriam apagadas'}, mesmo se editadas antes da exclusão.`
        );
      }

      if (!executar) {
        res.desfeitas.push(id);
        amb.log(`${id} — seria apagada (${oQue}), nesta ordem: ${ordem}`);
        continue;
      }

      // Cada exclusão é CONFERIDA antes de seguir: se uma não apagar, as seguintes (e a demanda) ficam como estão.
      // 0) a evidência vazia que o app cria sozinho ao abrir a demanda na tela Evidências
      if (lido.evidencias.length > 0) {
        passo = 'evidences';
        conferirApagadas(await escrita.apagarEvidencias(id), lido.evidencias.length);
        feitos.push('evidences');
      }

      // 1) blocos
      passo = 'logistic_blocks';
      if (lido.blocos.length > 0) {
        conferirApagadas(await escrita.apagarBlocos(id), lido.blocos.length);
        feitos.push('logistic_blocks');
      }

      // 2) medição
      passo = 'measurements';
      if (lido.medicoes.length > 0) {
        conferirApagadas(await escrita.apagarMedicao(id), lido.medicoes.length);
        feitos.push('measurements');
      }

      // 3) logística
      passo = 'logistic_allocations';
      if (lido.logisticas.length > 0) {
        conferirApagadas(await escrita.apagarLogistica(id), lido.logisticas.length);
        feitos.push('logistic_allocations');
      }

      // 4) demanda
      passo = 'demands';
      if (existe) {
        const n = await escrita.apagarDemanda(id);
        if (n !== 1) throw new Error(`apagou ${n} linha(s) de demands, esperado 1 — o banco barrou a exclusão (permissão/RLS)?`);
        apagada = true;
        feitos.push('demands');
      }

      // 5) nada pode ter sobrado
      passo = 'releitura';
      const depois = await leitura.lerGravado(id);
      const resto = [
        depois.demandas.length > 0 ? `${depois.demandas.length} em demands` : '',
        depois.logisticas.length > 0 ? `${depois.logisticas.length} em logistic_allocations` : '',
        depois.blocos.length > 0 ? `${depois.blocos.length} em logistic_blocks` : '',
        depois.medicoes.length > 0 ? `${depois.medicoes.length} em measurements` : '',
        depois.evidencias.length > 0 ? `${depois.evidencias.length} em evidences` : '',
      ].filter(Boolean);
      if (resto.length > 0) throw new Error(`sobrou no banco: ${resto.join(', ')}`);
      feitos.push('releitura');

      // A auditoria fica "pendente" no disco até o registro da exclusão ser gravado.
      const fechar = existe || faltaExclusao;
      entrada.status = 'desfeito';
      entrada.desfeitoEm = amb.agora();
      entrada.atualizadoEm = entrada.desfeitoEm;
      entrada.auditoriaDoDesfazer = fechar ? 'pendente' : 'ok';
      anotar();

      // 6) auditoria da exclusão, como o app
      if (fechar) {
        passo = 'audit_logs';
        await fecharAuditoria(entrada, logs);
        feitos.push('audit_logs');
      }

      res.desfeitas.push(id);
      amb.log(`${id} — APAGADA (${oQue})`);
    } catch (e: any) {
      const doManifesto = e instanceof FalhaDeManifesto;
      res.parou = {
        demandId: id,
        passo: doManifesto ? 'manifesto' : passo,
        erro: doManifesto ? `não consegui gravar o manifesto (${e.message})` : mensagemDoErro(e),
        feitos,
        apagada,
      };
      return res;
    }
  }

  return res;
}

// ═══════════════════════════════════════════════════════════════════════════
// 11. IMPRESSÃO DO DRY-RUN
// ═══════════════════════════════════════════════════════════════════════════

const ID_A_DEFINIR = 'DEM-<nº>';

const indentar = (texto: string, n: number) => texto.split('\n').map(l => ' '.repeat(n) + l).join('\n');
const json = (v: unknown) => JSON.stringify(v, null, 2);

/** As 5 gravações de uma turma, com o id ainda por definir (o dry-run não aloca número). */
export function gravacoesParaMostrar(plano: PlanoDaTurma, nomes: Nomes): Gravacoes {
  const g = montarGravacoes(plano, ID_A_DEFINIR, 0, nomes);
  g.linhaDemands = { ...g.linhaDemands, number: '<nº da sequence, alocado só no --apply>' };
  return g;
}

function descreverDuracao(d: Duracao | null): string {
  if (!d) return '?';
  return `${d.sessoes} ${d.viraODia ? 'noite(s)' : 'dia(s)'} x ${horas(d.minutosPorSessao)}`;
}

function descreverSituacao(s: SituacaoDaTurma): string {
  if (s.situacao === 'criar') return 'criar';
  if (s.situacao === 'ja-existe') return `já existe: ${s.existentes.map(e => `${e.id}${e.doLote ? '' : ' (fora do lote)'}`).join(', ')} — pular`;
  if (s.situacao === 'remarcada') return `já criada como ${s.doManifesto?.demandId}, hoje em ${s.doManifesto?.inicioAtual} → ${s.doManifesto?.fimAtual} — pular`;
  if (s.situacao === 'excluida') return `já criada como ${s.doManifesto?.demandId} e excluída no app — NÃO recriar`;
  if (s.situacao === 'conflito') return `CONFLITO com ${s.existentes.map(e => e.id).join(', ')}`;
  return 'INVÁLIDA';
}

export interface OpcoesDeImpressao {
  /** Mostra as 5 tabelas de TODAS as turmas a criar, não só da primeira. */
  verbose?: boolean;
  /** Texto do cabeçalho: de onde vieram os dados. */
  origem: string;
}

/** O veredito do pré-voo e a contagem por treinamento (usado no dry-run e antes do --apply). */
export function renderizarPreVoo(pre: ResultadoPreVoo): string[] {
  const L: string[] = [];
  L.push('');
  L.push('PRÉ-VOO');
  for (const l of pre.ok) L.push(`  [ok]    ${l}`);
  for (const l of pre.avisos) L.push(`  [aviso] ${l}`);
  for (const l of pre.erros) L.push(`  [ERRO]  ${l}`);

  L.push('');
  L.push('CONTAGEM POR TREINAMENTO');
  const soma = (f: (c: LinhaDeContagem) => number) => pre.contagem.reduce((a, c) => a + f(c), 0);
  // A coluna "excluídas" só aparece quando há turma criada pelo manifesto e excluída no app.
  const comExcluidas = soma(c => c.excluidas) > 0;
  const linha = (rotulo: string, esperado: number, noLote: number, jaExistem: number, aCriar: number, excluidas: number) =>
    `  ${rotulo.padEnd(7)} ${String(esperado).padStart(8)}   ${String(noLote).padStart(7)}   ` +
    `${String(jaExistem).padStart(10)}   ${String(aCriar).padStart(7)}${comExcluidas ? `   ${String(excluidas).padStart(9)}` : ''}`;
  L.push(`  sigla   esperado   no lote   já existem   a criar${comExcluidas ? '   excluídas' : ''}`);
  for (const c of pre.contagem) L.push(linha(c.sigla, c.esperado, c.noLote, c.jaExistem, c.aCriar, c.excluidas));
  L.push(linha('TOTAL', soma(c => c.esperado), soma(c => c.noLote), soma(c => c.jaExistem), soma(c => c.aCriar), soma(c => c.excluidas)));
  return L;
}

export function renderizarDryRun(pre: ResultadoPreVoo, o: OpcoesDeImpressao): string[] {
  const L: string[] = [];
  const aCriar = pre.situacoes.filter(s => s.situacao === 'criar');
  const jaExistem = pre.situacoes.filter(s => s.situacao === 'ja-existe' || s.situacao === 'remarcada');
  const excluidas = pre.situacoes.filter(s => s.situacao === 'excluida');

  L.push('='.repeat(78));
  L.push(`${NOME_DO_LOTE.toUpperCase()} — DRY-RUN`);
  L.push('Só leitura: nada foi gravado e nenhum número de demanda foi alocado.');
  L.push(`Dados: ${o.origem}`);
  L.push('='.repeat(78));

  L.push(...renderizarPreVoo(pre));

  L.push('');
  L.push('O QUE IRIA PARA AS 5 TABELAS');
  const n = aCriar.length;
  L.push(
    `  Linhas novas: demands ${n} · audit_logs ${n} · logistic_allocations ${n} · ` +
    `logistic_blocks ${n * 2} · measurements ${n}`
  );
  L.push('  Ordem em cada demanda: número (sequence) → demands → audit_logs → logistic_allocations → logistic_blocks → measurements → releitura');

  const mostrar = o.verbose ? aCriar : aCriar.slice(0, 1);
  if (n === 0) L.push('  (nenhuma turma a criar)');
  for (const s of mostrar) {
    const g = gravacoesParaMostrar(s.plano, pre.nomes);
    L.push('');
    L.push(`  ── ${rotuloDaTurma(s.plano)}${o.verbose ? '' : ' — exemplo completo; as demais mudam só nos campos da lista abaixo'}`);
    L.push('  1) demands — 1 linha');
    L.push(indentar(json(g.linhaDemands), 5));
    L.push('  2) audit_logs — 1 linha (módulo Demandas, ação Criar)');
    L.push(`     descricao: ${g.auditoria.descricao}`);
    L.push('     dados_depois:');
    L.push(indentar(json(g.auditoria.dadosDepois), 5));
    L.push(`  3) logistic_allocations — 1 linha (id ${g.logisticaId})`);
    L.push(indentar(json(g.patchLogistica), 5));
    L.push('  4) logistic_blocks — 2 linhas vazias (as do formulário recém-aberto)');
    L.push(indentar(json(g.blocos), 5));
    L.push(`  5) measurements — 1 linha (id ${g.medicaoId}), se ainda não existir`);
    L.push(indentar(json({ id: g.medicaoId, demand_id: g.demandId, status: 'NAO_INICIADA', expenses: {}, attachments: [], other_expenses: [] }), 5));
  }

  L.push('');
  L.push(`AS ${pre.situacoes.length} TURMAS`);
  L.push('   nº  sigla  início            fim               lista  app      duração          situação');
  for (const s of pre.situacoes) {
    const p = s.plano;
    L.push(
      `  ${String(p.turma.n).padStart(3)}  ${p.turma.sigla.padEnd(5)}  ${p.inicio}  ${p.fim}  ` +
      `${p.turma.periodo.padEnd(5)}  ${(p.noturna ? 'noturna' : 'diurna').padEnd(7)}  ${descreverDuracao(p.duracao).padEnd(15)}  ${descreverSituacao(s)}`
    );
  }
  if (aCriar.length > 0) {
    const g0 = gravacoesParaMostrar(aCriar[0].plano, pre.nomes);
    L.push('');
    L.push('  Campos iguais em todas as turmas a criar:');
    L.push(
      `    company_id ${g0.linhaDemands.company_id} · training_local "${g0.linhaDemands.training_local}" · corredor "${g0.linhaDemands.corredor}" · ` +
      `demand_state "${g0.linhaDemands.demand_state}" · region_id "${g0.linhaDemands.region_id}"`
    );
    L.push(
      `    modality ${g0.linhaDemands.modality} · date_mode ${g0.linhaDemands.date_mode} · status ${g0.linhaDemands.status} · tipo ${g0.linhaDemands.tipo} · ` +
      'instructor_id, client_demand_id (ID SAP), requester, matriculador: null'
    );
    L.push('  Campos que mudam por treinamento: training_id e observations');
    for (const sigla of SIGLAS) {
      const t = TREINAMENTOS[sigla];
      L.push(`    ${sigla.padEnd(5)} ${t.id}  "${observacaoDaTurma(t.acaoVes)}"`);
    }
  }

  L.push('');
  L.push('FORA DO LOTE (não entram; aguardam confirmação da Vale)');
  for (const f of FORA_DO_LOTE) {
    const prob = validarTurma(f, TREINAMENTOS[f.sigla].carga);
    L.push(`  ${f.sigla.padEnd(5)}  ${f.dataInicio}T${f.horaInicio} → ${f.dataFim}T${f.horaFim} — ${f.motivo}`);
    L.push(`         o script recusaria: ${prob.length > 0 ? prob.join('; ') : '(passaria na validação — revisar!)'}`);
  }

  L.push('');
  L.push('RESULTADO');
  if (pre.erros.length > 0) {
    L.push(`  ${pre.erros.length} erro(s) no pré-voo — o --apply ABORTARIA sem gravar nada.`);
  } else {
    L.push(`  Pré-voo sem erros${pre.avisos.length > 0 ? ` (${pre.avisos.length} aviso(s) acima)` : ''}.`);
    L.push(
      `  A criar: ${aCriar.length} · já existem (seriam puladas): ${jaExistem.length}` +
      (excluidas.length > 0 ? ` · excluídas no app (NÃO seriam recriadas): ${excluidas.length}` : '')
    );
  }
  return L;
}

// ═══════════════════════════════════════════════════════════════════════════
// 12. LINHA DE COMANDO — argumentos e guarda da chave (puros, para o smoke)
// ═══════════════════════════════════════════════════════════════════════════

export const PAUSA_PADRAO_SEG = 3;

export interface Args {
  apply: boolean;
  limit: number | null;
  pausaSeg: number;
  undo: string | null;
  /** `--demanda DEM-1,DEM-2` (só com --undo): desfaz só estas. null = todas as do manifesto. */
  demandas: string[] | null;
  manifesto: string | null;
  verbose: boolean;
  ajuda: boolean;
}

export function lerArgs(argv: string[]): Args | { erro: string } {
  const a: Args = { apply: false, limit: null, pausaSeg: PAUSA_PADRAO_SEG, undo: null, demandas: null, manifesto: null, verbose: false, ajuda: false };
  const fila = [...argv];
  let deuPausa = false;
  // Num script que grava em produção, "vale a última" não serve: --limit 1 --limit 5 criaria 5.
  const jaVeio = new Set<string>();
  const repetida = (flag: string): { erro: string } | null => {
    if (jaVeio.has(flag)) return { erro: `${flag} foi informada duas vezes.` };
    jaVeio.add(flag);
    return null;
  };

  const valorDe = (flag: string, embutido: string | undefined): string | { erro: string } => {
    // Valor vazio (`--manifesto=`, variável vazia no PowerShell) é erro: um caminho "" só falharia na hora de gravar.
    if (embutido !== undefined) return embutido.trim() === '' ? { erro: `${flag} precisa de um valor.` } : embutido;
    const v = fila.shift();
    if (v === undefined || v.startsWith('--') || v.trim() === '') return { erro: `${flag} precisa de um valor.` };
    return v;
  };

  while (fila.length > 0) {
    const bruto = fila.shift()!;
    const igual = bruto.startsWith('--') ? bruto.indexOf('=') : -1;
    const flag = igual > 0 ? bruto.slice(0, igual) : bruto;
    const embutido = igual > 0 ? bruto.slice(igual + 1) : undefined;

    if (flag === '--apply' || flag === '--verbose' || flag === '--help' || flag === '-h') {
      if (embutido !== undefined) return { erro: `${flag} não recebe valor.` };
      if (flag === '--apply') a.apply = true;
      else if (flag === '--verbose') a.verbose = true;
      else a.ajuda = true;
      continue;
    }
    if (flag === '--limit' || flag === '--pausa' || flag === '--undo' || flag === '--manifesto') {
      const r = repetida(flag);
      if (r) return r;
    }
    if (flag === '--limit') {
      const v = valorDe(flag, embutido);
      if (typeof v !== 'string') return v;
      if (!/^\d+$/.test(v) || Number(v) < 1) return { erro: `--limit precisa de um inteiro ≥ 1 (veio "${v}").` };
      a.limit = Number(v);
      continue;
    }
    if (flag === '--pausa') {
      const v = valorDe(flag, embutido);
      if (typeof v !== 'string') return v;
      const n = Number(v.replace(',', '.'));
      if (!/^\d+([.,]\d+)?$/.test(v) || !Number.isFinite(n)) return { erro: `--pausa precisa de um número de segundos ≥ 0 (veio "${v}").` };
      a.pausaSeg = n;
      deuPausa = true;
      continue;
    }
    if (flag === '--undo') {
      const v = valorDe(flag, embutido);
      if (typeof v !== 'string') return v;
      a.undo = v;
      continue;
    }
    if (flag === '--manifesto') {
      const v = valorDe(flag, embutido);
      if (typeof v !== 'string') return v;
      a.manifesto = v;
      continue;
    }
    if (flag === '--demanda') {
      const v = valorDe(flag, embutido);
      if (typeof v !== 'string') return v;
      const ids = v.split(',').map(s => s.trim().toUpperCase());
      const ruim = ids.find(id => !/^DEM-\d+$/.test(id));
      if (ruim !== undefined) return { erro: `--demanda precisa de ids no formato DEM-123, separados por vírgula (veio "${ruim}").` };
      a.demandas = [...new Set([...(a.demandas ?? []), ...ids])];
      continue;
    }
    return { erro: `Opção desconhecida: ${bruto}` };
  }

  if (a.demandas !== null && a.undo === null) return { erro: '--demanda só se aplica ao --undo.' };
  if (a.undo !== null) {
    if (a.limit !== null) return { erro: '--limit não se aplica ao --undo.' };
    if (a.manifesto !== null) return { erro: 'No --undo o manifesto é o próprio argumento do --undo; não use --manifesto.' };
    if (deuPausa) return { erro: '--pausa não se aplica ao --undo.' };
    if (a.verbose) return { erro: '--verbose não se aplica ao --undo.' };
  }
  return a;
}

/** A chave do .env é de serviço? (JWT com role service_role, ou chave secreta no formato novo) */
export function chaveEhDeServico(chave: string): boolean {
  const k = String(chave ?? '').trim();
  if (k.startsWith('sb_secret_')) return true;
  const partes = k.split('.');
  if (partes.length !== 3) return false;
  try {
    const payload = JSON.parse(Buffer.from(partes[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    return payload?.role === 'service_role';
  } catch {
    return false;
  }
}
