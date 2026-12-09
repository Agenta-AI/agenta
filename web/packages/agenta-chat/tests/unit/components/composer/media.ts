/** Stubs what jsdom lacks for the composer: media queries, localStorage, ResizeObserver, pointer capture. */
export const stubWindow = ({touch = false, compact = false} = {}) => {
    window.matchMedia = (query: string) =>
        ({
            matches: query.includes("pointer: coarse")
                ? touch
                : query.includes("max-width")
                  ? compact
                  : false,
            media: query,
            onchange: null,
            addEventListener: () => {},
            removeEventListener: () => {},
            addListener: () => {},
            removeListener: () => {},
            dispatchEvent: () => false,
        }) as MediaQueryList
    if (!window.localStorage) {
        const store = new Map<string, string>()
        Object.defineProperty(window, "localStorage", {
            configurable: true,
            value: {
                getItem: (key: string) => store.get(key) ?? null,
                setItem: (key: string, value: string) => void store.set(key, value),
                removeItem: (key: string) => void store.delete(key),
                clear: () => store.clear(),
                key: (index: number) => [...store.keys()][index] ?? null,
                get length() {
                    return store.size
                },
            } satisfies Storage,
        })
    }
    globalThis.ResizeObserver ??= class {
        observe() {}
        unobserve() {}
        disconnect() {}
    } as unknown as typeof ResizeObserver
    Element.prototype.scrollIntoView ??= () => {}
    Element.prototype.hasPointerCapture ??= () => false
    Element.prototype.releasePointerCapture ??= () => {}
}
