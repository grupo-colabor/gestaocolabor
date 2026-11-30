/**
 * Rede falsa do smoke:notas-fiscais-tela — o PostgREST que a carga própria da
 * aba (services/notasFiscaisData.ts) enxerga.
 *
 * Tem de ser importado ANTES de qualquer módulo que importe lib/supabase: o
 * supabase-js guarda a referência do `fetch` global ao criar o cliente. Por
 * isso o entry importa este arquivo logo depois do telaDom.
 *
 * Responde `/rest/v1/<tabela>` com as linhas de `rede.tabelas[tabela]`,
 * respeitando offset/limit (é assim que `.range()` chega), e com HTTP 500 para
 * as tabelas em `rede.falhar`. Guarda cada URL pedida em `rede.urls`.
 */
export const rede = {
  tabelas: {} as Record<string, unknown[]>,
  falhar: new Set<string>(),
  urls: [] as string[],
  /** Enquanto não resolvida, toda resposta espera (para ver o "Carregando"). */
  portao: null as Promise<void> | null,
};

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...extra } });

(globalThis as any).fetch = async (input: unknown) => {
  const url = new URL(typeof input === 'string' ? input : String((input as any)?.url ?? input));
  rede.urls.push(decodeURIComponent(url.pathname + url.search));
  if (rede.portao) await rede.portao;

  const m = /\/rest\/v1\/([^/?]+)/.exec(url.pathname);
  if (!m) return json({}, 404);
  const tabela = m[1];

  if (rede.falhar.has(tabela)) {
    return json({ message: `falha simulada em ${tabela}`, code: 'XX000', details: null, hint: null }, 500);
  }

  const offset = Number(url.searchParams.get('offset') ?? 0);
  const limit = Number(url.searchParams.get('limit') ?? 1000);
  const linhas = (rede.tabelas[tabela] ?? []).slice(offset, offset + limit);
  return json(linhas, 200, { 'content-range': `${offset}-${offset + linhas.length - 1}/*` });
};
