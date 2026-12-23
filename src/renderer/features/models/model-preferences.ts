import { useMemo, useSyncExternalStore } from 'react';
import {
  canUseProvider,
  type ModelSnapshot,
  modelId,
  type ProviderModel,
  providerId,
} from '../../../shared/models';

export function canUseModel(
  provider: ModelSnapshot['providers'][number],
  model: ProviderModel,
) {
  return (
    canUseProvider(provider) &&
    model.enabled &&
    (model.manual || !model.missing)
  );
}

type Pair = [providerId: string, modelId: string];
type Preferences = { default?: Pair; favorites: Pair[] };
const key = 'lure.model-preferences.v1';

function isPair(value: unknown): value is Pair {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    providerId.safeParse(value[0]).success &&
    typeof value[1] === 'string' &&
    modelId.safeParse(value[1]).data === value[1]
  );
}

function read(): Preferences {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? 'null');
    return {
      default: isPair(data?.default) ? data.default : undefined,
      favorites: Array.isArray(data?.favorites)
        ? data.favorites.filter(isPair)
        : [],
    };
  } catch {
    return { favorites: [] };
  }
}

const listeners = new Set<() => void>();
let current: Preferences | undefined;
let memoryOnly = false;
function snapshot() {
  current ??= read();
  return current;
}
function notify() {
  for (const listener of listeners) listener();
}
function onStorage(event: StorageEvent) {
  if (event.key !== key && event.key !== null) return;
  current = undefined;
  memoryOnly = false;
  notify();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      window.removeEventListener('storage', onStorage);
      if (!memoryOnly) current = undefined;
    }
  };
}
function save(next: Preferences) {
  current = next;
  try {
    localStorage.setItem(key, JSON.stringify(next));
    memoryOnly = false;
  } catch {
    // 存储不可写时，从设置返回对话仍能使用本次窗口中的选择。
    memoryOnly = true;
  }
  notify();
}

function same(a: Pair | undefined, b: Pair) {
  return a?.[0] === b[0] && a[1] === b[1];
}
function toggleDefault(...pair: Pair) {
  if (!isPair(pair)) return;
  const prefs = snapshot();
  save({ ...prefs, default: same(prefs.default, pair) ? undefined : pair });
}
function toggleFavorite(...pair: Pair) {
  if (!isPair(pair)) return;
  const prefs = snapshot();
  const favorites = prefs.favorites.filter((item) => !same(item, pair));
  if (favorites.length === prefs.favorites.length) favorites.push(pair);
  save({ ...prefs, favorites });
}
function clearProvider(id: string) {
  const prefs = snapshot();
  save({
    default: prefs.default?.[0] === id ? undefined : prefs.default,
    favorites: prefs.favorites.filter(([provider]) => provider !== id),
  });
}

export function useModelPreferences() {
  const prefs = useSyncExternalStore(subscribe, snapshot);
  return useMemo(() => {
    const favorites = new Set(
      prefs.favorites.map((pair) => JSON.stringify(pair)),
    );
    return {
      isDefault: (...pair: Pair) => same(prefs.default, pair),
      isFavorite: (...pair: Pair) => favorites.has(JSON.stringify(pair)),
      toggleDefault,
      toggleFavorite,
      clearProvider,
    };
  }, [prefs]);
}
