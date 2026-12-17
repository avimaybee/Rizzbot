import { logger } from './logger';
import { Persona, UserStyleProfile as StyleProfile } from '../types';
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

// ===== Personas API =====

/**
 * Get personas for a user
 */
export async function getPersonas(userId: number): Promise<Persona[]> {
  const res = await authenticatedFetch(`/api/personas?user_id=${userId}`);
  if (!res.ok) throw new Error(`Failed to get personas: ${res.statusText}`);
  const data = await res.json();

  return (data || []).map((p: any) => ({
    id: p.id,
    name: p.name,
    description: "", // Description wasn't in schema, but we can infer or leave empty
    tone: p.tone || "Unknown",
    style: p.style || "Standard",
    habits: p.habits || "Unknown",
    redFlags: p.red_flags ? JSON.parse(p.red_flags) : [],
    greenFlags: p.green_flags ? JSON.parse(p.green_flags) : [],
    relationshipContext: p.relationship_context,
    harshnessLevel: p.harshness_level,
    communicationTips: p.communication_tips ? JSON.parse(p.communication_tips) : [],
    conversationStarters: p.conversation_starters ? JSON.parse(p.conversation_starters) : [],
    thingsToAvoid: p.things_to_avoid ? JSON.parse(p.things_to_avoid) : [],
    theirLanguage: p.their_language ? JSON.parse(p.their_language) : [],
    mood: p.mood || undefined,
    familiarity: typeof p.familiarity === "number" ? p.familiarity : undefined,
  }));
}

/**
 * Create persona
 */
export async function createPersona(persona: Persona): Promise<{ id: number }> {
  const res = await authenticatedFetch(`/api/personas`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(persona),
  });
  if (!res.ok) throw new Error(`Failed to create persona: ${res.statusText}`);
  return res.json();
}

/**
 * Update persona
 */
export async function updatePersona(id: number, updates: Partial<Persona>): Promise<{ success: boolean }> {
  const res = await authenticatedFetch(`/api/personas`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, ...updates }),
  });
  if (!res.ok) throw new Error(`Failed to update persona: ${res.statusText}`);
  return res.json();
}

/**
 * Delete persona
 */
export async function deletePersona(id: number): Promise<{ success: boolean }> {
  const res = await authenticatedFetch(`/api/personas?id=${id}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw new Error(`Failed to delete persona: ${res.statusText}`);
  return res.json();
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

// ===== Therapist Sessions API =====

export interface TherapistSession {
  id?: number;
  interaction_id: string;
  messages: any[];
  clinical_notes: any; // ClinicalNotes type
  summary?: string;
  created_at?: string;
  updated_at?: string;
}

/**
 * Save or update a therapist session
 */
export async function saveTherapistSession(
  firebaseUid: string,
  interactionId: string,
  messages: any[],
  clinicalNotes: any,
  summary?: string
): Promise<{ success: boolean; id?: number }> {
  const res = await authenticatedFetch('/api/therapist_sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      user_anon_id: firebaseUid,
      interaction_id: interactionId,
      messages,
      clinical_notes: clinicalNotes,
      summary: summary || undefined
    })
  });
  if (!res.ok) throw new Error(`Failed to save therapist session: ${res.statusText}`);
  return res.json();
}

export interface TherapistSessionsPage {
  sessions: TherapistSession[];
  pagination: {
    total: number;
    limit: number;
    offset: number;
    hasMore: boolean;
  };
}

const parseJsonField = (value: any, fallback: any) => {
  if (typeof value !== 'string') return value ?? fallback;
  try { return JSON.parse(value); } catch { return fallback; }
};

const normalizeTherapistSession = (s: any): TherapistSession => ({
  ...s,
  messages: parseJsonField(s.messages, []),
  clinical_notes: parseJsonField(s.clinical_notes, {}),
});

/**
 * Get a page of legacy therapist sessions for a user.
 */
export async function getTherapistSessionsPage(
  firebaseUid: string,
  limit = 20,
  offset = 0
): Promise<TherapistSessionsPage> {
  const params = new URLSearchParams({
    anon_id: firebaseUid,
    limit: String(limit),
    offset: String(offset),
  });
  const res = await authenticatedFetch(`/api/therapist_sessions?${params}`);
  if (!res.ok) throw new Error(`Failed to get therapist sessions: ${res.statusText}`);
  const data = await res.json();
  const sessions = (data.sessions || []).map(normalizeTherapistSession);
  const total = Number(data.pagination?.total) || 0;
  return {
    sessions,
    pagination: {
      total,
      limit: Number(data.pagination?.limit) || limit,
      offset: Number(data.pagination?.offset) || offset,
      hasMore:
        typeof data.pagination?.hasMore === 'boolean'
          ? data.pagination.hasMore
          : offset + sessions.length < total,
    },
  };
}

/**
 * Get all therapist sessions for a user by walking every page.
 */
export async function getTherapistSessions(firebaseUid: string): Promise<TherapistSession[]> {
  const pageSize = 100;
  const all: TherapistSession[] = [];
  let offset = 0;
  for (let page = 0; page < 100; page++) {
    const { sessions, pagination } = await getTherapistSessionsPage(firebaseUid, pageSize, offset);
    all.push(...sessions);
    if (!pagination.hasMore || sessions.length === 0) break;
    offset += sessions.length;
  }
  return all;
}

/**
 * Delete a therapist session by interaction ID
 */
export async function deleteTherapistSession(firebaseUid: string, interactionId: string): Promise<{ success: boolean }> {
  const res = await authenticatedFetch(`/api/therapist_sessions?interaction_id=${encodeURIComponent(interactionId)}&anon_id=${encodeURIComponent(firebaseUid)}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw new Error(`Failed to delete therapist session: ${res.statusText}`);
  return res.json();
}

// ===== Therapist Memories API =====

export interface TherapistMemory {
  id?: number;
  user_id?: string;
  session_id?: string | null;
  type: 'GLOBAL' | 'SESSION';
  content: string;
  creator?: 'AI' | 'USER';
  created_at?: string;
}

export async function getMemories(firebaseUid: string, type?: 'GLOBAL' | 'SESSION', sessionId?: string): Promise<TherapistMemory[]> {
  const params = new URLSearchParams({ anon_id: firebaseUid });
  if (type) params.set('type', type);
  if (sessionId) params.set('session_id', sessionId);

  const res = await authenticatedFetch(`/api/memories?${params}`);
  if (!res.ok) throw new Error(`Failed to get memories: ${res.statusText}`);
  const data = await res.json();
  return data.memories || [];
}

export async function saveMemory(firebaseUid: string, type: 'GLOBAL' | 'SESSION', content: string, sessionId?: string, creator: 'AI' | 'USER' = 'USER'): Promise<{ success: boolean; id?: number }> {
  const res = await authenticatedFetch('/api/memories', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      user_anon_id: firebaseUid,
      type,
      content,
      session_id: sessionId,
      creator
    })
  });
  if (!res.ok) throw new Error(`Failed to save memory: ${res.statusText}`);
  return res.json();
}

export async function deleteMemory(id: number): Promise<{ success: boolean }> {
  const res = await authenticatedFetch(`/api/memories?id=${id}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw new Error(`Failed to delete memory: ${res.statusText}`);
  return res.json();
}

export async function updateMemory(id: number, content: string, type: 'GLOBAL' | 'SESSION', creator?: 'AI' | 'USER'): Promise<{ success: boolean }> {
  const res = await authenticatedFetch(`/api/memories`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, content, type, creator })
  });
  if (!res.ok) throw new Error(`Failed to update memory: ${res.statusText}`);
  return res.json();
}

// ===== Streaks API =====

export interface StreakData {
  current_streak: number;
  longest_streak: number;
  last_active_date: string | null;
}

export async function recordActivity(firebaseUid: string): Promise<StreakData> {
  try {
    // Send the client's UTC offset so streaks track the user's LOCAL day, not UTC
    const tzOffsetMin = -new Date().getTimezoneOffset();
    const res = await authenticatedFetch('/api/streaks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ anon_id: firebaseUid, tz_offset_min: tzOffsetMin })
    });
    if (!res.ok) return { current_streak: 0, longest_streak: 0, last_active_date: null };
    const data = await res.json();
    return data.streak || { current_streak: 0, longest_streak: 0, last_active_date: null };
  } catch {
    return { current_streak: 0, longest_streak: 0, last_active_date: null };
  }
}


