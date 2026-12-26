/** lib/createStore.ts — React の外に持つ状態。変わったら、読んでいる画面だけを描き直す。 */
import { useSyncExternalStore } from "react";
import { indexedDbStorage } from "./indexedDbStorage.js";

export type StoreSet<S> = (partial: Partial<S> | ((state: S) => Partial<S>)) => void;
export type StoreGet<S> = () => S;

/** ブラウザに保存した中身。zustand の persist と同じ形で、前の版とも読み合える。 */
type Saved = { state: unknown; version: number };
export type StoreStorage = {
  getItem: (name: string) => Saved | null | Promise<Saved | null>;
  setItem: (name: string, value: Saved) => unknown;
};
type Persist<S> = {
  name: string;
  storage?: StoreStorage;
  /** 保存する項目。無ければ全部 */
  partialize?: (state: S) => object;
  /** 保存した中身を読んだ後に、直す所があれば直す */
  onRehydrate?: (state: S) => void;
};

/**
 * `useStore(selector)` で使うフックを作る。selector は、変わっていなければ同じ値を返すこと。
 * `persist` を渡したら、描画の前に `rehydrate()` を呼ぶ。
 */
export function createStore<S extends object>(
  init: (set: StoreSet<S>, get: StoreGet<S>) => S,
  persist?: Persist<S>,
) {
  const listeners = new Set<(state: S) => void>();
  const storage = persist?.storage ?? indexedDbStorage;
  const notify = () => {
    for (const listener of listeners) listener(state);
  };
  const getState: StoreGet<S> = () => state;
  const setState: StoreSet<S> = (partial) => {
    const changes = typeof partial === "function" ? partial(state) : partial;
    if (Object.is(changes, state)) return;
    state = { ...state, ...changes };
    notify();
    if (persist) {
      const saved = persist.partialize?.(state) ?? state;
      void storage.setItem(persist.name, { state: saved, version: 0 });
    }
  };
  const subscribe = (listener: (state: S) => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  let state = init(setState, getState);
  const initial = state;

  function useStore(): S;
  function useStore<T>(selector: (state: S) => T): T;
  function useStore<T>(selector?: (state: S) => T) {
    const select = (from: S) => (selector ? selector(from) : from);
    return useSyncExternalStore(
      subscribe,
      () => select(state),
      () => select(initial),
    );
  }
  return Object.assign(useStore, {
    getState,
    setState,
    subscribe,
    getInitialState: () => initial,
    persist,
    rehydrate: async () => {
      const saved = persist && (await storage.getItem(persist.name));
      state = { ...state, ...(saved?.state as Partial<S> | undefined) };
      try {
        persist?.onRehydrate?.(state);
      } catch {
        /* 保存した中身がおかしくても、起動は止めない */
      }
      notify();
    },
  });
}
