import { useState, useEffect } from "react";

// Keys must be namespaced per user so switching accounts on the same device
// never leaks drafts/screenshots/chats between users.
export function useSessionState<T>(key: string, initialValue: T | (() => T), uid?: string | null): [T, (val: T | ((prev: T) => T)) => void] {
    const storageKey = uid ? `${key}_${uid}` : key;
    const read = (): T => {
        try {
            const saved = sessionStorage.getItem(storageKey);
            if (saved !== null) return JSON.parse(saved);
        } catch { /* Use the initial value when storage is unavailable. */ }
        return typeof initialValue === "function" ? (initialValue as () => T)() : initialValue;
    };
    const [stored, setStored] = useState(() => ({ key: storageKey, value: read() }));
    const value = stored.key === storageKey ? stored.value : read();
    if (stored.key !== storageKey) setStored({ key: storageKey, value });

    useEffect(() => {
        if (stored.key !== storageKey) return;
        try { sessionStorage.setItem(storageKey, JSON.stringify(stored.value)); }
        catch { /* In-memory editing still works when browser storage is full. */ }
    }, [storageKey, stored]);

    const setState = (next: T | ((previous: T) => T)) => {
        setStored((previous) => {
            const current = previous.key === storageKey ? previous.value : read();
            return { key: storageKey, value: typeof next === "function" ? (next as (previous: T) => T)(current) : next };
        });
    };
    return [value, setState];
}

/** Remove all per-user session state (used on sign-out to avoid cross-account leaks). */
export function clearUserSessionState(uid: string): void {
    try {
        const prefix = `_${uid}`;
        const keys: string[] = [];
        for (let i = 0; i < sessionStorage.length; i++) {
            const k = sessionStorage.key(i);
            if (k && k.endsWith(prefix)) keys.push(k);
        }
        keys.forEach((k) => sessionStorage.removeItem(k));
    } catch {
        // ignore
    }
}
