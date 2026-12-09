/**
 * IMPORTAÇÃO — lista Vale 2027 · CÓPIAS DAS PEÇAS DE CRIAÇÃO DO FORMULÁRIO
 *
 * A criação de uma demanda de cliente NÃO é uma função de serviço: está
 * dividida entre `addDemand` (useCallback dentro do AppProvider, App.tsx) e o
 * `handleSave` do formulário (components/Demands.tsx). Decisão do usuário
 * (opção B): o app fica intocado e este arquivo COPIA as peças que montam os
 * dados. Os serviços que gravam (allocateDemandId, insertDemand, logAction,
 * upsertLogisticByDemandId, upsertLogisticBlocks, ensureMeasurementForDemand)
 * NÃO são copiados — o script chama os do app.
 *
 * ⚠️ NÃO EDITE ESTAS FUNÇÕES PARA "MELHORAR" NADA. Elas têm de continuar
 * idênticas ao formulário, inclusive nos ramos que o lote não usa. Quem prende
 * isso é `npm run smoke:import-vale-2027`: ele recorta o trecho correspondente
 * do App.tsx / Demands.tsx, EXECUTA o código real do formulário e compara a
 * saída com a destas cópias. Se o formulário mudar, o smoke falha e diz qual
 * peça revisar.
 *
 * Sem React e sem Supabase: roda em Node e no smoke.
 */
import { requiresLogistics } from '../domain/modalityRules';
import { findLocationAssociation, type LocationAssociationLike } from '../domain/locationCorridor';
import { motivoLocalInvalido } from '../domain/demandLocalRules';
import {
  DEFAULT_START_TIME,
  DEFAULT_END_TIME,
  buildDemandDateTime,
  toDemandDateInput,
  toDemandTimeInput,
  toIsoFromDateTimeLocalSafe,
  toIsoFromDateInputSafe,
} from '../domain/demandDateTime';
import { formatDateTime } from '../components/demand-form/formatters';
import { MOCK_REGIONS } from '../constants';

/** O estado do formulário (`DemandFormState`): aberto, como no componente. */
export type FormDemand = Record<string, any>;

export interface RegiaoDoApp {
  id: string;
  name: string;
  status: string;
}

// ───────────────────────────────────────────────────────────────────────────
// CÓPIA — components/Demands.tsx · generateId
// ───────────────────────────────────────────────────────────────────────────

/** UUID v4 sem crypto.randomUUID() — a coluna id de logistic_blocks é uuid. */
export const generateId = (): string =>
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });

// ───────────────────────────────────────────────────────────────────────────
// CÓPIA — components/Demands.tsx · initialDemandState
// (o formulário de "Nova Demanda" abre com 1 bloco de locomoção e 1 de
// hospedagem vazios — é daí que nascem as 2 linhas de logistic_blocks)
// ───────────────────────────────────────────────────────────────────────────

export const initialDemandState = (gerarId: () => string = generateId): FormDemand => ({
  companyId: '',
  trainingId: '',
  regionId: '',
  trainingLocal: '',
  demandState: '',
  modality: 'PRESENCIAL',
  dateMode: 'CONTINUO' as const,
  specificDates: [] as any[],
  startDate: '',
  endDate: '',
  status: 'NOVA',
  transportType: null,
  rentalCompany: 'Localiza',
  carCategory: 'Grupo CE',
  accommodationType: null,
  hotelPayment: null,
  matriculador: '',
  rentalAgencyLocation: '',
  rentalLocator: '',
  logisticsHotel: null,
  logisticsTransport: null,
  observations: '',
  logisticasLocomocao: [{
    id: gerarId(),
    transportType: null,
    rentalCompany: 'Localiza',
    carCategory: 'Grupo CE',
    rentalAgencyLocation: '',
    rentalLocator: '',
  }],
  logisticasHospedagem: [{
    id: gerarId(),
    accommodationType: null,
    hotelPayment: null,
  }],
});

// ───────────────────────────────────────────────────────────────────────────
// CÓPIA — App.tsx · regions (useMemo)
// (com Supabase, a lista de regiões são os NOMES de operational_bases_items
// 'regioes', casados por nome com MOCK_REGIONS para achar o id)
// ───────────────────────────────────────────────────────────────────────────

export function regioesDoApp(regioesDaBase: string[], authMode: string = 'supabase'): RegiaoDoApp[] {
  if (authMode === 'supabase' && regioesDaBase.length > 0) {
    return regioesDaBase.map(
      name => MOCK_REGIONS.find(r => r.name === name) ?? { id: name, name, status: 'ATIVO' as const }
    );
  }
  return MOCK_REGIONS.filter(r => r.status === 'ATIVO');
}

// ───────────────────────────────────────────────────────────────────────────
// CÓPIA — App.tsx · mapTrainingFromDb / mapCompanyFromDb (só o que o
// formulário de demanda lê do cadastro)
// ───────────────────────────────────────────────────────────────────────────

export interface TreinamentoDoApp {
  id: string;
  name: string;
  hours: number;
  modality: string;
  status: string;
}

export const mapTrainingFromDb = (row: any): TreinamentoDoApp => ({
  id: row.id,
  name: row.name,
  hours: row.hours ?? 0,
  modality: row.modality ?? 'PRESENCIAL',
  status: row.status ?? 'ATIVO',
});

export interface EmpresaDoApp {
  id: string;
  name: string;
}

export const mapCompanyFromDb = (row: any): EmpresaDoApp => ({
  id: row.id,
  name: row.name || '',
});

// ───────────────────────────────────────────────────────────────────────────
// CÓPIA — components/Demands.tsx · select de Empresa e de Treinamento
// ───────────────────────────────────────────────────────────────────────────

/** onChange do select "Empresa / Cliente". */
export const aplicarEmpresa = (formDemand: FormDemand, companyId: string): FormDemand =>
  ({ ...formDemand, companyId });

/**
 * onChange do select "Treinamento" + o useEffect que força a modalidade do
 * treinamento: a modalidade da demanda NÃO é escolhida na tela, vem do cadastro.
 */
export function aplicarTreinamento(
  formDemand: FormDemand,
  trainingId: string,
  trainings: TreinamentoDoApp[]
): FormDemand {
  const t = trainings.find(t => t.id === trainingId);
  let next: FormDemand = { ...formDemand, trainingId, modality: t?.modality || formDemand.modality };

  // useEffect([formDemand.trainingId, trainings])
  if (next.trainingId) {
    const t2 = trainings.find(t => t.id === next.trainingId);
    if (t2?.modality && next.modality !== t2.modality) {
      next = { ...next, modality: t2.modality };
    }
  }
  return next;
}

// ───────────────────────────────────────────────────────────────────────────
// CÓPIA — components/Demands.tsx · handleTrainingLocalChange
// (Local → Corredor + Estado + Região)
// ───────────────────────────────────────────────────────────────────────────

export function aplicarLocal(
  prev: FormDemand,
  value: string,
  locationAssociations: Array<LocationAssociationLike & { regiao?: string; uf?: string }>,
  regions: RegiaoDoApp[]
): { form: FormDemand; autoFilled: Set<string> } {
  const isNA = value === 'N/A';
  const assoc = value && !isNA
    ? findLocationAssociation(value, locationAssociations)
    : null;
  const region = assoc ? regions.find(r => r.name === assoc.regiao) : null;

  const newAutoFilled = new Set<string>();

  const updates: FormDemand = { trainingLocal: value };
  if (isNA) {
    updates.corredor   = 'N/A';
    updates.demandState = 'N/A';
    updates.regionId   = '';
  } else if (assoc) {
    if (assoc.corredor) updates.corredor   = assoc.corredor;
    if (assoc.uf)       updates.demandState = assoc.uf;
    if (region)         updates.regionId   = region.id;
  }
  const form = { ...prev, ...updates };

  if (isNA) {
    newAutoFilled.add('na_locked');
  } else if (assoc) {
    if (assoc.corredor) newAutoFilled.add('corredor');
    if (assoc.uf)       newAutoFilled.add('demandState');
    if (region)         newAutoFilled.add('regionId');
  }
  return { form, autoFilled: newAutoFilled };
}

// ───────────────────────────────────────────────────────────────────────────
// CÓPIA — components/Demands.tsx · handleDateChange / handleTimeChange
// (data e hora são dois campos; o valor que vai para o banco é a string
// "YYYY-MM-DDTHH:mm", HORA DE PAREDE — nunca passa por Date)
// ───────────────────────────────────────────────────────────────────────────

type CampoDeData = 'startDate' | 'endDate';

const defaultTimeFor = (field: CampoDeData) =>
  field === 'startDate' ? DEFAULT_START_TIME : DEFAULT_END_TIME;

/** O usuário escolhe o DIA no campo de data. */
export function aplicarData(formDemand: FormDemand, field: CampoDeData, val: string): FormDemand {
  const time = toDemandTimeInput(formDemand[field] as any) || defaultTimeFor(field);
  return { ...formDemand, [field]: buildDemandDateTime(val, time, defaultTimeFor(field)) };
}

/** O usuário escolhe a HORA no campo de hora (sem dia escolhido, o formulário ignora). */
export function aplicarHora(formDemand: FormDemand, field: CampoDeData, val: string): FormDemand {
  const date = toDemandDateInput(formDemand[field] as any);
  if (!date) return formDemand;
  return { ...formDemand, [field]: buildDemandDateTime(date, val, defaultTimeFor(field)) };
}

/** onChange do campo "Observações". */
export const aplicarObservacoes = (formDemand: FormDemand, observations: string): FormDemand =>
  ({ ...formDemand, observations });

// ───────────────────────────────────────────────────────────────────────────
// CÓPIA — components/Demands.tsx · isFormValid + a guarda da Vale no handleSave
// ───────────────────────────────────────────────────────────────────────────

export function isFormValid(
  formDemand: FormDemand,
  localInvalido: string | null,
  isValeSelected: boolean
): boolean {
  const hasCompanyAndTraining = !!(formDemand.companyId && formDemand.trainingId);
  if (!hasCompanyAndTraining) return false;

  // Validação de datas depende do modo
  const isSpecific = formDemand.dateMode === 'DIAS_ESPECIFICOS';
  if (isSpecific) {
    // Precisa de ao menos 1 dia selecionado
    if (!Array.isArray(formDemand.specificDates) || formDemand.specificDates.length === 0) return false;
  } else {
    // Modo contínuo: precisa de startDate e endDate com horário
    if (!formDemand.startDate || !formDemand.endDate) return false;
    const hasStartTime = formDemand.startDate!.includes('T');
    const hasEndTime = formDemand.endDate!.includes('T');
    if (!hasStartTime || !hasEndTime) return false;
  }

  if (localInvalido && !isValeSelected) return false;
  if (!formDemand.demandState) return false;

  return true;
}

/**
 * O formulário deixaria salvar? `null` = sim; senão, o motivo.
 * Junta as duas barreiras do início do handleSave, na mesma ordem:
 *   if (isValeSelected && localInvalido) return;   // local da Vale
 *   if (!isFormValid) return;
 */
export function motivoQueOFormularioRecusa(formDemand: FormDemand, isValeSelected: boolean): string | null {
  const localInvalido = motivoLocalInvalido(formDemand.trainingLocal, formDemand.modality, isValeSelected);
  if (isValeSelected && localInvalido) return localInvalido;
  if (!isFormValid(formDemand, localInvalido, isValeSelected)) {
    return 'formulário incompleto: empresa, treinamento, início e fim com hora, local e estado são obrigatórios';
  }
  return null;
}

// ───────────────────────────────────────────────────────────────────────────
// CÓPIA — components/Demands.tsx · handleSave (datas derivadas + sanitizedDemand)
// ───────────────────────────────────────────────────────────────────────────

export const MSG_INICIO_MAIOR_QUE_FIM = 'A data de início não pode ser maior que a data de fim.';

export function montarSanitizedDemand(
  formDemand: FormDemand
): { ok: true; sanitizedDemand: FormDemand } | { ok: false; motivo: string } {
  // ✅ DIAS ESPECÍFICOS: derivar startDate/endDate como min/max antes de validar
  let derivedStart = formDemand.startDate || '';
  let derivedEnd = formDemand.endDate || '';
  const isSpecificMode = formDemand.dateMode === 'DIAS_ESPECIFICOS';

  if (isSpecificMode && Array.isArray(formDemand.specificDates) && formDemand.specificDates.length > 0) {
    const sorted = [...formDemand.specificDates].sort((a, b) => a.data.localeCompare(b.data));
    derivedStart = `${sorted[0].data}T${sorted[0].horarioInicio}`;
    derivedEnd = `${sorted[sorted.length - 1].data}T${sorted[sorted.length - 1].horarioFim}`;
  }

  // ✅ Validação de datas SEM timezone (datetime-local ordena corretamente)
  if (!isSpecificMode && derivedStart && derivedEnd) {
    if (String(derivedStart) > String(derivedEnd)) {
      return { ok: false, motivo: MSG_INICIO_MAIOR_QUE_FIM };
    }
  }

  // Deriva campos do bloco primário (index 0) para alimentar logistic_allocations (checklist)
  const primaryLoco = formDemand.logisticasLocomocao?.[0];
  const primaryHosp = formDemand.logisticasHospedagem?.[0];

  const sanitizedDemand: FormDemand = {
    ...formDemand,

    // ✅ dateMode e specificDates
    dateMode: formDemand.dateMode || 'CONTINUO',
    specificDates: isSpecificMode ? (formDemand.specificDates || []) : undefined,

    // ✅ startDate/endDate derivados (min/max) ou do form
    startDate: (derivedStart || ''),
    endDate: (derivedEnd || ''),

    // ✅ prática híbrida (se existir) também em ISO estável
    practiceStartDate: (formDemand.practiceStartDate || null),
    practiceEndDate: (formDemand.practiceEndDate || null),

    trainingLocal: formDemand.trainingLocal || '',
    regionId: formDemand.regionId || '',

    logisticsTransport:
      !requiresLogistics(formDemand.modality)
        ? 'NAO_NECESSARIO'
        : (formDemand.logisticsTransport ?? ''),

    logisticsHotel:
      !requiresLogistics(formDemand.modality)
        ? 'NAO_NECESSARIO'
        : (formDemand.logisticsHotel ?? ''),

    // Campos planos derivados do bloco 0 (para logistic_allocations e retrocompatibilidade)
    transportType: !requiresLogistics(formDemand.modality) ? null : (primaryLoco?.transportType ?? null),
    accommodationType: !requiresLogistics(formDemand.modality) ? null : (primaryHosp?.accommodationType ?? null),

    rentalCompany: primaryLoco?.rentalCompany ?? 'Localiza',
    carCategory: primaryLoco?.carCategory ?? 'Grupo CE',
    rentalAgencyLocation: !requiresLogistics(formDemand.modality) ? '' : (primaryLoco?.rentalAgencyLocation || ''),
    rentalLocator: !requiresLogistics(formDemand.modality) ? '' : (primaryLoco?.rentalLocator || ''),
    rentalCheckIn: !requiresLogistics(formDemand.modality) ? '' : (primaryLoco?.rentalCheckIn || ''),
    rentalCheckOut: !requiresLogistics(formDemand.modality) ? '' : (primaryLoco?.rentalCheckOut || ''),

    hotelName: !requiresLogistics(formDemand.modality) ? '' : (primaryHosp?.hotelName || ''),
    hotelCity: !requiresLogistics(formDemand.modality) ? '' : (primaryHosp?.hotelCity || ''),
    hotelCheckIn: !requiresLogistics(formDemand.modality) ? '' : (primaryHosp?.hotelCheckIn || ''),
    hotelCheckOut: !requiresLogistics(formDemand.modality) ? '' : (primaryHosp?.hotelCheckOut || ''),
    hotelPayment: !requiresLogistics(formDemand.modality) ? null : (primaryHosp?.hotelPayment ?? null),
  };

  return { ok: true, sanitizedDemand };
}

// ───────────────────────────────────────────────────────────────────────────
// CÓPIA — App.tsx · normalizeDate + sanitizeHybridPracticePeriod + mapDemandToDb
// e a composição que o addDemand faz antes do insert
// ───────────────────────────────────────────────────────────────────────────

const normalizeDate = (dateStr?: string) => {
  if (!dateStr) return null;
  const base = dateStr.includes('T') ? dateStr.split('T')[0] : dateStr;
  const d = new Date(base + 'T00:00:00');
  return isNaN(d.getTime()) ? null : d;
};

export function sanitizeHybridPracticePeriod(d: FormDemand): FormDemand {
  if (d.modality !== 'HIBRIDO') {
    const { practiceStartDate, practiceEndDate, ...rest } = d as any;
    return rest;
  }

  const totalStart = normalizeDate(d.startDate);
  const totalEnd = normalizeDate(d.endDate);
  const pStart = normalizeDate((d as any).practiceStartDate);
  const pEnd = normalizeDate((d as any).practiceEndDate);

  const totalValid = !!totalStart && !!totalEnd && totalStart <= totalEnd;
  const practiceComplete = !!pStart && !!pEnd;

  if (!totalValid || !practiceComplete) {
    return { ...d, practiceStartDate: undefined, practiceEndDate: undefined } as any;
  }

  const withinRange = pStart! >= totalStart! && pEnd! <= totalEnd! && pStart! <= pEnd!;
  if (!withinRange) {
    return { ...d, practiceStartDate: undefined, practiceEndDate: undefined } as any;
  }

  return d;
}

export function mapDemandToDb(d: FormDemand, extra?: { id?: string; number?: number }) {
  const cleanOrNull = (v?: string | null) => {
    const s = (v ?? '').toString().trim();
    return s.length ? s : null;
  };

  // Mesma ideia do cleanOrNull, mas para coluna numeric: string vazia/valor
  // inválido vira null em vez de virar NaN ou o texto '' no insert.
  const cleanNumberOrNull = (v?: number | string | null) => {
    const s = (v ?? '').toString().trim().replace(',', '.');
    if (!s.length) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  };

  const payload: any = {
    // `tipo` nunca vai nulo: o CHECK demands_tipo_check só aceita cliente/interna
    // e a coluna é NOT NULL. Demanda sem tipo declarado é de cliente.
    tipo: cleanOrNull((d as any).tipo) === 'interna' ? 'interna' : 'cliente',
    categoria_interna: cleanOrNull((d as any).categoriaInterna),
    horas_previstas: cleanNumberOrNull((d as any).horasPrevistas),
    descricao_interna: cleanOrNull((d as any).descricaoInterna),
    company_id: cleanOrNull(d.companyId),
    training_id: cleanOrNull(d.trainingId),
    region_id: cleanOrNull(d.regionId),
    training_local: cleanOrNull(d.trainingLocal),
    modality: cleanOrNull(d.modality),
    date_mode: d.dateMode || 'CONTINUO',
    specific_dates: d.dateMode === 'DIAS_ESPECIFICOS' && Array.isArray(d.specificDates) && d.specificDates.length > 0
      ? d.specificDates
      : null,
    status: cleanOrNull(d.status),
    start_date: cleanOrNull(d.startDate),
    end_date: cleanOrNull(d.endDate),
    practice_start_date: cleanOrNull((d as any).practiceStartDate),
    practice_end_date: cleanOrNull((d as any).practiceEndDate),
    instructor_id: cleanOrNull((d as any).instructorId),
    client_demand_id: cleanOrNull((d as any).clientDemandId),
    corredor: cleanOrNull((d as any).corredor),
    demand_state: cleanOrNull((d as any).demandState),
    requester: cleanOrNull((d as any).requester),
    observations: cleanOrNull((d as any).observations),
    approver: cleanOrNull((d as any).approver),
    analyst: cleanOrNull((d as any).analyst),
    matriculador: cleanOrNull((d as any).matriculador),
    confirmation_status: cleanOrNull((d as any).confirmationStatus),
    cancel_reason: cleanOrNull((d as any).cancelReason),
    cancelled_at: cleanOrNull((d as any).cancelledAt),
    cancel_note: cleanOrNull((d as any).cancelNote),
    status_before_cancel: cleanOrNull((d as any).statusBeforeCancel),
  };

  if (extra?.id) payload.id = extra.id;
  if (typeof extra?.number === 'number') payload.number = extra.number;

  return payload;
}

/**
 * A linha de `demands` que o addDemand (caminho Supabase) insere:
 *   const newDemand = sanitizeHybridPracticePeriod({ ...d, id: nextId, status: 'NOVA' });
 *   const payload = mapDemandToDb(newDemand, { id: nextId, number: seq });
 */
export function montarLinhaDemands(d: FormDemand, nextId: string, seq: number) {
  const newDemand = sanitizeHybridPracticePeriod({
    ...d,
    id: nextId,
    status: 'NOVA',
  });

  return mapDemandToDb(newDemand, { id: nextId, number: seq });
}

// ───────────────────────────────────────────────────────────────────────────
// CÓPIA — components/Demands.tsx · handleSave (auditoria da criação)
// ───────────────────────────────────────────────────────────────────────────

/** Helper names do formulário: `|| 'N/A'` quando o cadastro não tem o id. */
export const nomeDaEmpresa = (companies: EmpresaDoApp[]) => (id: string) =>
  companies.find(c => c.id === id)?.name || 'N/A';
export const nomeDoTreinamento = (trainings: TreinamentoDoApp[]) => (id: string) =>
  trainings.find(t => t.id === id)?.name || 'N/A';

/** O argumento do logAction no ramo CREATE — já com `sanitizedDemand.id` preenchido. */
export function montarAuditoriaCriar(
  sanitizedDemand: FormDemand,
  getCompanyName: (id: string) => string,
  getTrainingName: (id: string) => string
) {
  return {
    modulo: 'Demandas' as const,
    acao: 'Criar' as const,
    descricao: [
      `Demanda ${sanitizedDemand.id} criada`,
      `Empresa: ${getCompanyName(sanitizedDemand.companyId)}`,
      `Treinamento: ${getTrainingName(sanitizedDemand.trainingId)}`,
      `Início: ${formatDateTime(sanitizedDemand.startDate)}`,
      sanitizedDemand.trainingLocal ? `Local: ${sanitizedDemand.trainingLocal}` : null,
    ].filter(Boolean).join(' | '),
    dadosDepois: sanitizedDemand,
  };
}

// ───────────────────────────────────────────────────────────────────────────
// CÓPIA — components/Demands.tsx · handleDeleteDemand (auditoria da exclusão)
// Usada só pelo --undo.
// ───────────────────────────────────────────────────────────────────────────

/** O argumento do logAction na exclusão de demanda pelo app. */
export function montarAuditoriaExcluir(
  formDemand: FormDemand,
  getCompanyName: (id: string) => string,
  getTrainingName: (id: string) => string
) {
  return {
    modulo: 'Demandas' as const,
    acao: 'Cancelar' as const,
    descricao: [
      `Demanda ${formDemand.id} excluída`,
      `Empresa: ${getCompanyName(formDemand.companyId!)}`,
      `Treinamento: ${getTrainingName(formDemand.trainingId!)}`,
      `Início: ${formatDateTime(formDemand.startDate)}`,
    ].join(' | '),
    dadosAntes: formDemand,
    dadosDepois: null,
  };
}

// ───────────────────────────────────────────────────────────────────────────
// CÓPIA — components/Demands.tsx · handleSave (logistic_allocations)
// ───────────────────────────────────────────────────────────────────────────

/** O segundo argumento de `upsertLogisticByDemandId(demandId, …)`. */
export function montarPatchLogistica(sanitizedDemand: FormDemand) {
  const isOnline = !requiresLogistics(sanitizedDemand.modality);
  const isCarRental = sanitizedDemand.transportType === 'Carro Alugado';
  const isHotel = sanitizedDemand.accommodationType === 'Hotel';

  // ✅ transport_mode / lodging_mode: N/A vira 'NA' (não null)
  const transportModeToDb = isOnline
    ? 'NAO_NECESSARIO'
    : sanitizedDemand.transportType === 'Carro Alugado'
    ? 'CARRO_ALUGADO'
    : sanitizedDemand.transportType === 'Carro Próprio'
    ? 'CARRO_PROPRIO'
    : sanitizedDemand.transportType === 'Táxi'
    ? 'TAXI'
    : sanitizedDemand.transportType === 'Carro Aplicativo'
    ? 'CARRO_APLICATIVO'
    : sanitizedDemand.transportType === 'Outros'
    ? 'OUTROS'
    : sanitizedDemand.transportType === 'N/A'
    ? 'NA'
    : null;

  const lodgingModeToDb = isOnline
    ? 'NAO_NECESSARIO'
    : sanitizedDemand.accommodationType === 'Hotel'
    ? 'PRECISA_HOTEL'
    : sanitizedDemand.accommodationType === 'N/A'
    ? 'NA'
    : null;

  // flags coerentes com a regra:
  // - tem carro/hotel se respondeu qualquer coisa (incluindo N/A)
  const hasCarFlag = isOnline ? false : transportModeToDb != null;
  const hasHotelFlag = isOnline ? false : lodgingModeToDb != null;

  const hotelPaymentSafe = isHotel ? (sanitizedDemand.hotelPayment || 'Faturado') : null;
  const rentalCompanySafe = isCarRental ? (sanitizedDemand.rentalCompany || 'Localiza') : null;
  const carCategorySafe = isCarRental ? (sanitizedDemand.carCategory || 'Grupo CE') : null;

  return {
    // datas base da demanda
    start_date: sanitizedDemand.startDate?.slice(0, 10) ?? null,
    end_date: sanitizedDemand.endDate?.slice(0, 10) ?? null,

    // ✅ modos (com N/A persistido)
    transport_mode: transportModeToDb,
    lodging_mode: lodgingModeToDb,

    // ===== DETALHES CARRO ALUGADO =====
    rental_company: isOnline ? null : rentalCompanySafe,
    rental_agency_location: !isOnline && isCarRental ? (sanitizedDemand.rentalAgencyLocation || null) : null,
    rental_locator: !isOnline && isCarRental ? (sanitizedDemand.rentalLocator || null) : null,
    car_category: isOnline ? null : carCategorySafe,
    rental_check_in: !isOnline && isCarRental ? toIsoFromDateTimeLocalSafe(sanitizedDemand.rentalCheckIn) : null,
    rental_check_out: !isOnline && isCarRental ? toIsoFromDateTimeLocalSafe(sanitizedDemand.rentalCheckOut) : null,

    // ===== DETALHES HOTEL =====
    hotel_city: !isOnline && isHotel ? (sanitizedDemand.hotelCity || null) : null,
    hotel_name: !isOnline && isHotel ? (sanitizedDemand.hotelName || null) : null,
    hotel_check_in: !isOnline && isHotel ? toIsoFromDateInputSafe(sanitizedDemand.hotelCheckIn) : null,
    hotel_check_out: !isOnline && isHotel ? toIsoFromDateInputSafe(sanitizedDemand.hotelCheckOut) : null,
    hotel_payment: isOnline ? null : hotelPaymentSafe,

    // ✅ flags (N/A conta como preenchido)
    has_car: hasCarFlag,
    has_hotel: hasHotelFlag,

    // material continua manual no controle
    overall_status: 'PENDENTE',
  };
}

// ───────────────────────────────────────────────────────────────────────────
// CÓPIA — components/Demands.tsx · handleSave (logistic_blocks)
// ───────────────────────────────────────────────────────────────────────────

/** O segundo argumento de `upsertLogisticBlocks(demandId, …)`. */
export function montarLinhasDeBloco(formDemand: FormDemand, sanitizedDemand: FormDemand) {
  const mapTransportModeToDb = (t?: string | null) => {
    if (t === 'Carro Alugado') return 'CARRO_ALUGADO';
    if (t === 'Carro Próprio') return 'CARRO_PROPRIO';
    if (t === 'Táxi') return 'TAXI';
    if (t === 'Carro Aplicativo') return 'CARRO_APLICATIVO';
    if (t === 'Outros') return 'OUTROS';
    if (t === 'N/A') return 'NA';
    return null;
  };
  const mapLodgingModeToDb = (a?: string | null) => {
    if (a === 'Hotel') return 'PRECISA_HOTEL';
    if (a === 'N/A') return 'NA';
    return null;
  };

  const isOnlineBlocks = !requiresLogistics(sanitizedDemand.modality);

  const locoBlockRows = (formDemand.logisticasLocomocao || []).map((b: any, i: number) => {
    const tm = isOnlineBlocks ? 'NAO_NECESSARIO' : mapTransportModeToDb(b.transportType);
    const isAlugado = b.transportType === 'Carro Alugado' && !isOnlineBlocks;
    const isOutros = b.transportType === 'Outros' && !isOnlineBlocks;
    const needsReceipt = (b.transportType === 'Táxi' || b.transportType === 'Carro Aplicativo' || isOutros) && !isOnlineBlocks;
    const needsCheckInOut = isAlugado || isOutros;
    return {
      id: b.id,
      block_type: 'LOCOMOCAO',
      block_order: i,
      instructor_name: b.instructorName ?? null,
      instructor_id: b.instructorId ?? null,
      transport_mode: tm,
      rental_company: isAlugado ? (b.rentalCompany || 'Localiza') : null,
      rental_agency_location: isAlugado ? (b.rentalAgencyLocation || null) : null,
      rental_locator: isAlugado ? (b.rentalLocator || null) : null,
      car_category: isAlugado ? (b.carCategory || 'Grupo CE') : null,
      rental_check_in: needsCheckInOut ? toIsoFromDateTimeLocalSafe(b.rentalCheckIn) : null,
      rental_check_out: needsCheckInOut ? toIsoFromDateTimeLocalSafe(b.rentalCheckOut) : null,
      receipt_url: needsReceipt && b.receiptUrls?.length ? b.receiptUrls : null,
      transport_other_description: isOutros ? (b.otherTransportDescription || null) : null,
      lodging_mode: null,
      hotel_city: null,
      hotel_name: null,
      hotel_check_in: null,
      hotel_check_out: null,
      hotel_payment: null,
    };
  });

  const hospBlockRows = (formDemand.logisticasHospedagem || []).map((b: any, i: number) => {
    const lm = isOnlineBlocks ? 'NAO_NECESSARIO' : mapLodgingModeToDb(b.accommodationType);
    const isHotel = b.accommodationType === 'Hotel' && !isOnlineBlocks;
    return {
      id: b.id,
      block_type: 'HOSPEDAGEM',
      block_order: i,
      instructor_name: b.instructorName ?? null,
      instructor_id: b.instructorId ?? null,
      transport_mode: null,
      rental_company: null,
      rental_agency_location: null,
      rental_locator: null,
      car_category: null,
      rental_check_in: null,
      rental_check_out: null,
      lodging_mode: lm,
      hotel_city: isHotel ? (b.hotelCity || null) : null,
      hotel_name: isHotel ? (b.hotelName || null) : null,
      hotel_check_in: isHotel ? toIsoFromDateInputSafe(b.hotelCheckIn) : null,
      hotel_check_out: isHotel ? toIsoFromDateInputSafe(b.hotelCheckOut) : null,
      hotel_payment: isHotel ? (b.hotelPayment || 'Faturado') : null,
      hotel_receipt_urls: isHotel && b.hotelReceiptUrls?.length ? b.hotelReceiptUrls : null,
    };
  });

  return [...locoBlockRows, ...hospBlockRows];
}
