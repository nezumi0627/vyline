import { expect, test } from "bun:test";
import { createStore, type StoreStorage } from "./createStore.js";

const memory = (saved: Record<string, unknown> = {}) => {
  const values = new Map(Object.entries(saved));
  const storage: StoreStorage = {
    getItem: async (name) => (values.get(name) ?? null) as Awaited<null>,
    setItem: (name, value) => values.set(name, value),
  };
  return { values, storage };
};

test("変わったときだけ知らせ、やめたら知らせない", () => {
  const store = createStore<{ a: number; b: number }>(() => ({ a: 1, b: 2 }));
  let calls = 0;
  const stop = store.subscribe(() => calls++);
  store.setState({ a: 3 });
  store.setState((state) => ({ b: state.a }));
  store.setState((state) => state);
  expect(store.getState()).toEqual({ a: 3, b: 3 });
  expect(calls).toBe(2);
  stop();
  store.setState({ a: 4 });
  expect(calls).toBe(2);
  expect(store.getInitialState()).toEqual({ a: 1, b: 2 });
});

test("前の版 (zustand) と同じ形で読み書きし、無い項目は初めの値のままにする", async () => {
  const { values, storage } = memory({ s: { state: { a: 5 }, version: 0 } });
  const store = createStore<{ a: number; b: number; act: () => void }>(
    (set) => ({ a: 1, b: 2, act: () => set({ b: 9 }) }),
    {
      name: "s",
      storage,
      partialize: ({ a, b }) => ({ a, b }),
      onRehydrate: (state) => void (state.a += 1),
    },
  );
  await store.rehydrate();
  expect(store.getState()).toMatchObject({ a: 6, b: 2 });
  store.getState().act();
  expect(values.get("s")).toEqual({ state: { a: 6, b: 9 }, version: 0 });
});

test("保存した中身を直す処理が失敗しても、読み込みは終わる", async () => {
  const { storage } = memory({ s: { state: { a: 5 }, version: 0 } });
  const store = createStore<{ a: number }>(() => ({ a: 1 }), {
    name: "s",
    storage,
    onRehydrate: () => {
      throw new Error("unknown theme");
    },
  });
  await store.rehydrate();
  expect(store.getState()).toEqual({ a: 5 });
});
