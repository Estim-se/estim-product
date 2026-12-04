import { requireLocalIsolation } from "./helpers/test-target";
requireLocalIsolation(process.env);
import "@testing-library/jest-dom/vitest";

Object.defineProperty(window, "scrollTo", {
  writable: true,
  value: () => {},
});
// jsdom has no scrollIntoView either; the inbox scrolls the reply panel into view when a thread opens.
Object.defineProperty(window.Element.prototype, "scrollIntoView", {
  writable: true,
  configurable: true,
  value: () => {},
});

// Node 25+ ships its own Web Storage global, which shadows jsdom's and is
// undefined without --localstorage-file. Give tests a working in-memory one.
function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k: string) => (data.has(k) ? data.get(k)! : null),
    key: (i: number) => Array.from(data.keys())[i] ?? null,
    removeItem: (k: string) => void data.delete(k),
    setItem: (k: string, v: string) => void data.set(k, String(v)),
  };
}
for (const name of ["localStorage", "sessionStorage"] as const) {
  let ok = false;
  try {
    ok = typeof window[name]?.clear === "function";
  } catch {
    ok = false;
  }
  if (!ok) {
    const store = memoryStorage();
    Object.defineProperty(window, name, { configurable: true, value: store });
    Object.defineProperty(globalThis, name, { configurable: true, value: store });
  }
}

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
  }),
});
