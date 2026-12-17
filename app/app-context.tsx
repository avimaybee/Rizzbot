import { revokeCachedMediaUrls } from "../services/mediaService";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useRef,
} from "react";
import {
  AuthUser,
  onAuthChange,
  signOutUser,
  logScreenView,
  getCurrentUser,
} from "../services/firebaseService";
import { clearUserSessionState } from "./utils/useSessionState";
import {
  getOrCreateUser,
  getStyleProfile,
  saveStyleProfile,
  flushPendingSessions,
} from "../services/dbService";
import {
  checkWellbeing,
  clearLocalData,
  clearWellbeingTrigger,
  dismissWellbeingCheckIn,
  triggerWellbeingCheckIn,
} from "../services/feedbackService";
import { UserStyleProfile, WellbeingState } from "../types";
import { AppSettingsWire, getAppSettings, updateAppSettings } from "../services/chatApi";

const DEFAULT_APP_SETTINGS: AppSettingsWire = {
  vibe: "unfiltered",
  autoLearnVoice: true,
  autoSaveMemory: true,
  hapticsEnabled: true,
  memoryCount: 0,
  memoryCap: 40,
  threadCount: 0,
};

const SETTINGS_LOAD_ERROR_COPY = "Couldn’t load settings. Try again.";
const SETTINGS_REFRESH_ERROR_COPY = "Couldn’t refresh settings. Try again.";

interface AppContextValue {
  authUser: AuthUser | null;
  authLoading: boolean;
  userId: number | null;
  userProfile: UserStyleProfile | null;
  appSettings: AppSettingsWire;
  settingsError: string | null;
  settingsLoaded: boolean;
  settingsLoadError: string | null;
  refreshAppSettings: () => Promise<boolean>;
  updateSettingsCounts: (
    patch: Partial<Pick<AppSettingsWire, "memoryCount" | "memoryCap" | "threadCount">>
  ) => void;
  saveAppSettings: (
    patch: Partial<Pick<AppSettingsWire, "vibe" | "autoLearnVoice" | "autoSaveMemory" | "hapticsEnabled">>
  ) => Promise<boolean>;
  saveUserProfile: (profile: UserStyleProfile) => Promise<void>;
  applyLearnedProfile: (profile: UserStyleProfile) => void;
  resetLearnedVoiceSamples: () => void;
  signOut: () => Promise<void>;
  wellbeingCheckIn: WellbeingState | null;
  runWellbeingCheck: () => void;
  dismissWellbeing: () => void;
  dismissWellbeingForDay: () => void;
}

const AppContext = createContext<AppContextValue | null>(null);

const parseJsonArray = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === "string");
      }
      return [];
    } catch {
      return [];
    }
  }
  return [];
};

const mapDbProfileToUserProfile = (profile: Record<string, unknown>): UserStyleProfile => ({
  emojiUsage: (profile.emoji_usage as UserStyleProfile["emojiUsage"]) || "minimal",
  capitalization: (profile.capitalization as UserStyleProfile["capitalization"]) || "lowercase",
  punctuation: (profile.punctuation as UserStyleProfile["punctuation"]) || "minimal",
  averageLength: (profile.average_length as UserStyleProfile["averageLength"]) || "medium",
  slangLevel: (profile.slang_level as UserStyleProfile["slangLevel"]) || "casual",
  signaturePatterns: parseJsonArray(profile.signature_patterns),
  preferredTone: (profile.preferred_tone as UserStyleProfile["preferredTone"]) || "playful",
  aiSummary: (profile.ai_summary as string | undefined) || undefined,
  favoriteEmojis: parseJsonArray(profile.favorite_emojis),
  rawSamples: parseJsonArray(profile.raw_samples),
  responseSpeed: (profile.response_speed as UserStyleProfile["responseSpeed"] | undefined) || undefined,
  flirtLevel: (profile.flirt_level as UserStyleProfile["flirtLevel"] | undefined) || undefined,
  humorStyle: (profile.humor_style as UserStyleProfile["humorStyle"] | undefined) || undefined,
  energy: (profile.energy as UserStyleProfile["energy"] | undefined) || undefined,
  learnedSamples: parseJsonArray(profile.learned_samples),
  cadenceNotes: (profile.cadence_notes as string | undefined) || undefined,
  sampleCount: typeof profile.sample_count === 'number' ? profile.sample_count : parseJsonArray(profile.learned_samples).length,
  updatedAt: profile.updated_at ? new Date(profile.updated_at as string).getTime() : undefined,
});

const readCachedProfile = (uid: string): UserStyleProfile | null => {
  try {
    const raw = localStorage.getItem(`userStyleProfile_${uid}`);
    if (!raw) return null;
    return JSON.parse(raw) as UserStyleProfile;
  } catch {
    return null;
  }
};

const cacheProfile = (uid: string, profile: UserStyleProfile): void => {
  try {
    localStorage.setItem(`userStyleProfile_${uid}`, JSON.stringify(profile));
  } catch {
    // Quota exceeded or storage unavailable — DB copy is the source of truth.
  }
};

/**
 * Remove user-scoped local data when signing out or switching accounts so a
 * shared device does not leak the previous account's profile, drafts, or data.
 */
const clearUserLocalData = (uid: string): void => {
  if (!uid) return;
  try { clearUserSessionState(uid); } catch { /* ignore */ }
  try { clearLocalData(uid); } catch { /* ignore */ }
  try {
    localStorage.removeItem(`userStyleProfile_${uid}`);
    localStorage.removeItem(`therapist_${uid}_messages`);
    localStorage.removeItem(`therapist_${uid}_notes`);
    localStorage.removeItem(`therapist_${uid}_interaction_id`);
    // Legacy unscoped feedback/session/wellbeing keys could be migrated into
    // the next account by feedbackService, so clear them too.
    localStorage.removeItem("therizzbot_feedback");
    localStorage.removeItem("therizzbot_sessions");
    localStorage.removeItem("therizzbot_wellbeing");
  } catch { /* ignore */ }
  try {
    const pendingKey = "rizzbot_pending_sessions";
    const raw = localStorage.getItem(pendingKey);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const remaining = parsed.filter((entry) => entry?.firebaseUid !== uid);
        if (remaining.length === 0) localStorage.removeItem(pendingKey);
        else if (remaining.length !== parsed.length) localStorage.setItem(pendingKey, JSON.stringify(remaining));
      }
    }
  } catch { /* ignore */ }
  try { sessionStorage.removeItem("quick_screenshots"); } catch { /* ignore */ }
};

const keepNonEmpty = (incoming: string[] | undefined, existing: string[] | undefined): string[] =>
  Array.isArray(incoming) && incoming.length > 0 ? incoming : existing ?? [];

/**
 * Passive voice learning only owns style/cadence/learnedSample fields. The
 * server response explicitly returns empty manual fields (rawSamples,
 * signaturePatterns), so preserve client-side manual data unless the incoming
 * profile has a non-empty replacement.
 */
const mergeLearnedProfile = (prev: UserStyleProfile | null, incoming: UserStyleProfile): UserStyleProfile => {
  if (!prev) {
    const learnedSamples = Array.isArray(incoming.learnedSamples) ? incoming.learnedSamples : [];
    return {
      ...incoming,
      signaturePatterns: Array.isArray(incoming.signaturePatterns) ? incoming.signaturePatterns : [],
      rawSamples: Array.isArray(incoming.rawSamples) ? incoming.rawSamples : [],
      learnedSamples,
      sampleCount: typeof incoming.sampleCount === "number" ? incoming.sampleCount : learnedSamples.length,
      updatedAt: incoming.updatedAt ?? Date.now(),
    };
  }
  const learnedSamples = Array.isArray(incoming.learnedSamples)
    ? incoming.learnedSamples
    : prev.learnedSamples ?? [];
  const sampleCount = typeof incoming.sampleCount === "number"
    ? incoming.sampleCount
    : Array.isArray(incoming.learnedSamples)
      ? learnedSamples.length
      : prev.sampleCount ?? learnedSamples.length;
  return {
    ...prev,
    emojiUsage: incoming.emojiUsage ?? prev.emojiUsage,
    capitalization: incoming.capitalization ?? prev.capitalization,
    punctuation: incoming.punctuation ?? prev.punctuation,
    averageLength: incoming.averageLength ?? prev.averageLength,
    slangLevel: incoming.slangLevel ?? prev.slangLevel,
    preferredTone: incoming.preferredTone ?? prev.preferredTone,
    energy: incoming.energy ?? prev.energy,
    responseSpeed: incoming.responseSpeed ?? prev.responseSpeed,
    flirtLevel: incoming.flirtLevel ?? prev.flirtLevel,
    humorStyle: incoming.humorStyle ?? prev.humorStyle,
    aiSummary: incoming.aiSummary || prev.aiSummary,
    favoriteEmojis: keepNonEmpty(incoming.favoriteEmojis, prev.favoriteEmojis),
    signaturePatterns: keepNonEmpty(incoming.signaturePatterns, prev.signaturePatterns),
    rawSamples: keepNonEmpty(incoming.rawSamples, prev.rawSamples),
    learnedSamples,
    cadenceNotes: incoming.cadenceNotes || prev.cadenceNotes,
    sampleCount,
    updatedAt: incoming.updatedAt ?? Date.now(),
  };
};

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [userId, setUserId] = useState<number | null>(null);
  const [userProfile, setUserProfile] = useState<UserStyleProfile | null>(null);
  const settingsSaveQueue = useRef<Promise<void>>(Promise.resolve());
  const settingsSaveRevision = useRef(0);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [settingsLoadError, setSettingsLoadError] = useState<string | null>(null);
  const [appSettings, setAppSettings] = useState<AppSettingsWire>(() => {
    try {
      const h = localStorage.getItem("rizzbot_haptics");
      return h === "off" ? { ...DEFAULT_APP_SETTINGS, hapticsEnabled: false } : DEFAULT_APP_SETTINGS;
    } catch {
      return DEFAULT_APP_SETTINGS;
    }
  });
  const [wellbeingCheckIn, setWellbeingCheckIn] = useState<WellbeingState | null>(null);

  const appSettingsRef = useRef(appSettings);
  const confirmedSettingsRef = useRef(appSettings);
  const userProfileRef = useRef<UserStyleProfile | null>(null);
  const activeUidRef = useRef<string | null>(null);
  const settingsLoadedRef = useRef(false);
  const settingsEpochRef = useRef(0);
  const settingsErrorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const syncHapticsCache = useCallback((enabled: boolean) => {
    try { localStorage.setItem("rizzbot_haptics", enabled ? "on" : "off"); } catch { /* ignore */ }
  }, []);

  const clearSettingsErrorTimer = useCallback(() => {
    if (settingsErrorTimerRef.current !== null) {
      clearTimeout(settingsErrorTimerRef.current);
      settingsErrorTimerRef.current = null;
    }
  }, []);

  const clearSettingsError = useCallback(() => {
    clearSettingsErrorTimer();
    setSettingsError(null);
  }, [clearSettingsErrorTimer]);

  const showSettingsError = useCallback((message: string) => {
    clearSettingsErrorTimer();
    setSettingsError(message);
    settingsErrorTimerRef.current = setTimeout(() => {
      setSettingsError(null);
      settingsErrorTimerRef.current = null;
    }, 5000);
  }, [clearSettingsErrorTimer]);

  const applyServerSettings = useCallback((next: AppSettingsWire) => {
    appSettingsRef.current = next;
    confirmedSettingsRef.current = next;
    setAppSettings(next);
    syncHapticsCache(next.hapticsEnabled);
  }, [syncHapticsCache]);

  const fetchAndApplySettings = useCallback(async (uid: string, epoch: number): Promise<boolean> => {
    const saveRevision = settingsSaveRevision.current;
    try {
      const next = await getAppSettings();
      if (settingsEpochRef.current !== epoch || getCurrentUser()?.uid !== uid) return false;
      // A save started while this GET was in flight owns the state (its PUT response
      // carries fresh settings and counts), so don't let the stale GET overwrite it.
      if (settingsSaveRevision.current !== saveRevision) return true;
      applyServerSettings(next);
      settingsLoadedRef.current = true;
      setSettingsLoaded(true);
      setSettingsLoadError(null);
      clearSettingsError();
      return true;
    } catch {
      if (settingsEpochRef.current !== epoch || getCurrentUser()?.uid !== uid) return false;
      // A newer save handles its own error/rollback path; suppress this stale failure.
      if (settingsSaveRevision.current !== saveRevision) return true;
      if (!settingsLoadedRef.current) {
        setSettingsLoadError(SETTINGS_LOAD_ERROR_COPY);
      } else {
        showSettingsError(SETTINGS_REFRESH_ERROR_COPY);
      }
      return false;
    }
  }, [applyServerSettings, clearSettingsError, showSettingsError]);

  useEffect(() => {
    const unsubscribe = onAuthChange((user) => {
      const prevUid = activeUidRef.current;
      const nextUid = user?.uid ?? null;
      const accountChanged = Boolean(prevUid && nextUid && prevUid !== nextUid);
      const signedOut = !nextUid;
      if (prevUid && (!nextUid || prevUid !== nextUid)) {
        clearUserLocalData(prevUid);
      }
      if ((signedOut || accountChanged) && prevUid !== nextUid) {
        syncHapticsCache(DEFAULT_APP_SETTINGS.hapticsEnabled);
      }
      activeUidRef.current = nextUid;
      revokeCachedMediaUrls();
      settingsEpochRef.current++;
      settingsSaveRevision.current++;
      clearSettingsError();
      settingsLoadedRef.current = false;
      setSettingsLoaded(false);
      setSettingsLoadError(null);
      setUserId(null);
      userProfileRef.current = null;
      setUserProfile(null);
      appSettingsRef.current = DEFAULT_APP_SETTINGS;
      confirmedSettingsRef.current = DEFAULT_APP_SETTINGS;
      setAppSettings(DEFAULT_APP_SETTINGS);
      setWellbeingCheckIn(null);
      setAuthUser(user);
      setAuthLoading(false);
    });
    return () => {
      unsubscribe();
      clearSettingsErrorTimer();
    };
  }, [clearSettingsError, clearSettingsErrorTimer, syncHapticsCache]);

  useEffect(() => {
    if (!authUser) return;
    let alive = true;
    const uid = authUser.uid;
    const epoch = settingsEpochRef.current;

    // Load settings independently of the user/profile sync so an offline DB
    // failure still surfaces the settings load error/retry path.
    void fetchAndApplySettings(uid, epoch);

    const sync = async () => {
      try {
        const user = await getOrCreateUser(authUser.uid, {
          email: authUser.email,
          display_name: authUser.displayName,
          photo_url: authUser.photoURL,
          provider: authUser.providerId,
        });
        if (!alive) return;
        setUserId(user.id);

        // Retry any sessions that failed to save offline
        void flushPendingSessions().catch(() => {});

        const profile = await getStyleProfile(user.id);
        if (!alive) return;
        if (profile) {
          const mapped = mapDbProfileToUserProfile(profile as unknown as Record<string, unknown>);
          userProfileRef.current = mapped;
          setUserProfile(mapped);
          cacheProfile(uid, mapped);
        } else {
          const local = readCachedProfile(uid);
          userProfileRef.current = local;
          setUserProfile(local);
        }
        logScreenView("chat");
      } catch {
        if (!alive) return;
        // DB sync failed (offline/error) — fall back to the cached local profile
        const local = readCachedProfile(uid);
        userProfileRef.current = local;
        setUserProfile(local);
      }
    };

    sync();
    return () => {
      alive = false;
    };
  }, [authUser, fetchAndApplySettings]);

  useEffect(() => {
    const flush = () => { void flushPendingSessions().catch(() => {}); };
    window.addEventListener("online", flush);
    return () => window.removeEventListener("online", flush);
  }, []);

  const runWellbeingCheck = useCallback(() => {
    if (!authUser) return;
    const reason = checkWellbeing(authUser.uid);
    if (!reason) return;
    triggerWellbeingCheckIn(authUser.uid, reason);
    setWellbeingCheckIn({ triggered: true, reason });
  }, [authUser]);

  useEffect(() => {
    if (!authUser) return;
    const interval = setInterval(runWellbeingCheck, 10 * 60 * 1000);
    return () => clearInterval(interval);
  }, [authUser, runWellbeingCheck]);

  const saveUserProfile = useCallback(
    async (profile: UserStyleProfile) => {
      if (!userId) throw new Error("Your account is still loading. Try again in a moment.");
      const uid = authUser?.uid;
      if (!uid || getCurrentUser()?.uid !== uid) throw new Error("account_changed");
      await saveStyleProfile({
        user_id: userId,
        emoji_usage: profile.emojiUsage,
        capitalization: profile.capitalization,
        punctuation: profile.punctuation,
        average_length: profile.averageLength,
        slang_level: profile.slangLevel,
        signature_patterns: profile.signaturePatterns,
        preferred_tone: profile.preferredTone,
        raw_samples: profile.rawSamples,
        ai_summary: profile.aiSummary,
        favorite_emojis: profile.favoriteEmojis,
        response_speed: profile.responseSpeed,
        flirt_level: profile.flirtLevel,
        humor_style: profile.humorStyle,
        energy: profile.energy,
        learned_samples: profile.learnedSamples ?? [],
        cadence_notes: profile.cadenceNotes ?? '',
        sample_count: profile.sampleCount ?? 0,
      });
      userProfileRef.current = profile;
      cacheProfile(uid, profile);
      setUserProfile(profile);
    },
    [userId, authUser?.uid]
  );

  const applyLearnedProfile = useCallback(
    (profile: UserStyleProfile) => {
      const uid = authUser?.uid;
      if (!uid || getCurrentUser()?.uid !== uid) return;
      const prev = userProfileRef.current ?? readCachedProfile(uid);
      const merged = mergeLearnedProfile(prev, profile);
      userProfileRef.current = merged;
      cacheProfile(uid, merged);
      setUserProfile(merged);
    },
    [authUser?.uid]
  );

  const resetLearnedVoiceSamples = useCallback(() => {
    const uid = authUser?.uid;
    if (!uid || getCurrentUser()?.uid !== uid) return;
    const prev = userProfileRef.current ?? readCachedProfile(uid);
    if (!prev) return;
    const next: UserStyleProfile = {
      ...prev,
      learnedSamples: [],
      cadenceNotes: undefined,
      sampleCount: 0,
      updatedAt: Date.now(),
    };
    userProfileRef.current = next;
    cacheProfile(uid, next);
    setUserProfile(next);
  }, [authUser?.uid]);

  const signOut = useCallback(async () => {
    const uid = authUser?.uid;
    await signOutUser();
    if (uid) {
      clearUserLocalData(uid);
      clearUserSessionState(uid);
    }
    activeUidRef.current = null;
    settingsEpochRef.current++;
    settingsSaveRevision.current++;
    syncHapticsCache(DEFAULT_APP_SETTINGS.hapticsEnabled);
    clearSettingsError();
    settingsLoadedRef.current = false;
    setSettingsLoaded(false);
    setSettingsLoadError(null);
    setUserId(null);
    userProfileRef.current = null;
    setUserProfile(null);
    appSettingsRef.current = DEFAULT_APP_SETTINGS;
    confirmedSettingsRef.current = DEFAULT_APP_SETTINGS;
    setAppSettings(DEFAULT_APP_SETTINGS);
    setWellbeingCheckIn(null);
  }, [authUser, clearSettingsError, syncHapticsCache]);

  const dismissWellbeing = useCallback(() => {
    if (!authUser) return;
    clearWellbeingTrigger(authUser.uid);
    setWellbeingCheckIn(null);
  }, [authUser]);

  const refreshAppSettings = useCallback(async () => {
    if (!authUser) return false;
    return fetchAndApplySettings(authUser.uid, settingsEpochRef.current);
  }, [authUser, fetchAndApplySettings]);

  /** Keep count-based UI (Settings badge, destructive-row enablement) in sync after local/server mutations. */
  const updateSettingsCounts = useCallback(
    (patch: Partial<Pick<AppSettingsWire, "memoryCount" | "memoryCap" | "threadCount">>) => {
      if (!activeUidRef.current || getCurrentUser()?.uid !== activeUidRef.current) return;
      const next = { ...appSettingsRef.current, ...patch };
      appSettingsRef.current = next;
      confirmedSettingsRef.current = { ...confirmedSettingsRef.current, ...patch };
      setAppSettings(next);
    },
    []
  );

  const saveAppSettings = useCallback(
    async (
      patch: Partial<Pick<AppSettingsWire, "vibe" | "autoLearnVoice" | "autoSaveMemory" | "hapticsEnabled">>
    ): Promise<boolean> => {
      if (!authUser) return false;
      const uid = authUser.uid;
      const optimistic = { ...appSettingsRef.current, ...patch };
      appSettingsRef.current = optimistic;
      setAppSettings(optimistic);
      if (typeof patch.hapticsEnabled === "boolean") syncHapticsCache(patch.hapticsEnabled);
      const revision = ++settingsSaveRevision.current;
      clearSettingsError();
      const save = async (): Promise<boolean> => {
        if (getCurrentUser()?.uid !== uid) return false;
        try {
          const saved = await updateAppSettings(patch);
          if (settingsSaveRevision.current === revision && getCurrentUser()?.uid === uid) {
            applyServerSettings(saved);
            settingsLoadedRef.current = true;
            setSettingsLoaded(true);
            setSettingsLoadError(null);
            clearSettingsError();
          }
          return true;
        } catch {
          if (settingsSaveRevision.current !== revision || getCurrentUser()?.uid !== uid) return false;
          showSettingsError("Couldn’t save that setting. Try again.");
          let restored: AppSettingsWire | null = null;
          try { restored = await getAppSettings(); } catch { restored = null; }
          if (settingsSaveRevision.current === revision && getCurrentUser()?.uid === uid) {
            if (restored) {
              applyServerSettings(restored);
              settingsLoadedRef.current = true;
              setSettingsLoaded(true);
              setSettingsLoadError(null);
            } else {
              applyServerSettings(confirmedSettingsRef.current);
            }
          }
          return false;
        }
      };
      const queued = settingsSaveQueue.current.then(save, save);
      settingsSaveQueue.current = queued.then(() => undefined, () => undefined);
      return queued;
    },
    [authUser, applyServerSettings, clearSettingsError, showSettingsError, syncHapticsCache]
  );

  const dismissWellbeingForDay = useCallback(() => {
    if (!authUser) return;
    dismissWellbeingCheckIn(authUser.uid, 24);
    setWellbeingCheckIn(null);
  }, [authUser]);

  const value = useMemo<AppContextValue>(
    () => ({
      authUser,
      authLoading,
      userId,
      userProfile,
      appSettings,
      settingsError,
      settingsLoaded,
      settingsLoadError,
      refreshAppSettings,
      updateSettingsCounts,
      saveAppSettings,
      saveUserProfile,
      applyLearnedProfile,
      resetLearnedVoiceSamples,
      signOut,
      wellbeingCheckIn,
      runWellbeingCheck,
      dismissWellbeing,
      dismissWellbeingForDay,
    }),
    [
      authUser,
      authLoading,
      userId,
      userProfile,
      appSettings,
      settingsError,
      settingsLoaded,
      settingsLoadError,
      refreshAppSettings,
      updateSettingsCounts,
      saveAppSettings,
      saveUserProfile,
      applyLearnedProfile,
      resetLearnedVoiceSamples,
      signOut,
      wellbeingCheckIn,
      runWellbeingCheck,
      dismissWellbeing,
      dismissWellbeingForDay,
    ]
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export const useAppContext = (): AppContextValue => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error("useAppContext must be used within AppProvider");
  }
  return context;
};
