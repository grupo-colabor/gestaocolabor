/**
 * Corpo do smoke:notas-fiscais-tela (ver scripts/smokeNotasFiscaisTela.ts).
 *
 * Monta components/Notifications.tsx de verdade (happy-dom, React.StrictMode)
 * com o contexto do app falso (notasFiscaisTela.app.ts) e a rede do Supabase
 * falsa (notasFiscaisTela.rede.ts). A carga própria das seções de notas
 * fiscais roda inteira — services/notasFiscaisData.ts, os seis fetchers,
 * fetchAllPaginated e o cliente do Supabase —, só o HTTP é de mentira.
 *
 *  [T1] carregando: as duas seções dizem "Carregando..." e não somam no topo;
 *  [T2] carregado: demandas, nomes, papel, dicas, contador, subtítulo, ordem,
 *       selo PENDENTE, total do topo e o clique (cliente × interna);
 *  [T3] a carga pede as seis tabelas, paginadas e com o desempate por id;
 *  [T4] erro em QUALQUER uma das seis tabelas: aviso com a mensagem e
 *       "Atualizar", sem "Nenhuma pendência", sem contador, sem somar no topo,
 *       e os outros blocos continuam de pé;
 *  [T5] "Atualizar" depois do erro carrega e volta a somar;
 *  [T6] nada pendente: "Nenhuma pendência no momento ✅";
 *  [T7] fechar a aba no meio da carga não quebra nada.
 */
import { win } from './telaDom';
import { rede } from './notasFiscaisTela.rede';

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import Notifications from '../components/Notifications';
import { appState } from './notasFiscaisTela.app';

let falhas = 0;
function check(nome: string, condicao: boolean, detalhe = '') {
  if (condicao) console.log(`  ok    ${nome}`);
  else { falhas++; console.log(`  FALHA ${nome}${detalhe ? ` — ${detalhe}` : ''}`); }
}
const eq = (nome: string, atual: unknown, esperado: unknown) =>
  check(nome, JSON.stringify(atual) === JSON.stringify(esperado),
    `esperado ${JSON.stringify(esperado)}, veio ${JSON.stringify(atual)}`);

/* ────────────────────────── fixture ────────────────────────── */

const HOSP = 'Notas fiscais: Hospedagem';
const LOC = 'Notas fiscais: Locomoção';

/** Demanda do contexto (camelCase), com horário de parede como o PostgREST devolve. */
const demanda = (id: string, inicio: string, fim: string, over: Record<string, unknown> = {}) => ({
  id,
  tipo: 'cliente',
  companyId: 'EMP-1',
  trainingId: 'T1',
  instructorId: 'A',
  startDate: `${inicio}T08:00:00+00:00`,
  endDate: `${fim}T18:00:00+00:00`,
  status: 'ALOCADA',
  ...over,
});

// Fora da ordem de urgência de propósito: quem ordena é a tela, não a regra.
const DEMANDAS = [
  demanda('DEM-108', '2026-11-27', '2026-11-28', { instructorId: 'B' }),             // sem medição
  demanda('DEM-102', '2026-11-25', '2026-11-26', {                                    // interna: falta o participante
    tipo: 'interna', trainingId: undefined, categoriaInterna: 'Visita', descricaoInterna: 'Mina X',
  }),
  demanda('DEM-101', '2026-11-23', '2026-11-24'),                                    // hotel + táxi sem nota; acompanhante
  demanda('DEM-109', '2026-11-28', '2026-11-29'),                                    // dividida: falta o 2º titular
  demanda('DEM-103', '2026-11-19', '2026-11-20'),                                    // termina antes do corte
  demanda('DEM-104', '2026-11-23', '2026-11-24', { status: 'CANCELADA' }),            // cancelada
  demanda('DEM-105', '2026-11-23', '2026-11-24'),                                    // tem a nota
  demanda('DEM-106', '2099-01-10', '2099-01-11'),                                    // não concluída
  demanda('DEM-107', '2026-11-23', '2026-11-24'),                                    // carro alugado
];

const bloco = (demand_id: string, block_type: string, over: Record<string, unknown> = {}) => ({
  id: `BLK-${demand_id}-${block_type}-${String(over.instructor_id ?? 'anon')}`,
  demand_id, block_type, block_order: 0,
  instructor_id: null, instructor_name: null,
  transport_mode: null, lodging_mode: null,
  receipt_url: null, hotel_receipt_urls: null, hotel_payment: 'Faturado',
  ...over,
});
const HOTEL = { lodging_mode: 'PRECISA_HOTEL' };

let seqNota = 0;
const nota = (category: string, over: Record<string, unknown> = {}) => ({
  id: `ATT-${++seqNota}`, name: 'nf.pdf', url: 'https://storage.exemplo/nf.pdf',
  type: 'application/pdf', category, value: 300, bucket: 'measurement', path: 'x/nf.pdf', ...over,
});
const medicaoRow = (demand_id: string, attachments: unknown[]) => ({
  id: `MEA-${demand_id}`, demand_id, status: 'EM_ANDAMENTO', expenses: {}, attachments, other_expenses: [],
  created_at: '2026-11-26T10:00:00+00:00', updated_at: '2026-11-26T10:00:00+00:00',
});

function tabelasPadrao(): Record<string, unknown[]> {
  return {
    measurements: [
      // avulso não resolve
      medicaoRow('DEM-101', [{ id: 'AV-1', name: 'Valor avulso', url: '#', type: 'text/plain', category: 'HOSPEDAGEM', value: 300 }]),
      medicaoRow('DEM-102', [nota('HOSPEDAGEM', { instructorId: 'A' })]),
      medicaoRow('DEM-105', [nota('HOSPEDAGEM')]),
      // dividida: só o principal anexou
      medicaoRow('DEM-109', [nota('HOSPEDAGEM', { instructorId: 'A' })]),
    ],
    logistic_blocks: [
      bloco('DEM-101', 'HOSPEDAGEM', HOTEL),
      bloco('DEM-101', 'HOSPEDAGEM', { ...HOTEL, instructor_id: 'C', instructor_name: 'Caio Lima' }),
      bloco('DEM-101', 'LOCOMOCAO', { transport_mode: 'TAXI', receipt_url: ['receipts/DEM-101/nf.pdf'] }),
      bloco('DEM-102', 'HOSPEDAGEM', { ...HOTEL, instructor_id: 'A', instructor_name: 'Ana Souza' }),
      bloco('DEM-102', 'HOSPEDAGEM', { ...HOTEL, instructor_id: 'P', instructor_name: 'Paulo Lima' }),
      bloco('DEM-103', 'HOSPEDAGEM', HOTEL),
      bloco('DEM-104', 'HOSPEDAGEM', HOTEL),
      bloco('DEM-105', 'HOSPEDAGEM', HOTEL),
      bloco('DEM-106', 'HOSPEDAGEM', HOTEL),
      bloco('DEM-107', 'LOCOMOCAO', { transport_mode: 'CARRO_ALUGADO' }),
      bloco('DEM-108', 'HOSPEDAGEM', HOTEL),
      bloco('DEM-109', 'HOSPEDAGEM', { ...HOTEL, instructor_id: 'A', instructor_name: 'Ana Souza' }),
      bloco('DEM-109', 'HOSPEDAGEM', { ...HOTEL, instructor_id: 'B', instructor_name: 'Bruno Reis' }),
    ],
    logistic_allocations: [],
    // DEM-109 dividida por dias: o 2º titular (B) só existe para a regra por estas linhas.
    instructor_allocations: [
      { id: 'AL-109-A', demand_id: 'DEM-109', instructor_id: 'A', start_date: '2026-11-28T08:00:00+00:00', end_date: '2026-11-28T18:00:00+00:00' },
      { id: 'AL-109-B', demand_id: 'DEM-109', instructor_id: 'B', start_date: '2026-11-29T08:00:00+00:00', end_date: '2026-11-29T18:00:00+00:00' },
    ],
    demand_participants: [{ id: 'PT-1', demand_id: 'DEM-102', instructor_id: 'P', start_date: null, end_date: null }],
    // Acompanhante C na DEM-101: UMA LINHA POR DIA, como o app grava.
    companion_allocations: [
      { id: 'CA-1', demand_id: 'DEM-101', instructor_id: 'C', start_date: '2026-11-23T08:00', end_date: '2026-11-23T18:00' },
      { id: 'CA-2', demand_id: 'DEM-101', instructor_id: 'C', start_date: '2026-11-24T08:00', end_date: '2026-11-24T18:00' },
    ],
  };
}

const TABELAS = ['measurements', 'logistic_blocks', 'logistic_allocations', 'instructor_allocations', 'demand_participants', 'companion_allocations'];

let alvos: unknown[] = [];
let views: unknown[] = [];
Object.assign(appState, {
  demands: DEMANDAS,
  companies: [{ id: 'EMP-1', name: 'Vale S.A.' }],
  trainings: [{ id: 'T1', name: 'NR 35 Trabalho em Altura', modality: 'Presencial' }],
  // Medição do CONTEXTO vazia: o bloco "Medições Administrativas Pendentes" lista
  // as concluídas com instrutor — é a base do total do topo.
  measurements: [],
  logisticAllocations: [],
  instructors: [
    { id: 'A', name: 'Ana Souza' },
    { id: 'B', name: 'Bruno Reis' },
    { id: 'P', name: 'Paulo Lima' },
    { id: 'C', name: 'Caio Lima' },
  ],
  getEvidenceAutoStatus: () => 'COMPLETA',
  setCurrentView: (v: unknown) => views.push(v),
  setNotificationTarget: (t: unknown) => alvos.push(t),
});

/* ────────────────────────── harness ────────────────────────── */

let container: any = null;
let root: Root | null = null;

function montar() {
  container = win.document.createElement('div');
  win.document.body.appendChild(container);
  root = createRoot(container as any);
  act(() => {
    root!.render(<React.StrictMode><Notifications /></React.StrictMode>);
  });
}
function desmontar() {
  act(() => root?.unmount());
  container?.remove();
  root = null;
}

const limpo = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();
const card = (titulo: string): any =>
  (Array.from(container.querySelectorAll('h3')) as any[]).find(h => h.textContent === titulo)?.closest('.rounded-2xl') ?? null;
const textoCard = (titulo: string) => limpo(card(titulo)?.textContent);
/** O contador no cabeçalho do card (o ponto colorido das linhas também é rounded-full). */
const contadorCard = (titulo: string) => limpo(card(titulo)?.firstElementChild?.querySelector('span.rounded-full')?.textContent) || null;
const subtituloCard = (titulo: string) => limpo(card(titulo)?.querySelector('h3')?.nextElementSibling?.textContent);
const linhas = (titulo: string): any[] =>
  Array.from(card(titulo)?.querySelectorAll('button') ?? []).filter((b: any) => /#DEM-/.test(b.textContent ?? ''));
const idsDasLinhas = (titulo: string) => linhas(titulo).map(b => /#(DEM-\d+)/.exec(b.textContent)?.[1]);
const linhaDe = (titulo: string, id: string) => linhas(titulo).find(b => b.textContent.includes(`#${id}`));
/** "N pendências" do topo da aba; 0 quando o selo não aparece. */
const totalTopo = () => {
  const el = container.querySelector('span.bg-red-100');
  const m = /(\d+) pendência/.exec(el?.textContent ?? '');
  return m ? Number(m[1]) : 0;
};

async function esperar(cond: () => boolean, ms = 5000) {
  await act(async () => {
    const t0 = Date.now();
    while (!cond() && Date.now() - t0 < ms) await new Promise(r => setTimeout(r, 10));
  });
}
const carregou = () => !textoCard(HOSP).includes('Carregando') && !textoCard(LOC).includes('Carregando');

/** Concluídas com instrutor e sem medição no contexto: 101, 102, 103, 105, 107, 108, 109. */
const BASE = 7;

async function main() {
  // Silencia o log de inicialização do cliente e captura os console.error da tela.
  const erros: string[] = [];
  const consoleError = console.error;
  console.error = (...a: unknown[]) => { erros.push(a.map(x => (x as any)?.message ?? String(x)).join(' ')); };

  /* ── T1: carregando ── */
  console.log('\n[T1] Carregando');
  {
    rede.tabelas = tabelasPadrao();
    let liberar!: () => void;
    rede.portao = new Promise<void>(r => { liberar = r; });
    montar();
    for (const t of [HOSP, LOC]) {
      check(`${t}: "Carregando..."`, textoCard(t).includes('Carregando...'), textoCard(t));
      check(`${t}: sem "Nenhuma pendência" enquanto carrega`, !textoCard(t).includes('Nenhuma pendência'));
      eq(`${t}: sem contador enquanto carrega`, contadorCard(t), null);
    }
    eq('topo: só os blocos de sempre enquanto carrega', totalTopo(), BASE);
    liberar();
    rede.portao = null;
    await esperar(carregou);
    check('carregou', carregou());
  }

  /* ── T2: carregado ── */
  console.log('\n[T2] Carregado');
  {
    eq('Hospedagem: demandas na ordem de urgência (início mais antigo primeiro)', idsDasLinhas(HOSP), ['DEM-101', 'DEM-102', 'DEM-108', 'DEM-109']);
    // 4 demandas e 5 pessoas (a 101 tem duas): o contador conta DEMANDAS.
    eq('Hospedagem: contador = demandas, não pessoas', contadorCard(HOSP), '4');
    eq('Hospedagem: subtítulo com demandas e pessoas', subtituloCard(HOSP), '4 demandas concluídas · 5 pessoas sem nota fiscal na medição');
    eq('Locomoção: só a do táxi (carro alugado não gera)', idsDasLinhas(LOC), ['DEM-101']);
    eq('Locomoção: contador', contadorCard(LOC), '1');
    eq('Locomoção: subtítulo no singular', subtituloCard(LOC), '1 demanda concluída · 1 pessoa sem nota fiscal na medição');

    const h101 = limpo(linhaDe(HOSP, 'DEM-101')?.textContent);
    check('101 (avulso na medição; acompanhante pela carga): titular e acompanhante',
      h101.includes('Sem nota: Ana Souza, Caio Lima (acompanhante)'), h101);
    check('101: selo PENDENTE', h101.includes('PENDENTE'));
    check('101: medição existe, sem dica de medição', !h101.includes('Medição não aberta'));
    const h109 = limpo(linhaDe(HOSP, 'DEM-109')?.textContent);
    check('109 dividida (2º titular pela carga das alocações): falta só ele', h109.includes('Sem nota: Bruno Reis') && !h109.includes('Ana Souza'), h109);
    // Sem layout no happy-dom: o que garante que nomes e dicas aparecem inteiros é a classe.
    const linhasDetalhe = (Array.from(linhaDe(HOSP, 'DEM-101')?.querySelectorAll('p') ?? []) as any[])
      .filter(p => /^Sem nota:/.test(p.textContent ?? ''));
    check('quem falta: linha que quebra (sem truncate)', linhasDetalhe.length === 1 && !/\btruncate\b/.test(linhasDetalhe[0].className),
      linhasDetalhe.map(p => p.className).join(' | '));
    const dicaLoc = (Array.from(linhaDe(LOC, 'DEM-101')?.querySelectorAll('p') ?? []) as any[])
      .filter(p => p.textContent === 'NF anexada na Logística, anexe na Medição');
    check('dica: linha que quebra (sem truncate)', dicaLoc.length === 1 && !/\btruncate\b/.test(dicaLoc[0].className));
    const h102 = limpo(linhaDe(HOSP, 'DEM-102')?.textContent);
    check('102 interna: falta só o participante, com o papel', h102.includes('Sem nota: Paulo Lima (participante)') && !h102.includes('Ana Souza,'), h102);
    check('102 interna: badge Interna', h102.includes('Interna'));
    const h108 = limpo(linhaDe(HOSP, 'DEM-108')?.textContent);
    check('108: "Sem nota: Bruno Reis" + "Medição não aberta"', h108.includes('Sem nota: Bruno Reis') && h108.includes('Medição não aberta'), h108);
    const l101 = limpo(linhaDe(LOC, 'DEM-101')?.textContent);
    check('101 locomoção: dica da NF só na Logística', l101.includes('NF anexada na Logística, anexe na Medição'), l101);
    for (const id of ['DEM-103', 'DEM-104', 'DEM-105', 'DEM-106', 'DEM-107']) {
      check(`${id} fora das duas seções`, !textoCard(HOSP).includes(`#${id}`) && !textoCard(LOC).includes(`#${id}`));
    }
    eq('topo: blocos de sempre + 4 + 1 (a 101 soma nas duas seções)', totalTopo(), BASE + 5);

    alvos = []; views = [];
    act(() => linhaDe(HOSP, 'DEM-101')?.click());
    eq('clique na de cliente: lista de demandas filtrada por ela', [alvos, views], [[{ demandId: 'DEM-101', view: 'demands' }], ['demands']]);
    alvos = []; views = [];
    act(() => linhaDe(HOSP, 'DEM-102')?.click());
    eq('clique na interna: lista de internas', [alvos, views], [[{ demandId: 'DEM-102', view: 'internal-demands' }], ['internal-demands']]);
    alvos = []; views = [];
    act(() => linhaDe(LOC, 'DEM-101')?.click());
    eq('clique na locomoção: mesmo destino', [alvos, views], [[{ demandId: 'DEM-101', view: 'demands' }], ['demands']]);
  }

  /* ── T3: o que foi pedido à rede ── */
  console.log('\n[T3] Carga pela rede');
  {
    const pedidas = [...new Set(rede.urls.map(u => /\/rest\/v1\/([^/?]+)/.exec(u)?.[1]).filter(Boolean))].sort();
    eq('as seis tabelas, nenhuma outra', pedidas, [...TABELAS].sort());
    const de = (t: string) => rede.urls.filter(u => u.includes(`/rest/v1/${t}?`));
    check('toda leitura paginada (offset=0 & limit=1000)', TABELAS.every(t => de(t).length > 0 && de(t).every(u => /offset=0/.test(u) && /limit=1000/.test(u))),
      TABELAS.map(t => de(t)[0]).join(' | '));
    check('medições: created_at desc com desempate por id', de('measurements').every(u => u.includes('order=created_at.desc,id.asc')), de('measurements')[0]);
    check('alocações: start_date com desempate por id', de('instructor_allocations').every(u => u.includes('order=start_date.asc,id.asc')), de('instructor_allocations')[0]);
    check('blocos: ordem estável até o id', de('logistic_blocks').every(u => /order=demand_id\.asc,block_type\.asc,block_order\.asc,id\.asc/.test(u)), de('logistic_blocks')[0]);
    desmontar();
  }

  /* ── T4: erro em cada tabela ── */
  console.log('\n[T4] Erro de carga');
  for (const tabela of TABELAS) {
    rede.tabelas = tabelasPadrao();
    rede.falhar = new Set([tabela]);
    montar();
    await esperar(carregou);
    for (const t of [HOSP, LOC]) {
      const tx = textoCard(t);
      check(`${tabela}: ${t} avisa a falha`, tx.includes('Não foi possível carregar as pendências') && tx.includes(`falha simulada em ${tabela}`), tx);
      check(`${tabela}: ${t} com "Atualizar"`, Array.from(card(t)?.querySelectorAll('button') ?? []).some((b: any) => limpo(b.textContent) === 'Atualizar'));
      check(`${tabela}: ${t} NÃO diz "Nenhuma pendência"`, !tx.includes('Nenhuma pendência'));
      eq(`${tabela}: ${t} sem contador e sem linhas`, [contadorCard(t), linhas(t).length], [null, 0]);
    }
    eq(`${tabela}: topo só com os blocos de sempre`, totalTopo(), BASE);
    check(`${tabela}: os outros blocos continuam de pé`, limpo(card('Medições Administrativas Pendentes')?.textContent).includes(`${BASE} demandas concluídas sem medição iniciada`));
    if (tabela !== TABELAS[TABELAS.length - 1]) desmontar();
  }
  check('a falha vai para o console (diagnóstico)', erros.some(e => /falha ao carregar notas fiscais/.test(e)));

  /* ── T5: Atualizar ── */
  console.log('\n[T5] Atualizar depois do erro');
  {
    rede.falhar = new Set();
    const atualizar = Array.from(card(HOSP)?.querySelectorAll('button') ?? []).find((b: any) => limpo(b.textContent) === 'Atualizar') as any;
    act(() => atualizar?.click());
    await esperar(carregou);
    eq('Hospedagem volta com as demandas', idsDasLinhas(HOSP), ['DEM-101', 'DEM-102', 'DEM-108', 'DEM-109']);
    eq('Locomoção volta junto (uma carga só)', idsDasLinhas(LOC), ['DEM-101']);
    check('aviso some', !textoCard(HOSP).includes('Não foi possível') && !textoCard(LOC).includes('Não foi possível'));
    eq('topo volta a somar', totalTopo(), BASE + 5);
    desmontar();
  }

  /* ── T6: nada pendente ── */
  console.log('\n[T6] Nada pendente');
  {
    const t = tabelasPadrao();
    t.measurements = ['DEM-105', 'DEM-108'].map(id => medicaoRow(id, [nota('HOSPEDAGEM'), nota('LOCOMOCAO')]))
      .concat([
        medicaoRow('DEM-101', [nota('HOSPEDAGEM'), nota('HOSPEDAGEM', { instructorId: 'C' }), nota('LOCOMOCAO')]),
        medicaoRow('DEM-102', [nota('HOSPEDAGEM', { instructorId: 'A' }), nota('HOSPEDAGEM', { instructorId: 'P' })]),
        medicaoRow('DEM-109', [nota('HOSPEDAGEM', { instructorId: 'A' }), nota('HOSPEDAGEM', { instructorId: 'B' })]),
      ]);
    rede.tabelas = t;
    rede.falhar = new Set();
    montar();
    await esperar(carregou);
    for (const s of [HOSP, LOC]) {
      check(`${s}: "Nenhuma pendência no momento ✅"`, textoCard(s).includes('Nenhuma pendência no momento ✅'), textoCard(s));
      eq(`${s}: sem contador`, contadorCard(s), null);
    }
    eq('topo: só os blocos de sempre', totalTopo(), BASE);
    desmontar();
  }

  /* ── T7: fechar a aba no meio da carga ── */
  console.log('\n[T7] Fechar a aba no meio da carga');
  {
    rede.tabelas = tabelasPadrao();
    let liberar!: () => void;
    rede.portao = new Promise<void>(r => { liberar = r; });
    montar();
    desmontar();
    let lancou = false;
    try {
      liberar();
      rede.portao = null;
      await act(async () => { await new Promise(r => setTimeout(r, 100)); });
    } catch {
      lancou = true;
    }
    check('resposta que chega depois de fechar é descartada sem erro', !lancou);
  }

  console.error = consoleError;
  console.log(falhas === 0 ? '\n✅ SMOKE NOTAS FISCAIS (TELA): OK' : `\n❌ SMOKE NOTAS FISCAIS (TELA): ${falhas} falha(s)`);
  // O cliente do Supabase deixa timer de sessão vivo: sai explicitamente.
  process.exit(falhas === 0 ? 0 : 1);
}

main().catch(e => {
  console.log('❌ SMOKE NOTAS FISCAIS (TELA): erro inesperado', e);
  process.exit(1);
});
