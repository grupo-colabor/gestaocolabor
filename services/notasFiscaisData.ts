/**
 * NOTAS FISCAIS PENDENTES — carga dos dados (I/O)
 *
 * Busca o que a regra de domain/notasFiscaisPendentes.ts precisa além das
 * demandas: medições (com os anexos), blocos de logística, a linha legada de
 * logística, alocações de titulares, participantes e acompanhantes.
 *
 * Sem query nova: só os carregamentos que já existem, todos paginados via
 * `fetchAllPaginated` com ordem estável, todos propagando erro. O
 * `Promise.all` rejeita na primeira falha e a tela mostra o aviso com
 * "Atualizar" — nunca uma lista vazia, que leria como "nenhuma nota
 * pendente" (ver loadExportData.ts, mesma decisão).
 *
 * Por que não ler do contexto do App: lá as medições, a logística e as
 * alocações falham em silêncio (só console.error) e não há `logistic_blocks`.
 * A aba busca de novo a cada abertura e no "Atualizar".
 *
 * As demandas continuam vindo do contexto, como nos outros blocos da aba: é
 * a mesma lista, com o mesmo status calculado.
 */
import { fetchMeasurements } from './measurements';
import { fetchAllLogisticBlocks } from './logistics';
import { fetchLogisticAllocations } from './logisticAllocations';
import { fetchInstructorAllocations } from './instructorAllocations';
import { fetchDemandParticipants } from './demandParticipants';
import { fetchCompanionAllocations } from './companionAllocations';
import type { NotasFiscaisInput } from '../domain/notasFiscaisPendentes';

/** Tudo o que a regra recebe, menos as demandas (que vêm do contexto). */
export type NotasFiscaisData = Omit<NotasFiscaisInput, 'demandas'>;

export async function loadNotasFiscaisData(): Promise<NotasFiscaisData> {
  const [
    measurementRows,
    blockRows,
    legacyRows,
    allocationRows,
    participantRows,
    companionRows,
  ] = await Promise.all([
    fetchMeasurements(),
    fetchAllLogisticBlocks(),
    fetchLogisticAllocations(),
    fetchInstructorAllocations(),
    fetchDemandParticipants(),
    fetchCompanionAllocations(),
  ]);

  return {
    medicoes: measurementRows.map(r => ({
      demandId: r.demand_id,
      attachments: Array.isArray(r.attachments) ? r.attachments : [],
      expenses: r.expenses && typeof r.expenses === 'object' ? r.expenses : {},
    })),
    blocos: blockRows,
    logisticaLegada: legacyRows,
    alocacoes: allocationRows.map(a => ({
      id: a.id,
      demandId: a.demand_id,
      instructorId: a.instructor_id,
      startDate: a.start_date,
      endDate: a.end_date,
    })),
    participantes: participantRows.map(p => ({ demandId: p.demand_id, instructorId: p.instructor_id })),
    acompanhantes: companionRows.map(c => ({ demandId: c.demand_id, instructorId: c.instructor_id })),
  };
}
