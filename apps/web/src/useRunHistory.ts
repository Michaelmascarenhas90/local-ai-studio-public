import { useCallback, useEffect, useRef, useState } from "react";

/** Registros buscados por vez ao rolar o histórico. */
export const PAGE_SIZE = 5;

type RunLike = { id: string; createdAt: string };
type Page<T> = { items: T[]; nextCursor: string | null; total: number; active: number };

/** Mesma ordenação do backend: mais recente primeiro, id desempata. */
function compareRuns(a: RunLike, b: RunLike): number { return b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id); }
const cursorOf = (run: RunLike) => `${run.createdAt}|${run.id}`;

/**
 * Atualização periódica: a janela nova substitui o início da lista e os registros mais antigos já
 * carregados pela rolagem são preservados — a posição não salta e nada é buscado de novo.
 */
export function mergeWindow<T extends RunLike>(current: T[], fresh: T[]): T[] {
  const last = fresh.at(-1);
  if (!last) return [];
  const ids = new Set(fresh.map((run) => run.id));
  return [...fresh, ...current.filter((run) => !ids.has(run.id) && compareRuns(run, last) > 0)];
}

/**
 * Histórico com rolagem infinita: carrega `PAGE_SIZE` registros por vez a partir do último já
 * recebido (cursor) e mantém atualizada só a janela carregada, não o histórico inteiro.
 */
export function useRunHistory<T extends RunLike>(kinds: string[]) {
  const scope = kinds.join(",");
  const [runs, setRuns] = useState<T[]>([]);
  const [loadedScope, setLoadedScope] = useState("");
  const [total, setTotal] = useState(0);
  const [active, setActive] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const runsRef = useRef<T[]>([]);
  const removedIds = useRef(new Set<string>());
  const scopeRef = useRef(scope);
  const loading = useRef(false);
  scopeRef.current = scope;
  const visibleRuns = loadedScope === scope ? runs : [];
  useEffect(() => { runsRef.current = visibleRuns; }, [visibleRuns]);

  const query = useCallback((limit: number, cursor?: string) => {
    const params = new URLSearchParams({ limit: String(limit) });
    for (const kind of scope.split(",")) params.append("kind", kind);
    if (cursor) params.set("cursor", cursor);
    return `/api/runs?${params}`;
  }, [scope]);

  const refresh = useCallback(async () => {
    const response = await fetch(query(Math.max(PAGE_SIZE, runsRef.current.length))).catch(() => undefined);
    if (!response?.ok || scopeRef.current !== scope) return;
    const page = await response.json() as Page<T>;
    if (scopeRef.current !== scope) return;
    setRuns((current) => mergeWindow(loadedScope === scope ? current : [], page.items.filter((run) => !removedIds.current.has(run.id))));
    setLoadedScope(scope);
    setTotal(page.total); setActive(page.active);
  }, [loadedScope, query, scope]);

  const loadMore = useCallback(async () => {
    const last = runsRef.current.at(-1);
    if (loading.current || !last) return;
    loading.current = true; setLoadingMore(true);
    try {
      const response = await fetch(query(PAGE_SIZE, cursorOf(last)));
      if (!response.ok || scopeRef.current !== scope) return;
      const page = await response.json() as Page<T>;
      if (scopeRef.current !== scope) return;
      setRuns((current) => {
        const ids = new Set(current.map((run) => run.id));
        return [...current, ...page.items.filter((run) => !ids.has(run.id) && !removedIds.current.has(run.id))];
      });
      setTotal(page.total); setActive(page.active);
    } finally {
      loading.current = false; setLoadingMore(false);
    }
  }, [query, scope]);

  const remove = useCallback((id: string) => {
    removedIds.current.add(id);
    setRuns((current) => current.filter((run) => run.id !== id));
    runsRef.current = runsRef.current.filter((run) => run.id !== id);
    setTotal((current) => Math.max(0, current - 1));
  }, []);

  return { runs: visibleRuns, total: loadedScope === scope ? total : 0, active, hasMore: loadedScope === scope && visibleRuns.length < total, loadingMore, refresh, loadMore, remove };
}

/**
 * Observa um sentinela no fim da lista (dentro do contêiner com rolagem) e pede a próxima página
 * um pouco antes de ele aparecer. Recria o observador a cada página para continuar carregando
 * enquanto o sentinela seguir visível (lista curta que ainda não enche o painel).
 */
export function useInfiniteScroll(onReachEnd: () => void, enabled: boolean, version: number) {
  const container = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!enabled || !container.current || !sentinel.current) return;
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) onReachEnd(); }, { root: container.current, rootMargin: "0px 0px 120px 0px" });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [onReachEnd, enabled, version]);
  return { container, sentinel };
}
