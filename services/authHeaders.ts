import { getCurrentUser, getFirebaseToken } from "./firebaseService";

function clientTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/** Retry an expired credential once. Account changes invalidate the whole request. */
export async function authenticatedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const uid = getCurrentUser()?.uid;
  const token = await getFirebaseToken();
  const request = input instanceof Request ? input.clone() : input;
  const timeZone = clientTimeZone();
  const send = (credential: string | null) => {
    if (getCurrentUser()?.uid !== uid) throw new Error("account_changed");
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
    if (credential) headers.set("Authorization", `Bearer ${credential}`);
    if (timeZone && !headers.has("X-Client-Timezone")) headers.set("X-Client-Timezone", timeZone);
    return fetch(request instanceof Request ? request.clone() : request, { ...init, headers });
  };
  let response = await send(token);
  if (response.status === 401 && token && getCurrentUser()?.uid === uid && !init?.signal?.aborted) {
    const refreshed = await getFirebaseToken(true);
    if (refreshed) {
      await response.body?.cancel();
      response = await send(refreshed);
    }
  }
  if (getCurrentUser()?.uid !== uid) throw new Error("account_changed");
  return response;
}

/** Single source for authenticated JSON fetch headers. Replaces the
 *  copy-pasted `token ? { Authorization } : {}` blocks across services. */
export async function getAuthHeaders(): Promise<Record<string, string>> {
  const token = await getFirebaseToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** Same, but merged over caller-provided headers (caller wins on conflict, except Authorization). */
export async function withAuthHeaders(
  extra?: Record<string, string>
): Promise<Record<string, string>> {
  const auth = await getAuthHeaders();
  return { ...extra, ...auth };
}
