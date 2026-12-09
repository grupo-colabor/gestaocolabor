/**
 * IMPORTAÇÃO — lista Vale 2027 · LINHA DE COMANDO
 *
 * Registra as 53 turmas da Vale (Carajás, jan–mai/2027, "Em Cotação") como
 * demandas de cliente, com as MESMAS gravações do formulário "Nova Demanda".
 *
 *   node scripts/runImportVale2027.cjs                      dry-run (só leitura)
 *   node scripts/runImportVale2027.cjs --verbose            dry-run com as 5 tabelas de todas as turmas
 *   node scripts/runImportVale2027.cjs --apply --limit 1    cria só a primeira
 *   node scripts/runImportVale2027.cjs --apply              cria as que faltam
 *   node scripts/runImportVale2027.cjs --undo <manifesto>           simula o desfazer
 *   node scripts/runImportVale2027.cjs --undo <manifesto> --apply   desfaz
 *   node scripts/runImportVale2027.cjs --undo <manifesto> --demanda DEM-123 [--apply]   só essa demanda
 *
 * Login: a conta de admin do app, em IMPORT_EMAIL e IMPORT_PASSWORD (variáveis
 * de ambiente do PowerShell). A chave é a ANON do .env — NUNCA service key: o
 * script grava como o usuário logado, sob as mesmas regras do banco (RLS) que
 * o navegador.
 *
 * O banco é o de PRODUÇÃO (não existe outro). Por isso: dry-run por padrão,
 * uma demanda por vez, erro conferido em cada passo, parada no primeiro erro e
 * manifesto gravado na hora.
 */
import fs from 'fs';
import path from 'path';
import { supabase } from '../lib/supabase';
import { fetchAllPaginated } from '../services/pagination';
import { allocateDemandId, deleteDemandById, fetchDemands, insertDemand } from '../services/demands';
import { logAction } from '../services/auditLog';
import { upsertLogisticBlocks, upsertLogisticByDemandId } from '../services/logistics';
import { ensureMeasurementForDemand } from '../services/measurements';
import { fetchTrainings } from '../services/trainings';
import { fetchCompanies } from '../services/companies';
import { fetchLocationAssociations } from '../services/locationAssociations';
import { canPerformDemandAction } from '../domain/demandPermissions';
import { EMPRESA_ID, NOME_DO_LOTE, SUFIXO_AUDITORIA } from './importVale2027Lote';
import {
  PAUSA_PADRAO_SEG,
  TABELAS_DE_VINCULO,
  adquirirTrava,
  chaveEhDeServico,
  criarGravadorDeManifesto,
  lerArgs,
  aplicar,
  auditoriasDaDemanda,
  descreverPassos,
  desfazer,
  entradasParciais,
  executarPreVoo,
  interpretarManifesto,
  liberarTrava,
  mensagemDoErro,
  novoManifesto,
  prontidaoParaAplicar,
  quemSeguraATrava,
  renderizarDryRun,
  renderizarPreVoo,
  selecionarEntradas,
  type Ambiente,
  type Args,
  type Complementos,
  type DadosDoPreVoo,
  type DonoDaTrava,
  type Gravado,
  type LinhaDeDemanda,
  type Manifesto,
  type PortasDaTrava,
  type PortasDeEscrita,
  type PortasDeLeitura,
} from './importVale2027Fluxo';

const COMANDO = 'node scripts/runImportVale2027.cjs';
const MANIFESTO_PADRAO = 'scripts/import-vale-2027.manifesto.json';
/** Caminho FIXO (não depende do --manifesto): uma execução que grava por vez neste computador. */
const CAMINHO_DA_TRAVA = 'scripts/import-vale-2027.trava';

const USO = `
Uso:
  ${COMANDO} [--verbose]                    dry-run: só leitura, não aloca número
  ${COMANDO} --apply [--limit N] [--pausa S] [--manifesto <arquivo>]
  ${COMANDO} --undo <manifesto>             simula o desfazer (só leitura)
  ${COMANDO} --undo <manifesto> --apply     desfaz
  ${COMANDO} --undo <manifesto> --demanda DEM-123[,DEM-124] [--apply]

Opções:
  --apply              grava (sem ela, nada é gravado)
  --limit N            cria no máximo N demandas nesta execução
  --pausa S            segundos de espera entre uma demanda e a próxima (padrão ${PAUSA_PADRAO_SEG})
  --manifesto <arq>    onde anotar o que foi criado (padrão ${MANIFESTO_PADRAO})
  --undo <manifesto>   desfaz o que o manifesto registra; recusa demanda mexida
  --demanda <ids>      com --undo: desfaz só estas demandas (DEM-123,DEM-124)
  --verbose            no dry-run, mostra as 5 tabelas de todas as turmas

Login (PowerShell):
  $env:IMPORT_EMAIL = "seu-email"; $env:IMPORT_PASSWORD = "sua-senha"
`;

// ───────────────────────────────────────────────────────────────────────────
// Portas reais — leitura
// ───────────────────────────────────────────────────────────────────────────

/** Toda lista passa pelo fetchAllPaginated (select sem .range() é cortado em ~1000 linhas, sem erro). */
const listar = <T = any>(tabela: string, colunas: string, filtro: (q: any) => any, ordem: string[] = ['id']): Promise<T[]> =>
  fetchAllPaginated<T>((from, to) => {
    let q: any = filtro(supabase.from(tabela).select(colunas));
    for (const o of ordem) q = q.order(o, { ascending: true });
    return q.range(from, to);
  });

/** A linha de profiles do usuário logado. Leitura direta: NÃO cria perfil quando falta. */
async function lerPerfil(userId: string) {
  const { data, error } = await supabase
    .from('profiles')
    .select('id, email, role, full_name')
    .eq('id', userId)
    .maybeSingle();
  if (error) throw error;
  return (data as { id: string; email: string | null; role: string | null; full_name: string | null } | null) ?? null;
}

function portasDeLeitura(usuario: { id: string; email?: string | null }): PortasDeLeitura {
  return {
    async carregarDados(): Promise<DadosDoPreVoo> {
      const [perfil, empresas, treinamentos, associacoes, regioes, demandas] = await Promise.all([
        lerPerfil(usuario.id),
        fetchCompanies(),
        fetchTrainings(),
        fetchLocationAssociations('cliente'),
        listar<{ value: string }>('operational_bases_items', 'base_key, value', q => q.eq('base_key', 'regioes'), ['value']),
        fetchDemands(),
      ]);
      return {
        usuario,
        perfil,
        empresas,
        treinamentos,
        associacoes,
        regioesDaBase: regioes.map(r => r.value),
        demandas: demandas as unknown as LinhaDeDemanda[],
        agora: new Date().toISOString(),
      };
    },

    async lerComplementos(demandIds: string[]): Promise<Complementos> {
      const filhos = (tabela: string) =>
        listar<{ demand_id: string }>(tabela, 'id, demand_id', q => q.in('demand_id', demandIds));
      const [logisticas, blocos, medicoes, auditoriasDoLote] = await Promise.all([
        filhos('logistic_allocations'),
        filhos('logistic_blocks'),
        filhos('measurements'),
        listar<{ descricao: string | null }>(
          'audit_logs',
          'id, descricao',
          q => q.eq('modulo', 'Demandas').eq('acao', 'Criar').like('descricao', `%${SUFIXO_AUDITORIA}`),
          ['created_at', 'id']
        ),
      ]);
      return { logisticas, blocos, medicoes, auditoriasDoLote };
    },

    demandasDaVale(trainingId: string): Promise<LinhaDeDemanda[]> {
      return listar<LinhaDeDemanda>(
        'demands',
        'id, number, company_id, training_id, status, start_date, end_date, training_local, observations',
        q => q.eq('company_id', EMPRESA_ID).eq('training_id', trainingId)
      );
    },

    async lerGravado(demandId: string): Promise<Gravado> {
      const [demandas, logisticas, blocos, medicoes, evidencias, logs] = await Promise.all([
        listar('demands', '*', q => q.eq('id', demandId)),
        listar('logistic_allocations', '*', q => q.eq('demand_id', demandId)),
        listar('logistic_blocks', '*', q => q.eq('demand_id', demandId)),
        listar('measurements', '*', q => q.eq('demand_id', demandId)),
        listar('evidences', '*', q => q.eq('demand_id', demandId)),
        listar(
          'audit_logs',
          'id, created_at, user_name, modulo, acao, descricao, dados_depois, demanda_excluida',
          q => q.like('descricao', `%${demandId}%`),
          ['created_at', 'id']
        ),
      ]);
      return { demandas, logisticas, blocos, medicoes, evidencias, auditorias: auditoriasDaDemanda(demandId, logs) };
    },

    async contarVinculos(demandId: string): Promise<Record<string, number>> {
      const out: Record<string, number> = {};
      for (const tabela of TABELAS_DE_VINCULO) {
        const coluna = tabela === 'agenda_items' ? 'related_demand_id' : 'demand_id';
        const { count, error } = await supabase
          .from(tabela)
          .select('*', { count: 'exact', head: true })
          .eq(coluna, demandId);
        if (error) throw new Error(`contagem de ${tabela} falhou: ${mensagemDoErro(error)}`);
        if (typeof count !== 'number') throw new Error(`contagem de ${tabela} não voltou número`);
        out[tabela] = count;
      }
      return out;
    },
  };
}

// ───────────────────────────────────────────────────────────────────────────
// Portas reais — escrita (os MESMOS serviços que o formulário chama)
// ───────────────────────────────────────────────────────────────────────────

function portasDeEscrita(): PortasDeEscrita {
  const apagarPorDemanda = async (tabela: string, demandId: string): Promise<number> => {
    const { data, error } = await supabase.from(tabela).delete().eq('demand_id', demandId).select('id');
    if (error) throw error;
    return data?.length ?? 0;
  };

  return {
    alocarNumero: () => allocateDemandId(),

    async inserirDemanda(linha) {
      const { data, error } = await insertDemand(linha as any);
      if (error) throw error;
      if (!data?.id) throw new Error('o insert não devolveu a demanda');
      if (data.id !== linha.id) throw new Error(`o insert devolveu id ${data.id}, enviado ${linha.id}`);
    },

    // O formulário só avisa quando a auditoria falha; aqui a falha PARA a importação.
    async registrarAuditoria(params) {
      const r = await logAction(params as any);
      if (!r.ok) throw (r.error ?? new Error('a auditoria não foi gravada'));
    },

    // O formulário ignora o retorno deste upsert; aqui o erro é conferido.
    async gravarLogistica(demandId, patch) {
      const { data, error } = await upsertLogisticByDemandId(demandId, patch as any);
      if (error) throw error;
      if (!data) throw new Error('o upsert de logistic_allocations não devolveu a linha');
    },

    // O formulário engole a exceção deste passo (console.error); aqui ela sobe.
    gravarBlocos: (demandId, blocos) => upsertLogisticBlocks(demandId, blocos as any),

    async garantirMedicao(demandId) {
      const { error } = await ensureMeasurementForDemand(demandId);
      if (error) throw error;
    },

    // O mesmo DELETE por demand_id que o upsertLogisticBlocks faz, mas devolvendo quantas linhas saíram (o fluxo confere).
    apagarBlocos: demandId => apagarPorDemanda('logistic_blocks', demandId),
    // Só a linha VAZIA que o app cria ao abrir a demanda na tela Evidências (o fluxo confere antes).
    apagarEvidencias: demandId => apagarPorDemanda('evidences', demandId),
    apagarMedicao: demandId => apagarPorDemanda('measurements', demandId),
    apagarLogistica: demandId => apagarPorDemanda('logistic_allocations', demandId),

    async apagarDemanda(demandId) {
      const { data, error } = await deleteDemandById(demandId);
      if (error) throw error;
      return data?.length ?? 0;
    },

    async marcarAuditoriaExcluida(demandId) {
      const logs = await listar<{ id: string; descricao: string | null }>(
        'audit_logs',
        'id, descricao',
        q => q.like('descricao', `%${demandId}%`),
        ['created_at', 'id']
      );
      const alvos = auditoriasDaDemanda(demandId, logs).map(l => l.id);
      if (alvos.length === 0) return 0;
      const { data, error } = await supabase
        .from('audit_logs')
        .update({ demanda_excluida: true })
        .in('id', alvos)
        .select('id');
      if (error) throw error;
      return data?.length ?? 0;
    },
  };
}

// ───────────────────────────────────────────────────────────────────────────
// Manifesto em disco
// ───────────────────────────────────────────────────────────────────────────

/** O manifesto e o texto EXATO que estava no disco (o gravador confere contra ele antes de gravar por cima). */
function lerManifestoDoDisco(caminho: string): { manifesto: Manifesto; texto: string } | null {
  if (!fs.existsSync(caminho)) return null;
  const texto = fs.readFileSync(caminho, 'utf8');
  return { manifesto: interpretarManifesto(texto), texto };
}

/** Espera síncrona curta. O gravador é síncrono de propósito: o passo seguinte só começa com o manifesto no disco. */
const esperar = (ms: number) => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/**
 * Grava inteiro num temporário (próprio deste processo, descarregado no disco)
 * e troca — nunca deixa o manifesto pela metade. A regra de quando gravar mora
 * no fluxo (criarGravadorDeManifesto): confere que o arquivo ainda é o que esta
 * execução leu ou gravou por último, e tenta de novo quando antivírus,
 * indexador ou backup seguram o arquivo por um instante (EPERM/EBUSY/EACCES).
 */
const gravadorDeManifesto = (caminho: string, textoInicial: string | null) =>
  criarGravadorDeManifesto(
    {
      ler: () => (fs.existsSync(caminho) ? fs.readFileSync(caminho, 'utf8') : null),
      gravar: texto => {
        const tmp = `${caminho}.${process.pid}.tmp`;
        fs.mkdirSync(path.dirname(path.resolve(caminho)), { recursive: true });
        fs.writeFileSync(tmp, texto, { encoding: 'utf8', flush: true });
        fs.renameSync(tmp, caminho);
      },
    },
    textoInicial,
    esperar
  );

const ambiente = (caminhoDoManifesto: string, textoInicial: string | null): Ambiente => ({
  log: linha => console.log(linha),
  pausar: ms => new Promise(r => setTimeout(r, ms)),
  agora: () => new Date().toISOString(),
  salvarManifesto: gravadorDeManifesto(caminhoDoManifesto, textoInicial),
});

// ───────────────────────────────────────────────────────────────────────────
// Trava — uma execução que grava por vez
// ───────────────────────────────────────────────────────────────────────────

const portasDaTrava = (): PortasDaTrava => ({
  criar: texto => fs.writeFileSync(CAMINHO_DA_TRAVA, texto, { encoding: 'utf8', flag: 'wx' }),
  ler: () => (fs.existsSync(CAMINHO_DA_TRAVA) ? fs.readFileSync(CAMINHO_DA_TRAVA, 'utf8') : null),
  apagar: () => fs.rmSync(CAMINHO_DA_TRAVA, { force: true }),
  pidVivo: pid => {
    try {
      process.kill(pid, 0); // sinal 0: só pergunta se o processo existe
      return true;
    } catch (e: any) {
      return e?.code === 'EPERM'; // existe, mas é de outro usuário
    }
  },
});

const descreverDono = (d: DonoDaTrava | null) =>
  d ? `processo ${d.pid}, desde ${d.desde}${d.comando ? `, rodando "${d.comando}"` : ''}` : 'não deu para ler quem a criou';

// ───────────────────────────────────────────────────────────────────────────
// Importação (dry-run e --apply)
// ───────────────────────────────────────────────────────────────────────────

async function rodarImportacao(args: Args, usuario: { id: string; email?: string | null }): Promise<number> {
  const leitura = portasDeLeitura(usuario);
  const caminho = args.manifesto ?? MANIFESTO_PADRAO;

  // O manifesto entra no pré-voo (só leitura do arquivo): turma que ele já
  // criou não é criada de novo, mesmo remarcada ou excluída no app.
  let lido: { manifesto: Manifesto; texto: string } | null;
  try {
    lido = lerManifestoDoDisco(caminho);
  } catch (e: any) {
    console.error(`ABORTADO: não consegui ler o manifesto ${caminho} — ${mensagemDoErro(e)}. Nada foi gravado.`);
    return 2;
  }
  const emDisco = lido?.manifesto ?? null;

  // Dry-run com um --apply rodando em outro terminal: o banco e o manifesto estão mudando sob os pés.
  // (No --apply a trava é deste processo: main() a pegou antes do login.)
  const gravando = args.apply ? null : quemSeguraATrava(portasDaTrava());
  if (gravando) {
    console.log(`[aviso] Há uma execução GRAVANDO agora neste computador (${descreverDono(gravando)}). O que aparece abaixo é um retrato do meio do caminho —`);
    console.log('        uma demanda "pela metade" pode ser só a que está sendo criada neste instante. Rode de novo quando ela terminar.');
    console.log('');
  }

  const pre = await executarPreVoo(leitura, undefined, { registro: emDisco?.entradas ?? [] });
  const aCriar = pre.situacoes.filter(s => s.situacao === 'criar').map(s => s.plano);
  const excluidas = pre.situacoes.filter(s => s.situacao === 'excluida').length;

  if (!args.apply) {
    for (const l of renderizarDryRun(pre, { verbose: args.verbose, origem: 'banco de produção, lido agora com o seu login' })) console.log(l);
    console.log(`  Manifesto em uso: ${caminho}${emDisco ? ` (${emDisco.entradas.length} demanda(s) registradas)` : ' (ainda não existe)'}`);
    if (pre.erros.length === 0) {
      if (args.limit !== null) {
        console.log(`  Com --limit ${args.limit}, o --apply criaria nesta execução: ${aCriar.slice(0, args.limit).map(p => `nº ${p.turma.n}`).join(', ') || '(nada)'}.`);
      }
      console.log(`  Para criar só a primeira e conferir no app:  ${COMANDO} --apply --limit 1`);
    }
    return pre.erros.length > 0 ? 1 : 0;
  }

  console.log(`${NOME_DO_LOTE.toUpperCase()} — APLICAR (grava no banco de produção)`);
  for (const l of renderizarPreVoo(pre)) console.log(l);
  console.log('');

  const manifesto = emDisco ?? novoManifesto(new Date().toISOString());
  const pronto = prontidaoParaAplicar(pre, manifesto);
  if (pronto.pode === false) {
    if (pronto.motivo === 'erros-no-pre-voo') {
      console.error(`ABORTADO: ${pronto.erros.length} erro(s) no pré-voo. Nada foi gravado e nenhum número foi alocado.`);
      return 1;
    }
    if (pronto.motivo === 'demanda-pela-metade') {
      console.error('ABORTADO: o manifesto registra demanda(s) que ficaram pela metade numa execução anterior:');
      for (const p of pronto.parciais) console.error(`  ${p.demandId} (turma nº ${p.n}) — ${descreverPassos(p.passos)}${p.erro ? ` — ${p.erro}` : ''}`);
      console.error(`Desfaça só ela(s) antes de continuar:  ${COMANDO} --undo "${caminho}" --demanda ${pronto.parciais.map(p => p.demandId).join(',')}   (simula; com --apply, apaga)`);
      return 1;
    }
    console.log(
      excluidas > 0
        ? `Nada a criar: as demais turmas já existem, e ${excluidas} foram excluídas no app depois de criadas (não são recriadas — veja os avisos).`
        : 'Nada a criar: todas as turmas do lote já existem.'
    );
    return 0;
  }

  const quantas = args.limit === null ? pronto.planos.length : Math.min(args.limit, pronto.planos.length);
  console.log(`Criando ${quantas} de ${pronto.planos.length} turma(s) que faltam · pausa de ${args.pausaSeg}s entre demandas · manifesto: ${caminho}`);
  console.log('');

  const res = await aplicar({
    planos: pronto.planos,
    nomes: pre.nomes,
    limite: args.limit,
    pausaMs: Math.round(args.pausaSeg * 1000),
    manifesto,
    leitura,
    escrita: portasDeEscrita(),
    amb: ambiente(caminho, lido?.texto ?? null),
  });

  if (res.abortou) {
    console.error(`ABORTADO antes de começar: ${res.abortou} — arquivo ${caminho}.`);
    console.error('Nada foi gravado no banco e nenhum número foi alocado. Confira o caminho e a permissão de escrita.');
    return 2;
  }

  console.log('');
  console.log(`Criadas nesta execução: ${res.criadas.length}${res.criadas.length > 0 ? ` (${res.criadas.map(c => c.demandId).join(', ')})` : ''}`);
  if (res.puladas.length > 0) console.log(`Puladas (apareceram no banco depois do pré-voo): ${res.puladas.length}`);

  if (res.parou) {
    const p = res.parou;
    console.error('');
    console.error(`PAROU em ${p.rotulo}, ${p.passo === 'manifesto' ? 'ao gravar o manifesto' : `no passo "${p.passo}"`}:`);
    console.error(`  ${p.erro}`);
    const falhou = p.passo === 'rechecagem' || p.passo === 'manifesto' ? undefined : p.passo;
    console.error(`  Passos desta demanda${p.demandId ? ` (${p.demandId})` : ''}: ${descreverPassos(p.passos, falhou)}`);
    console.error('  Nada foi tentado de novo e as turmas seguintes não foram tocadas.');
    if (p.demandId && p.completa) {
      // Todos os passos e a releitura deram certo; só a última gravação do arquivo falhou.
      console.error(`  ${p.demandId} está COMPLETA no banco — NÃO há o que desfazer.`);
      console.error(
        p.manifestoEmDia
          ? `  A nova tentativa de gravar deu certo: ${caminho} já a registra como "ok". Rode  ${COMANDO} --apply  de novo para seguir com as outras.`
          : `  ATENÇÃO: ${caminho} ainda a registra como PARCIAL (faltou anotar a releitura). Libere o arquivo (aberto em outro programa?) e rode o --apply de novo: ` +
            'ele vai pedir para desfazê-la e criá-la outra vez — é seguro, só gasta um número.'
      );
    } else if (p.demandId && !p.noManifesto) {
      // O insert só acontece depois de a entrada estar gravada no manifesto.
      console.error(`  O número ${p.demandId} foi consumido da sequence, mas NADA dessa demanda foi enviado ao banco: o manifesto não pôde ser gravado antes do insert.`);
    } else if (p.demandId) {
      if (p.passos.numero && !p.passos.demands) {
        console.error(`  O número ${p.demandId} foi consumido da sequence; confira no app se a demanda chegou a ser gravada.`);
      }
      console.error(
        p.manifestoEmDia
          ? `  A demanda está anotada como PARCIAL em ${caminho}.`
          : `  ATENÇÃO: a última gravação do manifesto falhou. ${caminho} registra ${p.demandId} como PARCIAL, mas com menos passos do que os feitos acima.`
      );
      console.error(`  Para desfazer só ela:  ${COMANDO} --undo "${caminho}" --demanda ${p.demandId}   (simula; com --apply, apaga)`);
    }
    return 1;
  }

  if (res.restantes > 0) console.log(`Faltam ${res.restantes} turma(s). Depois de conferir no app:  ${COMANDO} --apply`);
  else console.log(excluidas > 0 ? `Lote completo, menos ${excluidas} turma(s) excluída(s) no app e não recriada(s) — veja os avisos.` : 'Lote completo.');
  console.log(`Manifesto: ${caminho}`);
  console.log('  Guarde este arquivo: é o único rastro do que foi criado (o --undo e as próximas execuções dependem dele) e ele não vai para o git.');
  return 0;
}

// ───────────────────────────────────────────────────────────────────────────
// Desfazer
// ───────────────────────────────────────────────────────────────────────────

async function rodarUndo(args: Args, usuario: { id: string; email?: string | null }): Promise<number> {
  const caminho = args.undo!;
  let lido: { manifesto: Manifesto; texto: string } | null;
  try {
    lido = lerManifestoDoDisco(caminho);
  } catch (e: any) {
    console.error(`Não consegui ler o manifesto ${caminho} — ${mensagemDoErro(e)}. Nada foi apagado.`);
    return 2;
  }
  if (!lido) {
    console.error(`Manifesto não encontrado: ${caminho}`);
    return 2;
  }
  const manifesto = lido.manifesto;

  const { entradas, desconhecidas } = selecionarEntradas(manifesto, args.demandas);
  if (desconhecidas.length > 0) {
    console.error(`O manifesto ${caminho} não registra: ${desconhecidas.join(', ')}.`);
    console.error(`Registradas: ${manifesto.entradas.map(e => e.demandId).join(', ') || '(nenhuma)'}`);
    return 2;
  }

  const perfil = await lerPerfil(usuario.id);
  if (!canPerformDemandAction(perfil?.role || undefined, 'delete_demand')) {
    console.error(`Papel "${perfil?.role ?? '(sem perfil)'}" não pode excluir demanda — o app só libera para admin e analista.`);
    return 1;
  }

  const seletor = args.demandas ? ` --demanda ${args.demandas.join(',')}` : '';
  console.log(
    args.apply
      ? `${NOME_DO_LOTE.toUpperCase()} — DESFAZER (apaga no banco de produção)`
      : `${NOME_DO_LOTE.toUpperCase()} — DESFAZER, SIMULAÇÃO (só leitura; nada é apagado)`
  );
  console.log(`Manifesto: ${caminho} — ${manifesto.entradas.length} demanda(s) registradas`);
  if (args.demandas) {
    console.log(`Alcance: só ${entradas.map(e => e.demandId).join(', ')}`);
  } else {
    const vivas = manifesto.entradas.filter(e => e.status !== 'desfeito');
    const parciais = entradasParciais(manifesto);
    console.log(`Alcance: TODAS as ${vivas.length} demanda(s) ainda não desfeitas do manifesto (${vivas.length - parciais.length} completas, ${parciais.length} pela metade)`);
    if (parciais.length > 0 && parciais.length < vivas.length) {
      console.log(`  Para desfazer só as que ficaram pela metade:  ${COMANDO} --undo "${caminho}" --demanda ${parciais.map(p => p.demandId).join(',')}`);
    }
  }
  console.log('');

  const res = await desfazer({
    manifesto,
    executar: args.apply,
    somente: args.demandas,
    leitura: portasDeLeitura(usuario),
    escrita: portasDeEscrita(),
    amb: ambiente(caminho, lido.texto),
  });

  if (res.abortou) {
    console.error(`ABORTADO antes de começar: ${res.abortou} — arquivo ${caminho}.`);
    console.error('Nada foi apagado. O desfazer só começa se puder anotar no manifesto o que fizer: confira se o arquivo aceita gravação.');
    return 2;
  }

  console.log('');
  console.log(`${res.simulacao ? 'Seriam apagadas' : 'Apagadas'}: ${res.desfeitas.length}`);
  if (res.ausentes.length > 0) console.log(`Já não existiam no banco: ${res.ausentes.length} (${res.ausentes.join(', ')})`);
  if (res.jaDesfeitas.length > 0) console.log(`Já desfeitas antes: ${res.jaDesfeitas.length}`);
  for (const a of res.avisos) console.log(`[aviso] ${a}`);
  if (res.recusadas.length > 0) {
    console.error(`RECUSADAS (${res.simulacao ? 'não seriam' : 'não foram'} apagadas): ${res.recusadas.length}`);
    for (const r of res.recusadas) {
      console.error(`  ${r.demandId}:`);
      for (const m of r.motivos) console.error(`    - ${m}`);
    }
  }
  if (res.parou) {
    console.error('');
    const p = res.parou;
    console.error(`PAROU em ${p.demandId}, ${p.passo === 'manifesto' ? 'ao gravar o manifesto' : `no passo "${p.passo}"`}: ${p.erro}`);
    console.error(`  Exclusões já feitas nesta demanda: ${p.feitos.join(', ') || 'nenhuma'}. Nada foi tentado de novo e as demandas seguintes não foram tocadas.`);
    if (p.passo === 'audit_logs') {
      console.error('  A demanda já foi apagada; falta o registro da exclusão na auditoria. Rode o mesmo comando de novo para gravá-lo.');
    } else if (p.passo === 'manifesto') {
      console.error(
        p.apagada
          ? `  ${p.demandId} JÁ foi apagada do banco; só o arquivo não pôde ser gravado (e a auditoria da exclusão ainda não foi fechada).`
          : `  Nada de ${p.demandId} foi apagado; só o arquivo não pôde ser gravado.`
      );
      console.error('  Libere o arquivo (aberto em outro programa? somente leitura?) e rode o mesmo comando de novo: ele anota o que falta e fecha a auditoria.');
    } else if (p.passo === 'demands') {
      console.error(`  ATENÇÃO: ${p.demandId} continua no app, mas SEM ${p.feitos.join(', ') || 'nada apagado'} — as linhas dela que já foram apagadas.`);
      console.error('  Rode o mesmo comando de novo (o desfazer termina de onde parou). Se a exclusão seguir barrada, exclua a demanda pelo botão do app.');
    } else if (p.feitos.length > 0) {
      console.error(`  ${p.demandId} continua no app, sem as linhas já apagadas acima. Rode o mesmo comando de novo para terminar.`);
    }
    return 1;
  }
  if (res.simulacao && (res.desfeitas.length > 0 || res.ausentes.length > 0)) {
    console.log(`Para ${res.desfeitas.length > 0 ? 'apagar de verdade' : 'registrar no manifesto'}:  ${COMANDO} --undo "${caminho}"${seletor} --apply`);
  }
  return res.recusadas.length > 0 ? 1 : 0;
}

// ───────────────────────────────────────────────────────────────────────────
// main
// ───────────────────────────────────────────────────────────────────────────

async function main(): Promise<number> {
  const args = lerArgs(process.argv.slice(2));
  if ('erro' in args) {
    console.error(args.erro);
    console.error(USO);
    return 2;
  }
  if (args.ajuda) {
    console.log(USO);
    return 0;
  }

  if (chaveEhDeServico(import.meta.env.VITE_SUPABASE_ANON_KEY)) {
    console.error('A chave em VITE_SUPABASE_ANON_KEY é uma SERVICE KEY. Este script só roda com a chave anon + login de usuário.');
    return 2;
  }

  const email = process.env.IMPORT_EMAIL;
  const password = process.env.IMPORT_PASSWORD;
  if (!email || !password) {
    console.error('Defina IMPORT_EMAIL e IMPORT_PASSWORD no ambiente (sua conta de admin do app). No PowerShell:');
    console.error('  $env:IMPORT_EMAIL = "seu-email"; $env:IMPORT_PASSWORD = "sua-senha"');
    return 2;
  }

  // Uma execução que GRAVA por vez (--apply da importação ou do --undo): duas
  // ao mesmo tempo duplicariam demandas e uma apagaria do manifesto as
  // entradas da outra. A trava é pega antes do login e solta em qualquer saída.
  if (args.apply) {
    const trava = portasDaTrava();
    const eu: DonoDaTrava = { pid: process.pid, desde: new Date().toISOString(), comando: process.argv.slice(2).join(' ') };
    let pega;
    try {
      pega = adquirirTrava(trava, eu);
    } catch (e: any) {
      console.error(`ABORTADO: não consegui criar a trava ${CAMINHO_DA_TRAVA} (${mensagemDoErro(e)}). Nada foi gravado.`);
      return 2;
    }
    if (!pega.ok) {
      console.error(`ABORTADO: já há uma execução gravando neste computador (${descreverDono(pega.dono)}). Nada foi gravado.`);
      console.error('Espere ela terminar. Duas ao mesmo tempo duplicariam demandas.');
      console.error(`Se tiver certeza de que nenhuma está rodando, apague o arquivo ${CAMINHO_DA_TRAVA} e rode de novo.`);
      return 2;
    }
    if (pega.assumida) {
      console.log(`[aviso] Havia uma trava antiga, de uma execução que não terminou (${descreverDono(pega.assumida)}) e cujo processo não existe mais. Assumida.`);
      console.log('        Aquela execução pode ter parado no meio de uma demanda: o pré-voo abaixo acusa, se for o caso.');
    }
    // 'exit' roda em qualquer saída (fim normal, erro, process.exit); o Ctrl+C precisa ser convertido em saída.
    process.on('exit', () => {
      try {
        liberarTrava(trava, eu);
      } catch {
        // sem o que fazer na saída; a próxima execução assume a trava de processo morto
      }
    });
    process.on('SIGINT', () => {
      console.error('\nInterrompido (Ctrl+C). O que já foi gravado está no manifesto; rode o dry-run para ver o estado.');
      process.exit(130);
    });
  }

  const { data: auth, error: authError } = await supabase.auth.signInWithPassword({ email, password });
  if (authError || !auth?.user) {
    console.error(`Login falhou: ${authError?.message ?? 'sem usuário na resposta'}`);
    return 2;
  }

  try {
    const usuario = { id: auth.user.id, email: auth.user.email ?? null };
    return args.undo !== null ? await rodarUndo(args, usuario) : await rodarImportacao(args, usuario);
  } finally {
    // scope 'local': encerra só a sessão deste processo. O signOut padrão é
    // global e derrubaria a sessão do navegador.
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    if (error) console.error(`[aviso] não consegui encerrar a sessão local: ${error.message}`);
  }
}

/** Sai com o código só depois de esvaziar a saída (em pipe, no Windows, a escrita é assíncrona). */
const sair = (codigo: number) => {
  process.exitCode = codigo;
  process.stdout.write('', () => process.stderr.write('', () => process.exit(codigo)));
};

main()
  .then(sair)
  .catch(e => {
    console.error('Erro inesperado — nada mais foi tentado:');
    console.error(e);
    sair(2);
  });
