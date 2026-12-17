/**
 * TEMPLATES DE MEDIÇÃO — catálogo dos campos do app que uma coluna pode ler
 *
 * `SOURCE_FIELDS` é a lista fechada que a tela de mapeamento da Etapa 3 vai
 * oferecer: cada entrada tem rótulo e um getter sobre `TemplateRowInput`, a
 * linha já resolvida pelo dataset (datasets/medicaoVale.ts monta uma por
 * demanda). Um campo novo entra AQUI, com rótulo; template nenhum precisa
 * mudar.
 *
 * Os getters não calculam nada: recebem valores que o dataset já resolveu
 * pelo domínio (despesas reembolsáveis por `computePanelExpenseBreakdown`,
 * titulares por `resolveDemandInstructors`, status calculado, etc.).
 */
import type { CellValue } from '../types';

/** Uma linha de template, já resolvida pelo dataset. Só o que os getters leem. */
export interface TemplateRowInput {
  demandId: string;
  clientDemandId: string;
  companyName: string;
  trainingId: string;
  trainingName: string;
  /** Carga horária contratada (training.hours; interna: horas previstas). */
  cargaHoraria: number | null;
  /**
   * Modalidade do TREINAMENTO (não a da demanda), já canônica
   * (domain/modalityOptions). OPCIONAL de propósito: o campo entrou no
   * catálogo na Fase 1 dos modelos por empresa (18/09/2026), e quem monta a
   * linha (`datasets/medicaoVale.ts`) só passa a preenchê-lo na fase do
   * dataset. Enquanto isso, uma coluna mapeada para "Modalidade" resolve em
   * branco — e o smoke prende esse comportamento para ele não surpreender
   * ninguém depois.
   */
  modalidade?: string;
  local: string;
  corredor: string;
  uf: string;
  /** 'YYYY-MM-DD' do primeiro dia da demanda. */
  dataInicio: string;
  /**
   * 'YYYY-MM-DD' do último dia REAL — o mesmo dia pelo qual o filtro de
   * período escolhe a medição ("a turma entra no período em que termina").
   * Em dias específicos é o maior dia da lista, não o campo de data fim.
   */
  dataFim: string;
  /**
   * 'HH:mm' do primeiro dia, ou '' quando a demanda não tem horário gravado.
   * SEM fallback de propósito: a planilha do cliente recebe o horário, e um
   * 08:00 inventado seria dado falso. Vazio = célula amarela + aviso.
   */
  horarioInicio: string;
  /** 'HH:mm' do último dia, ou '' — mesma regra de `horarioInicio`. */
  horarioFim: string;
  nDias: number;
  statusCalculado: string;
  /** Nomes dos titulares, na ordem do rateio. */
  titulares: string[];
  /**
   * Despesas REEMBOLSÁVEIS nos quatro buckets do painel — `locomocao` INCLUI
   * combustível, como no painel — mais o recorte de Locomoção por card
   * (12/2026): `locomocaoSemCombustivel` (card Locomoção) e `combustivel`
   * (card Combustível), somados direto dos itens (nunca por subtração).
   */
  despesas: {
    locomocao: number;
    locomocaoSemCombustivel: number;
    combustivel: number;
    alimentacao: number;
    hospedagem: number;
    outros: number;
    total: number;
  };
  /**
   * Campos do catálogo cuja célula sai AMARELA nesta linha: a categoria tem
   * item que entra na medição do cliente sem valor (0/ausente), com valor
   * suspeito (3+ casas, negativo) ou ilegível — e `expenses.total` junto —,
   * ou `people.titulares` quando a turma exige titular e não tem (o Consultor
   * sai em branco e amarelo; online EAD não pinta). É aviso, não bloqueio: o
   * valor da célula não muda. Opcional (as fixtures antigas não têm; a parte
   * ONLINE da híbrida leva só o que não é despesa).
   */
  conferir?: SourceField[];
  medicaoStatus: string;
  temMedicao: boolean;
}

export type SourceField =
  | 'demand.id'
  | 'demand.clientDemandId'
  | 'demand.local'
  | 'demand.corredor'
  | 'demand.uf'
  | 'demand.dataInicio'
  | 'demand.dataFim'
  | 'demand.horarioInicio'
  | 'demand.horarioFim'
  | 'demand.nDias'
  | 'demand.cargaHoraria'
  | 'demand.statusCalculado'
  | 'company.name'
  | 'training.name'
  | 'training.modalidade'
  | 'people.titulares'
  | 'expenses.locomocao'
  | 'expenses.locomocaoSemCombustivel'
  | 'expenses.combustivel'
  | 'expenses.alimentacao'
  | 'expenses.hospedagem'
  | 'expenses.outros'
  | 'expenses.total'
  | 'measurement.status';

/**
 * Os grupos em que a TELA DE MAPEAMENTO oferece os campos. São rótulos de
 * negócio: quem configura um modelo procura por "Despesas", não pelo prefixo
 * `expenses.` da chave. Campo novo declara o grupo dele aqui — a tela não tem
 * lista própria, para não existirem duas verdades sobre onde cada campo mora.
 */
export type SourceFieldGroup = 'Demanda' | 'Cliente' | 'Treinamento' | 'Pessoas' | 'Despesas' | 'Medição';

/** Ordem em que os grupos aparecem na tela. */
export const SOURCE_FIELD_GROUPS: SourceFieldGroup[] = [
  'Demanda',
  'Cliente',
  'Treinamento',
  'Pessoas',
  'Despesas',
  'Medição',
];

export interface SourceFieldDef {
  label: string;
  grupo: SourceFieldGroup;
  get: (r: TemplateRowInput) => CellValue;
}

/** Separador dos titulares na mesma célula (demanda dividida por dias). */
export const TITULARES_SEPARATOR = ' / ';

export const SOURCE_FIELDS: Record<SourceField, SourceFieldDef> = {
  'demand.id': { label: 'Demanda (DEM-xxxx)', grupo: 'Demanda', get: r => r.demandId },
  'demand.clientDemandId': { label: 'ID SAP / Pedido Cliente', grupo: 'Demanda', get: r => r.clientDemandId || null },
  'demand.local': { label: 'Local do treinamento', grupo: 'Demanda', get: r => r.local },
  'demand.corredor': { label: 'Corredor', grupo: 'Demanda', get: r => r.corredor },
  'demand.uf': { label: 'UF', grupo: 'Demanda', get: r => r.uf },
  'demand.dataInicio': { label: 'Data de início', grupo: 'Demanda', get: r => r.dataInicio },
  'demand.dataFim': { label: 'Data de término', grupo: 'Demanda', get: r => r.dataFim },
  // Horário ausente sai como null (célula vazia), nunca como hora inventada.
  'demand.horarioInicio': { label: 'Horário de início', grupo: 'Demanda', get: r => r.horarioInicio || null },
  'demand.horarioFim': { label: 'Horário de término', grupo: 'Demanda', get: r => r.horarioFim || null },
  'demand.nDias': { label: 'Nº de dias', grupo: 'Demanda', get: r => r.nDias },
  'demand.cargaHoraria': { label: 'Carga horária', grupo: 'Treinamento', get: r => r.cargaHoraria },
  'demand.statusCalculado': { label: 'Status (calculado)', grupo: 'Demanda', get: r => r.statusCalculado },
  'company.name': { label: 'Empresa', grupo: 'Cliente', get: r => r.companyName },
  'training.name': { label: 'Treinamento', grupo: 'Treinamento', get: r => r.trainingName },
  'training.modalidade': { label: 'Modalidade', grupo: 'Treinamento', get: r => r.modalidade ?? null },
  // Sem titular (online EAD, ou turma que ainda não tem) sai como null: célula vazia, não texto vazio.
  'people.titulares': { label: 'Instrutor(es) titular(es)', grupo: 'Pessoas', get: r => r.titulares.join(TITULARES_SEPARATOR) || null },
  // Locomoção (12/2026): o campo de sempre continua INCLUINDO combustível —
  // nenhum modelo salvo muda de número. Quem quer separar usa os dois de baixo
  // (e o mapeamento avisa se "inclui" e "combustível" estiverem no mesmo modelo).
  'expenses.locomocao': { label: 'Despesa: locomoção, inclui combustível (reembolsável)', grupo: 'Despesas', get: r => r.despesas.locomocao },
  'expenses.locomocaoSemCombustivel': { label: 'Despesa: locomoção sem combustível (reembolsável)', grupo: 'Despesas', get: r => r.despesas.locomocaoSemCombustivel },
  'expenses.combustivel': { label: 'Despesa: combustível (reembolsável)', grupo: 'Despesas', get: r => r.despesas.combustivel },
  'expenses.alimentacao': { label: 'Despesa: alimentação (reembolsável)', grupo: 'Despesas', get: r => r.despesas.alimentacao },
  'expenses.hospedagem': { label: 'Despesa: hospedagem (reembolsável)', grupo: 'Despesas', get: r => r.despesas.hospedagem },
  'expenses.outros': { label: 'Despesa: outros (reembolsável)', grupo: 'Despesas', get: r => r.despesas.outros },
  'expenses.total': { label: 'Despesa: total reembolsável', grupo: 'Despesas', get: r => r.despesas.total },
  'measurement.status': { label: 'Status da medição', grupo: 'Medição', get: r => r.medicaoStatus },
};

export const isSourceField = (s: string): s is SourceField =>
  Object.prototype.hasOwnProperty.call(SOURCE_FIELDS, s);
