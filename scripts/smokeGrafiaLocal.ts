/**
 * SMOKE — grafia do Local do Treinamento (Pacote 1, 17/12/2026)
 *
 * Rodar com:  npm run smoke:grafia-local
 *
 * Uma demanda salva com "mutuca" virou um local separado de "Mutuca" nos
 * filtros de Exportações, Dashboard e Demandas. Agora o Salvar dos dois
 * formulários grava a GRAFIA DO CADASTRO quando o texto casa com um item da
 * lista ignorando caixa, acento e espaço (`grafiaDoCadastro`, em
 * domain/locationCorridor.ts), pela MESMA comparação de
 * `findLocationAssociation` (`acharLocalPorNome`).
 *
 *   [G] a regra pura: casa, não casa, vazio, N/A, exato vence normalizado,
 *       desempate Associações > Locais;
 *   [F] `findLocationAssociation` não mudou de comportamento com a extração;
 *   [C] guardas de fonte: os dois Salvar chamam a função com as duas listas,
 *       a cascata da interna casa pela mesma comparação, e a gravação
 *       genérica (App.tsx) não foi tocada — nada de corrigir dado por tabela.
 *
 * Sai com código 1 se qualquer asserção falhar.
 */
import fs from 'fs';
import path from 'path';
import { acharLocalPorNome, findLocationAssociation, grafiaDoCadastro } from '../domain/locationCorridor';

let falhas = 0;
function check(nome: string, condicao: boolean, detalhe = '') {
  if (condicao) console.log(`  ok    ${nome}`);
  else { falhas++; console.log(`  FALHA ${nome}${detalhe ? ` — ${detalhe}` : ''}`); }
}
const eq = (nome: string, atual: unknown, esperado: unknown) =>
  check(nome, Object.is(atual, esperado), `esperado ${JSON.stringify(esperado)}, veio ${JSON.stringify(atual)}`);

/* ── [G] a regra pura ─────────────────────────────────────────────────────── */
console.log('\n[G] grafiaDoCadastro');
{
  const cadastro = { associacoes: ['Mutuca', 'Cauê', 'Mina do Pico'], locais: ['Brucutu', 'Vitória', 'Carajás'] };
  const g = (t: string) => grafiaDoCadastro(t, cadastro);

  eq('"mutuca" → "Mutuca"', g('mutuca'), 'Mutuca');
  eq('" MUTUCA " → "Mutuca" (caixa e pontas)', g(' MUTUCA '), 'Mutuca');
  eq('"caue" → "Cauê" (acento)', g('caue'), 'Cauê');
  eq('"CAUÊ" → "Cauê"', g('CAUÊ'), 'Cauê');
  eq('"mina  do   pico" → "Mina do Pico" (espaço repetido no meio junta)', g('mina  do   pico'), 'Mina do Pico');
  eq('casa também na lista de Locais: "vitoria" → "Vitória"', g('vitoria'), 'Vitória');
  eq('"carajas" → "Carajás"', g('carajas'), 'Carajás');
  eq('grafia exata fica como está', g('Brucutu'), 'Brucutu');

  // Texto sem par: aceito como hoje, não bloqueado, não alterado (o espaço
  // das pontas sai na gravação, em mapDemandToDb — não aqui).
  eq('sem par: fica como digitado', g('Fazenda Nova'), 'Fazenda Nova');
  eq('sem par: nem as pontas mudam aqui', g(' Fazenda Nova '), ' Fazenda Nova ');
  eq('"Mutucaa" não é "Mutuca" (sem aproximação)', g('Mutucaa'), 'Mutucaa');

  eq("'N/A' continua 'N/A'", g('N/A'), 'N/A');
  eq('vazio continua vazio', g(''), '');
  eq('só espaço continua como veio', g('   '), '   ');
  eq('sem cadastro nenhum: como digitado', grafiaDoCadastro('mutuca', {}), 'mutuca');
  eq('cadastro com listas vazias: como digitado', grafiaDoCadastro('mutuca', { associacoes: [], locais: [] }), 'mutuca');

  // Desempate (decisão de 17/12/2026): Associações vencem Locais.
  const conflito = { associacoes: ['MUTUCA'], locais: ['Mutuca'] };
  eq('desempate: "mutuca" com "MUTUCA" (Associações) e "Mutuca" (Locais) → Associações', grafiaDoCadastro('mutuca', conflito), 'MUTUCA');
  eq('desempate na ordem inversa das chaves do objeto, mesmo resultado', grafiaDoCadastro('mutuca', { locais: ['Mutuca'], associacoes: ['MUTUCA'] }), 'MUTUCA');
  // …mas o EXATO vence o normalizado em qualquer lista: grafia própria no
  // cadastro nunca é trocada pelo quase-homônimo da outra lista.
  eq('exato em Locais vence normalizado em Associações', grafiaDoCadastro('Mutuca', conflito), 'Mutuca');
  eq('exato em Associações fica', grafiaDoCadastro('MUTUCA', conflito), 'MUTUCA');
  eq('dentro da mesma lista, exato vence normalizado', grafiaDoCadastro('Caue', { associacoes: ['Cauê', 'Caue'] }), 'Caue');
  eq('dentro da mesma lista sem exato, o primeiro que casa', grafiaDoCadastro('CAUE', { associacoes: ['Cauê', 'Caue'] }), 'Cauê');

  eq('grafia do cadastro sai sem as pontas do próprio cadastro', grafiaDoCadastro('mutuca', { associacoes: ['  Mutuca '] }), 'Mutuca');
  eq('item vazio/nulo no cadastro não casa nem quebra', grafiaDoCadastro('mutuca', { associacoes: ['', null as any, 'Mutuca'] }), 'Mutuca');
}

/* ── [F] findLocationAssociation: mesma regra de antes ────────────────────── */
console.log('\n[F] findLocationAssociation (extração sem mudança)');
{
  // A regra ANTIGA, copiada aqui como referência do comportamento esperado.
  const norm = (s: string) => String(s ?? '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
  const antiga = (local: string, assocs: { local: string; contexto?: string }[]) => {
    const bruto = String(local ?? '').trim();
    if (!bruto || bruto === 'N/A') return null;
    const c = assocs.filter(a => !a.contexto || a.contexto === 'cliente');
    return c.find(a => String(a.local ?? '').trim() === bruto) ?? c.find(a => norm(a.local) === norm(bruto)) ?? null;
  };
  const assocs = [
    { local: 'Cauê', corredor: 'Sudeste', contexto: 'cliente' },
    { local: 'Caue', corredor: 'Outro', contexto: 'cliente' },
    { local: 'Brucutu', corredor: 'Sudeste', contexto: 'interna' },
    { local: 'N/A', corredor: 'N/A', contexto: 'cliente' },
    { local: 'Mina  do Pico', corredor: 'Sudeste' },
  ];
  const entradas = ['Cauê', 'caue', 'Caue', 'CAUÊ', 'Brucutu', 'brucutu', 'N/A', 'n/a', '', '  ', 'mina do pico', 'Inexistente', ' Cauê '];
  for (const e of entradas) {
    eq(`"${e}" → mesma associação de antes`, findLocationAssociation(e, assocs as any), antiga(e, assocs));
  }
  // A comparação extraída serve a qualquer lista (a interna passa as suas).
  const internas = [{ local: 'Brucutu', corredor: 'Sudeste' }];
  eq('acharLocalPorNome casa "brucutu" na lista da interna', acharLocalPorNome('brucutu', internas, a => a.local), internas[0]);
  eq("acharLocalPorNome: 'N/A' nunca casa", acharLocalPorNome('N/A', [{ local: 'N/A' }], a => a.local), null);
}

/* ── [C] guardas de fonte ─────────────────────────────────────────────────── */
console.log('\n[C] guardas de fonte');
{
  const ler = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
  const demands = ler('components/Demands.tsx');
  const internas = ler('components/InternalDemands.tsx');
  const app = ler('App.tsx');

  check('Demands: o Salvar calcula a grafia com Associações (cliente) e Locais de Treinamento',
    demands.includes("const localGravado = grafiaDoCadastro(formDemand.trainingLocal || '', {") &&
      demands.includes('associacoes: locationAssociations.map(a => a.local),') &&
      demands.includes('locais: operationalBases.locaisTreinamento ?? [],'));
  check('Demands: a demanda gravada leva a grafia calculada', demands.includes('trainingLocal: localGravado,'));
  check('Demands: o aviso "local alterado" compara a grafia que vai ser gravada',
    demands.includes("const localAlterou = localGravado.trim() !== (activeDemand?.trainingLocal ?? '').trim();"));
  check('Demands: as associações do formulário são as de cliente', demands.includes("fetchLocationAssociations('cliente')"));

  check('Interna: o Salvar grava a grafia com Associações (interna) e Locais de Demanda Interna',
    internas.includes("trainingLocal: grafiaDoCadastro(formDemand.trainingLocal || '', {") &&
      internas.includes('locais: operationalBases.locaisDemandasInternas ?? [],'));
  check('Interna: as associações do formulário são as de interna', internas.includes("fetchLocationAssociations('interna')"));
  check('Interna: a cascata casa pela mesma comparação (não mais `a.local === value`)',
    internas.includes('acharLocalPorNome<LocationAssociation>(value, locationAssociations, a => a.local)') &&
      !internas.includes('locationAssociations.find(a => a.local === value)'));

  // Nada de corrigir dado "por tabela": a gravação genérica continua só limpando as pontas.
  check('App: mapDemandToDb não canoniza (só trim, como sempre)',
    app.includes('training_local: cleanOrNull(d.trainingLocal),') && !app.includes('grafiaDoCadastro'));
}

console.log(falhas === 0 ? '\n✅ SMOKE GRAFIA DO LOCAL: tudo verde\n' : `\n❌ SMOKE GRAFIA DO LOCAL: ${falhas} falha(s)\n`);
process.exit(falhas === 0 ? 0 : 1);
