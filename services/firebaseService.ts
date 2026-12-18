import {
  initializeApp,
  getApps,
  getApp,
} from 'firebase/app';
import {
  getAuth,
  Auth,
  User,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  GoogleAuthProvider,
  sendPasswordResetEmail,
  signOut,
  onAuthStateChanged,
  updateProfile,
} from 'firebase/auth';
import { getAnalytics, isSupported, logEvent } from 'firebase/analytics';
import { logger } from './logger';

// Firebase Configuration
const firebaseConfig = {
  apiKey: "AIzaSyCm2XGzgv5Tlsm7bkw_lCYsfPaR7N3NOWQ",
  authDomain: "rizzbot-auth.firebaseapp.com",
  projectId: "rizzbot-auth",
  storageBucket: "rizzbot-auth.firebasestorage.app",
  messagingSenderId: "337505017340",
  appId: "1:337505017340:web:80ed41857a045e50e92679",
  measurementId: "G-0S5E7X2RM1",
};

// Initialize Firebase
let app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);
let analytics: any = null;
let analyticsInit: Promise<any> | null = null;

/**
 * Analytics is non-critical: load it only after the app is interactive/idle
 * instead of racing Firebase Auth, firebaseinstallations and gtag network calls
 * against the first screen.
 */
const loadAnalytics = (): Promise<any> => {
  if (!analyticsInit) {
    analyticsInit = isSupported()
      .then((supported) => {
        if (!supported || typeof window === "undefined") return null;
        analytics = analytics || getAnalytics(app);
        return analytics;
      })
      .catch((error) => {
        logger.warn("Analytics unavailable", error);
        return null;
      });
  }
  return analyticsInit;
};

if (typeof window !== "undefined") {
  const scheduleAnalytics = () => {
    const run = () => { void loadAnalytics(); };
    const ric = (window as any).requestIdleCallback;
    if (typeof ric === "function") ric(run, { timeout: 5000 });
    else setTimeout(run, 2500);
  };
  if (document.readyState === "complete") scheduleAnalytics();
  else window.addEventListener("load", scheduleAnalytics, { once: true });
}

// ============================================
// TYPES
// ============================================

export interface AuthUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
  providerId: string;
}

// ============================================
// AUTH ERROR COPY
// ============================================

const AUTH_ERROR_MESSAGES: Record<string, string> = {
  'auth/invalid-credential': 'Email or password is incorrect.',
  'auth/invalid-login-credentials': 'Email or password is incorrect.',
  'auth/wrong-password': 'Email or password is incorrect.',
  'auth/user-not-found': 'Email or password is incorrect.',
  'auth/invalid-email': 'Enter a valid email address.',
  'auth/missing-email': 'Enter your email address.',
  'auth/missing-password': 'Enter your password.',
  'auth/email-already-in-use': 'An account with this email already exists. Sign in instead.',
  'auth/weak-password': 'Password must be at least 6 characters.',
  'auth/popup-closed-by-user': 'Google sign-in was cancelled.',
  'auth/cancelled-popup-request': 'Google sign-in was cancelled.',
  'auth/user-cancelled': 'Google sign-in was cancelled.',
  'auth/popup-blocked': 'Your browser blocked the sign-in pop-up. Allow pop-ups and try again.',
  'auth/network-request-failed': 'Network error. Check your connection and try again.',
  'auth/too-many-requests': 'Too many attempts. Wait a moment and try again.',
  'auth/operation-not-allowed': 'This sign-in method is not enabled. Try another way to sign in.',
  'auth/account-exists-with-different-credential': 'An account with this email already exists with a different sign-in method.',
  'auth/user-disabled': 'This account has been disabled.',
  'auth/operation-not-supported-in-this-environment': 'Google sign-in is not available in this browser.',
  'auth/unauthorized-domain': 'Google sign-in is not set up for this site yet.',
  'auth/internal-error': 'Something went wrong. Please try again.',
};

const AUTH_CODE_PATTERN = /auth\/[a-z0-9-]+/i;

const getAuthErrorCode = (error: unknown): string | null => {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') {
      const match = code.match(AUTH_CODE_PATTERN);
      if (match) return match[0].toLowerCase();
    }
  }
  if (error instanceof Error) {
    const match = error.message.match(AUTH_CODE_PATTERN);
    if (match) return match[0].toLowerCase();
  }
  return null;
};

/**
 * Convert raw Firebase auth errors into short, user-facing copy.
 * Never returns raw "Firebase: Error (auth/...)" messages.
 */
export const getAuthErrorMessage = (error: unknown): string => {
  const code = getAuthErrorCode(error);
  if (code) {
    return AUTH_ERROR_MESSAGES[code] || 'Something went wrong. Please try again.';
  }
  if (error instanceof Error) {
    const message = error.message.trim();
    if (message && !/firebase/i.test(message) && !message.includes('auth/')) {
      return message;
    }
  }
  return 'Something went wrong. Please try again.';
};

// ============================================
// AUTH FUNCTIONS
// ============================================

const toAuthUser = (user: User, fallbackProvider = 'password'): AuthUser => ({
  uid: user.uid,
  email: user.email,
  displayName: user.displayName,
  photoURL: user.photoURL,
  providerId: user.providerData[0]?.providerId || fallbackProvider,
});

const POPUP_FALLBACK_CODES = new Set([
  'auth/popup-blocked',
  'auth/operation-not-supported-in-this-environment',
  'auth/web-storage-unsupported',
  'auth/unsupported-persistence-type',
]);

const IN_APP_BROWSER_PATTERN =
  /Instagram|FBAN|FBAV|FB_IAB|Messenger|Line\/|TikTok|Bytedance|Snapchat|MicroMessenger|WhatsApp/i;

/**
 * Detect embedded in-app browsers (Instagram, Facebook, TikTok, etc.).
 * Google blocks OAuth sign-in inside these webviews.
 */
export const isInAppBrowser = (): boolean => {
  if (typeof navigator === 'undefined') return false;
  return IN_APP_BROWSER_PATTERN.test(navigator.userAgent || '');
};

const shouldUseRedirectForGoogle = (): boolean => {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isMobile =
    /Android|iPhone|iPad|iPod|Mobile|Windows Phone/i.test(ua) ||
    (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
  const isStandalone =
    (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches) ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return isMobile || isStandalone || isInAppBrowser();
};

/**
 * Sign up a new user with email and password
 */
export const signUpWithEmail = async (
  email: string,
  password: string,
  displayName?: string
): Promise<AuthUser> => {
  try {
    const userCredential = await createUserWithEmailAndPassword(auth, email, password);
    const user = userCredential.user;

    // Update display name if provided
    if (displayName) {
      await updateProfile(user, { displayName });
    }

    return toAuthUser(user, 'password');
  } catch (error) {
    logger.error('Sign up error:', error);
    throw new Error(getAuthErrorMessage(error));
  }
};

/**
 * Sign in with email and password
 */
export const signInWithEmail = async (
  email: string,
  password: string
): Promise<AuthUser> => {
  try {
    const userCredential = await signInWithEmailAndPassword(auth, email, password);
    return toAuthUser(userCredential.user, 'password');
  } catch (error) {
    logger.error('Sign in error:', error);
    throw new Error(getAuthErrorMessage(error));
  }
};

/**
 * Sign in with Google.
 * Uses popup on desktop and redirect on mobile / standalone PWA / in-app browsers.
 * Returns null when a redirect has been started (the page navigates away).
 */
export const signInWithGoogle = async (): Promise<AuthUser | null> => {
  const provider = new GoogleAuthProvider();

  if (shouldUseRedirectForGoogle()) {
    try {
      await signInWithRedirect(auth, provider);
      return null;
    } catch (error) {
      logger.error('Google redirect sign in error:', error);
      throw new Error(getAuthErrorMessage(error));
    }
  }

  try {
    const userCredential = await signInWithPopup(auth, provider);
    return toAuthUser(userCredential.user, 'google.com');
  } catch (error) {
    logger.error('Google sign in error:', error);
    const code = getAuthErrorCode(error);
    if (code && POPUP_FALLBACK_CODES.has(code)) {
      try {
        await signInWithRedirect(auth, provider);
        return null;
      } catch (redirectError) {
        logger.error('Google redirect sign in error:', redirectError);
        throw new Error(getAuthErrorMessage(redirectError));
      }
    }
    throw new Error(getAuthErrorMessage(error));
  }
};

/**
 * Complete a Google sign-in that returned via redirect.
 * Returns null when there is no pending redirect result.
 */
export const completeGoogleRedirectSignIn = async (): Promise<AuthUser | null> => {
  try {
    const userCredential = await getRedirectResult(auth);
    if (!userCredential?.user) return null;
    return toAuthUser(userCredential.user, 'google.com');
  } catch (error) {
    logger.error('Google redirect result error:', error);
    throw new Error(getAuthErrorMessage(error));
  }
};

/**
 * Send password reset email
 */
export const resetPassword = async (email: string): Promise<void> => {
  try {
    await sendPasswordResetEmail(auth, email);
  } catch (error) {
    logger.error('Password reset error:', error);
    if (getAuthErrorCode(error) === 'auth/user-not-found') {
      throw new Error('No account found with that email address.');
    }
    throw new Error(getAuthErrorMessage(error));
  }
};

/**
 * Sign out the current user
 */
export const signOutUser = async (): Promise<void> => {
  try {
    await signOut(auth);
  } catch (error) {
    logger.error('Sign out error:', error);
    throw error;
  }
};

/**
 * Listen to authentication state changes
 * Returns unsubscribe function
 */
export const onAuthChange = (callback: (user: AuthUser | null) => void): (() => void) => {
  return onAuthStateChanged(auth, (firebaseUser) => {
    if (firebaseUser) {
      const authUser: AuthUser = {
        uid: firebaseUser.uid,
        email: firebaseUser.email,
        displayName: firebaseUser.displayName,
        photoURL: firebaseUser.photoURL,
        providerId: firebaseUser.providerData[0]?.providerId || 'password',
      };
      callback(authUser);
    } else {
      callback(null);
    }
  });
};

/**
 * Get the current authenticated user
 */
export const getCurrentUser = (): AuthUser | null => {
  const user = auth.currentUser;
  if (!user) return null;

  return {
    uid: user.uid,
    email: user.email,
    displayName: user.displayName,
    photoURL: user.photoURL,
    providerId: user.providerData[0]?.providerId || 'password',
  };
};

/**
 * Get the current user's Firebase ID Token for API authenticaton
 * Pass forceRefresh=true to bypass the cache (used when a request 401s).
 */
export const getFirebaseToken = async (forceRefresh = false): Promise<string | null> => {
  const user = auth.currentUser;
  if (!user) return null;

  try {
    return await user.getIdToken(forceRefresh);
  } catch (error) {
    logger.error('Error fetching Firebase token:', error);
    return null;
  }
};

// ============================================
// ANALYTICS
// ============================================

/**
 * Log a screen view event
 */
export const logScreenView = (screenName: string, screenClass?: string): void => {
  if (analytics) {
    logEvent(analytics, 'screen_view', {
      firebase_screen: screenName,
      firebase_screen_class: screenClass || screenName,
    });
    return;
  }
  void loadAnalytics().then((instance) => {
    if (!instance) return;
    logEvent(instance, 'screen_view', {
      firebase_screen: screenName,
      firebase_screen_class: screenClass || screenName,
    });
  });
};

/**
 * Log a custom event
 */
export const logCustomEvent = (eventName: string, eventData?: Record<string, any>): void => {
  if (analytics) {
    logEvent(analytics, eventName, eventData);
    return;
  }
  void loadAnalytics().then((instance) => {
    if (instance) logEvent(instance, eventName, eventData);
  });
};
