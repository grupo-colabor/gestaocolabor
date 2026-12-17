/**
 * EXTRAÇÃO DESCARTÁVEL — base analítica jul–dez/2026. NÃO COMMITAR.
 *
 * Só leitura: login + os mesmos fetchers paginados do app (RLS do usuário
 * logado). Nenhum insert/update/rpc. Grava os CSVs e a conferência FORA do
 * repositório, para dado real não correr risco de entrar num commit.
 *
 * Rodar da raiz do projeto (PowerShell):
 *   $env:RECONCILE_EMAIL='...'; $env:RECONCILE_PASSWORD='...'
 *   node scripts/tmp/runExtractBase.cjs
 *
 * Opcional: $env:EXTRACT_AGORA='real' usa o relógio de agora em vez do instante
 * do relatório (06/11/2026 10:52). Sai com código 1 se não bater com o relatório.
 */
import fs from 'fs';
import path from 'path';
import { supabase } from '../../lib/supabase';
import { fetchDemands } from '../../services/demands';
import { fetchMeasurements } from '../../services/measurements';
import { fetchTrainings } from '../../services/trainings';
import { fetchInstructors } from '../../services/instructors';
import { fetchCompanies } from '../../services/companies';
import { fetchInstructorAllocations } from '../../services/instructorAllocations';
import { fetchCompanionAllocations } from '../../services/companionAllocations';
import { demandIntersectsRange } from '../../domain/demandDays';
import {
  AGORA_RELATORIO,
  MESES,
  comAgoraFixo,
  conferir,
  csvBase,
  csvInstrutores,
  limitesDoMes,
  mapearOrigem,
  montarBase,
  renderConferencia,
} from './extractBaseCore';

async function main() {
  const email = process.env.RECONCILE_EMAIL;
  const password = process.env.RECONCILE_PASSWORD;
  if (!email || !password) {
    console.error('Defina RECONCILE_EMAIL e RECONCILE_PASSWORD no ambiente (usuário admin do app). Nada foi lido.');
    process.exit(2);
  }

  const { error: authError } = await supabase.auth.signInWithPassword({ email, password });
  if (authError) {
    console.error('Falha no login:', authError.message);
    process.exit(2);
  }

  // Um Promise.all que rejeita derruba tudo: nunca sai CSV de leitura parcial.
  const [demandRows, measurementRows, trainingRows, instructorRows, companyRows, allocationRows, companionRows, regioesRes] =
    await Promise.all([
      fetchDemands(),
      fetchMeasurements(),
      fetchTrainings(),
      fetchInstructors(),
      fetchCompanies(),
      fetchInstructorAllocations(),
      fetchCompanionAllocations(),
      supabase.from('operational_bases_items').select('value').eq('base_key', 'regioes').order('value'),
    ]);
  if (regioesRes.error) throw regioesRes.error;

  // RLS devolve lista vazia sem erro: sem isto, "sem permissão" viraria CSV vazio.
  if (demandRows.length === 0 || trainingRows.length === 0) {
    console.error('Leitura vazia (demands/trainings). O usuário logado tem acesso de admin? Nada foi gravado.');
    process.exit(2);
  }

  const dados = mapearOrigem({
    demandRows,
    measurementRows,
    trainingRows,
    instructorRows,
    companyRows,
    allocationRows,
    companionRows,
    regioes: (regioesRes.data ?? []).map((r: any) => r.value),
  });

  const agora = process.env.EXTRACT_AGORA === 'real' ? null : process.env.EXTRACT_AGORA || AGORA_RELATORIO;
  const ext = comAgoraFixo(agora, () => montarBase(dados));
  const divergencias = conferir(ext);

  // Só para explicar diferença: o que foi gravado depois do relatório, por mês.
  const limite = Date.parse(AGORA_RELATORIO);
  const depois = (r: any) => Date.parse(r.updated_at ?? '') > limite;
  const idsAlterados = new Set<string>([
    ...demandRows.filter(depois).map((r: any) => r.id),
    ...measurementRows.filter(depois).map((r: any) => r.demand_id),
    ...allocationRows.filter(depois).map((r: any) => r.demand_id),
  ]);
  const alteradasDepois = new Map<string, string[]>();
  for (const mes of MESES) {
    const { inicio, fim } = limitesDoMes(mes);
    alteradasDepois.set(
      mes,
      dados.demands.filter(d => d.tipo !== 'interna' && idsAlterados.has(d.id) && demandIntersectsRange(d, inicio, fim)).map(d => d.id),
    );
  }

  const pasta = path.resolve(process.cwd(), '..', 'extracao-jul-dez-2026');
  fs.mkdirSync(pasta, { recursive: true });
  const arqBase = path.join(pasta, 'base_demandas_jul_dez.csv');
  const arqInstrutores = path.join(pasta, 'base_instrutor_horas_jul_dez.csv');
  const arqConferencia = path.join(pasta, 'conferencia.md');
  const relatorio = renderConferencia(ext, divergencias, agora, alteradasDepois);
  fs.writeFileSync(arqBase, csvBase(ext.base), 'utf8');
  fs.writeFileSync(arqInstrutores, csvInstrutores(ext.instrutores), 'utf8');
  fs.writeFileSync(arqConferencia, relatorio, 'utf8');

  console.log('\n' + relatorio);
  console.log(`${arqBase} (${ext.base.length} linhas)`);
  console.log(`${arqInstrutores} (${ext.instrutores.length} linhas)`);
  console.log(arqConferencia);

  await supabase.auth.signOut();
  process.exit(divergencias.length === 0 ? 0 : 1);
}

main().catch(e => {
  console.error('Erro inesperado (nada confiável foi gravado nesta execução):', e);
  process.exit(2);
});
