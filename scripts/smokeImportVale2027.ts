/**
 * SMOKE — importação da lista Vale 2027
 *
 * Rodar com:  npm run smoke:import-vale-2027
 *
 * O script de importação NÃO reutiliza uma função de criação do app (ela não
 * existe: a criação está dentro de App.tsx e Demands.tsx). Ele COPIA as peças
 * do formulário em scripts/importVale2027Copias.ts. Este smoke é o que impede
 * a cópia de envelhecer:
 *
 *   [2] recorta os trechos correspondentes de App.tsx / Demands.tsx, EXECUTA o
 *       código real do formulário e compara a saída com a das cópias — nas 53
 *       turmas do lote e numa matriz de casos fora do lote (online, híbrida,
 *       dias específicos, carro alugado, hotel…), para os ramos que o lote não
 *       usa também continuarem iguais. Se um marcador sumir ou a saída
 *       divergir, o smoke falha dizendo qual peça revisar.
 *
 * E prova o comportamento do script sem tocar no banco:
 *
 *   [1] os dados do lote (53 turmas, contagem, D/N, as 2 de fora recusadas);
 *   [3] pré-voo: cada conferência aborta quando deve;
 *   [4] --apply com banco de mentira: ordem dos passos, --limit, pausa,
 *       idempotência, parada no primeiro erro em CADA passo, releitura;
 *   [5] --undo: simulação sem escrita, ordem, recusas, exclusão barrada;
 *   [6] linha de comando, manifesto e guardas de fonte;
 *   [7] a impressão do dry-run.
 *
 * Com SMOKE_MOSTRAR_DRYRUN=1 imprime o dry-run SIMULADO (cadastros de mentira).
 *
 * Sai com código 1 se qualquer asserção falhar.
 */
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { isDeepStrictEqual } from 'util';
import { transformSync } from 'esbuild';
import { requiresLogistics } from '../domain/modalityRules';
import { findLocationAssociation, grafiaDoCadastro } from '../domain/locationCorridor';
import { isNightDemand } from '../domain/demandDays';
import {
  DEFAULT_END_TIME,
  DEFAULT_START_TIME,
  buildDemandDateTime,
  toDemandDateInput,
  toDemandTimeInput,
  toIsoFromDateInputSafe,
  toIsoFromDateTimeLocalSafe,
} from '../domain/demandDateTime';
import { isValeCompanyName, motivoLocalInvalido } from '../domain/demandLocalRules';
import { formatDateTime } from '../components/demand-form/formatters';
import { MOCK_REGIONS } from '../constants';
import * as C from './importVale2027Copias';
import * as F from './importVale2027Fluxo';
import * as L from './importVale2027Lote';

let falhas = 0;

/**
 * Impressões digitais do caminho de CRIAÇÃO de demanda no app (ver [2]), do
 * botão Excluir (que o --undo imita) e dos dados do lote (ver [1]).
 * Valores de 09/12/2026, quando as cópias foram conferidas linha a linha.
 */
const DIGITAIS = {
  addDemand: '53e3cbecb28106fb',
  handleOpenCreate: '674e66758fd1081f',
  /**
   * 17/12/2026: era '16d54632d5a76ccb'. Mudou só a grafia do Local (grafiaDoCadastro
   * antes das barreiras, o aviso de local alterado e `trainingLocal: localGravado`).
   * Revisado: para a importação nada muda — ver [2b].
   */
  handleSave: '4bfcb02c35027a46',
  /** O botão Excluir do app, que o --undo imita (guarda de concluída, texto da auditoria, marca na trilha). */
  handleDeleteDemand: 'd636a78638308aca',
  setFormDemand: 30,
  useEffect: 8,
  /** Os dados do lote (constantes, 7 treinamentos, 53 turmas, 2 fora do lote), conferidos contra a lista da Vale. */
  lote: '9fdbcca8a47aef03',
};

function check(nome: string, condicao: boolean, detalhe = '') {
  if (condicao) {
    console.log(`  ok    ${nome}`);
  } else {
    falhas++;
    console.log(`  FALHA ${nome}${detalhe ? ` — ${detalhe}` : ''}`);
  }
}

const eq = (nome: string, atual: unknown, esperado: unknown) =>
  check(nome, isDeepStrictEqual(atual, esperado), `esperado ${JSON.stringify(esperado)}, veio ${JSON.stringify(atual)}`);

const ler = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8').replace(/\r\n/g, '\n');

/** Primeira diferença entre o que o APP produz e o que a CÓPIA produz (null = idênticos). */
function dif(app: any, copia: any, p = ''): string | null {
  if (isDeepStrictEqual(app, copia)) return null;
  const obj = (v: any) => v !== null && typeof v === 'object' && !(v instanceof Set);
  if (obj(app) && obj(copia) && Array.isArray(app) === Array.isArray(copia)) {
    for (const k of new Set([...Object.keys(app), ...Object.keys(copia)])) {
      if (!(k in app)) return `${p}.${k}: só existe na cópia (${JSON.stringify(copia[k])})`;
      if (!(k in copia)) return `${p}.${k}: só existe no app (${JSON.stringify(app[k])})`;
      const d = dif(app[k], copia[k], `${p}.${k}`);
      if (d) return d;
    }
  }
  const mostra = (v: any) => (v instanceof Set ? `Set(${[...v].join(',')})` : v === undefined ? 'undefined' : JSON.stringify(v));
  return `${p || '(raiz)'}: app ${mostra(app)} × cópia ${mostra(copia)}`;
}

// ═══════════════════════════════════════════════════════════════════════════
// Cadastros de mentira (o que o banco devolveria)
// ═══════════════════════════════════════════════════════════════════════════

const T_ONLINE = 'trn-online';
const T_HIBRIDO = 'trn-hibrido';
const OUTRA_EMPRESA = 'emp-outra';

const EMPRESAS_BRUTAS = [
  { id: L.EMPRESA_ID, name: 'VALE', razao_social: null, cnpj: null, segment: null, status: 'ATIVO', logistics_type: null, cidade: null, estado: null, observations: null },
  { id: OUTRA_EMPRESA, name: 'Outra Mineradora', razao_social: null, cnpj: null, segment: null, status: 'ATIVO', logistics_type: null, cidade: null, estado: null, observations: null },
];

const treinoBruto = (id: string, name: string, hours: number | null, modality: string | null) => ({
  id, name, nr: null, category: null, area_id: null, hours, practical_hours: null, modality, status: 'ATIVO', description_short: null,
});

const TREINOS_BRUTOS = [
  ...L.SIGLAS.map(s => treinoBruto(L.TREINAMENTOS[s].id, L.TREINAMENTOS[s].nome, L.TREINAMENTOS[s].carga, 'PRESENCIAL')),
  treinoBruto(T_ONLINE, 'Curso Online', 4, 'ONLINE'),
  treinoBruto(T_HIBRIDO, 'Curso Híbrido', 24, 'HIBRIDO'),
  treinoBruto('trn-sem-modalidade', 'Sem modalidade', null, null),
];

const ASSOCS = [
  { id: 'a1', local: 'Carajás', regiao: 'Norte', corredor: 'Serra Norte', uf: 'PA', contexto: 'cliente' },
  { id: 'a2', local: 'Cauê', regiao: 'Sudeste', corredor: 'Itabira', uf: 'MG', contexto: 'cliente' },
  { id: 'a3', local: 'Sem Região', regiao: 'Lua', corredor: '', uf: '', contexto: 'cliente' },
  { id: 'a4', local: 'Sede', regiao: 'Sudeste', corredor: 'Interno', uf: 'MG', contexto: 'interna' },
];

const REGIOES_BASE = ['Nordeste', 'Norte', 'Sudeste'];

const dadosBase = (over: Partial<F.DadosDoPreVoo> = {}): F.DadosDoPreVoo => ({
  usuario: { id: 'u1', email: 'admin@exemplo.test' },
  perfil: { role: 'admin', full_name: 'Admin de Teste', email: 'admin@exemplo.test' },
  empresas: EMPRESAS_BRUTAS,
  treinamentos: TREINOS_BRUTOS,
  associacoes: ASSOCS,
  regioesDaBase: REGIOES_BASE,
  demandas: [],
  // Relógio FIXO: o smoke nunca depende da data em que roda.
  agora: '2026-12-09T12:00:00.000Z',
  ...over,
});

const contador = (prefixo: string) => {
  let n = 0;
  return () => `${prefixo}-${++n}`;
};

async function main() {
  // ═════════════════════════════════════════════════════════════════════════
  console.log('\n[1] Os dados do lote');
  // ═════════════════════════════════════════════════════════════════════════
  {
    eq('o lote tem 53 turmas', L.TURMAS.length, 53);
    eq('TOTAL_ESPERADO = 53', L.TOTAL_ESPERADO, 53);
    const porSigla = Object.fromEntries(L.SIGLAS.map(s => [s, L.TURMAS.filter(t => t.sigla === s).length]));
    eq('contagem por treinamento', porSigla, { HID: 6, HIDRI: 12, INT: 10, LUB: 5, LUBUS: 2, BRIT: 12, PNEU: 6 });
    check('turmasEsperadas bate com a contagem', L.SIGLAS.every(s => L.TREINAMENTOS[s].turmasEsperadas === porSigla[s]));
    eq('numeração 1..53 na ordem da lista', L.TURMAS.map(t => t.n), Array.from({ length: 53 }, (_, i) => i + 1));

    const chaves = L.TURMAS.map(t => `${t.sigla}|${t.dataInicio}T${t.horaInicio}|${t.dataFim}T${t.horaFim}`);
    eq('nenhuma turma repetida (treinamento + início + fim)', new Set(chaves).size, 53);
    eq('ids de treinamento distintos', new Set(L.SIGLAS.map(s => L.TREINAMENTOS[s].id)).size, 7);

    const ruins = L.TURMAS.flatMap(t => F.validarTurma(t, L.TREINAMENTOS[t.sigla].carga).map(p => `nº ${t.n}: ${p}`));
    check('as 53 passam: início antes do fim e duração compatível com a carga', ruins.length === 0, ruins[0]);

    eq('31 turmas "D" e 22 "N" na coluna Período da lista', [L.TURMAS.filter(t => t.periodo === 'D').length, L.TURMAS.filter(t => t.periodo === 'N').length], [31, 22]);
    const dnErrado = L.TURMAS.filter(
      t => isNightDemand({ dateMode: 'CONTINUO', startDate: `${t.dataInicio}T${t.horaInicio}`, endDate: `${t.dataFim}T${t.horaFim}` }) !== (t.periodo === 'N')
    );
    check('a regra de noturno do app bate com a coluna Período nas 53', dnErrado.length === 0, `nº ${dnErrado.map(t => t.n).join(', ')}`);

    const noite = (i: string, f: string) => isNightDemand({ dateMode: 'CONTINUO', startDate: i, endDate: f });
    eq('08:00–17:00 NÃO é noturna', noite('2027-01-06T08:00', '2027-01-07T17:00'), false);
    eq('07:30–16:30 NÃO é noturna', noite('2027-01-27T07:30', '2027-01-27T16:30'), false);
    eq('19:00–23:00 é noturna (fim ≥ 19:00)', noite('2027-02-05T19:00', '2027-02-05T23:00'), true);
    eq('19:00–04:00 é noturna (fim < início)', noite('2027-02-02T19:00', '2027-02-03T04:00'), true);

    // Os dados do lote foram conferidos, um a um, contra a lista da Vale. Qualquer edição neles — de propósito
    // ou por descuido — para aqui, para ser conferida de novo antes de ir para o banco.
    {
      const dados = [L.NOME_DO_LOTE, L.SUFIXO_AUDITORIA, L.SUFIXO_AUDITORIA_DESFAZER, L.EMPRESA_ID, L.LOCAL_DO_LOTE, L.ESPERADO_DO_LOCAL, L.MODALIDADE_ESPERADA, L.observacaoDaTurma('{ação}'), L.TREINAMENTOS, L.TURMAS, L.FORA_DO_LOTE];
      const atual = createHash('sha256').update(JSON.stringify(dados)).digest('hex').slice(0, 16);
      check('impressão digital: os dados do lote (constantes, 7 treinamentos, 53 turmas, 2 fora do lote)', atual === DIGITAIS.lote,
        `esperada ${DIGITAIS.lote}, agora ${atual} — os dados em scripts/importVale2027Lote.ts mudaram. Confira a mudança contra a lista da Vale; se for isso mesmo, troque a impressão digital neste smoke.`);
    }

    eq('2 turmas fora do lote', L.FORA_DO_LOTE.length, 2);
    for (const f of L.FORA_DO_LOTE) {
      const p = F.validarTurma(f, L.TREINAMENTOS[f.sigla].carga);
      check(`fora do lote ${f.sigla} ${f.dataInicio}: o script recusaria`, p.length > 0 && /duração incompatível/.test(p[0]), p.join('; '));
      check(`fora do lote ${f.sigla} ${f.dataInicio}: não está entre as 53`, !chaves.includes(`${f.sigla}|${f.dataInicio}T${f.horaInicio}|${f.dataFim}T${f.horaFim}`));
    }

    const t = (sigla: L.Sigla, i: string, f: string): L.TurmaDoLote => {
      const [di, hi] = i.split(' ');
      const [df, hf] = f.split(' ');
      return { n: 0, sigla, dataInicio: di, horaInicio: hi, dataFim: df, horaFim: hf, periodo: 'D' };
    };
    check('validação: início depois do fim é recusado', F.validarTurma(t('INT', '2027-03-02 08:00', '2027-03-01 17:00'), 8).some(p => /não é antes do fim/.test(p)));
    check('validação: data inexistente (30/02) é recusada', F.validarTurma(t('INT', '2027-02-30 08:00', '2027-02-30 17:00'), 8).some(p => /inválida/.test(p)));
    check('validação: hora 24:00 é recusada', F.validarTurma(t('INT', '2027-03-01 08:00', '2027-03-01 24:00'), 8).some(p => /inválida/.test(p)));
    check('validação: 16h em um dia de 9h é recusado', F.validarTurma(t('HID', '2027-03-01 08:00', '2027-03-01 17:00'), 16).length > 0);
    check('validação: 8h em dois dias de 9h é recusado', F.validarTurma(t('INT', '2027-03-01 08:00', '2027-03-02 17:00'), 8).length > 0);
    check('validação: 16h numa noite só (19:00 → 11:00) é recusado, mesmo com o total batendo com a carga',
      F.validarTurma(t('LUB', '2027-02-25 19:00', '2027-02-26 11:00'), 16).some(p => /encontro de 16h numa noite só/.test(p)));
    check('validação: 10h num dia (07:00 → 17:00) ainda passa para carga de 9h; 10h30 não',
      F.validarTurma(t('INT', '2027-03-01 07:00', '2027-03-01 17:00'), 9).length === 0 && F.validarTurma(t('INT', '2027-03-01 07:00', '2027-03-01 17:30'), 10).some(p => /encontro de 10,5h num dia só/.test(p)));
    eq('duração: 2 noites de 8h (19:00 → 03:00, dois dias depois)', F.duracaoDaTurma(t('HID', '2027-02-03 19:00', '2027-02-05 03:00')), { sessoes: 2, minutosPorSessao: 480, totalMinutos: 960, viraODia: true });
    eq('duração: 2 dias de 9h (08:00 → 17:00 do dia seguinte)', F.duracaoDaTurma(t('HID', '2027-01-06 08:00', '2027-01-07 17:00')), { sessoes: 2, minutosPorSessao: 540, totalMinutos: 1080, viraODia: false });

    eq('observação da turma', L.observacaoDaTurma('1024015'), 'Importação lista Vale 2027 – em cotação – Ação VES 1024015');
    eq('sufixo da auditoria', L.SUFIXO_AUDITORIA, ' | Importação lista Vale 2027');
    eq('empresa do lote', L.EMPRESA_ID, '3d37fe14-e484-4b02-91f2-88e05f99f4f3');
    eq('o que Carajás tem de devolver', L.ESPERADO_DO_LOCAL, { corredor: 'Serra Norte', uf: 'PA', regionId: '2' });
  }

  // ═════════════════════════════════════════════════════════════════════════
  console.log('\n[2] A cópia × o código REAL do formulário (recortado do fonte e executado)');
  // ═════════════════════════════════════════════════════════════════════════

  const appSrc = ler('App.tsx');
  const demandsSrc = ler('components/Demands.tsx');
  const AVISO = 'o formulário mudou; revise a peça correspondente em scripts/importVale2027Copias.ts';

  /** Recorta do fonte o trecho [inicio … fim]. Marcador sumido ou repetido = falha. */
  function recortar(
    src: string,
    nome: string,
    inicio: string,
    fim: string,
    o: { depoisDe?: string; incluirFim?: boolean } = {}
  ): string | null {
    let base = 0;
    if (o.depoisDe) {
      const a = src.indexOf(o.depoisDe);
      if (a < 0 || src.indexOf(o.depoisDe, a + 1) >= 0) {
        check(`recorte: ${nome}`, false, `âncora ${a < 0 ? 'sumiu' : 'repetida'}: ${JSON.stringify(o.depoisDe)} — ${AVISO}`);
        return null;
      }
      base = a;
    }
    const i = src.indexOf(inicio, base);
    if (i < 0) {
      check(`recorte: ${nome}`, false, `marcador de início sumiu: ${JSON.stringify(inicio)} — ${AVISO}`);
      return null;
    }
    if (!o.depoisDe && src.indexOf(inicio, i + 1) >= 0) {
      check(`recorte: ${nome}`, false, `marcador de início repetido: ${JSON.stringify(inicio)} — ${AVISO}`);
      return null;
    }
    const k = src.indexOf(fim, i + inicio.length);
    if (k < 0) {
      check(`recorte: ${nome}`, false, `marcador de fim sumiu: ${JSON.stringify(fim)} — ${AVISO}`);
      return null;
    }
    return src.slice(i, o.incluirFim === false ? k : k + fim.length);
  }

  /** Compila um trecho TypeScript do app como corpo de função. */
  function compilar(nome: string, params: string[], corpo: string | null, assincrona = false): ((...a: any[]) => any) | null {
    if (corpo === null) return null;
    try {
      const fonte = `const __f = ${assincrona ? 'async ' : ''}function (${params.join(', ')}) {\n${corpo}\n};`;
      const js = transformSync(fonte, { loader: 'ts', target: 'es2020' }).code;
      return new Function(`${js}\nreturn __f;`)();
    } catch (e: any) {
      check(`compila: ${nome}`, false, `${String(e?.message ?? e).split('\n')[0]} — ${AVISO}`);
      return null;
    }
  }

  const useCallback = (f: any) => f;
  const useMemo = (f: any) => f();

  // ── App.tsx ──
  const fMapDemandToDb = compilar('mapDemandToDb', ['useCallback'],
    recortar(appSrc, 'mapDemandToDb', 'const mapDemandToDb = useCallback(', '}, []);') && `${recortar(appSrc, 'mapDemandToDb', 'const mapDemandToDb = useCallback(', '}, []);')}\nreturn mapDemandToDb;`);
  const recNormalize = recortar(appSrc, 'normalizeDate', 'const normalizeDate = useCallback(', '}, []);');
  const recSanitizeHybrid = recortar(appSrc, 'sanitizeHybridPracticePeriod', 'const sanitizeHybridPracticePeriod = useCallback(', '[normalizeDate]\n  );');
  const fSanitizeHybrid = compilar('sanitizeHybridPracticePeriod', ['useCallback'],
    recNormalize && recSanitizeHybrid && `${recNormalize}\n${recSanitizeHybrid}\nreturn sanitizeHybridPracticePeriod;`);
  const recRegions = recortar(appSrc, 'regions', 'const regions = useMemo<Region[]>(() => {', '}, [operationalBases.regioes, AUTH_MODE]);');
  const fRegions = compilar('regions', ['useMemo', 'AUTH_MODE', 'operationalBases', 'MOCK_REGIONS'], recRegions && `${recRegions}\nreturn regions;`);
  const recMapTraining = recortar(appSrc, 'mapTrainingFromDb', 'const mapTrainingFromDb = useCallback(', '}, []);');
  const fMapTraining = compilar('mapTrainingFromDb', ['useCallback'], recMapTraining && `${recMapTraining}\nreturn mapTrainingFromDb;`);
  const recMapCompany = recortar(appSrc, 'mapCompanyFromDb', 'const mapCompanyFromDb = useCallback(', '}), []);');
  const fMapCompany = compilar('mapCompanyFromDb', ['useCallback'], recMapCompany && `${recMapCompany}\nreturn mapCompanyFromDb;`);
  // A composição do addDemand (caminho Supabase): da montagem do newDemand até o payload.
  const fimAdd = 'const payload = mapDemandToDb(newDemand, { id: nextId, number: seq });';
  const posFimAdd = appSrc.indexOf(fimAdd);
  const posIniAdd = posFimAdd < 0 ? -1 : appSrc.lastIndexOf('const newDemand = sanitizeHybridPracticePeriod({', posFimAdd);
  check('recorte: addDemand (newDemand → payload)', posFimAdd >= 0 && posIniAdd >= 0 && appSrc.indexOf(fimAdd, posFimAdd + 1) < 0, AVISO);
  const fAddDemand = compilar('addDemand', ['sanitizeHybridPracticePeriod', 'mapDemandToDb', 'd', 'nextId', 'seq'],
    posIniAdd >= 0 ? `${appSrc.slice(posIniAdd, posFimAdd + fimAdd.length)}\nreturn payload;` : null);

  // ── Demands.tsx ──
  const recGenerateId = recortar(demandsSrc, 'generateId', 'const generateId = (): string =>', '});');
  const fGenerateId = compilar('generateId', [], recGenerateId && `${recGenerateId}\nreturn generateId;`);
  const recInitial = recortar(demandsSrc, 'initialDemandState', 'const initialDemandState = (): Partial<Demand> => ({', '\n  });');
  const fInitial = compilar('initialDemandState', ['generateId'], recInitial && `${recInitial}\nreturn initialDemandState();`);
  const recLocal = recortar(demandsSrc, 'handleTrainingLocalChange', 'const handleTrainingLocalChange = (value: string) => {', 'setAutoFilledFields(newAutoFilled);\n  };');
  const fLocal = compilar('handleTrainingLocalChange', ['findLocationAssociation', 'locationAssociations', 'regions', 'setFormDemand', 'setAutoFilledFields'],
    recLocal && `${recLocal}\nreturn handleTrainingLocalChange;`);
  const recDatas = recortar(demandsSrc, 'handleDateChange/handleTimeChange', "const defaultTimeFor = (field: 'startDate' | 'endDate') =>", 'const getDateValue = ', { incluirFim: false });
  const fDatas = compilar('handleDateChange/handleTimeChange',
    ['DEFAULT_START_TIME', 'DEFAULT_END_TIME', 'toDemandTimeInput', 'toDemandDateInput', 'buildDemandDateTime', 'formDemand', 'setFormDemand', 'setResourceError'],
    recDatas && `${recDatas}\nreturn { handleDateChange, handleTimeChange };`);
  const recValid = recortar(demandsSrc, 'isFormValid', 'const isFormValid = useMemo(() => {', '}, [formDemand, localInvalido, isValeSelected]);');
  const fValid = compilar('isFormValid', ['useMemo', 'formDemand', 'localInvalido', 'isValeSelected'], recValid && `${recValid}\nreturn isFormValid;`);
  // Desde 17/12/2026 o Salvar grava a GRAFIA DO CADASTRO no Local (smoke:grafia-local):
  // `localGravado` é calculado antes das barreiras do handleSave e lido pelo sanitizedDemand.
  const recLocalGravado = recortar(demandsSrc, 'handleSave: grafia do Local', 'const localGravado = grafiaDoCadastro(', '\n  });');
  const fLocalGravado = compilar('handleSave: grafia do Local', ['grafiaDoCadastro', 'formDemand', 'locationAssociations', 'operationalBases'],
    recLocalGravado && `${recLocalGravado}\nreturn localGravado;`);
  const recSanitized = recortar(demandsSrc, 'handleSave: sanitizedDemand', "let derivedStart = formDemand.startDate || '';", 'let demandId = (formDemand.id || sanitizedDemand.id)', { incluirFim: false });
  const fSanitized = compilar('handleSave: sanitizedDemand', ['formDemand', 'requiresLogistics', 'setResourceError', 'setTimeout', 'localGravado'],
    recSanitized && `${recSanitized}\nreturn sanitizedDemand;`);
  const recAudCriar = recortar(demandsSrc, 'handleSave: auditoria da criação', 'const auditoria = await logAction({', '\n      });', { depoisDe: 'const created = await addDemand(sanitizedDemand);' });
  const fAudCriar = compilar('handleSave: auditoria da criação', ['logAction', 'sanitizedDemand', 'getCompanyName', 'getTrainingName', 'formatDateTime'],
    recAudCriar && `${recAudCriar}\nreturn auditoria;`, true);
  const recAudExcluir = recortar(demandsSrc, 'handleDeleteDemand: auditoria', 'logAction({', 'dadosDepois: null,\n      });', { depoisDe: 'deleteDemand(formDemand.id);\n      logAction({' });
  const fAudExcluir = compilar('handleDeleteDemand: auditoria', ['logAction', 'formDemand', 'getCompanyName', 'getTrainingName', 'formatDateTime'],
    recAudExcluir && `return ${recAudExcluir}`);
  const recLogistica = recortar(demandsSrc, 'handleSave: logística e blocos', 'const isOnline = !requiresLogistics(sanitizedDemand.modality);', '// 4) PDFs: enviar pendentes (CREATE e EDIT)', { incluirFim: false });
  const fLogistica = compilar('handleSave: logística e blocos',
    ['requiresLogistics', 'sanitizedDemand', 'formDemand', 'demandId', 'upsertLogisticByDemandId', 'upsertLogisticBlocks', 'toIsoFromDateTimeLocalSafe', 'toIsoFromDateInputSafe', 'console'],
    recLogistica, true);

  /** O handler inline de um <select> do formulário (a expressão dentro de onChange={…}). */
  function handlerDoSelect(nome: string, rotulo: string, fimOpcoes: string): string | null {
    const i = demandsSrc.indexOf(rotulo);
    const a = i < 0 ? -1 : demandsSrc.indexOf('onChange={', i);
    const b = a < 0 ? -1 : demandsSrc.indexOf(fimOpcoes, a);
    if (i < 0 || a < 0 || b < 0 || demandsSrc.indexOf(rotulo, i + 1) >= 0) {
      check(`recorte: ${nome}`, false, AVISO);
      return null;
    }
    return demandsSrc.slice(a + 'onChange={'.length, b);
  }
  const exprEmpresa = handlerDoSelect('select Empresa', '>Empresa / Cliente *</label><select', '}><option value="">Selecione...</option>{companies.map(');
  const fEmpresa = compilar('select Empresa', ['formDemand', 'setFormDemand'], exprEmpresa && `return (${exprEmpresa});`);
  const exprTreino = handlerDoSelect('select Treinamento', '>Treinamento *</label><select', '}><option value="">Selecione...</option>{trainings.map(');
  const fTreino = compilar('select Treinamento', ['trainings', 'formDemand', 'setFormDemand'], exprTreino && `return (${exprTreino});`);
  // O useEffect que força a modalidade do treinamento.
  const posEfeito = demandsSrc.indexOf('if (!formDemand.trainingId) return;');
  const iniEfeito = posEfeito < 0 ? -1 : demandsSrc.lastIndexOf('useEffect(() => {', posEfeito);
  const fimEfeitoTxt = '}, [formDemand.trainingId, trainings]);';
  const fimEfeito = iniEfeito < 0 ? -1 : demandsSrc.indexOf(fimEfeitoTxt, iniEfeito);
  check('recorte: efeito da modalidade', iniEfeito >= 0 && fimEfeito >= 0, AVISO);
  const fEfeito = compilar('efeito da modalidade', ['useEffect', 'formDemand', 'trainings', 'setFormDemand'],
    fimEfeito >= 0 ? demandsSrc.slice(iniEfeito, fimEfeito + fimEfeitoTxt.length) : null);

  const tudoCompilou = [
    fMapDemandToDb, fSanitizeHybrid, fRegions, fMapTraining, fMapCompany, fAddDemand, fGenerateId, fInitial, fLocal, fDatas,
    fValid, fLocalGravado, fSanitized, fAudCriar, fAudExcluir, fLogistica, fEmpresa, fTreino, fEfeito,
  ].every(Boolean);
  check('19 peças do formulário recortadas e compiladas', tudoCompilou, AVISO);

  // [2b] GRAFIA DO CADASTRO (17/12/2026). O Salvar do app passou a trocar o Local
  // digitado pela grafia do cadastro quando eles casam sem caixa/acento/espaço. A cópia
  // (montarSanitizedDemand) NÃO repete isso de propósito: o fluxo só grava `assoc.local`
  // — a grafia EXATA de uma associação —, e para ela a função devolve o próprio texto,
  // qualquer que seja a lista de Locais de Treinamento do banco. Se o fluxo um dia gravar
  // outro texto, a primeira guarda cai e a cópia precisa ganhar a regra.
  if (fLocalGravado) {
    check('fonte: o fluxo da importação grava a grafia da associação (assoc.local)',
      ler('scripts/importVale2027Fluxo.ts').includes('localGravado = assoc.local;'), AVISO);
    const doCliente = ASSOCS.filter(a => a.contexto === 'cliente');
    const hostis = { locaisTreinamento: doCliente.map(a => a.local.toUpperCase()).concat(['carajas', 'CAUE']) };
    const lg = (local: string, bases: any) => fLocalGravado(grafiaDoCadastro, { trainingLocal: local }, doCliente, bases);
    check('o Salvar do app mantém a grafia de cada associação, mesmo com quase-homônimos nos Locais',
      doCliente.every(a => lg(a.local, hostis) === a.local && lg(a.local, { locaisTreinamento: [] }) === a.local));
    // E a regra está mesmo ligada no app (senão a guarda acima não provaria nada):
    eq('o Salvar do app troca "carajas" pela grafia da associação', lg('carajas', { locaisTreinamento: [] }), 'Carajás');
  }

  // Guardas literais: o que a cópia assume e não dá para executar isolado.
  {
    const g = (nome: string, src: string, trecho: string) => check(`fonte: ${nome}`, src.includes(trecho), AVISO);
    g('nome da empresa com fallback N/A', demandsSrc, "const getCompanyName = (id: string) => companies.find(c => c.id === id)?.name || 'N/A';");
    g('nome do treinamento com fallback N/A', demandsSrc, "const getTrainingName = (id: string) => trainings.find(t => t.id === id)?.name || 'N/A';");
    g('isValeSelected = nome da empresa contém VALE', demandsSrc, 'return isValeCompanyName(companies.find(c => c.id === formDemand.companyId)?.name);');
    g('localInvalido vem de motivoLocalInvalido', demandsSrc, '() => motivoLocalInvalido(formDemand.trainingLocal, formDemand.modality, isValeSelected),');
    g('campo Local chama handleTrainingLocalChange', demandsSrc, 'onChange={(e) => handleTrainingLocalChange(e.target.value)}');
    g('campo Observações grava em observations', demandsSrc, 'onChange={(e) => setFormDemand({...formDemand, observations: e.target.value})}');
    g('formulário novo abre com initialDemandState()', demandsSrc, 'useState<DemandFormState>(initialDemandState())');
    g('após criar, o id vai para o sanitizedDemand', demandsSrc, 'sanitizedDemand.id = created.id;');
    g('medição: id MEA-<demanda>', ler('services/measurements.ts'), 'id: `MEA-${demandId}`,');
    g('medição: só cria quando falta', ler('services/measurements.ts'), "{ onConflict: 'demand_id', ignoreDuplicates: true }");
    g('logística: id LOG-<demanda>', ler('services/logistics.ts'), 'return `LOG-${demandId}`;');
    g('blocos: lista vazia = só o delete (usado no --undo)', ler('services/logistics.ts'), 'if (blocks.length === 0) return;');
    g('auditoria devolve ok:false em vez de lançar', ler('services/auditLog.ts'), 'return { ok: false, error };');

    // As duas barreiras do início do handleSave, nessa ordem.
    const b1 = demandsSrc.indexOf('if (isValeSelected && localInvalido) {');
    const b2 = demandsSrc.indexOf('if (!isFormValid) return;');
    check('fonte: handleSave barra local da Vale e depois isFormValid', b1 >= 0 && b2 > b1, AVISO);

    // Ordem das gravações no ramo CREATE.
    const ordem = [
      'const created = await addDemand(sanitizedDemand);',
      'const auditoria = await logAction({',
      'await upsertLogisticByDemandId(demandId, {',
      'await upsertLogisticBlocks(demandId, [...locoBlockRows, ...hospBlockRows]);',
      'await ensureMeasurementForDemand(demandId)',
    ];
    let pos = -1;
    let emOrdem = true;
    for (const trecho of ordem) {
      const p = demandsSrc.indexOf(trecho, pos + 1);
      if (p < 0) emOrdem = false;
      pos = p;
    }
    check('fonte: ordem do formulário — demands → audit_logs → logistic_allocations → logistic_blocks → measurements', emOrdem, AVISO);
    const pAloc = appSrc.indexOf('await allocateDemandId()');
    const pIns = appSrc.indexOf('await insertDemand(payload)');
    check('fonte: addDemand aloca o número antes do insert', pAloc >= 0 && posIniAdd > pAloc && pIns > posFimAdd, AVISO);
  }

  // Impressões digitais: os recortes acima EXECUTAM as peças que a cópia
  // reproduz, mas não enxergam o que mudar em volta delas — uma gravação nova
  // no ramo de criação, uma guarda nova antes do salvar, um campo preenchido
  // ao abrir o "Nova Demanda". Para isso, o texto inteiro do caminho de criação
  // fica travado: mudou uma vírgula ali, o smoke para e pede revisão humana.
  {
    // Só o espaço DENTRO de cada linha é normalizado (e linha em branco, ignorada). As quebras de linha ficam:
    // juntar uma linha de código ao comentário "//" de cima tira o código de execução sem mudar mais nada.
    const digital = (texto: string) =>
      createHash('sha256').update(texto.split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(l => l !== '').join('\n')).digest('hex').slice(0, 16);
    check('impressão digital: enxerga código juntado a um comentário, e não liga para recuo nem linha em branco',
      digital('a();\n// nota\nb();') !== digital('a();\n// nota b();') && digital('a();\n\n   b();  ') === digital('  a();\nb();'));
    const COMO_ATUALIZAR =
      'o caminho de CRIAÇÃO de demanda mudou neste trecho. Confira se a mudança altera o que o formulário grava ao criar; se alterar, ' +
      'atualize scripts/importVale2027Copias.ts (e o fluxo). Depois troque a impressão digital neste smoke pela nova. ' +
      '(Se as 53 demandas já foram importadas e o script não vai mais rodar, este smoke pode ser aposentado.)';
    const travar = (nome: string, trecho: string | null, esperada: string, como = COMO_ATUALIZAR) => {
      if (trecho === null) return;
      const atual = digital(trecho);
      check(`impressão digital: ${nome}`, atual === esperada, `esperada ${esperada}, agora ${atual} — ${como}`);
    };

    // App.tsx — o addDemand inteiro (do início até o próximo callback).
    travar('App.tsx › addDemand',
      recortar(appSrc, 'addDemand (inteiro)', 'const addDemand = useCallback(', 'const updateDemand = useCallback(', { incluirFim: false }),
      DIGITAIS.addDemand);

    // Demands.tsx — o que o botão "Nova Demanda" faz ao abrir o formulário.
    const recAbrir = recortar(demandsSrc, 'handleOpenCreate', 'const handleOpenCreate = () => {', 'const handleOpenView = (demand: Demand) => {', { incluirFim: false });
    check('fonte: "Nova Demanda" abre o formulário com initialDemandState(), sem campo a mais',
      !!recAbrir && recAbrir.includes('setFormDemand(initialDemandState());') && recAbrir.split('setFormDemand(').length - 1 === 1, AVISO);
    travar('Demands.tsx › handleOpenCreate', recAbrir, DIGITAIS.handleOpenCreate);

    // Demands.tsx — o handleSave SEM o corpo do ramo de edição (que a importação não usa).
    const iniSave = demandsSrc.indexOf('const handleSave = async () => {');
    const iniEdit = demandsSrc.indexOf('    } else {\n      await Promise.resolve(updateDemand(sanitizedDemand));');
    // O ramo de edição FECHA na 1ª linha que é só "    }" depois de abrir (o corpo dele é todo mais recuado).
    // Só o corpo dele fica de fora: do "}" em diante — inclusive o que vier a ser escrito entre esse "}" e o
    // "if (!demandId)" — roda também na criação, e entra na digital.
    const FECHA = '\n    }\n';
    const fimEdit = demandsSrc.indexOf(FECHA, iniEdit + 1);
    const posDepois = demandsSrc.indexOf('    if (!demandId) {\n      setIsModalOpen(false);', iniEdit);
    const fimSave = demandsSrc.indexOf('const handleOpenAllocationModal = () => {', posDepois);
    const unico = (s: string) => demandsSrc.indexOf(s) >= 0 && demandsSrc.indexOf(s, demandsSrc.indexOf(s) + 1) < 0;
    const achouSave =
      iniSave >= 0 && iniEdit > iniSave && fimEdit > iniEdit && posDepois > fimEdit && fimSave > posDepois &&
      unico('const handleSave = async () => {') && unico('await Promise.resolve(updateDemand(sanitizedDemand));') && unico('const handleOpenAllocationModal = () => {');
    check('recorte: handleSave (caminho de criação, sem o ramo de edição)', achouSave, AVISO);
    check('fonte: entre o fim do ramo de edição e o "if (!demandId)" do handleSave não há código (o que houver ali roda na criação)',
      achouSave && demandsSrc.slice(fimEdit + FECHA.length, posDepois).trim() === '', AVISO);
    travar('Demands.tsx › handleSave (criação)', achouSave ? `${demandsSrc.slice(iniSave, iniEdit)}\n/* corpo do ramo de edição */${demandsSrc.slice(fimEdit, fimSave)}` : null, DIGITAIS.handleSave);

    // Demands.tsx — por onde o handleSave é chamado: o botão Salvar (travado por isFormValid e isSaving) e os dois "salvar mesmo assim".
    eq('fonte: o botão Salvar segue ligado a handleSave e travado por isFormValid/isSaving (1 vez cada); fora dele, handleSave() é chamado em 2 confirmações',
      [demandsSrc.split('onClick={handleSave}').length - 1, demandsSrc.split('disabled={!isFormValid || isSaving}').length - 1, demandsSrc.split('handleSave()').length - 1], [1, 1, 2]);

    // Demands.tsx — o botão Excluir inteiro: o --undo repete a guarda de CONCLUÍDA, o texto da auditoria e a marca na trilha.
    travar('Demands.tsx › handleDeleteDemand',
      recortar(demandsSrc, 'handleDeleteDemand (inteiro)', 'const handleDeleteDemand = () => {', '// --- CANCELAMENTO (regras em domain/demandCancellation.ts) ---', { incluirFim: false }),
      DIGITAIS.handleDeleteDemand,
      'o botão Excluir do app mudou. Confira se muda a guarda de demanda CONCLUÍDA, o texto da auditoria ou a marca na trilha; se mudar, ' +
      'atualize o desfazer (seção 10 de scripts/importVale2027Fluxo.ts) e montarAuditoriaExcluir nas cópias. Depois troque a impressão digital neste smoke pela nova.');

    // Um setFormDemand ou um useEffect novo, em qualquer ponto do formulário, pode preencher campo na criação.
    eq(`fonte: Demands.tsx continua com ${DIGITAIS.setFormDemand} chamadas a setFormDemand( e ${DIGITAIS.useEffect} useEffect( — se mudou, veja se o novo mexe no formulário de criação`,
      [demandsSrc.split('setFormDemand(').length - 1, demandsSrc.split('useEffect(').length - 1], [DIGITAIS.setFormDemand, DIGITAIS.useEffect]);
  }

  if (tudoCompilou) {
    // ── os mapeamentos de cadastro ──
    const dTreino = TREINOS_BRUTOS.map(r => {
      const app = fMapTraining!(useCallback)(r);
      return dif({ id: app.id, name: app.name, hours: app.hours, modality: app.modality, status: app.status }, C.mapTrainingFromDb(r));
    }).find(Boolean);
    check('mapTrainingFromDb: id, nome, carga, modalidade e status iguais (inclui carga e modalidade nulas)', !dTreino, dTreino ?? '');
    const dEmpresa = [...EMPRESAS_BRUTAS, { id: 'x', name: null }].map(r => {
      const app = fMapCompany!(useCallback)(r);
      return dif({ id: app.id, name: app.name }, C.mapCompanyFromDb(r));
    }).find(Boolean);
    check('mapCompanyFromDb: id e nome iguais (inclui nome nulo)', !dEmpresa, dEmpresa ?? '');

    // ── regiões ──
    const casosRegiao: Array<[string[], string]> = [[REGIOES_BASE, 'supabase'], [['Norte', 'Marte'], 'supabase'], [[], 'supabase'], [REGIOES_BASE, 'mock']];
    const dRegiao = casosRegiao.map(([base, modo]) =>
      dif(fRegions!(useMemo, modo, { regioes: base }, MOCK_REGIONS), C.regioesDoApp(base, modo))
    ).find(Boolean);
    check('regions: mesma lista (base do banco casada por nome, região desconhecida, base vazia, modo mock)', !dRegiao, dRegiao ?? '');

    // ── generateId ──
    {
      const original = Math.random;
      const semente = () => {
        let s = 42;
        Math.random = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
      };
      try {
        semente();
        const doApp = [fGenerateId!()(), fGenerateId!()()];
        semente();
        const daCopia = [C.generateId(), C.generateId()];
        eq('generateId: mesma sequência com o mesmo acaso', daCopia, doApp);
        check('generateId: formato UUID v4', doApp.every(u => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(u)), doApp[0]);
      } finally {
        Math.random = original;
      }
    }

    // ── estado inicial ──
    {
      const d = dif(fInitial!(contador('id')), C.initialDemandState(contador('id')));
      check('initialDemandState: estado inicial idêntico (1 bloco de locomoção e 1 de hospedagem vazios)', !d, d ?? '');
    }

    // ── o formulário REAL, gesto a gesto ──
    const companies = EMPRESAS_BRUTAS.map(r => fMapCompany!(useCallback)(r));
    const trainings = TREINOS_BRUTOS.map(r => fMapTraining!(useCallback)(r));
    const regions = fRegions!(useMemo, 'supabase', { regioes: REGIOES_BASE }, MOCK_REGIONS);
    const getCompanyName = (id: string) => companies.find((c: any) => c.id === id)?.name || 'N/A';
    const getTrainingName = (id: string) => trainings.find((t: any) => t.id === id)?.name || 'N/A';

    const app = {
      empresa(form: any, id: string) {
        let s = form;
        fEmpresa!(s, (v: any) => { s = v; })({ target: { value: id } });
        return s;
      },
      treinamento(form: any, id: string) {
        let s = form;
        fTreino!(trainings, s, (v: any) => { s = v; })({ target: { value: id } });
        // re-render + efeito
        fEfeito!((efeito: any) => { efeito(); }, s, trainings, (fn: any) => { s = fn(s); });
        return s;
      },
      local(form: any, value: string, assocs: any[] = ASSOCS) {
        let s = form;
        let auto: Set<string> = new Set();
        fLocal!(findLocationAssociation, assocs, regions, (fn: any) => { s = fn(s); }, (a: Set<string>) => { auto = a; })(value);
        return { form: s, autoFilled: auto };
      },
      data(form: any, campo: 'startDate' | 'endDate', val: string) {
        let s = form;
        fDatas!(DEFAULT_START_TIME, DEFAULT_END_TIME, toDemandTimeInput, toDemandDateInput, buildDemandDateTime, s, (fn: any) => { s = fn(s); }, () => {})
          .handleDateChange(campo, val);
        return s;
      },
      hora(form: any, campo: 'startDate' | 'endDate', val: string) {
        let s = form;
        fDatas!(DEFAULT_START_TIME, DEFAULT_END_TIME, toDemandTimeInput, toDemandDateInput, buildDemandDateTime, s, (fn: any) => { s = fn(s); }, () => {})
          .handleTimeChange(campo, val);
        return s;
      },
      valido(form: any): boolean {
        const isVale = isValeCompanyName(companies.find((c: any) => c.id === form.companyId)?.name);
        const localInvalido = motivoLocalInvalido(form.trainingLocal, form.modality, isVale);
        if (isVale && localInvalido) return false;
        return fValid!(useMemo, form, localInvalido, isVale);
      },
      isFormValid: (form: any, localInvalido: string | null, isVale: boolean): boolean => fValid!(useMemo, form, localInvalido, isVale),
      sanitized(form: any): { ok: true; sanitizedDemand: any } | { ok: false; motivo: string } {
        let erro: string | null = null;
        // A grafia do Local como o handleSave real a calcula: associações de cliente do
        // fixture; Locais de Treinamento vazios (a importação não os lê — e o Local dela
        // já é a grafia EXATA de uma associação, que vence qualquer lista; ver [2b]).
        const localGravado = fLocalGravado!(grafiaDoCadastro, form, ASSOCS.filter(a => a.contexto === 'cliente'), { locaisTreinamento: [] });
        const s = fSanitized!(form, requiresLogistics, (m: string | null) => { if (m) erro = m; }, () => 0, localGravado);
        return s ? { ok: true, sanitizedDemand: s } : { ok: false, motivo: erro ?? '(sem mensagem)' };
      },
      linhaDemands: (d: any, id: string, seq: number) => fAddDemand!(fSanitizeHybrid!(useCallback), fMapDemandToDb!(useCallback), d, id, seq),
      auditoriaCriar: (s: any) => fAudCriar!(async (p: any) => p, s, getCompanyName, getTrainingName, formatDateTime),
      auditoriaExcluir: (f: any) => fAudExcluir!((p: any) => p, f, getCompanyName, getTrainingName, formatDateTime),
      async logistica(form: any, sanitized: any, demandId: string) {
        const cap: any = { erros: [] };
        await fLogistica!(
          requiresLogistics, sanitized, form, demandId,
          async (id: string, patch: any) => { cap.idLogistica = id; cap.patch = patch; return { data: {}, error: null }; },
          async (id: string, blocos: any[]) => { cap.idBlocos = id; cap.blocos = blocos; },
          toIsoFromDateTimeLocalSafe, toIsoFromDateInputSafe,
          { error: (...a: any[]) => cap.erros.push(a.map(String).join(' ')) }
        );
        return cap;
      },
    };

    const ctx: F.ContextoDoLote = {
      companies: EMPRESAS_BRUTAS.map(C.mapCompanyFromDb),
      trainings: TREINOS_BRUTOS.map(C.mapTrainingFromDb),
      associacoes: ASSOCS,
      regions: C.regioesDoApp(REGIOES_BASE),
      localGravado: 'Carajás',
    };
    const nomes: F.Nomes = { empresa: C.nomeDaEmpresa(ctx.companies), treinamento: C.nomeDoTreinamento(ctx.trainings) };

    /** Compara, para um formulário preenchido, tudo o que o app gravaria × o que a cópia gravaria. */
    async function compararGravacoes(rotulo: string, form: any, erros: string[]) {
      const isVale = isValeCompanyName(getCompanyName(form.companyId));
      const localInvalido = motivoLocalInvalido(form.trainingLocal, form.modality, isVale);
      if (app.isFormValid(form, localInvalido, isVale) !== C.isFormValid(form, localInvalido, isVale)) erros.push(`${rotulo}: isFormValid diverge`);
      if (app.valido(form) !== (C.motivoQueOFormularioRecusa(form, isVale) === null)) erros.push(`${rotulo}: a barreira do salvar diverge`);

      const a = app.sanitized(form);
      const c = C.montarSanitizedDemand(form);
      if (a.ok !== c.ok) { erros.push(`${rotulo}: um aceita e o outro recusa as datas`); return; }
      if (a.ok === false || c.ok === false) {
        if (a.ok === false && c.ok === false && a.motivo !== c.motivo) erros.push(`${rotulo}: mensagem de recusa diverge`);
        return;
      }
      const d1 = dif(a.sanitizedDemand, c.sanitizedDemand);
      if (d1) erros.push(`${rotulo}: sanitizedDemand${d1}`);

      const id = 'DEM-9001';
      const d2 = dif(app.linhaDemands(a.sanitizedDemand, id, 9001), C.montarLinhaDemands(c.sanitizedDemand, id, 9001));
      if (d2) erros.push(`${rotulo}: linha de demands${d2}`);

      const sa = { ...a.sanitizedDemand, id };
      const sc = { ...c.sanitizedDemand, id };
      const d3 = dif(await app.auditoriaCriar(sa), C.montarAuditoriaCriar(sc, nomes.empresa, nomes.treinamento));
      if (d3) erros.push(`${rotulo}: auditoria da criação${d3}`);
      const d4 = dif(app.auditoriaExcluir(sa), C.montarAuditoriaExcluir(sc, nomes.empresa, nomes.treinamento));
      if (d4) erros.push(`${rotulo}: auditoria da exclusão${d4}`);

      const cap = await app.logistica(form, sa, id);
      if (cap.erros.length > 0) erros.push(`${rotulo}: o código do app caiu no catch (${cap.erros[0]})`);
      const d5 = dif(cap.patch, C.montarPatchLogistica(sc));
      if (d5) erros.push(`${rotulo}: patch de logística${d5}`);
      const d6 = dif(cap.blocos, C.montarLinhasDeBloco(form, sc));
      if (d6) erros.push(`${rotulo}: linhas de bloco${d6}`);
      if (cap.idLogistica !== id || cap.idBlocos !== id) erros.push(`${rotulo}: o app gravou logística em outro id`);
    }

    // ── as 53 turmas: o formulário real, gesto a gesto, contra o script ──
    {
      const errosForm: string[] = [];
      const errosGrav: string[] = [];
      const errosPlano: string[] = [];
      const idsApp = contador('blk');
      const idsCopia = contador('blk');
      for (const turma of L.TURMAS) {
        const treino = L.TREINAMENTOS[turma.sigla];
        let f = fInitial!(idsApp);
        f = app.empresa(f, L.EMPRESA_ID);
        f = app.treinamento(f, treino.id);
        f = app.local(f, 'Carajás').form;
        f = app.data(f, 'startDate', turma.dataInicio);
        f = app.hora(f, 'startDate', turma.horaInicio);
        f = app.data(f, 'endDate', turma.dataFim);
        f = app.hora(f, 'endDate', turma.horaFim);
        f = { ...f, observations: L.observacaoDaTurma(treino.acaoVes) };

        const plano = F.montarPlano(turma, ctx, idsCopia);
        const d = dif(f, plano.formDemand);
        if (d) errosForm.push(`nº ${turma.n}: ${d}`);
        if (!app.valido(f)) errosForm.push(`nº ${turma.n}: o formulário real não deixaria salvar`);
        if (plano.problemas.length > 0) errosPlano.push(`nº ${turma.n}: ${plano.problemas.join('; ')}`);
        await compararGravacoes(`nº ${turma.n}`, f, errosGrav);

        // E o que o script de fato manda (montarGravacoes) é o que o app mandaria.
        const a = app.sanitized(f);
        if (a.ok && plano.sanitizedDemand) {
          const id = `DEM-${7000 + turma.n}`;
          const g = F.montarGravacoes(plano, id, 7000 + turma.n, nomes);
          const sa = { ...a.sanitizedDemand, id };
          const audApp = await app.auditoriaCriar(sa);
          const cap = await app.logistica(f, sa, id);
          const ds = [
            dif(app.linhaDemands(a.sanitizedDemand, id, 7000 + turma.n), g.linhaDemands),
            dif({ ...audApp, descricao: `${audApp.descricao} | Importação lista Vale 2027` }, g.auditoria),
            dif(cap.patch, g.patchLogistica),
            dif(cap.blocos, g.blocos),
          ].filter(Boolean);
          if (ds.length > 0) errosPlano.push(`nº ${turma.n}: ${ds[0]}`);
          if (g.logisticaId !== `LOG-${id}` || g.medicaoId !== `MEA-${id}`) errosPlano.push(`nº ${turma.n}: ids de logística/medição`);
        } else {
          errosPlano.push(`nº ${turma.n}: sem sanitizedDemand`);
        }
      }
      check('53 turmas: o estado do formulário preenchido é idêntico (empresa → treinamento → local → datas → observação)', errosForm.length === 0, errosForm[0]);
      check('53 turmas: sanitizedDemand, linha de demands, auditoria, logística e blocos idênticos aos do app', errosGrav.length === 0, errosGrav[0]);
      check('53 turmas: o que o script envia (com o sufixo na auditoria) é o que o app enviaria', errosPlano.length === 0, errosPlano[0]);
    }

    // ── o que as 53 linhas de demands carregam ──
    {
      const planos = L.TURMAS.map(t => F.montarPlano(t, ctx, contador('b')));
      const linhas = planos.map((p, i) => F.montarGravacoes(p, `DEM-${8000 + i}`, 8000 + i, nomes).linhaDemands);
      const fixos = linhas.every(l =>
        l.tipo === 'cliente' && l.company_id === L.EMPRESA_ID && l.training_local === 'Carajás' && l.corredor === 'Serra Norte' &&
        l.region_id === '2' && l.demand_state === 'PA' && l.modality === 'PRESENCIAL' && l.date_mode === 'CONTINUO' &&
        l.specific_dates === null && l.status === 'NOVA' && l.instructor_id === null && l.client_demand_id === null &&
        l.requester === null && l.matriculador === null && l.approver === null && l.analyst === null &&
        l.practice_start_date === null && l.practice_end_date === null && l.confirmation_status === null &&
        l.cancel_reason === null && l.cancelled_at === null && l.categoria_interna === null && l.horas_previstas === null
      );
      check('53 linhas: campos fixos do lote (Vale, Carajás, Serra Norte, região 2, PA, PRESENCIAL, NOVA; ID SAP, solicitante e matriculador nulos)', fixos);
      const RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
      check('53 linhas: início e fim são STRINGS de hora de parede, sem fuso ("2027-02-03T19:00")',
        linhas.every((l, i) => typeof l.start_date === 'string' && typeof l.end_date === 'string' && RE.test(l.start_date) && RE.test(l.end_date) &&
          l.start_date === `${L.TURMAS[i].dataInicio}T${L.TURMAS[i].horaInicio}` && l.end_date === `${L.TURMAS[i].dataFim}T${L.TURMAS[i].horaFim}`));
      check('53 linhas: observação com a marca do lote e a Ação VES do treinamento',
        linhas.every((l, i) => l.observations === `Importação lista Vale 2027 – em cotação – Ação VES ${L.TREINAMENTOS[L.TURMAS[i].sigla].acaoVes}`));
      const g = F.montarGravacoes(planos[4], 'DEM-8004', 8004, nomes);
      eq('texto da auditoria = o do formulário + o sufixo do lote', g.auditoria.descricao,
        'Demanda DEM-8004 criada | Empresa: VALE | Treinamento: Hidráulica - Básica | Início: 03/02/2027 19:00 | Local: Carajás | Importação lista Vale 2027');
      eq('dados_depois da auditoria leva o id e os blocos do formulário', [g.auditoria.dadosDepois.id, g.auditoria.dadosDepois.logisticasLocomocao.length, g.auditoria.dadosDepois.logisticasHospedagem.length], ['DEM-8004', 1, 1]);
      eq('logística nasce vazia e PENDENTE', [g.patchLogistica.start_date, g.patchLogistica.end_date, g.patchLogistica.transport_mode, g.patchLogistica.lodging_mode, g.patchLogistica.has_car, g.patchLogistica.has_hotel, g.patchLogistica.overall_status],
        ['2027-02-03', '2027-02-05', null, null, false, false, 'PENDENTE']);
      eq('2 blocos vazios: LOCOMOCAO e HOSPEDAGEM', g.blocos.map(b => [b.block_type, b.block_order, b.transport_mode, b.lodging_mode]), [['LOCOMOCAO', 0, null, null], ['HOSPEDAGEM', 0, null, null]]);
      eq('os ids dos blocos são os do formulário', g.blocos.map(b => b.id), planos[4].blocoIds);
    }

    // ── matriz fora do lote: os ramos que as 53 turmas não exercitam ──
    {
      const base = () => {
        let f = fInitial!(contador('m'));
        f = app.empresa(f, L.EMPRESA_ID);
        f = app.treinamento(f, L.TREINAMENTOS.HID.id);
        f = app.local(f, 'Carajás').form;
        f = app.hora(app.data(f, 'startDate', '2027-06-01'), 'startDate', '08:00');
        f = app.hora(app.data(f, 'endDate', '2027-06-02'), 'endDate', '17:00');
        return f;
      };
      const loco = (over: any) => ({ id: 'L1', transportType: null, rentalCompany: 'Localiza', carCategory: 'Grupo CE', rentalAgencyLocation: '', rentalLocator: '', ...over });
      const hosp = (over: any) => ({ id: 'H1', accommodationType: null, hotelPayment: null, ...over });

      const casos: Array<[string, any]> = [
        ['vazio', fInitial!(contador('m'))],
        ['sem treinamento', { ...base(), trainingId: '' }],
        ['sem fim', { ...base(), endDate: '' }],
        ['início sem hora', { ...base(), startDate: '2027-06-01' }],
        ['sem estado', { ...base(), demandState: '' }],
        ['Vale sem local', { ...base(), trainingLocal: '' }],
        ['Vale com N/A', app.local(base(), 'N/A').form],
        ['outra empresa sem local', { ...app.empresa(base(), OUTRA_EMPRESA), trainingLocal: '' }],
        ['início depois do fim', { ...base(), startDate: '2027-06-03T08:00' }],
        ['online', app.local(app.treinamento(app.empresa(base(), OUTRA_EMPRESA), T_ONLINE), 'N/A').form],
        ['online com blocos preenchidos', { ...app.treinamento(app.empresa(base(), OUTRA_EMPRESA), T_ONLINE), logisticasLocomocao: [loco({ transportType: 'Carro Alugado', rentalLocator: 'ABC' })], logisticasHospedagem: [hosp({ accommodationType: 'Hotel', hotelName: 'H' })] }],
        ['híbrida com prática dentro', { ...app.treinamento(base(), T_HIBRIDO), practiceStartDate: '2027-06-01', practiceEndDate: '2027-06-02' }],
        ['híbrida com prática fora', { ...app.treinamento(base(), T_HIBRIDO), practiceStartDate: '2027-05-01', practiceEndDate: '2027-06-02' }],
        ['híbrida com prática pela metade', { ...app.treinamento(base(), T_HIBRIDO), practiceStartDate: '2027-06-01' }],
        ['presencial com prática (descartada)', { ...base(), practiceStartDate: '2027-06-01', practiceEndDate: '2027-06-02' }],
        ['dias específicos', { ...base(), dateMode: 'DIAS_ESPECIFICOS', specificDates: [{ data: '2027-06-05', horarioInicio: '19:00', horarioFim: '23:00' }, { data: '2027-06-02', horarioInicio: '08:00', horarioFim: '12:00' }] }],
        ['dias específicos sem dia', { ...base(), dateMode: 'DIAS_ESPECIFICOS', specificDates: [] }],
        ['carro alugado + hotel', { ...base(), logisticasLocomocao: [loco({ transportType: 'Carro Alugado', rentalAgencyLocation: 'Marabá', rentalLocator: 'XYZ9', rentalCheckIn: '2027-05-31T18:00', rentalCheckOut: '2027-06-03T09:00' })], logisticasHospedagem: [hosp({ accommodationType: 'Hotel', hotelName: 'Hotel A', hotelCity: 'Parauapebas', hotelCheckIn: '2027-05-31', hotelCheckOut: '2027-06-03', hotelPayment: 'Reembolso', hotelReceiptUrls: ['u1'] })] }],
        ['carro alugado sem empresa nem categoria + hotel sem pagamento', { ...base(), logisticasLocomocao: [loco({ transportType: 'Carro Alugado', rentalCompany: '', carCategory: '' })], logisticasHospedagem: [hosp({ accommodationType: 'Hotel' })] }],
        ['táxi com recibo + N/A', { ...base(), logisticasLocomocao: [loco({ transportType: 'Táxi', receiptUrls: ['r1', 'r2'] })], logisticasHospedagem: [hosp({ accommodationType: 'N/A' })] }],
        ['outros com descrição', { ...base(), logisticasLocomocao: [loco({ transportType: 'Outros', otherTransportDescription: 'Van', rentalCheckIn: '2027-06-01T07:00', receiptUrls: [] })] }],
        ['carro próprio, aplicativo e N/A com dono', { ...base(), logisticasLocomocao: [loco({ transportType: 'Carro Próprio', instructorName: 'Fulano', instructorId: 'i1' }), loco({ id: 'L2', transportType: 'Carro Aplicativo', receiptUrls: ['r'] }), loco({ id: 'L3', transportType: 'N/A' })], logisticasHospedagem: [hosp({ accommodationType: 'Hotel', instructorName: 'Fulano', instructorId: 'i1' }), hosp({ id: 'H2' })] }],
        ['sem blocos', { ...base(), logisticasLocomocao: [], logisticasHospedagem: undefined }],
        ['campos de texto com espaços e os de cancelamento', { ...base(), clientDemandId: '  4500123  ', requester: '  ', approver: 'Ana', analyst: 'Bia', matriculador: ' Caio ', confirmationStatus: 'CONFIRMADA', cancelReason: 'x', cancelledAt: '2027-01-01T00:00:00Z', cancelNote: 'n', statusBeforeCancel: 'NOVA', status: 'CANCELADA', instructorId: 'i9' }],
        ['interna com horas em vírgula', { ...base(), tipo: 'interna', categoriaInterna: 'Reunião', horasPrevistas: '4,5', descricaoInterna: ' Alinhamento ' }],
        ['interna com horas inválidas', { ...base(), tipo: 'interna', horasPrevistas: 'abc' }],
        ['empresa e treinamento fora do cadastro', { ...base(), companyId: 'nao-existe', trainingId: 'nao-existe' }],
      ];
      const erros: string[] = [];
      for (const [rotulo, form] of casos) await compararGravacoes(rotulo, form, erros);
      check(`matriz fora do lote (${casos.length} casos): validação, recusas e todas as gravações idênticas às do app`, erros.length === 0, erros.slice(0, 3).join(' || '));

      // gestos isolados
      const errosGesto: string[] = [];
      for (const valor of ['Carajás', 'CARAJAS', 'Cauê', 'Sem Região', 'Sede', 'Lugar Novo', 'N/A', '']) {
        const a = app.local(base(), valor);
        const c = C.aplicarLocal(base(), valor, ASSOCS, ctx.regions);
        // base() gera ids novos a cada chamada: compara sem os blocos
        const limpa = (f: any) => ({ ...f, logisticasLocomocao: null, logisticasHospedagem: null });
        const d = dif(limpa(a.form), limpa(c.form)) ?? dif(a.autoFilled, c.autoFilled);
        if (d) errosGesto.push(`local "${valor}": ${d}`);
      }
      check('campo Local: mesma cascata corredor/estado/região (exato, sem acento, sem região, outro contexto, desconhecido, N/A, vazio)', errosGesto.length === 0, errosGesto[0]);

      const errosData: string[] = [];
      const f0 = fInitial!(contador('d'));
      const passos: Array<[string, (f: any) => any, (f: any) => any]> = [
        ['dia do início com o campo vazio', f => app.data(f, 'startDate', '2027-06-01'), f => C.aplicarData(f, 'startDate', '2027-06-01')],
        ['dia do fim com o campo vazio (hora padrão 18:00)', f => app.data(f, 'endDate', '2027-06-01'), f => C.aplicarData(f, 'endDate', '2027-06-01')],
        ['hora sem dia (ignorada)', f => app.hora(f, 'startDate', '19:00'), f => C.aplicarHora(f, 'startDate', '19:00')],
        ['hora depois do dia', f => app.hora(app.data(f, 'startDate', '2027-06-01'), 'startDate', '19:00'), f => C.aplicarHora(C.aplicarData(f, 'startDate', '2027-06-01'), 'startDate', '19:00')],
        ['trocar o dia mantém a hora', f => app.data(app.hora(app.data(f, 'endDate', '2027-06-01'), 'endDate', '03:00'), 'endDate', '2027-06-02'), f => C.aplicarData(C.aplicarHora(C.aplicarData(f, 'endDate', '2027-06-01'), 'endDate', '03:00'), 'endDate', '2027-06-02')],
        ['limpar o dia', f => app.data(app.data(f, 'startDate', '2027-06-01'), 'startDate', ''), f => C.aplicarData(C.aplicarData(f, 'startDate', '2027-06-01'), 'startDate', '')],
      ];
      for (const [rotulo, doApp, daCopia] of passos) {
        const d = dif(doApp(f0), daCopia(f0));
        if (d) errosData.push(`${rotulo}: ${d}`);
      }
      check('campos de data e hora: mesmo valor "YYYY-MM-DDTHH:mm" em todos os gestos', errosData.length === 0, errosData[0]);

      const errosSel: string[] = [];
      for (const id of [L.TREINAMENTOS.HID.id, T_ONLINE, T_HIBRIDO, 'trn-sem-modalidade', 'nao-existe', '']) {
        const d = dif(app.treinamento(base(), id), C.aplicarTreinamento(base(), id, ctx.trainings));
        // ids de bloco diferem entre as duas base(): compara só os campos do gesto
        const a = app.treinamento(base(), id);
        const c = C.aplicarTreinamento(base(), id, ctx.trainings);
        if (a.trainingId !== c.trainingId || a.modality !== c.modality) errosSel.push(`treinamento "${id}": ${d}`);
      }
      const de = dif(app.empresa(f0, OUTRA_EMPRESA), C.aplicarEmpresa(f0, OUTRA_EMPRESA));
      if (de) errosSel.push(`empresa: ${de}`);
      check('selects de Empresa e Treinamento: a modalidade da demanda vem do cadastro do treinamento', errosSel.length === 0, errosSel[0]);
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  // Banco de mentira — imita o que os serviços do app fazem no banco
  // ═════════════════════════════════════════════════════════════════════════

  interface OpcoesDoBanco {
    dados?: Partial<F.DadosDoPreVoo>;
    /** Falha na N-ésima chamada (1 = primeira) de uma porta de escrita ou de leitura. */
    falhar?: { porta: string; naChamada: number };
    /** O banco devolve início/fim deslocados em N horas (fuso errado na sessão). */
    deslocarHoras?: number;
    /** A exclusão desta tabela é barrada em silêncio (0 linhas, sem erro). */
    barrarExclusao?: 'logistic_blocks' | 'measurements' | 'logistic_allocations' | 'demands' | 'evidences';
    /** O UPDATE em audit_logs não marca nada (0 linhas, sem erro) — tabela só de inserção. */
    naoMarcarAuditoria?: boolean;
    /** Gravações do manifesto que falham: os números das chamadas (1 = primeira) ou 'sempre'. */
    falharManifesto?: number[] | 'sempre';
    /** O banco põe has_material = true por conta própria (default diferente do esperado). */
    materialPorPadrao?: boolean;
    /** "Agora" do ambiente (carimbos e a guarda de demanda concluída no desfazer). */
    agora?: string;
  }

  function bancoFalso(o: OpcoesDoBanco = {}) {
    const t = {
      demands: [] as any[],
      audit_logs: [] as any[],
      logistic_allocations: [] as any[],
      logistic_blocks: [] as any[],
      measurements: [] as any[],
      evidences: [] as any[],
    };
    const vinculos: Record<string, Record<string, number>> = {};
    const chamadas: string[] = [];
    /** Portas E gravações do manifesto, na ordem em que aconteceram. */
    const linhaDoTempo: string[] = [];
    const enviadas: any[] = [];
    const contagem: Record<string, number> = {};
    let seq = 2500;
    let logId = 0;

    const entrar = (porta: string, arg = '') => {
      chamadas.push(arg ? `${porta}:${arg}` : porta);
      linhaDoTempo.push(porta);
      contagem[porta] = (contagem[porta] ?? 0) + 1;
      if (o.falhar && o.falhar.porta === porta && o.falhar.naChamada === contagem[porta]) {
        throw Object.assign(new Error(`falha injetada em ${porta}`), { code: 'TESTE' });
      }
    };
    const pad = (n: number) => String(n).padStart(2, '0');
    const comoTimestamptz = (parede: string) => {
      const desloc = o.deslocarHoras ?? 0;
      if (!desloc) return `${parede}:00+00:00`;
      const [d, h] = parede.split('T');
      const [hh, mm] = h.split(':').map(Number);
      return `${d}T${pad((hh + desloc) % 24)}:${pad(mm)}:00+00:00`;
    };

    const leitura: F.PortasDeLeitura = {
      async carregarDados() {
        entrar('carregarDados');
        return { ...dadosBase(o.dados), demandas: [...(o.dados?.demandas ?? []), ...t.demands] };
      },
      async lerComplementos(ids) {
        entrar('lerComplementos');
        const de = (linhas: any[]) => linhas.filter(l => ids.includes(l.demand_id)).map(l => ({ demand_id: l.demand_id }));
        return {
          logisticas: de(t.logistic_allocations),
          blocos: de(t.logistic_blocks),
          medicoes: de(t.measurements),
          auditoriasDoLote: t.audit_logs.filter(a => a.acao === 'Criar' && String(a.descricao).endsWith(L.SUFIXO_AUDITORIA)),
        };
      },
      async demandasDaVale(trainingId) {
        entrar('demandasDaVale');
        return [...(o.dados?.demandas ?? []), ...t.demands].filter(d => d.company_id === L.EMPRESA_ID && d.training_id === trainingId);
      },
      async lerGravado(id) {
        entrar('lerGravado', id);
        // Como um banco de verdade: devolve CÓPIAS, não as linhas vivas.
        return JSON.parse(JSON.stringify({
          demandas: t.demands.filter(d => d.id === id),
          logisticas: t.logistic_allocations.filter(l => l.demand_id === id),
          blocos: t.logistic_blocks.filter(l => l.demand_id === id),
          medicoes: t.measurements.filter(l => l.demand_id === id),
          evidencias: t.evidences.filter(l => l.demand_id === id),
          auditorias: t.audit_logs.filter(a => String(a.descricao).includes(id)),
        }));
      },
      async contarVinculos(id) {
        entrar('contarVinculos', id);
        return { ...Object.fromEntries(F.TABELAS_DE_VINCULO.map(n => [n, 0])), ...(vinculos[id] ?? {}) };
      },
    };

    const escrita: F.PortasDeEscrita = {
      async alocarNumero() {
        entrar('alocarNumero');
        seq++;
        return { id: `DEM-${seq}`, number: seq };
      },
      async inserirDemanda(linha) {
        entrar('inserirDemanda', linha.id);
        enviadas.push(linha);
        t.demands.push({ ...linha, start_date: comoTimestamptz(linha.start_date), end_date: comoTimestamptz(linha.end_date), created_at: 'agora', updated_at: 'agora' });
      },
      async registrarAuditoria(p) {
        entrar('registrarAuditoria', p.acao);
        // Como um banco de verdade: guarda CÓPIAS (jsonb), não referências ao objeto enviado.
        const jsonb = (v: unknown) => (v === undefined || v === null ? null : JSON.parse(JSON.stringify(v)));
        t.audit_logs.push({ id: `log-${++logId}`, user_name: 'Admin de Teste', modulo: p.modulo, acao: p.acao, descricao: p.descricao, dados_antes: jsonb(p.dadosAntes), dados_depois: jsonb(p.dadosDepois), demanda_excluida: false });
      },
      async gravarLogistica(id, patch) {
        entrar('gravarLogistica', id);
        const ts = (v: any) => (v ? `${v}T00:00:00+00:00` : null);
        t.logistic_allocations = t.logistic_allocations.filter(l => l.demand_id !== id);
        t.logistic_allocations.push({ id: `LOG-${id}`, demand_id: id, ...patch, start_date: ts(patch.start_date), end_date: ts(patch.end_date), has_material: !!o.materialPorPadrao, has_release_pdf: false, has_class_list_pdf: false });
      },
      async gravarBlocos(id, blocos) {
        entrar('gravarBlocos', id);
        t.logistic_blocks = t.logistic_blocks.filter(l => l.demand_id !== id);
        for (const b of blocos) t.logistic_blocks.push({ ...b, demand_id: id, updated_at: 'agora' });
      },
      async garantirMedicao(id) {
        entrar('garantirMedicao', id);
        if (!t.measurements.some(m => m.demand_id === id)) {
          t.measurements.push({ id: `MEA-${id}`, demand_id: id, status: 'NAO_INICIADA', expenses: {}, attachments: [], other_expenses: [] });
        }
      },
      async apagarBlocos(id) {
        entrar('apagarBlocos', id);
        if (o.barrarExclusao === 'logistic_blocks') return 0;
        const n = t.logistic_blocks.filter(l => l.demand_id === id).length;
        t.logistic_blocks = t.logistic_blocks.filter(l => l.demand_id !== id);
        return n;
      },
      async apagarEvidencias(id) {
        entrar('apagarEvidencias', id);
        if (o.barrarExclusao === 'evidences') return 0;
        const n = t.evidences.filter(m => m.demand_id === id).length;
        t.evidences = t.evidences.filter(m => m.demand_id !== id);
        return n;
      },
      async apagarMedicao(id) {
        entrar('apagarMedicao', id);
        if (o.barrarExclusao === 'measurements') return 0;
        const n = t.measurements.filter(m => m.demand_id === id).length;
        t.measurements = t.measurements.filter(m => m.demand_id !== id);
        return n;
      },
      async apagarLogistica(id) {
        entrar('apagarLogistica', id);
        if (o.barrarExclusao === 'logistic_allocations') return 0;
        const n = t.logistic_allocations.filter(m => m.demand_id === id).length;
        t.logistic_allocations = t.logistic_allocations.filter(m => m.demand_id !== id);
        return n;
      },
      async apagarDemanda(id) {
        entrar('apagarDemanda', id);
        if (o.barrarExclusao === 'demands') return 0;
        const n = t.demands.filter(m => m.id === id).length;
        t.demands = t.demands.filter(m => m.id !== id);
        return n;
      },
      async marcarAuditoriaExcluida(id) {
        entrar('marcarAuditoriaExcluida', id);
        if (o.naoMarcarAuditoria) return 0;
        const alvos = F.auditoriasDaDemanda(id, t.audit_logs);
        for (const a of alvos) a.demanda_excluida = true;
        return alvos.length;
      },
    };

    const logs: string[] = [];
    const pausas: number[] = [];
    const manifestosSalvos: F.Manifesto[] = [];
    let relogio = 0;
    let gravacoes = 0;
    const amb: F.Ambiente = {
      log: l => logs.push(l),
      pausar: async ms => { chamadas.push('pausar'); pausas.push(ms); },
      agora: () => o.agora ?? `2026-12-09T12:00:${pad(relogio++ % 60)}.000Z`,
      salvarManifesto: m => {
        gravacoes++;
        if (o.falharManifesto === 'sempre' || (Array.isArray(o.falharManifesto) && o.falharManifesto.includes(gravacoes))) {
          linhaDoTempo.push('salvarManifesto:FALHOU');
          throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
        }
        linhaDoTempo.push('salvarManifesto');
        manifestosSalvos.push(JSON.parse(JSON.stringify(m)));
      },
    };

    /**
     * O botão Excluir do APP: apaga a demanda; medição, logística e evidência
     * vão junto por cascata (migration 019); os blocos de logística FICAM (a
     * tabela não tem FK para demands e o app não os apaga). Marca a trilha que
     * existia e registra a exclusão — sem a marca, como o app.
     */
    const excluirPeloApp = (id: string, comRegistro = true) => {
      t.demands = t.demands.filter(d => d.id !== id);
      t.logistic_allocations = t.logistic_allocations.filter(l => l.demand_id !== id);
      t.measurements = t.measurements.filter(l => l.demand_id !== id);
      t.evidences = t.evidences.filter(l => l.demand_id !== id);
      if (!comRegistro) return;
      for (const a of F.auditoriasDaDemanda(id, t.audit_logs)) a.demanda_excluida = true;
      t.audit_logs.push({ id: `app-${++logId}`, user_name: 'Alguém', modulo: 'Demandas', acao: 'Cancelar', descricao: `Demanda ${id} excluída | Empresa: VALE | Treinamento: X | Início: 21/01/2027 08:00`, dados_depois: null, demanda_excluida: false });
    };

    const ESCRITAS = Object.keys(escrita);
    return {
      t, vinculos, chamadas, linhaDoTempo, enviadas, leitura, escrita, amb, logs, pausas, manifestosSalvos, excluirPeloApp,
      escritas: () => chamadas.filter(c => ESCRITAS.includes(c.split(':')[0])),
      limparChamadas: () => { chamadas.length = 0; },
    };
  }

  type Banco = ReturnType<typeof bancoFalso>;

  /** O mesmo caminho da linha de comando: manifesto no pré-voo → prontidão → aplicar. */
  async function rodarApply(b: Banco, manifesto: F.Manifesto, limite: number | null, pausaMs = 3000) {
    const pre = await F.executarPreVoo(b.leitura, undefined, { registro: manifesto.entradas });
    const pronto = F.prontidaoParaAplicar(pre, manifesto);
    const planos = pronto.pode ? pronto.planos : [];
    b.limparChamadas();
    b.linhaDoTempo.length = 0;
    const res = await F.aplicar({ planos, nomes: pre.nomes, limite, pausaMs, manifesto, leitura: b.leitura, escrita: b.escrita, amb: b.amb });
    return { pre, pronto, planos, res };
  }

  // ═════════════════════════════════════════════════════════════════════════
  console.log('\n[3] Pré-voo: cada conferência aborta quando deve');
  // ═════════════════════════════════════════════════════════════════════════
  {
    const b = bancoFalso();
    const pre = await F.executarPreVoo(b.leitura);
    check('cadastros certos: pré-voo sem erros e sem avisos', pre.erros.length === 0 && pre.avisos.length === 0, [...pre.erros, ...pre.avisos][0]);
    eq('dry-run: nenhuma porta de escrita foi chamada (nem alocar número)', b.escritas(), []);
    eq('dry-run: só leu os dados', b.chamadas, ['carregarDados']);
    eq('53 turmas a criar', pre.situacoes.filter(s => s.situacao === 'criar').length, 53);
    eq('contagem por treinamento no pré-voo', Object.fromEntries(pre.contagem.map(c => [c.sigla, c.aCriar])), { HID: 6, HIDRI: 12, INT: 10, LUB: 5, LUBUS: 2, BRIT: 12, PNEU: 6 });
    eq('31 diurnas e 22 noturnas pela regra do app', [pre.diurnas, pre.noturnas], [31, 22]);

    const erroDe = (over: Partial<F.DadosDoPreVoo>) => F.avaliarPreVoo(dadosBase(over));
    const tem = (pre: F.ResultadoPreVoo, re: RegExp) => pre.erros.some(e => re.test(e));
    const trocaTreino = (sigla: L.Sigla, over: any) => TREINOS_BRUTOS.map(r => (r.id === L.TREINAMENTOS[sigla].id ? { ...r, ...over } : r));
    const trocaAssoc = (over: any) => ASSOCS.map(a => (a.local === 'Carajás' ? { ...a, ...over } : a));

    check('papel coordenador: aborta', tem(erroDe({ perfil: { role: 'coordenador', full_name: 'C' } }), /não pode criar demanda/));
    check('usuário sem perfil: aborta', tem(erroDe({ perfil: null }), /não tem linha em profiles/));
    check('papel analista: passa', erroDe({ perfil: { role: 'analista', full_name: 'A' } }).erros.length === 0);
    check('empresa sem "VALE" no nome: aborta', tem(erroDe({ empresas: [{ id: L.EMPRESA_ID, name: 'Mineradora X' }] }), /não contém "VALE"/));
    check('empresa inexistente: aborta', tem(erroDe({ empresas: [] }), /não existe em companies/));
    check('treinamento com modalidade diferente: aborta', tem(erroDe({ treinamentos: trocaTreino('INT', { modality: 'ONLINE' }) }), /INT.*modalidade no cadastro é "ONLINE"/));
    check('treinamento com carga diferente: aborta', tem(erroDe({ treinamentos: trocaTreino('LUBUS', { hours: 8 }) }), /LUBUS.*carga no cadastro é 8h.*4h/));
    check('treinamento com carga nula: aborta', tem(erroDe({ treinamentos: trocaTreino('HID', { hours: null }) }), /HID.*carga no cadastro é 0h/));
    check('treinamento inexistente: aborta', tem(erroDe({ treinamentos: TREINOS_BRUTOS.filter(r => r.id !== L.TREINAMENTOS.PNEU.id) }), /PNEU.*não existe em trainings/));
    {
      const p = erroDe({ treinamentos: trocaTreino('PNEU', { name: 'Pneumática Básica' }) });
      check('treinamento com outro nome: só avisa', p.erros.length === 0 && p.avisos.some(a => /PNEU.*Pneumática Básica/.test(a)));
    }
    check('Carajás em outro corredor: aborta', tem(erroDe({ associacoes: trocaAssoc({ corredor: 'Serra Sul' }) }), /corredor "Serra Sul" \(esperado "Serra Norte"\)/));
    check('Carajás em outro estado: aborta', tem(erroDe({ associacoes: trocaAssoc({ uf: 'MA' }) }), /estado "MA"/));
    check('Carajás em outra região: aborta', tem(erroDe({ associacoes: trocaAssoc({ regiao: 'Nordeste' }) }), /região id "3"/));
    check('região de Carajás fora da base de regiões: aborta', tem(erroDe({ regioesDaBase: ['Sudeste'] }), /região id ""/));
    check('Carajás sem associação de local: aborta', tem(erroDe({ associacoes: ASSOCS.filter(a => a.local !== 'Carajás') }), /não está em location_associations/));
    {
      const p = erroDe({ associacoes: trocaAssoc({ local: 'CARAJÁS' }) });
      const s = p.situacoes[0];
      check('grafia do banco diferente ("CARAJÁS"): usa a do banco e avisa', p.erros.length === 0 && s.plano.sanitizedDemand?.trainingLocal === 'CARAJÁS' && p.avisos.some(a => /grafa o local como "CARAJÁS"/.test(a)));
    }
    {
      const p = erroDe({ demandas: [{ id: 'DEM-10', company_id: 'x', training_id: 'y', start_date: '2025-01-01T08:00:00+00:00', end_date: '2025-01-01T17:00:00+00:00', training_local: 'Carajas' }] });
      check('demanda existente com outra grafia do local: avisa', p.avisos.some(a => /grafia "Carajas"/.test(a)));
    }

    const t1 = L.TURMAS[0];
    const existente = (over: any = {}) => ({
      id: 'DEM-2000', number: 2000, company_id: L.EMPRESA_ID, training_id: L.TREINAMENTOS[t1.sigla].id, status: 'NOVA',
      start_date: `${t1.dataInicio}T${t1.horaInicio}:00+00:00`, end_date: `${t1.dataFim}T${t1.horaFim}:00+00:00`,
      training_local: 'Carajás', observations: null, ...over,
    });
    {
      const p = erroDe({ demandas: [existente()] });
      check('mesma chave já no banco (criada pelo formulário): pula e avisa, sem erro',
        p.erros.length === 0 && p.situacoes[0].situacao === 'ja-existe' && p.situacoes.filter(s => s.situacao === 'criar').length === 52 && p.avisos.some(a => /DEM-2000.*NÃO tem a marca do lote/.test(a)));
    }
    {
      const p = erroDe({ demandas: [existente({ end_date: '2027-01-08T17:00:00+00:00' })] });
      check('mesmo treinamento e mesmo início, outro fim: aborta', p.situacoes[0].situacao === 'conflito' && tem(p, /mesmo treinamento e o mesmo início, mas outro fim — DEM-2000/));
    }
    {
      const p = erroDe({ demandas: [existente({ company_id: OUTRA_EMPRESA })] });
      check('mesma turma em OUTRA empresa: não conta', p.situacoes[0].situacao === 'criar');
    }
    {
      const p = erroDe({ demandas: [existente({ start_date: `${t1.dataInicio}T11:00:00+00:00` })] });
      check('mesmo dia, outra hora de início: não conta', p.situacoes[0].situacao === 'criar');
    }
    // ── o LOCAL entra na leitura de "mesmo início, outro fim" ──
    {
      const outroFim = { end_date: '2027-01-08T17:00:00+00:00' };
      const p = erroDe({ demandas: [existente({ ...outroFim, training_local: 'Cauê' })] });
      check('mesmo início e outro fim, mas em OUTRO local: é outra turma — só avisa (dizendo o local) e a de Carajás segue "a criar"',
        p.erros.length === 0 && p.situacoes[0].situacao === 'criar' &&
        p.avisos.some(a => /outro fim e em outro local — DEM-2000 \(fim 2027-01-08T17:00, status NOVA\) — em OUTRO local \("Cauê"\)\. É tratada como outra turma: a de Carajás será criada/.test(a)),
        JSON.stringify([p.erros, p.avisos]));
      for (const local of [null, '', 'CARAJAS']) {
        const q = erroDe({ demandas: [existente({ ...outroFim, training_local: local })] });
        check(`mesmo início e outro fim, local ${JSON.stringify(local)} (não é "outro local"): aborta — pode ser a mesma turma`,
          q.situacoes[0].situacao === 'conflito' && tem(q, /mesmo início, mas outro fim — DEM-2000 .*Pode ser esta mesma turma com outro fim.*corrija o fim/), JSON.stringify(q.erros));
      }
      eq('emOutroLocal: só é "outro" o local preenchido e diferente de Carajás (grafia à parte)',
        [null, undefined, '', '  ', 'Carajás', 'CARAJAS', ' carajás ', 'Cauê', 'N/A'].map(l => F.emOutroLocal(l)), [false, false, false, false, false, false, false, true, true]);
      const r = erroDe({ demandas: [existente(), existente({ id: 'DEM-2001', number: 2001, ...outroFim })] });
      check('a turma JÁ tem a demanda dela e há outra com outro fim: não trava o lote — pula a turma e avisa da possível duplicata',
        r.erros.length === 0 && r.situacoes[0].situacao === 'ja-existe' && r.situacoes.filter(s => s.situacao === 'criar').length === 52 &&
        r.avisos.some(a => /além da demanda desta turma, há outra da Vale com o mesmo treinamento e o mesmo início, mas outro fim — DEM-2001 .*Nada é criado para esta turma/.test(a)),
        JSON.stringify([r.erros, r.avisos]));
    }
    {
      const p = erroDe({ demandas: [existente({ training_local: 'Cauê' })] });
      check('mesma chave (empresa + treinamento + início + fim) em OUTRO local: a chave aprovada não olha o local — pula, e o aviso diz isso com todas as letras',
        p.erros.length === 0 && p.situacoes[0].situacao === 'ja-existe' &&
        p.avisos.some(a => /DEM-2000 tem o mesmo treinamento, início e fim, mas é em OUTRO local \("Cauê"\) e não tem a marca do lote.*a de Carajás NÃO será criada pelo script.*crie a de Carajás pelo formulário/.test(a)) &&
        !p.avisos.some(a => /criada pelo formulário\?/.test(a)), JSON.stringify(p.avisos));
    }
    // ── duas demandas do lote para a mesma turma ──
    {
      const marca = { observations: L.observacaoDaTurma('X') };
      const p = erroDe({ demandas: [existente(marca), existente({ ...marca, id: 'DEM-2001', number: 2001 })] });
      check('DUAS demandas com a marca do lote para a mesma turma (duas execuções ao mesmo tempo): ERRO, com a saída',
        p.situacoes[0].situacao === 'ja-existe' &&
        tem(p, /Turma nº 1 .*há 2 demandas DO LOTE para a mesma turma \(DEM-2000, DEM-2001\) — duplicadas.*Deixe só uma antes de continuar: --undo <manifesto> --demanda <id>/),
        JSON.stringify(p.erros));
      const q = erroDe({ demandas: [existente(marca), existente({ id: 'DEM-2001', number: 2001 })] });
      check('uma do lote e uma do formulário para a mesma turma: não é erro — avisa das duas iguais',
        q.erros.length === 0 && q.avisos.some(a => /há 2 demandas iguais no banco \(DEM-2000, DEM-2001\)/.test(a)), JSON.stringify([q.erros, q.avisos]));
    }
    // ── cadastros paralelos: outra empresa "VALE…" e treinamento homônimo ──
    {
      const VALE_2 = 'emp-vale-2';
      const empresas = [...EMPRESAS_BRUTAS, { ...EMPRESAS_BRUTAS[0], id: VALE_2, name: 'Vale S.A. — Carajás' }];
      const limpo = erroDe({ empresas });
      check('outra empresa com "VALE" no nome, sem demanda parecida: só o aviso de cadastro — as 53 seguem "a criar"',
        limpo.erros.length === 0 && limpo.situacoes.every(s => s.situacao === 'criar') && limpo.avisos.length === 1 &&
        /^Cadastro: há 1 outra\(s\) empresa\(s\) com "VALE" no nome \("Vale S\.A\. — Carajás" emp-vale-2\)/.test(limpo.avisos[0]), JSON.stringify(limpo.avisos));
      const p = erroDe({ empresas, demandas: [existente({ company_id: VALE_2 })] });
      check('a mesma turma lançada sob a OUTRA empresa "VALE…", em Carajás: ERRO — criar duplicaria',
        p.situacoes[0].situacao === 'conflito' && p.situacoes.filter(s => s.situacao === 'criar').length === 52 &&
        tem(p, /Turma nº 1 .*mesmo início sob um cadastro PARALELO .*DEM-2000 \(empresa "Vale S\.A\. — Carajás", treinamento .*, local "Carajás"\)\. .*passe a demanda para a empresa e o treinamento do lote, ou exclua-a/),
        JSON.stringify(p.erros));
      const q = erroDe({ empresas, demandas: [existente({ company_id: VALE_2, training_local: 'Cauê' })] });
      check('…a mesma, em outro local: avisa e a de Carajás é criada',
        q.erros.length === 0 && q.situacoes[0].situacao === 'criar' && q.avisos.some(a => /cadastro paralelo, em outro local — DEM-2000 .*a de Carajás será criada/.test(a)), JSON.stringify([q.erros, q.avisos]));
      const semVale = erroDe({ demandas: [existente({ company_id: OUTRA_EMPRESA })] });
      check('empresa sem "VALE" no nome não é cadastro paralelo', semVale.erros.length === 0 && semVale.avisos.length === 0 && semVale.situacoes[0].situacao === 'criar');

      const HOMONIMO = 'trn-hid-2';
      const treinamentos = [...TREINOS_BRUTOS, treinoBruto(HOMONIMO, `  ${L.TREINAMENTOS[t1.sigla].nome.toUpperCase().replace('Á', 'A')} `, 16, 'PRESENCIAL')];
      const h0 = erroDe({ treinamentos });
      check('treinamento homônimo no cadastro (caixa, acento e espaços à parte), sem demanda parecida: só o aviso de cadastro',
        h0.erros.length === 0 && h0.situacoes.every(s => s.situacao === 'criar') && h0.avisos.some(a => new RegExp(`^Cadastro: o treinamento ${t1.sigla} tem 1 homônimo\\(s\\) \\(trn-hid-2\\)`).test(a)),
        JSON.stringify(h0.avisos));
      const h = erroDe({ treinamentos, demandas: [existente({ training_id: HOMONIMO, end_date: '2027-01-08T17:00:00+00:00' })] });
      check('a mesma turma lançada sob o treinamento HOMÔNIMO (mesmo início, qualquer fim), em Carajás: ERRO',
        h.situacoes[0].situacao === 'conflito' && tem(h, /cadastro PARALELO .*DEM-2000 \(empresa "VALE", treinamento trn-hid-2, fim 2027-01-08T17:00, local "Carajás"\)/), JSON.stringify(h.erros));
    }
    // ── o que o pré-voo informa sobre dias e sobre turma já terminada ──
    {
      const p = erroDe({});
      check('o pré-voo diz quantas turmas viram a meia-noite e aparecem com 1 dia a mais no app (20 das 22 noturnas)',
        p.ok.some(l => /^Dias no app: 20 turma\(s\) viram a meia-noite e o app as mostra em 1 dia de calendário a mais/.test(l)), p.ok.find(l => /Dias no app/.test(l)) ?? 'linha ausente');
      const terminadas = (agora: string) => erroDe({ agora }).avisos.filter(a => /já terminaram/.test(a));
      const noLimite = terminadas('2027-01-07T18:30:00.000Z');
      check('turma nº 1 termina 07/01 às 17:00 (hora de parede). Às 18:30Z ela já está CONCLUÍDA por uma das duas leituras do horário (a crua do banco, 17:00Z): avisa',
        noLimite.length === 1 && /^1 turma\(s\) a criar já terminaram \(nº 1\)/.test(noLimite[0]), JSON.stringify(noLimite));
      eq('…e em 06/01 00:00Z, antes de ela começar, não avisa', terminadas('2027-01-06T00:00:00.000Z'), []);
    }
    {
      const p = erroDe({ demandas: [existente({ status: 'CANCELADA' })] });
      check('mesma chave CANCELADA: pula e avisa', p.situacoes[0].situacao === 'ja-existe' && p.avisos.some(a => /CANCELADA/.test(a)));
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  console.log('\n[4] --apply com banco de mentira');
  // ═════════════════════════════════════════════════════════════════════════
  {
    const b = bancoFalso();
    const manifesto = F.novoManifesto('2026-12-09T12:00:00.000Z');

    // --apply --limit 1
    const r1 = await rodarApply(b, manifesto, 1);
    eq('--limit 1: cria exatamente 1', [r1.res.criadas.length, r1.res.parou, r1.res.restantes], [1, null, 52]);
    eq('--limit 1: os passos na ordem do formulário, e a releitura no fim',
      b.chamadas.map(c => c.split(':')[0]),
      ['demandasDaVale', 'alocarNumero', 'inserirDemanda', 'registrarAuditoria', 'gravarLogistica', 'gravarBlocos', 'garantirMedicao', 'lerGravado']);
    eq('--limit 1: nenhuma pausa (não há próxima)', b.pausas, []);
    eq('--limit 1: é a 1ª turma da lista', [r1.res.criadas[0].n, r1.res.criadas[0].demandId, r1.res.criadas[0].number], [1, 'DEM-2501', 2501]);
    eq('linhas gravadas: 1 demanda, 1 auditoria, 1 logística, 2 blocos, 1 medição',
      [b.t.demands.length, b.t.audit_logs.length, b.t.logistic_allocations.length, b.t.logistic_blocks.length, b.t.measurements.length], [1, 1, 1, 2, 1]);
    eq('a string enviada ao banco não tem fuso', [b.enviadas[0].start_date, b.enviadas[0].end_date], ['2027-01-06T08:00', '2027-01-07T17:00']);
    {
      const e = manifesto.entradas[0];
      check('manifesto: 1 entrada "ok" com todos os passos feitos', manifesto.entradas.length === 1 && e.status === 'ok' && F.PASSOS.every(p => e.passos[p]) && e.demandId === 'DEM-2501');
      const s = b.manifestosSalvos;
      check('manifesto: prova de escrita antes de tudo, depois a cada passo (8 gravações)',
        s.length === 8 && s[0].entradas.length === 0 &&
        s[1].entradas[0].status === 'parcial' && s[1].entradas[0].passos.numero === true && s[1].entradas[0].passos.demands === false &&
        s[2].entradas[0].passos.demands === true && s[2].entradas[0].passos.audit_logs === false &&
        s[7].entradas[0].status === 'ok', JSON.stringify(s.map(m => m.entradas[0]?.passos ?? null)));
      eq('manifesto: a entrada vai para o disco ANTES do insert (e a prova de escrita, antes de alocar o número)',
        b.linhaDoTempo.slice(0, 6), ['salvarManifesto', 'demandasDaVale', 'alocarNumero', 'salvarManifesto', 'inserirDemanda', 'salvarManifesto']);
      check('manifesto: guarda o retrato de logística, blocos e medição da releitura',
        e.retrato?.logisticas.length === 1 && e.retrato.blocos.length === 2 && e.retrato.medicoes.length === 1 && e.linhaLida?.id === 'DEM-2501');
      check('manifesto: guarda a linha enviada, o dados_depois, os ids de bloco e o texto da auditoria',
        e.linhaDemands.id === 'DEM-2501' && e.dadosDepois.id === 'DEM-2501' && e.blocoIds.length === 2 && e.descricaoAuditoria.endsWith(' | Importação lista Vale 2027'));
      check('manifesto: sobrevive a ir e voltar do disco', (() => { try { F.validarManifesto(JSON.parse(JSON.stringify(manifesto))); return true; } catch { return false; } })());
    }

    // --apply (o resto)
    const r2 = await rodarApply(b, manifesto, null);
    eq('2ª execução: o pré-voo vê a 1ª como já existente e completa', [r2.pre.erros.length, r2.pre.situacoes.filter(s => s.situacao === 'ja-existe').length, r2.planos.length], [0, 1, 52]);
    check('2ª execução: a completude da que já existe foi conferida', r2.pre.ok.some(l => /Completude: as 1 demanda/.test(l)));
    eq('2ª execução: cria as 52 que faltam', [r2.res.criadas.length, r2.res.parou, r2.res.restantes], [52, null, 0]);
    eq('pausa de 3s ENTRE demandas: 51 pausas, nenhuma depois da última', [b.pausas.length, new Set(b.pausas).size, b.pausas[0]], [51, 1, 3000]);
    eq('banco: 53 demandas, 53 auditorias, 53 logísticas, 106 blocos, 53 medições',
      [b.t.demands.length, b.t.audit_logs.length, b.t.logistic_allocations.length, b.t.logistic_blocks.length, b.t.measurements.length], [53, 53, 53, 106, 53]);
    eq('banco: 53 chaves distintas (nenhuma duplicada)', new Set(b.t.demands.map(d => F.chaveDe(d.company_id, d.training_id, F.horaDeParede(d.start_date), F.horaDeParede(d.end_date)))).size, 53);
    eq('banco: contagem por treinamento',
      Object.fromEntries(L.SIGLAS.map(s => [s, b.t.demands.filter(d => d.training_id === L.TREINAMENTOS[s].id).length])),
      { HID: 6, HIDRI: 12, INT: 10, LUB: 5, LUBUS: 2, BRIT: 12, PNEU: 6 });
    eq('números alocados: um por demanda criada, sem sobra', b.t.demands.map(d => d.number), Array.from({ length: 53 }, (_, i) => 2501 + i));
    check('todas com status NOVA, sem instrutor e com a marca do lote', b.t.demands.every(d => d.status === 'NOVA' && d.instructor_id === null && F.ehDoLote(d)));
    eq('manifesto: 53 entradas, todas "ok"', [manifesto.entradas.length, manifesto.entradas.filter(e => e.status === 'ok').length], [53, 53]);

    // 3ª execução: nada a fazer
    const r3 = await rodarApply(b, manifesto, null);
    eq('3ª execução: nada a criar, nenhuma escrita', [r3.planos.length, r3.res.criadas.length, b.escritas().length], [0, 0, 0]);

    // --pausa 0
    {
      const b0 = bancoFalso();
      const r = await rodarApply(b0, F.novoManifesto('x'), 3, 0);
      eq('--pausa 0: não pausa', [r.res.criadas.length, b0.pausas.length], [3, 0]);
    }
    {
      const b5 = bancoFalso();
      const r = await rodarApply(b5, F.novoManifesto('x'), 3, 500);
      eq('--pausa 0,5 --limit 3: 2 pausas de 500 ms', [r.res.criadas.length, b5.pausas], [3, [500, 500]]);
    }
  }

  // Parada no primeiro erro — em CADA passo, na 2ª demanda.
  {
    const casos: Array<{ porta: string; passo: string; feitos: F.Passo[]; linhas: number[]; entrada: boolean }> = [
      { porta: 'alocarNumero', passo: 'numero', feitos: [], linhas: [1, 1, 1, 2, 1], entrada: false },
      { porta: 'inserirDemanda', passo: 'demands', feitos: ['numero'], linhas: [1, 1, 1, 2, 1], entrada: true },
      { porta: 'registrarAuditoria', passo: 'audit_logs', feitos: ['numero', 'demands'], linhas: [2, 1, 1, 2, 1], entrada: true },
      { porta: 'gravarLogistica', passo: 'logistic_allocations', feitos: ['numero', 'demands', 'audit_logs'], linhas: [2, 2, 1, 2, 1], entrada: true },
      { porta: 'gravarBlocos', passo: 'logistic_blocks', feitos: ['numero', 'demands', 'audit_logs', 'logistic_allocations'], linhas: [2, 2, 2, 2, 1], entrada: true },
      { porta: 'garantirMedicao', passo: 'measurements', feitos: ['numero', 'demands', 'audit_logs', 'logistic_allocations', 'logistic_blocks'], linhas: [2, 2, 2, 4, 1], entrada: true },
      { porta: 'lerGravado', passo: 'releitura', feitos: ['numero', 'demands', 'audit_logs', 'logistic_allocations', 'logistic_blocks', 'measurements'], linhas: [2, 2, 2, 4, 2], entrada: true },
    ];
    for (const caso of casos) {
      const b = bancoFalso({ falhar: { porta: caso.porta, naChamada: 2 } });
      const manifesto = F.novoManifesto('x');
      const { res } = await rodarApply(b, manifesto, null);
      const p = res.parou;
      const linhas = [b.t.demands.length, b.t.audit_logs.length, b.t.logistic_allocations.length, b.t.logistic_blocks.length, b.t.measurements.length];
      const ultima = b.chamadas[b.chamadas.length - 1].split(':')[0];
      const ok =
        res.criadas.length === 1 && !!p && p.n === 2 && p.passo === caso.passo && /falha injetada/.test(p.erro) && /TESTE/.test(p.erro) &&
        isDeepStrictEqual(F.PASSOS.filter(x => p.passos[x]), caso.feitos) &&
        isDeepStrictEqual(linhas, caso.linhas) &&
        ultima === caso.porta &&
        b.chamadas.filter(c => c === 'alocarNumero').length === 2 &&
        manifesto.entradas.length === (caso.entrada ? 2 : 1) &&
        (!caso.entrada || (manifesto.entradas[1].status === 'parcial' && manifesto.entradas[1].demandId === 'DEM-2502' && /falha injetada/.test(manifesto.entradas[1].erro ?? ''))) &&
        F.entradasParciais(manifesto).length === (caso.entrada ? 1 : 0);
      check(`erro em "${caso.passo}" na 2ª demanda: para ali, mostra os passos feitos, não tenta de novo, não toca na 3ª`, ok,
        JSON.stringify({ criadas: res.criadas.length, passo: p?.passo, feitos: p && F.PASSOS.filter(x => p.passos[x]), linhas, ultima, entradas: manifesto.entradas.length }));

      // A re-execução não pode tratar a demanda pela metade como "já existe".
      if (['audit_logs', 'logistic_allocations', 'logistic_blocks', 'measurements'].includes(caso.passo)) {
        const pre = await F.executarPreVoo(bancoFalso({ dados: { demandas: b.t.demands } }).leitura);
        const b2 = bancoFalso();
        b2.t.demands.push(...b.t.demands); b2.t.audit_logs.push(...b.t.audit_logs); b2.t.logistic_allocations.push(...b.t.logistic_allocations);
        b2.t.logistic_blocks.push(...b.t.logistic_blocks); b2.t.measurements.push(...b.t.measurements);
        const pre2 = await F.executarPreVoo(b2.leitura);
        check(`depois do erro em "${caso.passo}": o pré-voo seguinte acusa DEM-2502 INCOMPLETA e aborta`,
          pre2.erros.some(e => /DEM-2502 existe mas está INCOMPLETA/.test(e)) && !pre2.erros.some(e => /DEM-2501/.test(e)) && pre.situacoes.length === 53, pre2.erros[0]);
      }

      // E o --undo com esse manifesto limpa tudo, inclusive a parcial.
      if (caso.entrada) {
        const bu = bancoFalso();
        bu.t.demands.push(...b.t.demands); bu.t.audit_logs.push(...b.t.audit_logs); bu.t.logistic_allocations.push(...b.t.logistic_allocations);
        bu.t.logistic_blocks.push(...b.t.logistic_blocks); bu.t.measurements.push(...b.t.measurements);
        const ru = await F.desfazer({ manifesto, executar: true, leitura: bu.leitura, escrita: bu.escrita, amb: bu.amb });
        const sobrou = bu.t.demands.length + bu.t.logistic_allocations.length + bu.t.logistic_blocks.length + bu.t.measurements.length;
        check(`depois do erro em "${caso.passo}": o --undo apaga a completa e a parcial`,
          ru.parou === null && ru.recusadas.length === 0 && sobrou === 0 && manifesto.entradas.every(e => e.status === 'desfeito'),
          JSON.stringify({ parou: ru.parou, recusadas: ru.recusadas, sobrou }));
      }
    }
  }

  // Releitura, rechecagem e conflitos durante o --apply.
  {
    const b = bancoFalso({ deslocarHoras: 3 });
    const manifesto = F.novoManifesto('x');
    const { res } = await rodarApply(b, manifesto, null);
    check('banco devolvendo a hora deslocada em 3h: a releitura acusa e para na 1ª demanda',
      res.criadas.length === 0 && res.parou?.passo === 'releitura' && /demands\.start_date: enviado "2027-01-06T08:00".*o app mostraria "2027-01-06T11:00"/.test(res.parou.erro), res.parou?.erro);
    check('a linha relida fica no manifesto, mesmo com a releitura reprovada',
      manifesto.entradas.length === 1 && manifesto.entradas[0].status === 'parcial' && manifesto.entradas[0].linhaLida?.start_date === '2027-01-06T11:00:00+00:00');

    // A diferença que reprovou a releitura NÃO pode travar o desfazer…
    const mexida = JSON.parse(JSON.stringify(manifesto)) as F.Manifesto;
    const bm = bancoFalso({ deslocarHoras: 3 });
    bm.t.demands.push({ ...b.t.demands[0], observations: 'editada à mão' });
    bm.t.audit_logs.push(...b.t.audit_logs); bm.t.logistic_allocations.push(...b.t.logistic_allocations);
    bm.t.logistic_blocks.push(...b.t.logistic_blocks); bm.t.measurements.push(...b.t.measurements);
    const rm = await F.desfazer({ manifesto: mexida, executar: true, leitura: bm.leitura, escrita: bm.escrita, amb: bm.amb });
    // …mas uma edição de verdade continua sendo recusada.
    check('hora deslocada + demanda editada depois: o --undo recusa pela edição, não pelo fuso',
      rm.recusadas.length === 1 && rm.recusadas[0].motivos.length === 1 && /observations/.test(rm.recusadas[0].motivos[0]) && bm.t.demands.length === 1,
      JSON.stringify(rm.recusadas));

    b.limparChamadas();
    const ru = await F.desfazer({ manifesto, executar: true, leitura: b.leitura, escrita: b.escrita, amb: b.amb });
    check('hora deslocada: o --undo apaga a demanda (compara com a linha relida, não com a enviada)',
      ru.recusadas.length === 0 && ru.parou === null && ru.desfeitas.length === 1 && b.t.demands.length === 0 && manifesto.entradas[0].status === 'desfeito',
      JSON.stringify({ recusadas: ru.recusadas, parou: ru.parou }));
  }
  {
    // Manifesto antigo/sem a linha relida (a criação parou antes da releitura): compara com a enviada.
    const b = bancoFalso({ falhar: { porta: 'gravarBlocos', naChamada: 1 } });
    const manifesto = F.novoManifesto('x');
    await rodarApply(b, manifesto, null);
    check('criação parada antes da releitura: o manifesto não tem linha relida', manifesto.entradas.length === 1 && manifesto.entradas[0].linhaLida === undefined);
    b.t.demands[0].instructor_id = 'i1';
    const r = await F.desfazer({ manifesto, executar: true, leitura: b.leitura, escrita: b.escrita, amb: b.amb });
    check('sem linha relida: demanda editada continua recusada (compara com a enviada)',
      r.recusadas.length === 1 && r.recusadas[0].motivos.some(m => /instructor_id/.test(m)) && b.t.demands.length === 1, JSON.stringify(r.recusadas));
  }
  {
    // Outra sessão cria a turma nº 1 entre o pré-voo e o --apply.
    const b = bancoFalso();
    const pre = await F.executarPreVoo(b.leitura);
    const planos = pre.situacoes.filter(s => s.situacao === 'criar').map(s => s.plano);
    const t1 = L.TURMAS[0];
    b.t.demands.push({ id: 'DEM-2400', number: 2400, company_id: L.EMPRESA_ID, training_id: L.TREINAMENTOS[t1.sigla].id, status: 'NOVA', start_date: `${t1.dataInicio}T${t1.horaInicio}:00+00:00`, end_date: `${t1.dataFim}T${t1.horaFim}:00+00:00`, observations: null });
    b.limparChamadas();
    const res = await F.aplicar({ planos, nomes: pre.nomes, limite: 1, pausaMs: 0, manifesto: F.novoManifesto('x'), leitura: b.leitura, escrita: b.escrita, amb: b.amb });
    check('turma criada por outra sessão depois do pré-voo: pulada sem alocar número; o --limit conta só as criadas',
      res.puladas.length === 1 && res.puladas[0].n === 1 && res.criadas.length === 1 && res.criadas[0].n === 2 && b.chamadas.filter(c => c === 'alocarNumero').length === 1,
      JSON.stringify(res));
  }
  {
    const b = bancoFalso();
    const pre = await F.executarPreVoo(b.leitura);
    const planos = pre.situacoes.filter(s => s.situacao === 'criar').map(s => s.plano);
    const t1 = L.TURMAS[0];
    b.t.demands.push({ id: 'DEM-2400', number: 2400, company_id: L.EMPRESA_ID, training_id: L.TREINAMENTOS[t1.sigla].id, status: 'NOVA', start_date: `${t1.dataInicio}T${t1.horaInicio}:00+00:00`, end_date: '2027-01-09T17:00:00+00:00', training_local: 'Carajás', observations: null });
    b.limparChamadas();
    const res = await F.aplicar({ planos, nomes: pre.nomes, limite: null, pausaMs: 0, manifesto: F.novoManifesto('x'), leitura: b.leitura, escrita: b.escrita, amb: b.amb });
    check('conflito surgido depois do pré-voo: para na rechecagem, sem alocar número e sem gravar',
      res.parou?.passo === 'rechecagem' && res.criadas.length === 0 && b.escritas().length === 0 && /DEM-2400/.test(res.parou.erro), JSON.stringify(res.parou));

    // A mesma demanda, mas em OUTRO local (ou sem local nenhum): a regra do pré-voo vale também na rechecagem.
    for (const [local, para] of [['Cauê', false], [null, true], ['CARAJAS', true]] as Array<[string | null, boolean]>) {
      const bo = bancoFalso();
      const preO = await F.executarPreVoo(bo.leitura);
      bo.t.demands.push({ id: 'DEM-2400', number: 2400, company_id: L.EMPRESA_ID, training_id: L.TREINAMENTOS[t1.sigla].id, status: 'NOVA', start_date: `${t1.dataInicio}T${t1.horaInicio}:00+00:00`, end_date: '2027-01-09T17:00:00+00:00', training_local: local, observations: null });
      const resO = await F.aplicar({ planos: preO.situacoes.map(s => s.plano), nomes: preO.nomes, limite: 1, pausaMs: 0, manifesto: F.novoManifesto('x'), leitura: bo.leitura, escrita: bo.escrita, amb: bo.amb });
      check(`rechecagem: mesmo início e outro fim em ${local === null ? 'demanda SEM local' : `"${local}"`} — ${para ? 'para (pode ser a mesma turma)' : 'é outra turma, a de Carajás é criada'}`,
        para ? resO.parou?.passo === 'rechecagem' && resO.criadas.length === 0 : resO.parou === null && resO.criadas.length === 1 && resO.criadas[0].n === 1, JSON.stringify([resO.parou, resO.criadas]));
    }
  }
  {
    const b = bancoFalso({ falhar: { porta: 'demandasDaVale', naChamada: 1 } });
    const { res } = await rodarApply(b, F.novoManifesto('x'), null);
    check('falha de LEITURA na rechecagem: para sem alocar número', res.parou?.passo === 'rechecagem' && b.escritas().length === 0);
  }

  // O --apply pode começar? (a decisão que a linha de comando usa)
  {
    const pre = await F.executarPreVoo(bancoFalso().leitura);
    const vazio = F.novoManifesto('x');
    const p1 = F.prontidaoParaAplicar(pre, vazio);
    check('prontidão: pré-voo limpo e manifesto sem pendência → pode, com as 53 turmas', p1.pode === true && p1.planos.length === 53);
    const comErro = F.avaliarPreVoo(dadosBase({ perfil: { role: 'coordenador' } }));
    const p2 = F.prontidaoParaAplicar(comErro, vazio);
    check('prontidão: erro no pré-voo → NÃO pode (mesmo com turmas "a criar")', p2.pode === false && p2.motivo === 'erros-no-pre-voo' && comErro.situacoes.some(s => s.situacao === 'criar'));

    const bp = bancoFalso({ falhar: { porta: 'gravarLogistica', naChamada: 1 } });
    const parcial = F.novoManifesto('x');
    await rodarApply(bp, parcial, null, 0);
    const p3 = F.prontidaoParaAplicar(pre, parcial);
    check('prontidão: manifesto com demanda pela metade → NÃO pode', p3.pode === false && p3.motivo === 'demanda-pela-metade' && p3.parciais[0].demandId === 'DEM-2501');
    const r = await rodarApply(bp, parcial, null, 0);
    check('re-execução com demanda pela metade: o pré-voo acusa (com o comando para desfazer só ela) e NADA é gravado',
      r.pronto.pode === false && r.pre.erros.some(e => /manifesto registra DEM-2501 \(turma nº 1\) pela metade.*--undo <manifesto> --demanda DEM-2501/.test(e)) &&
      r.pre.erros.some(e => /DEM-2501 existe mas está INCOMPLETA.*--demanda DEM-2501/.test(e)) && bp.escritas().length === 0 && r.res.criadas.length === 0,
      JSON.stringify(r.pre.erros));

    const cheio = bancoFalso();
    const m = F.novoManifesto('x');
    await rodarApply(cheio, m, null, 0);
    const p4 = F.prontidaoParaAplicar(await F.executarPreVoo(cheio.leitura, undefined, { registro: m.entradas }), m);
    check('prontidão: tudo já existe → nada a criar', p4.pode === false && p4.motivo === 'nada-a-criar');
  }

  // O manifesto não pode falhar em silêncio nem deixar demanda fora dele.
  {
    const b = bancoFalso({ falharManifesto: 'sempre' });
    const { res } = await rodarApply(b, F.novoManifesto('x'), null, 0);
    check('manifesto não gravável (caminho errado, somente leitura): aborta ANTES de tudo — nenhum número alocado, nada no banco',
      !!res.abortou && /não consegui gravar o manifesto.*EPERM/.test(res.abortou) && res.parou === null && res.restantes === 53 && b.escritas().length === 0 && b.t.demands.length === 0, JSON.stringify(res));
  }
  {
    // A gravação que precede o insert falha (e a nova tentativa também).
    const b = bancoFalso({ falharManifesto: [2, 3] });
    const manifesto = F.novoManifesto('x');
    const { res } = await rodarApply(b, manifesto, null, 0);
    check('manifesto falha logo antes do insert: para SEM inserir (só o número foi consumido) e diz que a demanda não está no manifesto',
      res.parou?.passo === 'manifesto' && res.parou.demandId === 'DEM-2501' && res.parou.noManifesto === false && res.parou.manifestoEmDia === false &&
      isDeepStrictEqual(F.PASSOS.filter(x => res.parou!.passos[x]), ['numero']) && b.t.demands.length === 0 && !b.chamadas.some(c => c.startsWith('inserirDemanda')) &&
      b.logs.some(l => /não consegui gravar o manifesto.*Anote à mão: DEM-2501/.test(l)), JSON.stringify(res.parou));
  }
  {
    // A gravação depois do passo audit_logs falha; a nova tentativa, no tratamento do erro, dá certo.
    const b = bancoFalso({ falharManifesto: [4] });
    const manifesto = F.novoManifesto('x');
    const { res } = await rodarApply(b, manifesto, null, 0);
    const p = res.parou;
    check('manifesto falha no meio da demanda: a parada é do MANIFESTO, não do passo — audit_logs aparece como feito',
      p?.passo === 'manifesto' && /não consegui gravar o manifesto depois do passo "audit_logs".*o passo em si deu certo/.test(p.erro) &&
      isDeepStrictEqual(F.PASSOS.filter(x => p.passos[x]), ['numero', 'demands', 'audit_logs']) && p.noManifesto === true && p.manifestoEmDia === true &&
      isDeepStrictEqual([b.t.demands.length, b.t.audit_logs.length, b.t.logistic_allocations.length], [1, 1, 0]) &&
      manifesto.entradas[0].status === 'parcial' && /^manifesto: /.test(manifesto.entradas[0].erro ?? ''), JSON.stringify(p));
    const ultimo = b.manifestosSalvos[b.manifestosSalvos.length - 1].entradas[0];
    check('…e o que ficou no disco registra a demanda como parcial, com os passos feitos', ultimo.status === 'parcial' && ultimo.passos.audit_logs === true && ultimo.demandId === 'DEM-2501');
    const r = await F.desfazer({ manifesto, executar: true, somente: ['DEM-2501'], leitura: b.leitura, escrita: b.escrita, amb: b.amb });
    check('…e o --undo --demanda limpa essa demanda', r.parou === null && isDeepStrictEqual(r.desfeitas, ['DEM-2501']) && b.t.demands.length === 0, JSON.stringify(r));
  }
  {
    // Processo morto com o insert em voo: o banco gravou, o processo não viu a resposta.
    const b = bancoFalso();
    const manifesto = F.novoManifesto('x');
    const original = b.escrita.inserirDemanda;
    b.escrita.inserirDemanda = async linha => { await original(linha); throw new Error('conexão caiu'); };
    await rodarApply(b, manifesto, null, 0);
    const noDisco = b.manifestosSalvos[1];
    check('insert em voo: o manifesto JÁ GRAVADO antes do insert aponta para a demanda (o --undo a alcança)',
      b.t.demands.length === 1 && noDisco.entradas.length === 1 && noDisco.entradas[0].demandId === 'DEM-2501' && noDisco.entradas[0].status === 'parcial');
    const r = await F.desfazer({ manifesto: noDisco, executar: true, leitura: b.leitura, escrita: b.escrita, amb: b.amb });
    check('…e desfazer com esse manifesto apaga a demanda órfã', r.parou === null && r.recusadas.length === 0 && b.t.demands.length === 0, JSON.stringify(r));
  }

  // O manifesto entra na idempotência: turma já criada não é criada de novo.
  {
    const cenario = async () => {
      const b = bancoFalso();
      const manifesto = F.novoManifesto('x');
      await rodarApply(b, manifesto, 3, 0);
      return { b, manifesto };
    };
    {
      const { b, manifesto } = await cenario();
      b.t.demands[1].start_date = '2027-01-28T08:00:00+00:00';
      b.t.demands[1].end_date = '2027-01-29T17:00:00+00:00';
      const r = await rodarApply(b, manifesto, null, 0);
      const s2 = r.pre.situacoes[1];
      check('turma remarcada no app (início e fim mudaram): com o manifesto, o pré-voo a reconhece — pula e avisa, sem erro',
        r.pre.erros.length === 0 && s2.situacao === 'remarcada' && s2.doManifesto?.demandId === 'DEM-2502' && s2.doManifesto.inicioAtual === '2027-01-28T08:00' &&
        r.pre.avisos.some(a => /Turma nº 2 .*já foi criada como DEM-2502.*2027-01-28T08:00 → 2027-01-29T17:00.*Não será criada de novo/.test(a)), JSON.stringify([s2.situacao, r.pre.erros, r.pre.avisos]));
      eq('…e o --apply cria só as 50 que faltam: 53 demandas, nenhuma segunda para a turma nº 2',
        [r.res.criadas.length, r.res.criadas.some(c => c.n === 2), b.t.demands.length, manifesto.entradas.filter(e => e.n === 2).length], [50, false, 53, 1]);
      const texto = F.renderizarDryRun(r.pre, { origem: 'x' }).join('\n');
      check('…e o dry-run mostra a situação da turma', /já criada como DEM-2502, hoje em 2027-01-28T08:00 → 2027-01-29T17:00 — pular/.test(texto));
    }
    {
      const { b, manifesto } = await cenario();
      b.t.demands[1].end_date = '2027-01-22T18:00:00+00:00';
      const r = await rodarApply(b, manifesto, 1, 0);
      check('só o FIM alterado no app: com o manifesto não é "conflito" da turma com ela mesma (e o --apply não trava) — nem aparece como "outra demanda" num aviso',
        r.pre.erros.length === 0 && r.pre.situacoes[1].situacao === 'remarcada' && r.res.criadas.length === 1 && r.res.criadas[0].n === 4 &&
        !r.pre.avisos.some(a => /há outra da Vale|mas outro fim/.test(a)) && r.pre.avisos.filter(a => /DEM-2502/.test(a)).length === 1, JSON.stringify([r.pre.erros, r.pre.avisos]));
    }
    {
      const { b, manifesto } = await cenario();
      b.t.demands[1].start_date = '2027-01-28T08:00:00+00:00';
      b.t.demands[1].end_date = '2027-01-29T17:00:00+00:00';
      const semManifesto = await rodarApply(b, F.novoManifesto('outro'), null, 0);
      check('a mesma turma remarcada, mas SEM o manifesto da criação: o pré-voo ABORTA (não dá para saber qual turma ela é) e nada é gravado',
        semManifesto.pronto.pode === false && b.escritas().length === 0 &&
        semManifesto.pre.erros.some(e => /DEM-2502 tem a marca do lote.*HID, 2027-01-28T08:00 → 2027-01-29T17:00.*não corresponde a nenhuma turma.*poderia duplicá-la.*--manifesto/.test(e)),
        JSON.stringify(semManifesto.pre.erros));
      check('…e avisa que as outras demandas do lote não estão no manifesto em uso',
        semManifesto.pre.avisos.some(a => /2 demanda\(s\) do lote já existem no banco e não estão no manifesto em uso \(DEM-2501, DEM-2503\)/.test(a)), JSON.stringify(semManifesto.pre.avisos));
    }
    {
      // Marca do lote numa demanda que não é turma da lista, de um treinamento que não tem mais nada a criar: só aviso.
      const b = bancoFalso();
      const manifesto = F.novoManifesto('x');
      await rodarApply(b, manifesto, null, 0);
      b.t.demands.push({ ...b.t.demands[0], id: 'DEM-3000', number: 3000, start_date: '2027-06-01T08:00:00+00:00', end_date: '2027-06-02T17:00:00+00:00' });
      const pre = await F.executarPreVoo(b.leitura, undefined, { registro: manifesto.entradas });
      check('demanda extra com a marca do lote, sem turma do treinamento a criar: só avisa',
        pre.erros.length === 0 && pre.avisos.some(a => /DEM-3000 tem a marca do lote.*não corresponde a nenhuma turma da lista\.$/.test(a)), JSON.stringify([pre.erros, pre.avisos]));
    }
    {
      const { b, manifesto } = await cenario();
      // Alguém excluiu a DEM-2502 no app (os filhos vão junto, por cascata).
      b.t.demands.splice(1, 1); b.t.logistic_allocations.splice(1, 1); b.t.measurements.splice(1, 1);
      b.t.logistic_blocks = b.t.logistic_blocks.filter(x => x.demand_id !== 'DEM-2502');
      const r = await rodarApply(b, manifesto, null, 0);
      check('turma criada e depois EXCLUÍDA no app: não é recriada em silêncio — pula, avisa e diz como recriar',
        r.pre.erros.length === 0 && r.pre.situacoes[1].situacao === 'excluida' && r.res.criadas.length === 50 && !r.res.criadas.some(c => c.n === 2) && b.t.demands.length === 52 &&
        r.pre.avisos.some(a => /Turma nº 2 .*já foi criada como DEM-2502 e a demanda não existe mais no banco.*NÃO será recriada.*--undo <manifesto> --demanda DEM-2502 --apply/.test(a)),
        JSON.stringify([r.pre.situacoes[1].situacao, r.pre.avisos]));
      const texto = F.renderizarDryRun(r.pre, { origem: 'x' }).join('\n');
      check('…o dry-run mostra a coluna "excluídas" e o total', /sigla\s+esperado\s+no lote\s+já existem\s+a criar\s+excluídas/.test(texto) && /HID\s+6\s+6\s+2\s+3\s+1/.test(texto) && /excluídas no app \(NÃO seriam recriadas\): 1/.test(texto), texto.split('\n').filter(l => /HID |sigla/.test(l)).join(' | '));

      // O caminho para recriar: registrar a exclusão no manifesto e rodar de novo.
      const u = await F.desfazer({ manifesto, executar: true, somente: ['DEM-2502'], leitura: b.leitura, escrita: b.escrita, amb: b.amb });
      const r2 = await rodarApply(b, manifesto, null, 0);
      check('…depois de --undo --demanda DEM-2502 --apply (que só registra a ausência), o --apply recria a turma nº 2',
        isDeepStrictEqual(u.ausentes, ['DEM-2502']) && u.desfeitas.length === 0 && r2.res.criadas.length === 1 && r2.res.criadas[0].n === 2 && b.t.demands.length === 53,
        JSON.stringify([u, r2.res.criadas]));
    }
    {
      const pre = F.avaliarPreVoo(dadosBase({ agora: '2027-01-08T12:00:00.000Z' }));
      check('turma que já terminou (rodando em 08/01/2027): avisa que nasceria CONCLUÍDA — só a nº 1',
        pre.erros.length === 0 && pre.avisos.length === 1 && /1 turma\(s\) a criar já terminaram \(nº 1\): nasceriam CONCLUÍDAS/.test(pre.avisos[0]), JSON.stringify(pre.avisos));
      // Com o relógio do COMPUTADOR em dezembro/2027 (depois de todas as turmas): se o fluxo lesse o relógio por
      // conta própria, as 53 apareceriam como terminadas. Sem isso a conferência passaria por acaso, só por hoje ser antes do lote.
      const DataReal = Date;
      const DEPOIS_DO_LOTE = '2027-12-01T12:00:00.000Z';
      const fixo = new DataReal(DEPOIS_DO_LOTE).getTime();
      function DataFalsa(...a: any[]) { return a.length === 0 ? new DataReal(fixo) : new (DataReal as any)(...a); }
      Object.assign(DataFalsa, { now: () => fixo, parse: DataReal.parse, UTC: DataReal.UTC, prototype: DataReal.prototype });
      let semAgora: F.ResultadoPreVoo;
      let relogioTrocado = false;
      (globalThis as any).Date = DataFalsa;
      try {
        relogioTrocado = new Date().toISOString() === DEPOIS_DO_LOTE && Date.now() === fixo;
        semAgora = F.avaliarPreVoo(dadosBase({ agora: undefined }));
      } finally {
        (globalThis as any).Date = DataReal;
      }
      check('sem "agora" nos dados: a conferência não é feita — nem com o relógio do computador em dezembro/2027 (o fluxo não lê o relógio sozinho)',
        relogioTrocado && semAgora.avisos.length === 0 && semAgora.erros.length === 0, JSON.stringify([relogioTrocado, semAgora.avisos]));
      check('…contraprova: com esse mesmo "agora" INFORMADO, as 53 aparecem como já terminadas',
        /^53 turma\(s\) a criar já terminaram/.test(F.avaliarPreVoo(dadosBase({ agora: DEPOIS_DO_LOTE })).avisos.find(a => /já terminaram/.test(a)) ?? ''));
    }
  }

  // Só a gravação FINAL do manifesto falha: a demanda está inteira.
  {
    const b = bancoFalso({ falharManifesto: [8] });
    const manifesto = F.novoManifesto('x');
    const { res } = await rodarApply(b, manifesto, 2, 0);
    const p = res.parou;
    check('manifesto falha só na gravação FINAL (a 8ª: depois da releitura): para, mas a demanda está COMPLETA — conta como criada e não há o que desfazer',
      p?.passo === 'manifesto' && p.completa === true && p.demandId === 'DEM-2501' && F.PASSOS.every(x => p.passos[x]) && p.manifestoEmDia === true &&
      isDeepStrictEqual(res.criadas, [{ n: 1, demandId: 'DEM-2501', number: 2501 }]) && res.restantes === 52 && b.t.demands.length === 1 &&
      manifesto.entradas[0].status === 'ok' && manifesto.entradas[0].erro === undefined, JSON.stringify([p, res.criadas, res.restantes]));
    const noDisco = b.manifestosSalvos[b.manifestosSalvos.length - 1].entradas[0];
    check('…e a nova tentativa, no tratamento do erro, deixa o disco com a entrada "ok", sem erro anotado',
      noDisco.status === 'ok' && noDisco.erro === undefined && noDisco.passos.releitura === true, JSON.stringify(noDisco).slice(0, 200));
    const r = await rodarApply(b, manifesto, null, 0);
    check('…a execução seguinte segue da turma nº 2, sem pedir desfazer',
      r.pre.erros.length === 0 && r.res.criadas.length === 52 && r.res.criadas[0].n === 2 && b.t.demands.length === 53, JSON.stringify(r.pre.erros));
  }
  {
    const b = bancoFalso({ falharManifesto: [8, 9] });
    const manifesto = F.novoManifesto('x');
    const { res } = await rodarApply(b, manifesto, 2, 0);
    check('manifesto falha na gravação final E na nova tentativa: a demanda segue completa no banco, e a parada diz que o DISCO ficou para trás',
      res.parou?.passo === 'manifesto' && res.parou.completa === true && res.parou.manifestoEmDia === false && res.criadas.length === 1 &&
      b.manifestosSalvos[b.manifestosSalvos.length - 1].entradas[0].status === 'parcial' && b.logs.some(l => /não consegui gravar o manifesto.*Anote à mão: DEM-2501/.test(l)),
      JSON.stringify(res.parou));
  }
  {
    // Falha em gravação do MEIO (a 5ª: depois da logística) não é "completa".
    const b = bancoFalso({ falharManifesto: [5] });
    const { res } = await rodarApply(b, F.novoManifesto('x'), 2, 0);
    check('manifesto falha no meio da demanda: NÃO é completa e não conta como criada', res.parou?.passo === 'manifesto' && res.parou.completa === false && res.criadas.length === 0, JSON.stringify(res.parou));
  }

  // O "depois" da trilha de auditoria: gravado como o formulário grava, e conferido na releitura.
  {
    const b = bancoFalso();
    const manifesto = F.novoManifesto('x');
    await rodarApply(b, manifesto, 1, 0);
    const log = b.t.audit_logs[0];
    check('audit_logs.dados_depois vai com o retrato da demanda (o sanitizedDemand do formulário, com o id) — e o manifesto guarda o mesmo',
      !!log.dados_depois && F.mesmoJson(log.dados_depois, manifesto.entradas[0].dadosDepois) && Object.keys(log.dados_depois).length > 10 && log.dados_depois.id === 'DEM-2501' &&
      log.dados_depois.companyId === L.EMPRESA_ID && log.dados_depois.startDate === '2027-01-06T08:00', JSON.stringify(log.dados_depois).slice(0, 240));
    for (const [nome, estragar, re] of [
      ['o banco guardou o "depois" sem um campo', (a: any) => { delete a.dados_depois.trainingLocal; }, /audit_logs\.dados_depois: o banco não devolveu o que foi enviado — difere em trainingLocal/],
      ['o banco guardou o "depois" com um valor trocado', (a: any) => { a.dados_depois.startDate = '2027-01-06T11:00'; }, /audit_logs\.dados_depois: o banco não devolveu o que foi enviado — difere em startDate/],
      ['o banco guardou o "depois" nulo', (a: any) => { a.dados_depois = null; }, /audit_logs\.dados_depois: o banco não devolveu o que foi enviado — no banco null/],
      ['a releitura não traz a coluna dados_depois', (a: any) => { delete a.dados_depois; }, /audit_logs\.dados_depois: a releitura não trouxe a coluna/],
    ] as Array<[string, (a: any) => void, RegExp]>) {
      const bx = bancoFalso();
      const original = bx.escrita.registrarAuditoria;
      bx.escrita.registrarAuditoria = async p => { await original(p); estragar(bx.t.audit_logs[bx.t.audit_logs.length - 1]); };
      const { res } = await rodarApply(bx, F.novoManifesto('x'), 1, 0);
      check(`${nome}: a releitura acusa e para na 1ª demanda`, res.parou?.passo === 'releitura' && re.test(res.parou.erro) && res.criadas.length === 0, res.parou?.erro);
    }
    check('mesmoJson: a ordem das chaves não importa (jsonb reordena); valor, ordem de lista ou chave a mais, sim',
      F.mesmoJson({ a: 1, b: { c: [1, 2], d: null } }, { b: { d: null, c: [1, 2] }, a: 1 }) && F.mesmoJson(null, undefined) &&
      !F.mesmoJson({ a: 1 }, { a: 2 }) && !F.mesmoJson({ a: [1, 2] }, { a: [2, 1] }) && !F.mesmoJson({ a: 1 }, { a: 1, b: 2 }) && !F.mesmoJson({ a: 1 }, null));
  }

  // Demanda do lote incompleta: a saída indicada depende de o manifesto em uso a registrar.
  {
    const b = bancoFalso();
    const manifesto = F.novoManifesto('x');
    await rodarApply(b, manifesto, 1, 0);
    b.t.measurements.length = 0;
    const erroDaIncompleta = async (extra?: F.ExtrasDoPreVoo) =>
      (await F.executarPreVoo(b.leitura, undefined, extra)).erros.find(e => /DEM-2501 existe mas está INCOMPLETA — falta measurements/.test(e)) ?? '(sem o erro)';
    const noManifesto = await erroDaIncompleta({ registro: manifesto.entradas });
    const foraDele = await erroDaIncompleta({ registro: [] });
    const semManifesto = await erroDaIncompleta();
    check('INCOMPLETA e registrada no manifesto em uso: manda desfazer só ela — e diz a saída pelo app se o --undo recusar',
      /--undo <manifesto> --demanda DEM-2501 .*Se o --undo a recusar por ter sido editada no app, a saída é pelo app: exclua-a por lá\.$/.test(noManifesto), noManifesto);
    check('INCOMPLETA e FORA do manifesto em uso: não manda um --undo que não a alcança — aponta o manifesto da criação, ou tirar a marca / excluir pelo app',
      /Ela NÃO está no manifesto em uso.*--manifesto <arquivo>.*tire "Importação lista Vale 2027" do início da observação.*ou exclua-a pelo app\.$/.test(foraDele) && !/--demanda DEM-2501/.test(foraDele), foraDele);
    check('INCOMPLETA, pré-voo sem manifesto nenhum na jogada: a orientação genérica', /--undo <manifesto> --demanda DEM-2501 \(simula; com --apply, apaga\)\.$/.test(semManifesto), semManifesto);
  }
  {
    const b = bancoFalso({ falhar: { porta: 'lerComplementos', naChamada: 1 } });
    const manifesto = F.novoManifesto('x');
    await rodarApply(b, manifesto, 1, 0);
    const pre = await F.executarPreVoo(b.leitura, undefined, { registro: manifesto.entradas });
    check('leitura de logística/blocos/medição/auditoria falha no pré-voo: vira ERRO do pré-voo (o relatório sai inteiro e o --apply não começa), não exceção solta',
      pre.erros.some(e => /^Completude: não consegui ler logística, blocos, medição e auditoria das 1 demanda\(s\) do lote que já existem — falha injetada em lerComplementos/.test(e)) &&
      pre.situacoes.length === 53 && F.prontidaoParaAplicar(pre, manifesto).pode === false, JSON.stringify(pre.erros));
  }

  // O manifesto registra a demanda para UMA turma; o banco hoje a mostra no horário de OUTRA.
  {
    const b = bancoFalso();
    const manifesto = F.novoManifesto('x');
    await rodarApply(b, manifesto, 3, 0);
    const t4 = L.TURMAS[3];
    b.t.demands[1].start_date = `${t4.dataInicio}T${t4.horaInicio}:00+00:00`;
    b.t.demands[1].end_date = `${t4.dataFim}T${t4.horaFim}:00+00:00`;
    const r = await rodarApply(b, manifesto, null, 0);
    check('DEM-2502 (criada para a turma nº 2) remarcada no app para o horário da turma nº 4: as duas contam como existentes com UMA demanda — avisa, e não cria nenhuma das duas',
      t4.sigla === L.TURMAS[1].sigla && r.pre.erros.length === 0 && r.pre.situacoes[1].situacao === 'remarcada' && r.pre.situacoes[3].situacao === 'ja-existe' &&
      r.pre.avisos.some(a => /Turma nº 4 .*DEM-2502 foi criada por este manifesto para a turma nº 2 \(.*\) e hoje ocupa o horário desta\. As duas turmas contam como existentes com UMA demanda só/.test(a)) &&
      r.res.criadas.length === 49 && !r.res.criadas.some(c => c.n === 2 || c.n === 4) && b.t.demands.length === 52,
      JSON.stringify([r.pre.erros, r.pre.avisos.slice(0, 3), r.res.criadas.length]));
  }

  // A lista mudou depois da criação: a entrada do manifesto aponta para uma turma que não está mais nela.
  {
    const INICIO = '2027-06-01T08:00';
    const FIM = '2027-06-02T17:00';
    const b = bancoFalso();
    const manifesto = F.novoManifesto('x');
    await rodarApply(b, manifesto, 1, 0);
    const e = manifesto.entradas[0];
    e.inicio = INICIO; e.fim = FIM; e.chave = F.chaveDe(L.EMPRESA_ID, L.TREINAMENTOS[e.sigla].id, INICIO, FIM);
    b.t.demands[0].start_date = `${INICIO}:00+00:00`; b.t.demands[0].end_date = `${FIM}:00+00:00`;
    for (const obs of [b.t.demands[0].observations, null]) {
      b.t.demands[0].observations = obs;
      const pre = await F.executarPreVoo(b.leitura, undefined, { registro: manifesto.entradas });
      check(`demanda do manifesto cuja turma saiu da lista${obs === null ? ' (e sem a marca do lote na observação)' : ''}: ERRO — criar as turmas "que faltam" poderia duplicá-la`,
        pre.situacoes[0].situacao === 'criar' && F.prontidaoParaAplicar(pre, manifesto).pode === false &&
        pre.erros.some(x => /^DEM-2501 foi criada por este manifesto para a turma nº 1 \(2027-06-01T08:00 → 2027-06-02T17:00\), e a lista não tem mais turma com essas datas; a demanda segue no banco \(HID, .*Criar as 6 turma\(s\) de HID que faltam poderia duplicá-la.*--undo <manifesto> --demanda DEM-2501\.$/.test(x)),
        JSON.stringify(pre.erros));
    }

    const cheio = bancoFalso();
    const m = F.novoManifesto('x');
    await rodarApply(cheio, m, null, 0);
    cheio.t.demands.push({ ...cheio.t.demands[0], id: 'DEM-3000', number: 3000, start_date: `${INICIO}:00+00:00`, end_date: `${FIM}:00+00:00`, observations: null });
    m.entradas.push({ ...m.entradas[0], demandId: 'DEM-3000', number: 3000, inicio: INICIO, fim: FIM, chave: F.chaveDe(L.EMPRESA_ID, L.TREINAMENTOS[m.entradas[0].sigla].id, INICIO, FIM) });
    const pre = await F.executarPreVoo(cheio.leitura, undefined, { registro: m.entradas });
    check('…a mesma situação sem turma do treinamento a criar: só avisa',
      pre.erros.length === 0 && pre.avisos.some(a => /^DEM-3000 foi criada por este manifesto para a turma nº 1 .*a demanda segue no banco \(HID, .*\)\.$/.test(a)), JSON.stringify([pre.erros, pre.avisos]));
  }

  // Ensaio da releitura no pré-voo (as consultas de conferência, antes de qualquer criação).
  {
    const vazio = await F.executarPreVoo(bancoFalso().leitura);
    check('banco sem demanda: o pré-voo diz que não havia onde ensaiar a releitura', vazio.ok.some(l => /Releitura: não há demanda no banco para ensaiar/.test(l)));

    const b = bancoFalso();
    const manifesto = F.novoManifesto('x');
    await rodarApply(b, manifesto, 2, 0);
    b.limparChamadas();
    const pre = await F.executarPreVoo(b.leitura, undefined, { registro: manifesto.entradas });
    check('com demanda no banco: ensaia as consultas na mais recente, só com leitura',
      pre.erros.length === 0 && pre.ok.some(l => /Releitura: as consultas de conferência funcionam \(ensaiadas em DEM-2502, só leitura — demands 1, logistic_allocations 1, logistic_blocks 2, measurements 1, evidences 0, audit_logs 1, 7 tabelas de vínculo contadas\)/.test(l)) &&
      b.chamadas.includes('lerGravado:DEM-2502') && b.chamadas.includes('contarVinculos:DEM-2502') && b.escritas().length === 0, JSON.stringify(pre.ok.slice(-2)));

    const bf = bancoFalso({ falhar: { porta: 'lerGravado', naChamada: 3 } });
    const mf = F.novoManifesto('x');
    await rodarApply(bf, mf, 2, 0);
    const preF = await F.executarPreVoo(bf.leitura, undefined, { registro: mf.entradas });
    check('consulta de conferência falhando (coluna que não existe, leitura barrada): ERRO no pré-voo — o --apply nem começa',
      preF.erros.some(e => /Releitura \(ensaio em DEM-2502\): as consultas .* falharam — falha injetada em lerGravado/.test(e)) && F.prontidaoParaAplicar(preF, mf).pode === false, JSON.stringify(preF.erros));

    const bs = bancoFalso();
    const ms = F.novoManifesto('x');
    await rodarApply(bs, ms, 2, 0);
    bs.t.audit_logs.length = 0;
    const preS = await F.executarPreVoo(bs.leitura);
    check('nenhum registro de auditoria legível para a demanda ensaiada: avisa (pode ser leitura de audit_logs barrada)',
      preS.avisos.some(a => /Releitura \(ensaio em DEM-2502\): não li nenhum registro de auditoria/.test(a)), JSON.stringify(preS.avisos));
  }

  // ═════════════════════════════════════════════════════════════════════════
  console.log('\n[5] --undo');
  // ═════════════════════════════════════════════════════════════════════════

  /** Um banco com N demandas do lote criadas, e o manifesto delas. */
  async function criadas(n: number, o: OpcoesDoBanco = {}) {
    const b = bancoFalso(o);
    const manifesto = F.novoManifesto('x');
    await rodarApply(b, manifesto, n, 0);
    b.limparChamadas();
    b.manifestosSalvos.length = 0;
    return { b, manifesto };
  }
  const undo = (b: Banco, manifesto: F.Manifesto, executar: boolean) =>
    F.desfazer({ manifesto, executar, leitura: b.leitura, escrita: b.escrita, amb: b.amb });

  {
    const { b, manifesto } = await criadas(3);
    const sim = await undo(b, manifesto, false);
    eq('simulação: nenhuma escrita, manifesto intocado', [b.escritas().length, b.manifestosSalvos.length, manifesto.entradas.every(e => e.status === 'ok')], [0, 0, true]);
    eq('simulação: as 3 seriam apagadas, da última para a primeira', [sim.simulacao, sim.desfeitas, sim.recusadas.length], [true, ['DEM-2503', 'DEM-2502', 'DEM-2501'], 0]);
    eq('simulação: o banco continua com tudo', [b.t.demands.length, b.t.logistic_blocks.length], [3, 6]);

    b.limparChamadas();
    b.linhaDoTempo.length = 0;
    const r = await undo(b, manifesto, true);
    eq('executa: apaga as 3, sem recusa e sem parada', [r.desfeitas.length, r.recusadas.length, r.parou], [3, 0, null]);
    eq('executa: ordem em cada demanda — blocos → medição → logística → demanda → releitura → marca da trilha → registro da exclusão',
      b.chamadas.filter(c => c.endsWith('DEM-2503') || c === 'registrarAuditoria:Cancelar').slice(0, 9).map(c => c.split(':')[0]),
      ['lerGravado', 'contarVinculos', 'apagarBlocos', 'apagarMedicao', 'apagarLogistica', 'apagarDemanda', 'lerGravado', 'marcarAuditoriaExcluida', 'registrarAuditoria']);
    eq('executa: nada sobra nas 4 tabelas', [b.t.demands.length, b.t.logistic_allocations.length, b.t.logistic_blocks.length, b.t.measurements.length], [0, 0, 0, 0]);
    const cancelar = b.t.audit_logs.filter(a => a.acao === 'Cancelar');
    eq('executa: registra a exclusão na auditoria, com o texto do app + a marca do desfazer', cancelar[cancelar.length - 1]?.descricao,
      'Demanda DEM-2501 excluída | Empresa: VALE | Treinamento: Hidráulica - Básica | Início: 06/01/2027 08:00 | Desfazer importação lista Vale 2027');
    check('executa: como no app — os "Criar" ficam na trilha marcados como demanda excluída; o registro da exclusão fica sem a marca',
      b.t.audit_logs.filter(a => a.acao === 'Criar').length === 3 && b.t.audit_logs.filter(a => a.acao === 'Criar').every(a => a.demanda_excluida === true) &&
      cancelar.length === 3 && cancelar.every(a => a.demanda_excluida === false) && r.avisos.length === 0, JSON.stringify(r.avisos));
    check('executa: manifesto marca as 3 como "desfeito", com a auditoria fechada, e é gravado (a prova de escrita + 2 vezes por demanda)',
      manifesto.entradas.every(e => e.status === 'desfeito' && !!e.desfeitoEm && e.auditoriaDoDesfazer === 'ok') && b.manifestosSalvos.length === 7 &&
      b.manifestosSalvos[0].entradas.every(e => e.status === 'ok') && b.manifestosSalvos[1].entradas[2].auditoriaDoDesfazer === 'pendente');
    eq('executa: a prova de escrita do manifesto vem ANTES da 1ª leitura e da 1ª exclusão', b.linhaDoTempo.slice(0, 4), ['salvarManifesto', 'lerGravado', 'contarVinculos', 'apagarBlocos']);

    b.limparChamadas();
    const r2 = await undo(b, manifesto, true);
    eq('desfazer de novo: nada a fazer, nenhuma leitura nem escrita', [r2.jaDesfeitas.length, r2.desfeitas.length, b.chamadas.length], [3, 0, 0]);
    const pre = await F.executarPreVoo(b.leitura);
    eq('depois de desfazer: o pré-voo volta a ver 53 a criar', [pre.erros.length, pre.situacoes.filter(s => s.situacao === 'criar').length], [0, 53]);
  }

  // Recusas: cada tipo de "mexida" impede apagar AQUELA demanda; as outras seguem.
  {
    const mexidas: Array<[string, (b: Banco) => void, RegExp]> = [
      ['instrutor definido na demanda', b => { b.t.demands[1].instructor_id = 'i1'; }, /demanda alterada.*instructor_id/],
      ['status alterado (cancelada)', b => { b.t.demands[1].status = 'CANCELADA'; }, /demanda alterada.*status/],
      ['ID SAP preenchido', b => { b.t.demands[1].client_demand_id = '4500'; }, /demanda alterada.*client_demand_id/],
      ['data alterada', b => { b.t.demands[1].end_date = '2027-01-23T18:00:00+00:00'; }, /demanda alterada.*end_date/],
      ['observação alterada', b => { b.t.demands[1].observations = 'outra'; }, /demanda alterada.*observations/],
      ...F.TABELAS_DE_VINCULO.map(tab => [`linha em ${tab}`, (b: Banco) => { b.vinculos['DEM-2502'] = { [tab]: 1 }; }, new RegExp(`tem 1 linha\\(s\\) em ${tab}`)] as [string, (b: Banco) => void, RegExp]),
      ['lista de presença lançada nas evidências', b => { b.t.evidences.push({ id: 'EVI-DEM-2502', demand_id: 'DEM-2502', status: 'PENDENTE', attendance_list: [{ url: 'x' }], certificates: [], photos: [], notes: '' }); }, /tem evidência lançada — lista de presença/],
      ['anotação nas evidências', b => { b.t.evidences.push({ id: 'EVI-DEM-2502', demand_id: 'DEM-2502', status: 'PENDENTE', attendance_list: [], certificates: [], photos: [], notes: 'turma ok' }); }, /tem evidência lançada — anotação/],
      ['evidência marcada como completa', b => { b.t.evidences.push({ id: 'EVI-DEM-2502', demand_id: 'DEM-2502', status: 'COMPLETA', attendance_list: [], certificates: [], photos: [], notes: '' }); }, /tem evidência lançada — status "COMPLETA"/],
      ['medição iniciada', b => { b.t.measurements[1].status = 'EM_ANDAMENTO'; }, /medição mexida.*status/],
      ['despesa lançada na medição', b => { b.t.measurements[1].expenses = { hotel: 100 }; }, /medição mexida.*expenses/],
      ['anexo na medição', b => { b.t.measurements[1].attachments = [{ url: 'x' }]; }, /medição mexida.*attachments/],
      ['logística com locomoção definida', b => { b.t.logistic_allocations[1].transport_mode = 'CARRO_ALUGADO'; b.t.logistic_allocations[1].has_car = true; }, /logística mexida.*transport_mode/],
      ['logística com material marcado', b => { b.t.logistic_allocations[1].has_material = true; }, /logística mexida.*has_material/],
      ['logística concluída', b => { b.t.logistic_allocations[1].overall_status = 'CONCLUIDA'; }, /logística mexida.*overall_status/],
      ['bloco de hospedagem preenchido', b => { const k = b.t.logistic_blocks.findIndex(x => x.demand_id === 'DEM-2502' && x.block_type === 'HOSPEDAGEM'); b.t.logistic_blocks[k].lodging_mode = 'PRECISA_HOTEL'; }, /blocos de logística mexidos.*lodging_mode/],
      ['bloco a mais', b => { b.t.logistic_blocks.push({ id: 'novo', demand_id: 'DEM-2502', block_type: 'LOCOMOCAO', block_order: 1 }); }, /blocos de logística mexidos.*esperadas 2 linhas, há 3/],
      ['bloco trocado por outro', b => { const k = b.t.logistic_blocks.findIndex(x => x.demand_id === 'DEM-2502'); b.t.logistic_blocks[k] = { ...b.t.logistic_blocks[k], id: 'outro-id' }; }, /blocos de logística mexidos.*não está no banco/],
      ['edição registrada na auditoria', b => { b.t.audit_logs.push({ id: 'e1', modulo: 'Demandas', acao: 'Editar', descricao: 'Demanda DEM-2502 editada | Observações', user_name: 'Alguém' }); }, /1 outro\(s\) registro\(s\) de auditoria.*Editar/],
    ];
    // Duas voltas: com o retrato relido na criação (banco × banco) e sem ele (manifesto de criação parada: enviado × banco).
    for (const comRetrato of [true, false]) {
      const falhas0 = falhas;
      for (const [rotulo, mexer, motivo] of mexidas) {
        const { b, manifesto } = await criadas(3);
        if (!comRetrato) for (const e of manifesto.entradas) { delete e.retrato; delete e.linhaLida; }
        mexer(b);
        const r = await undo(b, manifesto, true);
        const ok =
          r.recusadas.length === 1 && r.recusadas[0].demandId === 'DEM-2502' && r.recusadas[0].motivos.some(m => motivo.test(m)) &&
          isDeepStrictEqual(r.desfeitas, ['DEM-2503', 'DEM-2501']) && r.parou === null &&
          b.t.demands.length === 1 && b.t.demands[0].id === 'DEM-2502' &&
          !b.chamadas.some(c => /^apagar.*:DEM-2502$/.test(c)) &&
          manifesto.entradas[1].status === 'ok';
        if (!ok) check(`recusa (${comRetrato ? 'com' : 'sem'} retrato): ${rotulo}`, false, JSON.stringify({ recusadas: r.recusadas, desfeitas: r.desfeitas, parou: r.parou }));
      }
      check(`${mexidas.length} tipos de demanda mexida, ${comRetrato ? 'comparando com o retrato da criação' : 'sem retrato (compara com o enviado)'}: a mexida é recusada (nada dela é apagado) e as outras duas são apagadas`, falhas === falhas0);
    }
    eq('DEM-25 não casa com os registros de DEM-2502 (limite de palavra)', F.auditoriasDaDemanda('DEM-25', [{ descricao: 'Demanda DEM-2502 criada' }, { descricao: 'Demanda DEM-25 criada' }]).length, 1);
  }

  // Exclusão barrada em silêncio pelo banco (0 linhas, sem erro).
  {
    const ORDEM = ['evidences', 'logistic_blocks', 'measurements', 'logistic_allocations', 'demands'] as const;
    for (const tabela of ORDEM) {
      const { b, manifesto } = await criadas(2, { barrarExclusao: tabela });
      for (const d of b.t.demands) b.t.evidences.push({ id: `EVI-${d.id}`, demand_id: d.id, status: 'PENDENTE', attendance_list: [], certificates: [], photos: [], notes: '' });
      const r = await undo(b, manifesto, true);
      // Só o que vinha ANTES na ordem foi apagado; a tabela barrada e as seguintes — e a demanda — ficam como estavam.
      const antes = ORDEM.slice(0, ORDEM.indexOf(tabela));
      const doId = (k: string) => (k === 'demands' ? b.t.demands.filter(d => d.id === 'DEM-2502').length : (b.t as any)[k].filter((l: any) => l.demand_id === 'DEM-2502').length);
      check(`exclusão de ${tabela} barrada em silêncio: para ALI (nada depois dela é apagado), avisa e não segue para a próxima demanda`,
        r.parou?.demandId === 'DEM-2502' && r.parou.passo === tabela && /apagou 0/.test(r.parou.erro) && r.desfeitas.length === 0 &&
        isDeepStrictEqual(r.parou.feitos, antes) && r.parou.apagada === false &&
        ORDEM.every(k => (antes.includes(k) ? doId(k) === 0 : doId(k) > 0)) &&
        b.t.demands.length === 2 && !b.chamadas.some(c => c.endsWith('DEM-2501')) && manifesto.entradas.every(e => e.status === 'ok'),
        JSON.stringify([r.parou, ORDEM.map(k => doId(k))]));
    }
    // A contagem que a porta devolve é o que decide: porta que não devolve número não passa por "apagou".
    const { b, manifesto } = await criadas(1);
    (b.escrita as any).apagarBlocos = async () => undefined;
    const r = await undo(b, manifesto, true);
    check('porta de exclusão que não devolve a contagem: para, em vez de seguir sem conferir', r.parou?.passo === 'logistic_blocks' && /não devolveu quantas linhas apagou/.test(r.parou.erro) && b.t.demands.length === 1, JSON.stringify(r.parou));
    // Linhas a mais do que as lidas: alguém mexeu na demanda durante o desfazer.
    const c2 = await criadas(1);
    const apagar = c2.b.escrita.apagarBlocos;
    c2.b.escrita.apagarBlocos = async id => { c2.b.t.logistic_blocks.push({ id: 'novo', demand_id: id, block_type: 'LOCOMOCAO', block_order: 1 }); return apagar(id); };
    const r2 = await undo(c2.b, c2.manifesto, true);
    check('bloco criado no app DURANTE o desfazer: para (a demanda fica) e diz que alguém mexeu nela',
      r2.parou?.passo === 'logistic_blocks' && /apagou 3 linha\(s\), mas tinham sido lidas 2 — alguém mexeu/.test(r2.parou.erro) && c2.b.t.demands.length === 1, JSON.stringify(r2.parou));
  }
  {
    const { b, manifesto } = await criadas(2);
    // Alguém apagou a DEM-2502 pelo app (que registrou a exclusão dele); aqui, sem sobra nenhuma no banco.
    b.excluirPeloApp('DEM-2502');
    b.t.logistic_blocks = b.t.logistic_blocks.filter(x => x.demand_id !== 'DEM-2502');
    const r = await undo(b, manifesto, true);
    eq('demanda que já não existe: anotada como ausente, a outra é apagada', [r.ausentes, r.desfeitas, r.recusadas.length, b.t.demands.length], [['DEM-2502'], ['DEM-2501'], 0, 0]);
    eq('excluída pelo app, com o registro dele na trilha: o desfazer não grava outro',
      [b.t.audit_logs.filter(a => /DEM-2502 excluída/.test(a.descricao)).length, manifesto.entradas[1].status, manifesto.entradas[1].auditoriaDoDesfazer], [1, 'desfeito', 'ok']);
  }
  {
    const { b, manifesto } = await criadas(1);
    b.t.demands.length = 0; b.t.logistic_allocations.length = 0; b.t.measurements.length = 0; b.t.logistic_blocks.length = 0;
    const sim = await undo(b, manifesto, false);
    check('demanda sumida SEM registro de exclusão, simulação: diz que gravaria, não grava', sim.ausentes.length === 1 && b.escritas().length === 0 && b.logs.some(l => /não tem o registro da exclusão — seria gravado/.test(l)));
    const r = await undo(b, manifesto, true);
    const exclusoes = b.t.audit_logs.filter(a => a.acao === 'Cancelar');
    check('demanda sumida SEM registro de exclusão: o desfazer fecha a trilha (marca o "Criar" e registra a exclusão)',
      r.ausentes.length === 1 && r.parou === null && exclusoes.length === 1 && /^Demanda DEM-2501 excluída .*Desfazer importação lista Vale 2027$/.test(exclusoes[0].descricao) &&
      b.t.audit_logs.find(a => a.acao === 'Criar').demanda_excluida === true && manifesto.entradas[0].auditoriaDoDesfazer === 'ok', JSON.stringify(exclusoes));
  }
  {
    const { b, manifesto } = await criadas(1, { falhar: { porta: 'registrarAuditoria', naChamada: 2 } });
    const r = await undo(b, manifesto, true);
    check('auditoria da exclusão falha: avisa a parada, com a demanda já apagada e anotada como desfeita, auditoria PENDENTE',
      r.parou?.passo === 'audit_logs' && r.parou.apagada === true && b.t.demands.length === 0 && manifesto.entradas[0].status === 'desfeito' && manifesto.entradas[0].auditoriaDoDesfazer === 'pendente' &&
      isDeepStrictEqual(r.parou.feitos, ['logistic_blocks', 'measurements', 'logistic_allocations', 'demands', 'releitura']),
      JSON.stringify(r.parou));

    const sim = await undo(b, manifesto, false);
    check('auditoria pendente, simulação: só lê e avisa que gravaria', sim.jaDesfeitas.length === 1 && b.t.audit_logs.filter(a => a.acao === 'Cancelar').length === 0 && b.logs.some(l => /falta o registro da exclusão na auditoria \(seria gravado\)/.test(l)));
    const r2 = await undo(b, manifesto, true);
    check('auditoria pendente: o --undo seguinte grava o registro que faltou, sem apagar nada de novo',
      r2.parou === null && r2.jaDesfeitas.length === 1 && r2.desfeitas.length === 0 && b.t.audit_logs.filter(a => a.acao === 'Cancelar').length === 1 && manifesto.entradas[0].auditoriaDoDesfazer === 'ok',
      JSON.stringify(r2));
    b.limparChamadas();
    await undo(b, manifesto, true);
    eq('auditoria fechada: o --undo seguinte não lê nem grava nada', b.chamadas.length, 0);
  }
  {
    // A releitura depois do DELETE falha (rede): a demanda já foi apagada, o manifesto ainda diz "ok".
    const { b, manifesto } = await criadas(1, { falhar: { porta: 'lerGravado', naChamada: 3 } });
    const r = await undo(b, manifesto, true);
    check('falha logo depois de apagar a demanda: para na releitura, com o manifesto ainda "ok"',
      r.parou?.passo === 'releitura' && b.t.demands.length === 0 && manifesto.entradas[0].status === 'ok' && b.t.audit_logs.filter(a => a.acao === 'Cancelar').length === 0, JSON.stringify(r.parou));
    const r2 = await undo(b, manifesto, true);
    check('…e a reexecução não perde a auditoria: acha a demanda ausente e registra a exclusão',
      r2.ausentes.length === 1 && r2.parou === null && b.t.audit_logs.filter(a => a.acao === 'Cancelar').length === 1 && manifesto.entradas[0].status === 'desfeito' && manifesto.entradas[0].auditoriaDoDesfazer === 'ok',
      JSON.stringify(r2));
  }
  {
    const { b, manifesto } = await criadas(2, { naoMarcarAuditoria: true });
    const r = await undo(b, manifesto, true);
    check('audit_logs não aceita UPDATE (0 linhas, sem erro): apaga, registra a exclusão e AVISA que a trilha não foi marcada',
      r.desfeitas.length === 2 && r.parou === null && r.avisos.length === 2 && r.avisos.every(a => /só 0 de 1 registro\(s\) de auditoria ficaram marcados/.test(a)) &&
      b.t.audit_logs.filter(a => a.acao === 'Cancelar').length === 2, JSON.stringify(r.avisos));
  }

  // --demanda: desfazer só o que foi pedido.
  {
    const b = bancoFalso({ falhar: { porta: 'garantirMedicao', naChamada: 3 } });
    const manifesto = F.novoManifesto('x');
    await rodarApply(b, manifesto, null, 0);
    eq('cenário: 2 completas e a 3ª parada na medição', manifesto.entradas.map(e => e.status), ['ok', 'ok', 'parcial']);
    eq('--demanda: separa o que o manifesto tem do que não tem',
      [F.selecionarEntradas(manifesto, ['DEM-2503', 'DEM-9999']).entradas.map(e => e.demandId), F.selecionarEntradas(manifesto, ['DEM-2503', 'DEM-9999']).desconhecidas, F.selecionarEntradas(manifesto, null).entradas.length],
      [['DEM-2503'], ['DEM-9999'], 3]);
    b.limparChamadas();
    const r = await F.desfazer({ manifesto, executar: true, somente: ['DEM-2503'], leitura: b.leitura, escrita: b.escrita, amb: b.amb });
    check('--demanda DEM-2503: apaga SÓ a que ficou pela metade; as duas completas não são nem lidas',
      isDeepStrictEqual(r.desfeitas, ['DEM-2503']) && b.t.demands.length === 2 && b.t.measurements.length === 2 && b.t.logistic_blocks.length === 4 &&
      !b.chamadas.some(c => /DEM-250[12]$/.test(c)) && isDeepStrictEqual(manifesto.entradas.map(e => e.status), ['ok', 'ok', 'desfeito']), JSON.stringify(r));
    const r2 = await rodarApply(b, manifesto, null, 0);
    eq('depois de desfazer só a parcial: o --apply volta a andar e recria a turma nº 3 com número novo',
      [r2.pre.erros.length, r2.res.criadas[0]?.n, r2.res.criadas[0]?.demandId, b.t.demands.length], [0, 3, 'DEM-2504', 53]);
  }

  // O manifesto do desfazer: prova de escrita antes da 1ª exclusão, e falha dele não se confunde com falha do banco.
  {
    const comManifestoFalhando = async (n: number, falhasEm: number[]) => {
      const c = await criadas(n);
      let chamada = 0;
      const original = c.b.amb.salvarManifesto;
      c.b.amb.salvarManifesto = m => {
        chamada++;
        if (falhasEm.includes(chamada)) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
        original(m);
      };
      return c;
    };
    {
      const { b, manifesto } = await comManifestoFalhando(2, [1]);
      const r = await undo(b, manifesto, true);
      check('manifesto não gravável no --undo --apply: aborta ANTES de ler ou apagar qualquer coisa — o banco fica inteiro',
        !!r.abortou && /não consegui gravar o manifesto \(.*EPERM/.test(r.abortou) && r.parou === null && r.desfeitas.length === 0 && b.chamadas.length === 0 &&
        b.t.demands.length === 2 && b.t.logistic_blocks.length === 4 && manifesto.entradas.every(e => e.status === 'ok'), JSON.stringify(r));
      const sim = await undo(b, manifesto, false);
      check('…a simulação não grava o manifesto, então nem faz a prova de escrita', sim.abortou === null && sim.desfeitas.length === 2 && b.manifestosSalvos.length === 0);
    }
    {
      // A gravação que anota "desfeito" falha DEPOIS de a demanda ser apagada.
      const { b, manifesto } = await comManifestoFalhando(2, [2]);
      const r = await undo(b, manifesto, true);
      check('manifesto falha logo depois de apagar a demanda: a parada é do MANIFESTO (não do banco) e diz que a demanda JÁ foi apagada',
        r.parou?.demandId === 'DEM-2502' && r.parou.passo === 'manifesto' && r.parou.apagada === true && /^não consegui gravar o manifesto \(/.test(r.parou.erro) &&
        isDeepStrictEqual(r.parou.feitos, ['logistic_blocks', 'measurements', 'logistic_allocations', 'demands', 'releitura']) &&
        b.t.demands.length === 1 && b.t.demands[0].id === 'DEM-2501' && r.desfeitas.length === 0, JSON.stringify(r.parou));
      // O disco ficou com o retrato da prova de escrita: DEM-2502 ainda "ok". A execução seguinte parte dele.
      const doDisco: F.Manifesto = JSON.parse(JSON.stringify(b.manifestosSalvos[b.manifestosSalvos.length - 1]));
      check('…no disco a DEM-2502 segue "ok" (só o arquivo ficou para trás)', b.manifestosSalvos.length === 1 && doDisco.entradas[1].demandId === 'DEM-2502' && doDisco.entradas[1].status === 'ok');
      const r2 = await undo(b, doDisco, true);
      check('…e rodar o --undo de novo fecha: acha a DEM-2502 ausente, grava o registro da exclusão que faltava e apaga a DEM-2501',
        r2.parou === null && isDeepStrictEqual(r2.ausentes, ['DEM-2502']) && isDeepStrictEqual(r2.desfeitas, ['DEM-2501']) && b.t.demands.length === 0 &&
        doDisco.entradas.every(e => e.status === 'desfeito' && e.auditoriaDoDesfazer === 'ok') &&
        b.t.audit_logs.filter(a => a.acao === 'Cancelar' && /Desfazer importação lista Vale 2027$/.test(a.descricao)).length === 2,
        JSON.stringify([r2.parou, r2.ausentes, r2.desfeitas]));
    }
  }

  // Excluída pelo APP, que não apaga os blocos de logística: as linhas que sobram são órfãs — não são motivo para recusar.
  {
    const { b, manifesto } = await criadas(2);
    // Antes de excluir, alguém preencheu o bloco de hospedagem da DEM-2502 no app.
    b.t.logistic_blocks.find(x => x.demand_id === 'DEM-2502' && x.block_type === 'HOSPEDAGEM').lodging_mode = 'PRECISA_HOTEL';
    const viva = await undo(b, manifesto, false);
    check('com a demanda VIVA, o bloco preenchido é motivo de recusa (o trabalho de alguém)',
      viva.recusadas.length === 1 && viva.recusadas[0].demandId === 'DEM-2502' && /blocos de logística mexidos/.test(viva.recusadas[0].motivos.join(' ')), JSON.stringify(viva.recusadas));
    b.excluirPeloApp('DEM-2502');
    eq('o botão Excluir do app leva medição e logística (cascata) e deixa os 2 blocos de logística para trás',
      [b.t.demands.length, b.t.measurements.length, b.t.logistic_allocations.length, b.t.logistic_blocks.filter(x => x.demand_id === 'DEM-2502').length], [1, 1, 1, 2]);
    const sim = await undo(b, manifesto, false);
    check('demanda excluída no app com blocos órfãos (um deles editado): a simulação NÃO recusa — avisa que são órfãs e que seriam apagadas',
      sim.recusadas.length === 0 && isDeepStrictEqual(sim.desfeitas, ['DEM-2502', 'DEM-2501']) &&
      sim.avisos.some(a => /^DEM-2502: a demanda já não existe no banco \(excluída no app\), mas sobraram linhas dela \(2 bloco\(s\), 0 medição, 0 logística\) — órfãs.*Seriam apagadas, mesmo se editadas antes da exclusão\.$/.test(a)),
      JSON.stringify([sim.recusadas, sim.avisos]));
    b.limparChamadas();
    const r = await undo(b, manifesto, true);
    check('…e o --undo --apply apaga as órfãs (sem tentar apagar medição, logística ou demanda que já não existem) e registra a entrada como desfeita',
      r.parou === null && r.recusadas.length === 0 && isDeepStrictEqual(r.desfeitas, ['DEM-2502', 'DEM-2501']) && b.t.logistic_blocks.length === 0 && b.t.demands.length === 0 &&
      isDeepStrictEqual(b.chamadas.filter(c => c.endsWith(':DEM-2502') && c.startsWith('apagar')), ['apagarBlocos:DEM-2502']) &&
      r.avisos.some(a => /^DEM-2502: .*Foram apagadas, mesmo se editadas antes da exclusão\.$/.test(a)) && manifesto.entradas.every(e => e.status === 'desfeito'),
      JSON.stringify([r.parou, r.recusadas, b.chamadas.filter(c => c.endsWith(':DEM-2502'))]));
    check('…o app já tinha registrado a exclusão da DEM-2502: o desfazer não grava um segundo registro para ela',
      b.t.audit_logs.filter(a => a.acao === 'Cancelar' && /DEM-2502/.test(a.descricao)).length === 1 && manifesto.entradas[1].auditoriaDoDesfazer === 'ok',
      JSON.stringify(b.t.audit_logs.filter(a => a.acao === 'Cancelar').map(a => a.descricao)));
    {
      // A exclusão das órfãs é barrada: a parada diz que a linha de demands JÁ não está no banco (não há demanda "viva" pela metade).
      const c = await criadas(1, { barrarExclusao: 'logistic_blocks' });
      c.b.excluirPeloApp('DEM-2501');
      const rb = await undo(c.b, c.manifesto, true);
      check('órfãs que o banco não deixa apagar: para nos blocos, sem nada feito, e registra que a demanda já não existe',
        rb.parou?.passo === 'logistic_blocks' && rb.parou.apagada === true && rb.parou.feitos.length === 0 && c.manifesto.entradas[0].status === 'ok', JSON.stringify(rb.parou));
    }
    const de = await rodarApply(b, manifesto, 2, 0);
    check('…e com a entrada desfeita a turma pode ser recriada: o --apply seguinte cria as nº 1 e nº 2 de novo',
      de.pre.erros.length === 0 && isDeepStrictEqual(de.res.criadas.map(c => c.n), [1, 2]) && b.t.demands.length === 2 && b.t.logistic_blocks.length === 4, JSON.stringify([de.pre.erros, de.res.criadas]));
  }

  // A guarda de "concluída" no limite: basta UMA das duas leituras do horário dar CONCLUÍDA.
  {
    const tentar = async (agora: string) => {
      const { b: b0, manifesto } = await criadas(1);
      const b = bancoFalso({ agora });
      for (const k of ['demands', 'audit_logs', 'logistic_allocations', 'logistic_blocks', 'measurements'] as const) b.t[k].push(...b0.t[k]);
      return F.desfazer({ manifesto, executar: false, leitura: b.leitura, escrita: b.escrita, amb: b.amb });
    };
    const noLimite = await tentar('2027-01-07T18:30:00.000Z');
    check('turma nº 1 (fim 07/01 17:00). Às 18:30Z ela já está CONCLUÍDA pela leitura crua do banco (17:00Z), a que o botão Excluir usa: o desfazer recusa',
      noLimite.recusadas.length === 1 && /não deixa excluir demanda CONCLUÍDA.*fim em 2027-01-07T17:00/.test(noLimite.recusadas[0].motivos.join(' ')), JSON.stringify(noLimite.recusadas));
    const antes = await tentar('2027-01-06T00:00:00.000Z');
    check('…e em 06/01 00:00Z, antes de ela começar, não recusa', antes.recusadas.length === 0 && antes.desfeitas.length === 1, JSON.stringify(antes.recusadas));
  }

  // A guarda do app: demanda concluída não se exclui.
  {
    const { b: b0, manifesto } = await criadas(3);
    const b = bancoFalso({ agora: '2027-01-10T12:00:00.000Z' });
    for (const k of ['demands', 'audit_logs', 'logistic_allocations', 'logistic_blocks', 'measurements'] as const) b.t[k].push(...b0.t[k]);
    const r = await F.desfazer({ manifesto, executar: true, leitura: b.leitura, escrita: b.escrita, amb: b.amb });
    check('em 10/01/2027 a turma nº 1 (fim 07/01) já está CONCLUÍDA: recusada, como no botão Excluir do app; as futuras são apagadas',
      r.recusadas.length === 1 && r.recusadas[0].demandId === 'DEM-2501' && r.recusadas[0].motivos.length === 1 && /não deixa excluir demanda CONCLUÍDA.*fim em 2027-01-07T17:00/.test(r.recusadas[0].motivos[0]) &&
      isDeepStrictEqual(r.desfeitas, ['DEM-2503', 'DEM-2502']) && b.t.demands.length === 1, JSON.stringify(r.recusadas));

    // …mas a que parou no meio da criação pode sempre ser limpa.
    const bp = bancoFalso({ falhar: { porta: 'gravarBlocos', naChamada: 1 } });
    const mp = F.novoManifesto('x');
    await rodarApply(bp, mp, null, 0);
    const bd = bancoFalso({ agora: '2027-01-10T12:00:00.000Z' });
    for (const k of ['demands', 'audit_logs', 'logistic_allocations', 'logistic_blocks', 'measurements'] as const) bd.t[k].push(...bp.t[k]);
    const rp = await F.desfazer({ manifesto: mp, executar: true, leitura: bd.leitura, escrita: bd.escrita, amb: bd.amb });
    check('demanda PARCIAL de turma já terminada: o desfazer limpa (a guarda de concluída vale só para a completa)',
      mp.entradas[0].status === 'desfeito' && rp.recusadas.length === 0 && isDeepStrictEqual(rp.desfeitas, ['DEM-2501']) && bd.t.demands.length === 0, JSON.stringify(rp));
  }

  // A linha vazia que a tela Evidências cria sozinha não é "mexida".
  {
    const { b, manifesto } = await criadas(2);
    b.t.evidences.push({ id: 'EVI-DEM-2502', demand_id: 'DEM-2502', status: 'PENDENTE', attendance_list: [], certificates: [], photos: [], notes: '', updated_at: 'agora' });
    const sim = await undo(b, manifesto, false);
    check('evidência vazia (alguém clicou em "Visualizar"): a simulação avisa que ela vai junto', sim.recusadas.length === 0 && b.logs.some(l => /DEM-2502 — seria apagada \(1 evidência vazia.*evidência vazia → blocos → medição → logística → demanda/.test(l)), b.logs.join(' | '));
    b.limparChamadas();
    const r = await undo(b, manifesto, true);
    check('evidência vazia: é apagada primeiro, junto com a demanda; nada sobra',
      r.recusadas.length === 0 && r.desfeitas.length === 2 && b.t.evidences.length === 0 && b.t.demands.length === 0 &&
      isDeepStrictEqual(b.chamadas.filter(c => c.endsWith('DEM-2502')).slice(0, 4), ['lerGravado:DEM-2502', 'contarVinculos:DEM-2502', 'apagarEvidencias:DEM-2502', 'apagarBlocos:DEM-2502']) &&
      !b.chamadas.includes('apagarEvidencias:DEM-2501'), JSON.stringify(b.chamadas.slice(0, 6)));
    eq('conteudoDaEvidencia: sem linha, linha vazia e linha com nulos = nada lançado',
      [F.conteudoDaEvidencia([]), F.conteudoDaEvidencia([{ status: 'PENDENTE', attendance_list: [], certificates: [], photos: [], notes: '' }]), F.conteudoDaEvidencia([{ attendance_list: null, certificates: null, photos: null, notes: null }])], [[], [], []]);
  }

  // Default do banco diferente do esperado: reprova a releitura, mas não trava o desfazer.
  {
    const b = bancoFalso({ materialPorPadrao: true });
    const manifesto = F.novoManifesto('x');
    const { res } = await rodarApply(b, manifesto, null, 0);
    check('banco devolvendo has_material = true por conta própria: a releitura acusa e para na 1ª demanda, com tudo anotado',
      res.parou?.passo === 'releitura' && /logistic_allocations\.has_material: esperado false, no banco true/.test(res.parou.erro) && manifesto.entradas[0].status === 'parcial' && manifesto.entradas[0].retrato?.logisticas[0].has_material === true);
    const r = await F.desfazer({ manifesto, executar: true, somente: ['DEM-2501'], leitura: b.leitura, escrita: b.escrita, amb: b.amb });
    check('…e o --undo dessa demanda apaga (compara logística, blocos e medição com o retrato relido, não com o esperado)',
      r.recusadas.length === 0 && r.parou === null && isDeepStrictEqual(r.desfeitas, ['DEM-2501']) && b.t.demands.length === 0 && b.t.logistic_allocations.length === 0, JSON.stringify(r.recusadas));
  }

  // ═════════════════════════════════════════════════════════════════════════
  console.log('\n[6] Linha de comando, manifesto e guardas de fonte');
  // ═════════════════════════════════════════════════════════════════════════
  {
    const args = (...a: string[]) => F.lerArgs(a);
    const erro = (...a: string[]) => 'erro' in F.lerArgs(a);
    eq('sem argumentos: dry-run', args(), { apply: false, limit: null, pausaSeg: 3, undo: null, demandas: null, manifesto: null, verbose: false, ajuda: false });
    eq('--apply --limit 1', args('--apply', '--limit', '1'), { apply: true, limit: 1, pausaSeg: 3, undo: null, demandas: null, manifesto: null, verbose: false, ajuda: false });
    eq('--limit=5 --pausa=0,5', args('--apply', '--limit=5', '--pausa=0,5'), { apply: true, limit: 5, pausaSeg: 0.5, undo: null, demandas: null, manifesto: null, verbose: false, ajuda: false });
    eq('--undo <manifesto> (simulação)', args('--undo', 'm.json'), { apply: false, limit: null, pausaSeg: 3, undo: 'm.json', demandas: null, manifesto: null, verbose: false, ajuda: false });
    eq('--undo <manifesto> --demanda DEM-12,dem-13 --demanda DEM-12', (args('--undo', 'm.json', '--demanda', 'DEM-12,dem-13', '--demanda', 'DEM-12') as F.Args).demandas, ['DEM-12', 'DEM-13']);
    check('--demanda sem --undo, sem valor ou com id malformado: erro', erro('--demanda', 'DEM-1') && erro('--apply', '--demanda', 'DEM-1') && erro('--undo', 'm.json', '--demanda') && erro('--undo', 'm.json', '--demanda', '12') && erro('--undo', 'm.json', '--demanda', 'DEM-1,,DEM-2'));
    check('valor vazio (--manifesto=, --undo=, --undo "") é erro — um caminho vazio só falharia na hora de gravar', erro('--apply', '--manifesto=') && erro('--undo=') && erro('--undo', '') && erro('--apply', '--manifesto', ' '));
    eq('--undo <manifesto> --apply', (args('--undo', 'm.json', '--apply') as F.Args).apply, true);
    check('opção desconhecida (--aply) é erro, não dry-run silencioso', erro('--aply'));
    check('--limit 0, negativo, fracionário ou sem valor: erro', erro('--limit', '0') && erro('--limit', '-1') && erro('--limit', '1.5') && erro('--limit') && erro('--limit', '--apply'));
    check('--pausa negativa ou não numérica: erro', erro('--pausa', '-1') && erro('--pausa', 'abc'));
    check('--undo sem arquivo: erro', erro('--undo') && erro('--undo', '--apply'));
    check('--undo com --limit ou --manifesto: erro', erro('--undo', 'm.json', '--limit', '1') && erro('--undo', 'm.json', '--manifesto', 'x.json'));
    check('--apply=1: erro', erro('--apply=1'));
    eq('flag de valor repetida: erro, em vez de "vale a última" (--limit 1 --limit 5 criaria 5)',
      [['--apply', '--limit', '1', '--limit', '5'], ['--pausa', '1', '--pausa=2'], ['--undo', 'a.json', '--undo', 'b.json'], ['--manifesto', 'a.json', '--manifesto=b.json']].map(a => (F.lerArgs(a) as any).erro),
      ['--limit foi informada duas vezes.', '--pausa foi informada duas vezes.', '--undo foi informada duas vezes.', '--manifesto foi informada duas vezes.']);
    check('--apply e --verbose repetidas não mudam nada: passam', !erro('--apply', '--apply', '--verbose', '--verbose'));

    const jwt = (payload: object) => `x.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.y`;
    eq('chave anon não é de serviço', F.chaveEhDeServico(jwt({ role: 'anon' })), false);
    eq('chave service_role é recusada', F.chaveEhDeServico(jwt({ role: 'service_role' })), true);
    eq('chave secreta no formato novo é recusada', F.chaveEhDeServico('sb_secret_abc'), true);
    eq('chave publicável no formato novo passa', F.chaveEhDeServico('sb_publishable_abc'), false);

    const lanca = (v: unknown) => { try { F.validarManifesto(v); return false; } catch { return true; } };
    check('manifesto: arquivo de outro formato, outro lote ou com entrada sem demanda é recusado',
      lanca(null) && lanca({}) && lanca({ lote: 'outro', versao: 1, entradas: [] }) && lanca({ lote: L.NOME_DO_LOTE, versao: 2, entradas: [] }) &&
      lanca({ lote: L.NOME_DO_LOTE, versao: 1, entradas: [{ demandId: 'x' }] }) && lanca({ lote: L.NOME_DO_LOTE, versao: 1, entradas: [{ demandId: 'DEM-1' }] }));
    check('manifesto novo é válido', !lanca(F.novoManifesto('x')));

    const cli = ler('scripts/import-vale-2027.ts');
    const fluxo = ler('scripts/importVale2027Fluxo.ts');
    const copias = ler('scripts/importVale2027Copias.ts');
    const runner = ler('scripts/runImportVale2027.cjs');
    const semComentarios = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const codigo = semComentarios(cli) + semComentarios(runner);
    check('login por IMPORT_EMAIL / IMPORT_PASSWORD', cli.includes('process.env.IMPORT_EMAIL') && cli.includes('process.env.IMPORT_PASSWORD') && cli.includes('signInWithPassword({ email, password })'));
    check('nunca service key: nenhuma menção a service_role/SERVICE no código da linha de comando e do runner', !/service_role|SERVICE_ROLE|SERVICE_KEY|serviceKey/.test(codigo));
    check('runner injeta só a chave ANON do .env', runner.includes("'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify(key)") && runner.includes('env.VITE_SUPABASE_ANON_KEY'));
    check('a linha de comando recusa rodar se a chave for de serviço', cli.includes('chaveEhDeServico(import.meta.env.VITE_SUPABASE_ANON_KEY)'));
    check("signOut({ scope: 'local' }) — não derruba a sessão do navegador", cli.includes("supabase.auth.signOut({ scope: 'local' })") && !/signOut\(\s*\)/.test(semComentarios(cli)));
    check('papel conferido por canPerformDemandAction(…, create_demand)', fluxo.includes("canPerformDemandAction(role, 'create_demand')"));
    check('perfil lido direto (fetchMyProfile criaria perfil quando falta)', !semComentarios(cli).includes('fetchMyProfile') && cli.includes(".from('profiles')"));
    check('escreve pelos serviços do app, não por insert próprio',
      ['allocateDemandId()', 'insertDemand(', 'logAction(', 'upsertLogisticByDemandId(', 'upsertLogisticBlocks(', 'ensureMeasurementForDemand(', 'deleteDemandById('].every(s => cli.includes(s)) &&
      !/\.from\('(demands|logistic_blocks)'\)\s*\.\s*(insert|upsert|update)/.test(cli.replace(/\s+/g, ' ')) && !/\.(insert|upsert)\(/.test(semComentarios(cli)));
    {
      // Cada consulta direta da linha de comando é: a lista paginada, a leitura de UMA linha, uma contagem, um delete ou um update.
      const limpo = semComentarios(cli);
      const consultas = limpo.split('.from(').slice(1).map(c => c.slice(0, c.indexOf(';')));
      const anteriores = limpo.split('.from(').slice(0, -1).map(c => c.slice(-20));
      const soltas = consultas.filter((c, i) => !(/filtro\(supabase$/.test(anteriores[i]) || /\.maybeSingle\(\)|head: true|\.delete\(\)|\.update\(/.test(c)));
      check('toda lista passa por fetchAllPaginated (as consultas diretas são linha única, contagem, delete ou update)',
        cli.includes('fetchAllPaginated<T>((from, to) =>') && consultas.length === 5 && soltas.length === 0, JSON.stringify(soltas));
    }
    const posDry = cli.indexOf('if (!args.apply) {');
    const posAplicar = cli.indexOf('await aplicar({');
    const posRetorno = cli.indexOf('return pre.erros.length > 0 ? 1 : 0;');
    check('dry-run retorna antes de qualquer escrita', posDry > 0 && posRetorno > posDry && posAplicar > posRetorno);
    // A decisão "pode aplicar?" é a função pura prontidaoParaAplicar (testada no [4]); aqui, que a linha de comando a usa e respeita.
    const posPronto = cli.indexOf('const pronto = prontidaoParaAplicar(pre, manifesto);');
    const posRecusa = cli.indexOf('if (pronto.pode === false) {');
    check('--apply só chega ao aplicar() depois de prontidaoParaAplicar() dizer que pode — e aplica os planos que ela devolve',
      posPronto > posRetorno && posRecusa > posPronto && posAplicar > posRecusa && cli.includes('planos: pronto.planos,') &&
      // os 3 motivos de recusa retornam (erros, demanda pela metade, nada a criar) e o bloco fecha antes de seguir
      cli.slice(posRecusa, posAplicar).split('return ').length - 1 === 3 && /return 0;\n  \}\n\n  const quantas = /.test(cli.slice(posRecusa, posAplicar)));
    check('o manifesto entra no pré-voo, no dry-run e no --apply', cli.includes('await executarPreVoo(leitura, undefined, { registro: emDisco?.entradas ?? [] })') && cli.indexOf('executarPreVoo(leitura') < posDry);
    {
      // A nova tentativa do gravador é uma função pura: aqui se prova o comportamento, sem disco.
      const erro = (code: string) => Object.assign(new Error(`${code}: arquivo preso`), { code });
      const rodar = (falhas: string[], tentativas?: number) => {
        let chamadas = 0;
        const esperas: number[] = [];
        let lancou: any = null;
        try {
          F.gravarComNovasTentativas(() => {
            chamadas++;
            const f = falhas[chamadas - 1];
            if (f) throw erro(f);
          }, ms => esperas.push(ms), tentativas);
        } catch (e) {
          lancou = e;
        }
        return { chamadas, esperas, codigo: lancou?.code ?? null };
      };
      eq('gravador: grava de primeira sem esperar', rodar([]), { chamadas: 1, esperas: [], codigo: null });
      eq('gravador: arquivo preso duas vezes (EPERM, EBUSY) → tenta de novo, com espera crescente, e grava', rodar(['EPERM', 'EBUSY']), { chamadas: 3, esperas: [200, 400], codigo: null });
      eq('gravador: EACCES também é passageiro', rodar(['EACCES']), { chamadas: 2, esperas: [200], codigo: null });
      eq('gravador: preso o tempo todo → desiste na 5ª tentativa e devolve o erro', rodar(['EPERM', 'EPERM', 'EPERM', 'EPERM', 'EPERM', 'EPERM']), { chamadas: 5, esperas: [200, 400, 600, 800], codigo: 'EPERM' });
      eq('gravador: erro que não passa sozinho (ENOSPC) sobe na hora, sem nova tentativa', rodar(['ENOSPC']), { chamadas: 1, esperas: [], codigo: 'ENOSPC' });
      eq('gravador: erro sem código sobe na hora', (() => {
        let chamadas = 0;
        try {
          F.gravarComNovasTentativas(() => { chamadas++; throw new Error('qualquer'); }, () => undefined);
        } catch {
          return { chamadas, lancou: true };
        }
        return { chamadas, lancou: false };
      })(), { chamadas: 1, lancou: true });
      {
        // O gravador do manifesto, com um disco de mentira: confere o arquivo antes de cada gravação.
        const disco = (inicial: string | null) => {
          let texto = inicial;
          const d = { ler: () => texto, gravar: (t: string) => { texto = t; }, por: (t: string | null) => { texto = t; } };
          return d;
        };
        const m = (n: number): F.Manifesto => ({ ...F.novoManifesto('x'), criadoEm: `v${n}` });
        const txt = (n: number) => JSON.stringify(m(n), null, 2);
        const lanca = (f: () => void): string => { try { f(); return ''; } catch (e: any) { return String(e?.message ?? e); } };
        const FORA = /o manifesto em disco foi alterado por fora desta execução .*não gravo por cima/;
        {
          const d = disco(null);
          const gravar = F.criarGravadorDeManifesto(d, null, () => undefined);
          gravar(m(1)); gravar(m(2));
          eq('gravador do manifesto: arquivo novo — grava, e segue gravando por cima do que ELE MESMO gravou (JSON indentado)', d.ler(), txt(2));
          d.por(`${txt(2)}\n`);
          const erro = lanca(() => gravar(m(3)));
          check('gravador do manifesto: arquivo alterado por fora entre duas gravações (outro terminal, edição à mão) → PARA, sem gravar por cima', FORA.test(erro) && d.ler() === `${txt(2)}\n`, erro);
        }
        {
          const d = disco(txt(1));
          F.criarGravadorDeManifesto(d, txt(1), () => undefined)(m(2));
          eq('gravador do manifesto: arquivo que já existia e é o que esta execução leu → grava', d.ler(), txt(2));
          const sumiu = disco(null);
          check('gravador do manifesto: o arquivo lido no início foi apagado → para', FORA.test(lanca(() => F.criarGravadorDeManifesto(sumiu, txt(1), () => undefined)(m(2)))) && sumiu.ler() === null);
          const surgiu = disco(txt(9));
          check('gravador do manifesto: não havia arquivo no início e agora há (outra execução o criou) → para, sem apagar o dela',
            FORA.test(lanca(() => F.criarGravadorDeManifesto(surgiu, null, () => undefined)(m(2)))) && surgiu.ler() === txt(9));
        }
        {
          // Duas execuções com o mesmo arquivo: a segunda a gravar é a que para.
          const d = disco(txt(1));
          const a = F.criarGravadorDeManifesto(d, txt(1), () => undefined);
          const b = F.criarGravadorDeManifesto(d, txt(1), () => undefined);
          a(m(2));
          const erro = lanca(() => b(m(3)));
          check('dois gravadores no mesmo arquivo: o segundo NÃO apaga o que o primeiro registrou', FORA.test(erro) && d.ler() === txt(2), erro);
        }
        {
          // Arquivo preso por um instante: tenta de novo; e se a tentativa que "falhou" chegou a trocar o arquivo, não se acusa a si mesma.
          const esperas: number[] = [];
          const d = disco(txt(1));
          let falhar = 1;
          const preso = { ler: d.ler, gravar: (t: string) => { if (falhar-- > 0) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); d.gravar(t); } };
          F.criarGravadorDeManifesto(preso, txt(1), ms => esperas.push(ms))(m(2));
          eq('gravador do manifesto: arquivo preso (EBUSY) → espera e grava na nova tentativa', [d.ler() === txt(2), esperas], [true, [200]]);
          let n = 0;
          const trocouEFalhou = { ler: d.ler, gravar: (t: string) => { d.gravar(t); if (n++ === 0) throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); } };
          const g = F.criarGravadorDeManifesto(trocouEFalhou, txt(2), () => undefined);
          const erro = lanca(() => { g(m(3)); g(m(4)); });
          check('gravador do manifesto: a troca aconteceu mas devolveu erro passageiro → a nova tentativa vê o próprio texto no disco e segue (não para por "alterado por fora")',
            erro === '' && d.ler() === txt(4) && n === 2, erro || `n=${n}`);
          let gravou = 0;
          const igual = disco(txt(5));
          F.criarGravadorDeManifesto({ ler: igual.ler, gravar: t => { gravou++; igual.gravar(t); } }, txt(5), () => undefined)(m(5));
          eq('gravador do manifesto: a 1ª tentativa grava SEMPRE, mesmo com o texto igual ao do disco (é a prova de que o arquivo aceita escrita)', gravou, 1);
        }
        {
          const bom = F.interpretarManifesto(`\uFEFF${txt(1)}`);
          check('manifesto salvo com BOM (Bloco de Notas, Out-File do PowerShell 5.1): abre normalmente', bom.criadoEm === 'v1' && bom.entradas.length === 0);
          const erro = lanca(() => F.interpretarManifesto(txt(1).slice(0, -20)));
          check('manifesto cortado ao meio: a mensagem diz que ele é o ÚNICO rastro e manda não apagar nem trocar de arquivo', /não é um JSON inteiro .*ÚNICO rastro do que já foi criado: não apague nem troque de arquivo/.test(erro), erro);
          check('JSON inteiro que não é manifesto: recusado', /falta "entradas"/.test(lanca(() => F.interpretarManifesto('{"a":1}'))));
        }
      }
      {
        // A trava de "uma execução que grava por vez", com um arquivo de mentira.
        const arquivo = (inicial: string | null, vivos: number[] = [], aoApagar?: () => string | null) => {
          let texto = inicial;
          const ops: string[] = [];
          const p: F.PortasDaTrava = {
            criar(t) { ops.push('criar'); if (texto !== null) throw Object.assign(new Error('EEXIST: file already exists'), { code: 'EEXIST' }); texto = t; },
            ler: () => texto,
            apagar() { ops.push('apagar'); texto = aoApagar ? aoApagar() : null; },
            pidVivo: pid => vivos.includes(pid),
          };
          return { p, ops, texto: () => texto };
        };
        const EU: F.DonoDaTrava = { pid: 100, desde: '2026-12-09T12:00:00.000Z', comando: '--apply --limit 1' };
        const OUTRO: F.DonoDaTrava = { pid: 200, desde: '2026-12-09T11:00:00.000Z', comando: '--apply' };
        {
          const a = arquivo(null);
          eq('trava livre: pega, e o arquivo diz quem a segura', [F.adquirirTrava(a.p, EU), JSON.parse(a.texto()!)], [{ ok: true, assumida: null }, EU]);
          eq('…quem consulta vê o dono enquanto o processo dele existe; depois, ninguém', [F.quemSeguraATrava(arquivo(JSON.stringify(EU), [100]).p), F.quemSeguraATrava(arquivo(JSON.stringify(EU), []).p)], [EU, null]);
        }
        {
          const a = arquivo(JSON.stringify(OUTRO), [200]);
          eq('trava de outra execução VIVA: não pega, diz quem é o dono e não mexe no arquivo', [F.adquirirTrava(a.p, EU), a.ops, JSON.parse(a.texto()!)], [{ ok: false, dono: OUTRO }, ['criar'], OUTRO]);
        }
        {
          const a = arquivo(JSON.stringify(OUTRO), []);
          eq('trava antiga, de processo que não existe mais (terminal fechado no meio): é assumida, e o resultado diz de quem era',
            [F.adquirirTrava(a.p, EU), a.ops, JSON.parse(a.texto()!)], [{ ok: true, assumida: OUTRO }, ['criar', 'apagar', 'criar'], EU]);
        }
        for (const lixo of ['', 'não é json', '{"pid":"200"}', '{"pid":0}', '[]']) {
          const a = arquivo(lixo, [200]);
          eq(`trava ilegível (${JSON.stringify(lixo)}): não pega e NÃO apaga — não dá para saber se o dono está vivo`, [F.adquirirTrava(a.p, EU), a.ops, a.texto()], [{ ok: false, dono: null }, ['criar'], lixo]);
        }
        {
          // Corrida: a trava era de processo morto, mas outra execução a pega no instante entre o apagar e o criar.
          const a = arquivo(JSON.stringify({ ...OUTRO, pid: 300 }), [200], () => JSON.stringify(OUTRO));
          eq('trava antiga assumida por OUTRA execução no mesmo instante: esta não segue', [F.adquirirTrava(a.p, EU), JSON.parse(a.texto()!)], [{ ok: false, dono: OUTRO }, OUTRO]);
        }
        {
          const a = arquivo(null);
          a.p.criar = () => { throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); };
          let codigo = '';
          try { F.adquirirTrava(a.p, EU); } catch (e: any) { codigo = e.code; }
          eq('não dá para criar o arquivo da trava (pasta sem permissão): o erro sobe — a linha de comando aborta sem gravar nada', codigo, 'EACCES');
        }
        {
          const minha = arquivo(JSON.stringify(EU), [100]);
          F.liberarTrava(minha.p, EU);
          const alheia = arquivo(JSON.stringify(OUTRO), [200]);
          F.liberarTrava(alheia.p, EU);
          const nenhuma = arquivo(null);
          F.liberarTrava(nenhuma.p, EU);
          eq('liberar: apaga só a trava que é DESTE processo; a de outro fica, e sem arquivo não faz nada', [minha.texto(), JSON.parse(alheia.texto()!), nenhuma.ops], [null, OUTRO, []]);
        }
      }
      {
        // A linha de comando liga essas peças ao disco: o que importa está travado aqui.
        const gravador = cli.slice(cli.indexOf('const gravadorDeManifesto ='), cli.indexOf('const ambiente ='));
        check('a linha de comando grava o manifesto pelo gravador do fluxo: temporário POR PROCESSO, descarregado no disco (flush), e troca — nada mais toca o arquivo',
          gravador.includes('criarGravadorDeManifesto(') && gravador.includes("ler: () => (fs.existsSync(caminho) ? fs.readFileSync(caminho, 'utf8') : null),") &&
          gravador.includes('const tmp = `${caminho}.${process.pid}.tmp`;') && gravador.includes("fs.writeFileSync(tmp, texto, { encoding: 'utf8', flush: true });") &&
          gravador.includes('fs.renameSync(tmp, caminho);') && /\},\s*textoInicial,\s*esperar\s*\);/.test(gravador) && gravador.split('fs.').length - 1 === 5 &&
          cli.includes('salvarManifesto: gravadorDeManifesto(caminhoDoManifesto, textoInicial),') && cli.split('fs.writeFileSync(').length - 1 === 2 && cli.split('fs.renameSync(').length - 1 === 1,
          gravador);
        check('o gravador parte do TEXTO que esta execução leu do disco (importação e desfazer) — é contra ele que a 1ª gravação confere',
          cli.split('ambiente(caminho, lido?.texto ?? null)').length - 1 === 1 && cli.split('ambiente(caminho, lido.texto)').length - 1 === 1 && cli.split('ambiente(').length - 1 === 2 &&
          cli.includes('return { manifesto: interpretarManifesto(texto), texto };'), 'ambiente(…) fora do esperado');
        const posTrava = cli.indexOf('pega = adquirirTrava(trava, eu);');
        const posLogin = cli.indexOf('await supabase.auth.signInWithPassword({ email, password })');
        const blocoDaTrava = cli.slice(cli.indexOf('  if (args.apply) {\n    const trava = portasDaTrava();'), posLogin);
        check('todo --apply (importação ou desfazer) pega a trava ANTES do login; trava ocupada ou impossível de criar → sai com 2, sem gravar',
          posTrava > 0 && posLogin > posTrava && blocoDaTrava.includes('pega = adquirirTrava(trava, eu);') &&
          /if \(!pega\.ok\) \{[\s\S]*?return 2;\n    \}/.test(blocoDaTrava) && /\} catch \(e: any\) \{\n      console\.error\(`ABORTADO: não consegui criar a trava[\s\S]*?return 2;\n    \}/.test(blocoDaTrava) &&
          cli.split('adquirirTrava(').length - 1 === 1, blocoDaTrava.slice(0, 400));
        check('a trava é solta em QUALQUER saída (fim, erro, process.exit) e o Ctrl+C vira saída',
          /process\.on\('exit', \(\) => \{\s*try \{\s*liberarTrava\(trava, eu\);/.test(blocoDaTrava) && /process\.on\('SIGINT', \(\) => \{[\s\S]*?process\.exit\(130\);\s*\}\);/.test(blocoDaTrava));
        check("o arquivo da trava é criado com 'wx' (falha se já existe) num caminho FIXO — não depende do --manifesto",
          cli.includes("const CAMINHO_DA_TRAVA = 'scripts/import-vale-2027.trava';") && cli.includes("criar: texto => fs.writeFileSync(CAMINHO_DA_TRAVA, texto, { encoding: 'utf8', flag: 'wx' }),") &&
          cli.includes('process.kill(pid, 0);') && cli.includes("return e?.code === 'EPERM';"));
        check('o dry-run consulta a trava (só leitura) e avisa quando há uma execução gravando',
          cli.includes('const gravando = args.apply ? null : quemSeguraATrava(portasDaTrava());') && cli.indexOf('const gravando =') < cli.indexOf('await executarPreVoo(leitura') &&
          /if \(gravando\) \{\n\s*console\.log\(`\[aviso\] Há uma execução GRAVANDO agora/.test(cli));
        check('a releitura traz dados_depois da auditoria, e os blocos são apagados com contagem (delete … select)',
          cli.includes("'id, created_at, user_name, modulo, acao, descricao, dados_depois, demanda_excluida'") && cli.includes("apagarBlocos: demandId => apagarPorDemanda('logistic_blocks', demandId),"));
        const ignorados = ler('.gitignore');
        check('.gitignore: manifesto, temporários da gravação e a trava ficam fora do repositório',
          ['scripts/*.manifesto.json', 'scripts/*.manifesto.json.*tmp', 'scripts/import-vale-2027.trava'].every(l => ignorados.split('\n').includes(l)), ignorados.split('\n').slice(-8).join(' | '));
      }
    }
    {
      // A releitura da linha de comando lê as 6 tabelas da demanda — o desfazer decide por elas.
      const releitura = cli.slice(cli.indexOf('async lerGravado(demandId: string)'), cli.indexOf('async contarVinculos('));
      const lidas = ['demands', 'logistic_allocations', 'logistic_blocks', 'measurements', 'evidences', 'audit_logs'];
      check('a releitura lê demands, logística, blocos, medição, evidências e auditoria — e devolve todas',
        lidas.every(t => releitura.split(`listar(${t === 'audit_logs' ? '\n          ' : ''}'${t}'`).length === 2) &&
        releitura.includes('const [demandas, logisticas, blocos, medicoes, evidencias, logs] = await Promise.all([') &&
        releitura.includes('return { demandas, logisticas, blocos, medicoes, evidencias, auditorias: auditoriasDaDemanda(demandId, logs) };') &&
        ['logistic_allocations', 'logistic_blocks', 'measurements', 'evidences'].every(t => releitura.includes(`listar('${t}', '*', q => q.eq('demand_id', demandId)),`)), releitura);
      check('o desfazer apaga a evidência vazia pela porta própria (tabela evidences)', cli.includes("apagarEvidencias: demandId => apagarPorDemanda('evidences', demandId),"));
    }
    check('o --undo aceita --demanda e o repassa ao desfazer', cli.includes('somente: args.demandas,') && cli.includes('selecionarEntradas(manifesto, args.demandas)'));
    check('o pré-voo (e o ensaio da releitura) só recebem portas de LEITURA',
      /export async function executarPreVoo\(\s*leitura: PortasDeLeitura,/.test(fluxo) && !/executarPreVoo\([^)]*escrita/.test(fluxo) &&
      fluxo.includes('export async function ensaiarReleitura(pre: ResultadoPreVoo, dados: DadosDoPreVoo, leitura: PortasDeLeitura): Promise<void> {'));
    check('o módulo de cópias e o de fluxo não importam o Supabase', !/from '\.\.\/(lib|services)\//.test(copias) && !/from '\.\.\/(lib|services)\//.test(fluxo));
    check('manifesto fora do git', ler('.gitignore').includes('scripts/*.manifesto.json'));
    const pkg = JSON.parse(ler('package.json'));
    check('npm: import:vale-2027 e smoke:import-vale-2027', pkg.scripts['import:vale-2027'] === 'node scripts/runImportVale2027.cjs' && String(pkg.scripts['smoke:import-vale-2027']).includes('scripts/smokeImportVale2027.ts'));
  }

  // ═════════════════════════════════════════════════════════════════════════
  console.log('\n[7] A impressão do dry-run');
  // ═════════════════════════════════════════════════════════════════════════
  {
    const pre = await F.executarPreVoo(bancoFalso().leitura);
    const linhas = F.renderizarDryRun(pre, { origem: 'SIMULAÇÃO — cadastros de mentira do smoke; NÃO é o banco de produção' });
    const texto = linhas.join('\n');
    check('cabeçalho diz que é dry-run e que nada foi gravado', /DRY-RUN/.test(texto) && /nenhum número de demanda foi alocado/.test(texto));
    check('contagem por treinamento, com total 53', /HID\s+6\s+6\s+0\s+6/.test(texto) && /HIDRI\s+12\s+12\s+0\s+12/.test(texto) && /LUBUS\s+2\s+2\s+0\s+2/.test(texto) && /TOTAL\s+53\s+53\s+0\s+53/.test(texto));
    check('totais das 5 tabelas', texto.includes('demands 53 · audit_logs 53 · logistic_allocations 53 · logistic_blocks 106 · measurements 53'));
    check('mostra as 5 tabelas da 1ª turma', ['1) demands', '2) audit_logs', '3) logistic_allocations', '4) logistic_blocks', '5) measurements'].every(s => texto.includes(s)));
    check('mostra a auditoria com o sufixo do lote', texto.includes('| Início: 06/01/2027 08:00 | Local: Carajás | Importação lista Vale 2027'));
    check('mostra a string de data sem fuso', texto.includes('"start_date": "2027-01-06T08:00"') && texto.includes('"end_date": "2027-01-07T17:00"'));
    eq('lista as 53 turmas', linhas.filter(l => /^\s+\d+\s+(HID|HIDRI|INT|LUB|LUBUS|BRIT|PNEU)\s+2027-/.test(l)).length, 53);
    check('lista as 2 de fora do lote com o motivo da recusa', (texto.match(/o script recusaria: duração incompatível/g) ?? []).length === 2);
    check('--verbose mostra as 5 tabelas de todas', (F.renderizarDryRun(pre, { origem: 'x', verbose: true }).join('\n').match(/1\) demands — 1 linha/g) ?? []).length === 53);

    const comErro = F.renderizarDryRun(F.avaliarPreVoo(dadosBase({ perfil: { role: 'coordenador' } })), { origem: 'x' }).join('\n');
    check('com erro no pré-voo: diz que o --apply abortaria', /\[ERRO\]/.test(comErro) && /o --apply ABORTARIA sem gravar nada/.test(comErro));

    if (process.env.SMOKE_MOSTRAR_DRYRUN === '1') {
      console.log('\n----- início do dry-run SIMULADO -----');
      for (const l of linhas) console.log(l);
      console.log('----- fim do dry-run SIMULADO -----');
    }
  }

  console.log(
    falhas === 0
      ? '\n✅ SMOKE IMPORTAÇÃO VALE 2027: tudo verde\n'
      : `\n❌ SMOKE IMPORTAÇÃO VALE 2027: ${falhas} falha(s)\n`
  );
  process.exit(falhas === 0 ? 0 : 1);
}

main().catch(e => {
  console.error('\n❌ SMOKE IMPORTAÇÃO VALE 2027: exceção\n', e);
  process.exit(1);
});
