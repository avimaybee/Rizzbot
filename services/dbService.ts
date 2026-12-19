import { logger } from './logger';
import { UserStyleProfile as StyleProfile } from '../types';
import { getCurrentUser } from './firebaseService';
import { authenticatedFetch } from './authHeaders';

const API_BASE = typeof window === 'undefined' ? '' : '';

// Reduce console spam in development when DB is unavailable
const logDbError = (message: string, ...args: unknown[]) => {
  const isLocalDev = import.meta.env.DEV || (typeof window !== 'undefined' && window.location.hostname === 'localhost');
  if (isLocalDev) {
    // Only log once per session using a flag
    const logKey = `db_error_${message.slice(0, 30)}`;
    if (typeof window !== 'undefined' && !(window as any)[logKey]) {
      logger.warn(`[DB] ${message} (local dev - DB features disabled)`, ...args);
      (window as any)[logKey] = true;
    }
  } else {
    logger.error(`[DB] ${message}`, ...args);
  }
};

export interface User {
  id: number;
  firebase_uid?: string;
  anon_id?: string;  // Deprecated, keeping for backwards compat
  email?: string | null;
  display_name?: string | null;
  photo_url?: string | null;
  provider?: string | null;
  is_premium?: boolean;
  premium_until?: string | null;
  payment_status?: string | null;
  created_at: string;
  last_login_at?: string;
}

export interface UserData {
  email?: string | null;
  display_name?: string | null;
  photo_url?: string | null;
  provider?: string | null;
}

// Removed local Persona and StyleProfile interfaces - using center ones from types.ts

export interface FeedbackEntry {
  id?: number;
  user_id: number;
  source: string;
  suggestion_type: string;
  rating: number;
  metadata?: any;
  created_at?: string;
}

export interface SessionResult {
  headline?: string;
  ghostRisk?: number;
  screenshots?: string[];
  vibeCheck?: any;
  suggestions?: any;
  history?: any[];
  analysis?: any;
  request?: {
    screenshots?: string[];
    theirMessage?: string;
    yourDraft?: string;
    context?: string;
    goal?: string;
  };
  response?: {
    vibeCheck?: any;
    suggestions?: any;
    proTip?: string;
    recommendedAction?: string;
    timingRecommendation?: string;
    interestSignal?: number;
    wait?: string | null;
    extractedUnrepliedMessages?: string[];
    extractedTargetMessage?: string;
    conversationContext?: string;
    draftAnalysis?: any;
    detectedMeta?: any;
    context?: string;
  };
  /** Normalized legacy Therapist session payload for History replay. */
  therapist?: {
    messages?: Array<{
      role: "user" | "therapist";
      content: string;
      timestamp?: number;
    }>;
    themes?: string[];
    summary?: string;
    emotionalState?: string;
    relationshipDynamic?: string;
    attachmentStyle?: string;
    customNotes?: string;
  };
}

export interface Session {
  id: number;
  user_id?: number;
  firebase_uid?: string;
  anon_id?: string;
  result: string;
  mode?: 'simulator' | 'quick' | 'therapist';
  interaction_id?: string;
  persona_name?: string;
  headline?: string;
  ghost_risk?: number;
  message_count?: number;
  created_at: string;
  parsedResult?: SessionResult;
}

export interface SessionsResponse {
  sessions: Session[];
  pagination: {
    total: number;
    limit: number;
    offset: number;
    hasMore: boolean;
  };
}

// ===== Users API =====

/**
 * Fetch or create user by Firebase UID (or legacy anon_id)
 * Now accepts optional user data for storing email, display name, etc.
 */
export async function getOrCreateUser(firebaseUid: string, userData?: UserData): Promise<User> {
  const res = await authenticatedFetch(`/api/users?firebase_uid=${encodeURIComponent(firebaseUid)}`);

  // Check content type before parsing JSON
  const contentType = res.headers.get('content-type');
  if (!contentType?.includes('application/json')) {
    logDbError('getOrCreateUser: Expected JSON but got: ' + contentType);
    throw new Error('API returned non-JSON response. Backend may not be deployed correctly.');
  }

  if (res.ok) {
    const data = await res.json();
    // User exists, update their data if provided
    if (userData && data.user) {
      // Fire off update in background (don't block)
      updateUserData(data.user.id, userData).catch(err => logger.error('Background user update failed:', err));
    }
    return data.user;
  }

  // User doesn't exist, create them
  return createUser(firebaseUid, userData);
}

/**
 * Create user with Firebase UID and optional user data
 */
export async function createUser(firebaseUid: string, userData?: UserData): Promise<User> {
  const res = await authenticatedFetch(`/api/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      firebase_uid: firebaseUid,
      anon_id: firebaseUid, // For backwards compat with existing schema
      ...userData,
    }),
  });
  if (!res.ok) throw new Error(`Failed to create user: ${res.statusText}`);
  const data = await res.json();
  return data.user;
}

/**
 * Update user profile data
 */
export async function updateUserData(userId: number, userData: UserData): Promise<void> {
  const res = await authenticatedFetch(`/api/users`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: userId, ...userData }),
  });
  if (!res.ok) {
    logger.error(`Failed to update user data: ${res.statusText}`);
  }
}

// Updated Style Profile methods to use imported Interface
export async function getStyleProfile(userId: number): Promise<StyleProfile | null> {
  const res = await authenticatedFetch(`/api/style_profiles?user_id=${userId}`);
  if (!res.ok) throw new Error(`Failed to get style profile: ${res.statusText}`);
  return res.json();
}

export async function saveStyleProfile(profile: any): Promise<{ id: number }> {
  const res = await authenticatedFetch(`/api/style_profiles`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(profile),
  });
  if (!res.ok) throw new Error(`Failed to save style profile: ${res.statusText}`);
  return res.json();
}

// ===== Feedback API =====

/**
 * Submit feedback entry
 */
export async function submitFeedback(feedback: FeedbackEntry): Promise<{ id: number }> {
  const res = await authenticatedFetch(`/api/feedback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(feedback),
  });
  if (!res.ok) throw new Error(`Failed to submit feedback: ${res.statusText}`);
  return res.json();
}

// ===== Sessions API =====

/**
 * Get user's sessions with pagination
 */
export async function getSessions(identifier?: string | number, limit = 20, offset = 0): Promise<SessionsResponse> {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (typeof identifier === 'string') {
    params.set('anon_id', identifier);
  } else if (typeof identifier === 'number') {
    params.set('user_id', String(identifier));
  }

  const res = await authenticatedFetch(`/api/sessions?${params}`);

  // A 404 from GET /api/sessions means the verified account's DB user mapping
  // is missing — not that history is empty. Surface it so the UI can offer a
  // retry instead of showing a false "no sessions yet" empty state.
  if (res.status === 404) {
    logDbError('getSessions: user mapping not found (404)');
    throw new Error("History is temporarily unavailable. Please try again.");
  }

  // Check content type before parsing JSON
  const contentType = res.headers.get('content-type');
  if (!contentType?.includes('application/json')) {
    logDbError('getSessions: Expected JSON but got: ' + contentType);
    throw new Error("History is temporarily unavailable. Please try again.");
  }

  if (!res.ok) {
    throw new Error(`Failed to get sessions: ${res.statusText}`);
  }

  const data = await res.json();
  if (data.sessions) {
    data.sessions = data.sessions.map((s: any) => {
      let parsedResult: SessionResult = {};
      try {
        parsedResult = typeof s.result === 'string' ? JSON.parse(s.result) : s.result;
      } catch (e) {
        console.error('Failed to parse session result:', e);
      }
      return { ...s, parsedResult: parsedResult || {} };
    });
  }

  return data;
}

/**
 * Create session (stores simulation result or quick advice)
 * Uses Firebase UID for user identification
 */
export async function createSession(
  firebaseUid: string,
  result: any,
  options?: {
    client_request_id?: string;
    mode?: 'simulator' | 'quick';
    persona_name?: string;
    headline?: string;
    ghost_risk?: number;
    message_count?: number;
  }
): Promise<{ lastInsertId: number }> {
  if (getCurrentUser()?.uid !== firebaseUid) throw new Error("account_changed");
  const res = await authenticatedFetch(`/api/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      user_anon_id: firebaseUid,
      result,
      ...options,
      client_request_id: options?.client_request_id || crypto.randomUUID(),
    }),
  });
  if (!res.ok) throw new Error(`Failed to create session: ${res.statusText}`);
  return res.json();
}

// ===== Offline session-save retry queue =====
// Fire-and-forget saves can silently lose data if D1 fails; queue them and
// flush on the next app load instead.
const PENDING_SESSIONS_KEY = "rizzbot_pending_sessions";

function readPendingSessions(): any[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(PENDING_SESSIONS_KEY) || "[]");
    return Array.isArray(parsed) ? parsed.filter((item) => item && typeof item.firebaseUid === "string") : [];
  } catch { return []; }
}

export function queuePendingSession(firebaseUid: string, result: any, options?: Parameters<typeof createSession>[2]): void {
  try {
    const queue = readPendingSessions();
    const clientRequestId = options?.client_request_id || crypto.randomUUID();
    if (queue.some((item) => item.options?.client_request_id === clientRequestId)) return;
    queue.push({ firebaseUid, result, options: { ...options, client_request_id: clientRequestId }, ts: Date.now() });
    localStorage.setItem(PENDING_SESSIONS_KEY, JSON.stringify(queue.slice(-20)));
  } catch { /* Browser storage may be unavailable or full. */ }
}

const pendingFlushes = new Map<string, Promise<void>>();

export async function flushPendingSessions(): Promise<void> {
  const uid = getCurrentUser()?.uid;
  if (!uid) return;
  const active = pendingFlushes.get(uid);
  if (active) return active;
  const flush = async () => {
    const queue = readPendingSessions();
    // Persist IDs for entries written by earlier versions before sending them.
    for (const item of queue) item.options = { ...item.options, client_request_id: item.options?.client_request_id || crypto.randomUUID() };
    try { localStorage.setItem(PENDING_SESSIONS_KEY, JSON.stringify(queue)); } catch { return; }
    for (const item of queue.filter((entry) => entry.firebaseUid === uid)) {
      if (getCurrentUser()?.uid !== uid) break;
      try {
        await createSession(uid, item.result, item.options);
        // Read again so saves queued during the network request survive.
        const remaining = readPendingSessions().filter((entry) => entry.options?.client_request_id !== item.options.client_request_id);
        localStorage.setItem(PENDING_SESSIONS_KEY, JSON.stringify(remaining));
      } catch { /* Keep failed entries for the next attempt. */ }
    }
  };
  const pending = flush();
  pendingFlushes.set(uid, pending);
  try { await pending; } finally { pendingFlushes.delete(uid); }
}

/**
 * Delete a session by ID
 */
export async function deleteSession(sessionId: number): Promise<{ success: boolean }> {
  const res = await authenticatedFetch(`/api/sessions?id=${sessionId}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw new Error(`Failed to delete session: ${res.statusText}`);
  return res.json();
}


