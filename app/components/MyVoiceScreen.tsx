import { optimizeImageFile } from "../utils/imageOptimize";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useLocation, useNavigate } from "react-router";
import {
  ChevronLeft,
  ChevronRight,
  Image as ImageIcon,
  Loader2,
  MessageCircle,
  Mic,
  Smile,
  Smartphone,
  Sparkles,
  Trash2,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { GrainOverlay } from "./GrainOverlay";
import { useToast } from "./ui/Toast";
import { useAppContext } from "../app-context";
import {
  AIExtractedStyleProfile,
  StyleExtractionResponse,
  UserStyleProfile,
} from "../../types";
import { extractUserStyle } from "../../services/aiService";
import VoiceRecorder from "./VoiceRecorder";

interface QuizQuestion {
  icon: typeof Mic;
  question: string;
  options: string[];
}

const questions: QuizQuestion[] = [
  {
    icon: Smartphone,
    question: "How do you reply when someone takes hours to respond?",
    options: ["Match their energy", "Keep it short and calm", "Wait even longer", "Bring the heat immediately"],
  },
  {
    icon: Smile,
    question: "How often do you use emojis in your texts?",
    options: ["Every message", "A few when it fits", "Barely ever", "Only ironic ones"],
  },
  {
    icon: Mic,
    question: "Someone sends you a one-word reply. What do you do?",
    options: ["One-word right back", "Ask a question", "Leave on read", "Send voice note"],
  },
  {
    icon: Smartphone,
    question: "Your crush double-texts you. How do you feel?",
    options: ["Love it", "A little much but okay", "Respect the effort", "Depends on context"],
  },
  {
    icon: MessageCircle,
    question: "What's your go-to opener?",
    options: ["How's your day?", "React to story", "Meme/link", "Bold direct opener"],
  },
  {
    icon: Mic,
    question: "How do you close a convo you're done with?",
    options: ["Let it fade", "Talk later message", "Stop replying", "Send clear wrap-up"],
  },
];

const SAMPLE_SLOTS = 6;
const MAX_SCREENSHOTS = 5;

const normalizePreferredTone = (tone: unknown): UserStyleProfile["preferredTone"] => {
  switch (tone) {
    case "playful":
    case "chill":
    case "direct":
    case "sweet":
      return tone;
    case "casual":
      return "chill";
    case "warm":
      return "sweet";
    default:
      return "chill";
  }
};

const profileFromAnswers = (answers: number[]): UserStyleProfile => {
  // Q0 (reply speed) → responseSpeed; Q1 (emojis) → emojiUsage; Q2 (one-word reply) → averageLength
  // Q3 (crush double-texts) → flirtLevel; Q4 (go-to opener) → humorStyle; Q5 (closing) → preferredTone
  const emojiUsage = ["heavy", "moderate", "minimal", "none"][answers[1] ?? 1] as UserStyleProfile["emojiUsage"];
  const averageLength = ["short", "medium", "short", "long"][answers[2] ?? 1] as UserStyleProfile["averageLength"];
  const preferredTone = normalizePreferredTone(["chill", "sweet", "direct", "playful"][answers[5] ?? 1]);
  const responseSpeed = ["normal", "normal", "slow", "instant"][answers[0] ?? 1] as UserStyleProfile["responseSpeed"];
  const flirtLevel = ["bold", "moderate", "subtle", "moderate"][answers[3] ?? 1] as UserStyleProfile["flirtLevel"];
  const humorStyle = ["wholesome", "dry", "sarcastic", "playful"][answers[4] ?? 1] as UserStyleProfile["humorStyle"];

  return {
    emojiUsage,
    capitalization: "lowercase",
    punctuation: "minimal",
    averageLength,
    slangLevel: "casual",
    signaturePatterns: [],
    preferredTone,
    responseSpeed,
    flirtLevel,
    humorStyle,
    aiSummary: `you text ${preferredTone} with ${averageLength} messages and ${emojiUsage} emoji use`,
    rawSamples: [],
  };
};

type ExtractedProfileFields = Omit<UserStyleProfile, "responseSpeed" | "flirtLevel" | "humorStyle">;

const mapExtractionToProfile = (
  extraction: StyleExtractionResponse,
  sampleTexts: string[]
): ExtractedProfileFields => {
  const aiProfile: AIExtractedStyleProfile = extraction.profile;
  const patterns = [...(aiProfile.commonPhrases || []), ...(extraction.extractedPatterns || [])];

  return {
    emojiUsage:
      aiProfile.emojiFrequency === "heavy"
        ? "heavy"
        : aiProfile.emojiFrequency === "moderate"
          ? "moderate"
          : aiProfile.emojiFrequency === "light"
            ? "minimal"
            : "none",
    capitalization:
      aiProfile.capitalization === "always_lowercase"
        ? "lowercase"
        : aiProfile.capitalization === "proper_grammar"
          ? "normal"
          : "mixed",
    punctuation:
      aiProfile.punctuation === "standard"
        ? "full"
        : aiProfile.punctuation === "none"
          ? "none"
          : "minimal",
    averageLength: aiProfile.messageLengthTendency,
    slangLevel: aiProfile.commonPhrases.length > 3 ? "heavy-slang" : aiProfile.commonPhrases.length > 0 ? "casual" : "formal",
    signaturePatterns: [...new Set(patterns)].slice(0, 8),
    preferredTone: aiProfile.energyLevel === "hype" ? "playful" : aiProfile.energyLevel === "dry" ? "direct" : "chill",
    energy: aiProfile.energyLevel === "hype" ? "high" : aiProfile.energyLevel === "dry" ? "low" : "medium",
    aiSummary: extraction.summary,
    favoriteEmojis: (aiProfile.favoriteEmojis || []).slice(0, 8),
    rawSamples: sampleTexts.map((s) => s.trim()).filter(Boolean),
  };
};

const defaultProfile = profileFromAnswers([1, 1, 1, 1, 1, 1]);

const profileKey = (profile: UserStyleProfile): string =>
  JSON.stringify({
    emojiUsage: profile.emojiUsage,
    capitalization: profile.capitalization,
    punctuation: profile.punctuation,
    averageLength: profile.averageLength,
    slangLevel: profile.slangLevel,
    signaturePatterns: profile.signaturePatterns || [],
    preferredTone: profile.preferredTone,
    energy: profile.energy ?? null,
    responseSpeed: profile.responseSpeed ?? null,
    flirtLevel: profile.flirtLevel ?? null,
    humorStyle: profile.humorStyle ?? null,
    aiSummary: profile.aiSummary ?? null,
    favoriteEmojis: profile.favoriteEmojis || [],
    rawSamples: profile.rawSamples || [],
    learnedSamples: profile.learnedSamples || [],
    cadenceNotes: profile.cadenceNotes ?? null,
    sampleCount: profile.sampleCount ?? 0,
  });

const padSampleSeed = (rawSamples?: string[]): string[] => {
  const seed = (rawSamples || []).slice(0, SAMPLE_SLOTS);
  while (seed.length < SAMPLE_SLOTS) seed.push("");
  return seed;
};

const sampleTextsMatchSeed = (sampleTexts: string[], seed: string[]): boolean => {
  const seedTrimmed = padSampleSeed(seed).map((text) => text.trim());
  return sampleTexts.length === seedTrimmed.length && sampleTexts.every((text, index) => text.trim() === seedTrimmed[index]);
};

// Merge edited manual samples into the saved rawSamples list: edited slots replace the
// first six saved samples (deduped, order kept); untouched slots keep rawSamples as-is,
// and samples beyond the editable slots are preserved.
const mergeSampleTexts = (baseRawSamples: string[] | undefined, sampleTexts: string[], seed: string[]): string[] => {
  const base = baseRawSamples || [];
  if (sampleTextsMatchSeed(sampleTexts, seed)) return base;
  const merged: string[] = [];
  const seen = new Set<string>();
  const push = (value: string) => {
    const trimmed = value.trim();
    const key = trimmed.toLowerCase();
    if (!trimmed || seen.has(key)) return;
    seen.add(key);
    merged.push(trimmed);
  };
  sampleTexts.slice(0, SAMPLE_SLOTS).forEach(push);
  base.slice(SAMPLE_SLOTS).forEach(push);
  return merged;
};

const getFreshSamples = (samples: string[], seed: string[]): string[] =>
  samples
    .slice(0, SAMPLE_SLOTS)
    .map((text, i) => ({ text: text.trim(), seeded: (seed[i] || "").trim() }))
    .filter(({ text, seeded }) => text && text !== seeded)
    .map(({ text }) => text);

const toDataUrl = async (file: File): Promise<string> => (await optimizeImageFile(file)).preview;

const cardStyle: CSSProperties = {
  backgroundColor: "#FDFAF5",
  borderRadius: 12,
  boxShadow: "0 0 0 1px rgba(26,18,8,0.08), 0 1px 2px rgba(26,18,8,0.03)",
  padding: "10px 12px",
};

const cardTitleStyle: CSSProperties = {
  fontFamily: "'DM Sans', sans-serif",
  fontSize: 12.5,
  fontWeight: 600,
  color: "#1A1208",
};

const cardSubStyle: CSSProperties = {
  fontFamily: "'DM Sans', sans-serif",
  fontSize: 12,
  lineHeight: 1.4,
  color: "#6B5E52",
};

const selectClassName =
  "h-9 w-full min-w-0 rounded-[9px] border border-[rgba(26,18,8,0.12)] bg-white px-2 text-[12.5px] text-[#1A1208] outline-none transition-all duration-150 focus:border-[#A8401C] focus:ring-[2px] focus:ring-[#A8401C]/15";

export function MyVoiceScreen() {
  const navigate = useNavigate();
  const location = useLocation();
  const { toast } = useToast();
  const { userProfile, saveUserProfile, appSettings } = useAppContext();
  const normalizedUserProfile = useMemo(
    () => (userProfile ? { ...userProfile, preferredTone: normalizePreferredTone(userProfile.preferredTone) } : null),
    [userProfile]
  );

  const draftEditedRef = useRef(false);
  const samplesEditedRef = useRef(false);
  const initialSampleSeedRef = useRef<string[]>(padSampleSeed(normalizedUserProfile?.rawSamples));
  const analysisAbortRef = useRef<AbortController | null>(null);
  const quizReturnRef = useRef<"intro" | "result">("intro");
  const shotsProcessingRef = useRef(false);

  const [mode, setMode] = useState<"intro" | "quiz" | "result">(() => (normalizedUserProfile ? "result" : "intro"));
  const [currentQ, setCurrentQ] = useState(0);
  const [selectedOption, setSelectedOption] = useState<number | null>(null);
  const [answers, setAnswers] = useState<number[]>([]);
  const [dictatedAnswers, setDictatedAnswers] = useState<string[]>(() => Array(questions.length).fill(""));
  const [profileDraft, setProfileDraft] = useState<UserStyleProfile>(() => normalizedUserProfile || defaultProfile);
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(() =>
    normalizedUserProfile ? profileKey(normalizedUserProfile) : null
  );
  const [analysisResult, setAnalysisResult] = useState<StyleExtractionResponse | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [sampleTexts, setSampleTexts] = useState<string[]>(() => [...initialSampleSeedRef.current]);
  const [screenshots, setScreenshots] = useState<string[]>([]);
  const [analyzedShots, setAnalyzedShots] = useState<string[]>([]);
  const [processingShots, setProcessingShots] = useState(false);
  const [previewShot, setPreviewShot] = useState<number | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dictating, setDictating] = useState(false);
  const [showLearnedSamples, setShowLearnedSamples] = useState(false);
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    onConfirm: () => void;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return () => {
      analysisAbortRef.current?.abort(new Error("Analysis canceled."));
    };
  }, []);

  useEffect(() => {
    if (previewShot === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPreviewShot(null);
      } else if (event.key === "ArrowRight") {
        setPreviewShot((cur) => (cur === null ? cur : cur < screenshots.length - 1 ? cur + 1 : cur));
      } else if (event.key === "ArrowLeft") {
        setPreviewShot((cur) => (cur === null ? cur : cur > 0 ? cur - 1 : cur));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [previewShot, screenshots.length]);

  useEffect(() => {
    if (!normalizedUserProfile) return;
    if (!draftEditedRef.current) setProfileDraft(normalizedUserProfile);
    setSavedSnapshot((prev) => (prev === null ? profileKey(normalizedUserProfile) : prev));
    if (!samplesEditedRef.current) {
      const seed = padSampleSeed(normalizedUserProfile.rawSamples);
      initialSampleSeedRef.current = seed;
      setSampleTexts([...seed]);
    }
    setMode((prev) => (prev === "intro" ? "result" : prev));
  }, [normalizedUserProfile]);

  const question = questions[currentQ];
  const Icon = question.icon;
  const totalQuestions = questions.length;
  const isLast = currentQ === totalQuestions - 1;
  const dictatedText = dictatedAnswers[currentQ] || "";
  const hasAnswer = selectedOption !== null || dictatedText.trim().length > 0;

  const computedProfile = useMemo(() => {
    if (mode === "result") return profileDraft;
    return normalizedUserProfile || defaultProfile;
  }, [mode, profileDraft, normalizedUserProfile]);

  const profileDirty = mode === "result" && (savedSnapshot === null || profileKey(profileDraft) !== savedSnapshot);
  const samplesDirty = mode === "result" && !sampleTextsMatchSeed(sampleTexts, initialSampleSeedRef.current);
  const analyzedShotSet = useMemo(() => new Set(analyzedShots), [analyzedShots]);
  const pendingScreenshots = screenshots.filter((shot) => !analyzedShotSet.has(shot));
  const hasPendingScreenshots = pendingScreenshots.length > 0;
  const hasUnsavedEdits = profileDirty || samplesDirty;
  const hasUnsavedWork = hasUnsavedEdits || hasPendingScreenshots;

  const goBack = () => {
    if (location.key !== "default") navigate(-1);
    else navigate("/settings");
  };

  const buildQuizProfile = (nextAnswers: number[]): UserStyleProfile => {
    const mapped = profileFromAnswers(nextAnswers);
    const base = normalizedUserProfile || defaultProfile;
    const answered = (index: number) => typeof nextAnswers[index] === "number";
    return {
      ...base,
      ...(answered(1) ? { emojiUsage: mapped.emojiUsage } : {}),
      ...(answered(2) ? { averageLength: mapped.averageLength } : {}),
      ...(answered(5) ? { preferredTone: mapped.preferredTone } : {}),
      ...(answered(0) ? { responseSpeed: mapped.responseSpeed } : {}),
      ...(answered(3) ? { flirtLevel: mapped.flirtLevel } : {}),
      ...(answered(4) ? { humorStyle: mapped.humorStyle } : {}),
      aiSummary: normalizedUserProfile?.aiSummary || mapped.aiSummary,
      signaturePatterns: base.signaturePatterns || [],
      learnedSamples: base.learnedSamples,
      cadenceNotes: base.cadenceNotes,
      sampleCount: base.sampleCount,
      rawSamples: mergeSampleTexts(base.rawSamples, sampleTexts, initialSampleSeedRef.current),
    };
  };

  const startQuiz = (returnTo: "intro" | "result") => {
    analysisAbortRef.current?.abort(new Error("Analysis canceled."));
    quizReturnRef.current = returnTo;
    setCurrentQ(0);
    setSelectedOption(null);
    setAnswers([]);
    setDictatedAnswers(Array(questions.length).fill(""));
    setDictating(false);
    setAnalysisResult(null);
    setAnalysisError(null);
    setMode("quiz");
  };

  const requestRetake = () => {
    if (profileDirty) {
      setConfirmState({
        title: "Retake quiz?",
        message: "Your unsaved changes to My Voice will be lost.",
        confirmLabel: "Retake quiz",
        onConfirm: () => {
          setConfirmState(null);
          startQuiz("result");
        },
      });
      return;
    }
    startQuiz("result");
  };

  const requestBack = () => {
    if (hasUnsavedWork) {
      setConfirmState({
        title: "Leave without saving?",
        message:
          hasUnsavedEdits && hasPendingScreenshots
            ? "Your unsaved edits and uploaded screenshots will be discarded."
            : hasUnsavedEdits
              ? "Your edits to My Voice will be discarded."
              : "Your uploaded screenshots haven’t been analyzed and will be discarded.",
        confirmLabel: "Discard & leave",
        onConfirm: () => {
          setConfirmState(null);
          goBack();
        },
      });
      return;
    }
    goBack();
  };

  const handleNext = () => {
    const trimmedDictation = dictatedText.trim();
    if (selectedOption === null && !trimmedDictation) return;
    const nextAnswers = [...answers];
    if (selectedOption !== null) nextAnswers[currentQ] = selectedOption;
    else delete nextAnswers[currentQ];
    setAnswers(nextAnswers);
    setDictating(false);
    if (isLast) {
      setProfileDraft(buildQuizProfile(nextAnswers));
      draftEditedRef.current = true;
      setAnalysisResult(null);
      setAnalysisError(null);
      setMode("result");
    } else {
      setCurrentQ((prev) => prev + 1);
      setSelectedOption(nextAnswers[currentQ + 1] ?? null);
    }
  };

  const handleBack = () => {
    if (currentQ > 0) {
      const prevQ = currentQ - 1;
      setCurrentQ(prevQ);
      setSelectedOption(answers[prevQ] ?? null);
      setDictating(false);
      return;
    }
    setConfirmState({
      title: "Exit quiz?",
      message: "Your progress won't be saved.",
      confirmLabel: "Exit quiz",
      onConfirm: () => {
        setConfirmState(null);
        analysisAbortRef.current?.abort(new Error("Analysis canceled."));
        setDictating(false);
        setCurrentQ(0);
        setSelectedOption(null);
        setAnswers([]);
        setDictatedAnswers(Array(questions.length).fill(""));
        setMode(quizReturnRef.current);
      },
    });
  };

  const handleFileUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    if (shotsProcessingRef.current) return;
    const allFiles = Array.from(files);
    const remaining = Math.max(0, MAX_SCREENSHOTS - screenshots.length);
    if (remaining === 0) {
      toast("Maximum 5 screenshots reached", "info");
      return;
    }
    const selected = allFiles.slice(0, remaining);
    const extra = allFiles.length - selected.length;
    shotsProcessingRef.current = true;
    setProcessingShots(true);
    try {
      const results = await Promise.allSettled(selected.map((file) => toDataUrl(file)));
      const encoded = results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
      const failed = results.length - encoded.length;
      if (encoded.length > 0) {
        setScreenshots((prev) => [...prev, ...encoded].slice(0, MAX_SCREENSHOTS));
      }
      if (encoded.length === 0) {
        toast(
          selected.length === 1
            ? "Couldn’t process that screenshot. Try another image."
            : "Couldn’t process those screenshots. Try different images.",
          "error"
        );
        return;
      }
      const added = encoded.length;
      const notes: string[] = [];
      if (failed > 0) notes.push(`${failed} failed`);
      if (extra > 0) notes.push("max 5");
      toast(
        `Added ${added} screenshot${added === 1 ? "" : "s"}${notes.length ? ` · ${notes.join(" · ")}` : ""}`,
        failed > 0 ? "info" : "success"
      );
    } catch {
      toast("Could not process screenshot", "error");
    } finally {
      shotsProcessingRef.current = false;
      setProcessingShots(false);
    }
  };

  const removeScreenshot = (index: number) => {
    setScreenshots((prev) => prev.filter((_, i) => i !== index));
    setPreviewShot((cur) => {
      if (cur === null) return null;
      if (cur === index) return null;
      if (cur > index) return cur - 1;
      return cur;
    });
  };

  const freshQuizSamples = getFreshSamples(sampleTexts, initialSampleSeedRef.current);
  const dictatedQuizSamples = dictatedAnswers.map((text) => text.trim()).filter(Boolean);
  const canAnalyzeInQuiz = screenshots.length > 0 || freshQuizSamples.length > 0 || dictatedQuizSamples.length > 0;
  const canAnalyze =
    mode === "quiz"
      ? canAnalyzeInQuiz
      : screenshots.length > 0 || sampleTexts.some((text) => text.trim().length > 0);

  const analyzeWithAI = async () => {
    if (isAnalyzing) return;
    const inQuiz = mode === "quiz";
    const cleanSamples = inQuiz
      ? [...new Set([...freshQuizSamples, ...dictatedQuizSamples])]
      : [...new Set(sampleTexts.map((text) => text.trim()).filter(Boolean))];
    setDictating(false);
    if (cleanSamples.length === 0 && screenshots.length === 0) {
      setAnalysisError("Add a text sample or screenshot first.");
      return;
    }
    const controller = new AbortController();
    analysisAbortRef.current = controller;
    const timeoutId = window.setTimeout(
      () => controller.abort(new Error("Analysis timed out. Check your connection and try again.")),
      45000
    );
    setIsAnalyzing(true);
    setAnalysisError(null);
    try {
      const result = await extractUserStyle({
        screenshots: screenshots.length ? screenshots : undefined,
        sampleTexts: cleanSamples.length ? cleanSamples : undefined,
        signal: controller.signal,
      });
      if (!result?.profile) throw new Error("Couldn’t read your texting style from that. Try another sample.");
      if (typeof result.confidence === "number" && result.confidence <= 0) {
        throw new Error("Couldn’t read enough style from those samples. Try adding more.");
      }
      setAnalysisResult(result);
      setAnalyzedShots(screenshots);
      const extracted = mapExtractionToProfile(result, cleanSamples);
      const base = profileDraft;
      const mergedRawSamples = inQuiz
        ? mergeSampleTexts(base.rawSamples, sampleTexts, initialSampleSeedRef.current)
        : extracted.rawSamples && extracted.rawSamples.length > 0
          ? extracted.rawSamples
          : base.rawSamples || [];
      setProfileDraft({
        ...base,
        ...extracted,
        rawSamples: mergedRawSamples,
        learnedSamples: base.learnedSamples,
        cadenceNotes: base.cadenceNotes,
        sampleCount: base.sampleCount,
      });
      draftEditedRef.current = true;
      setMode("result");
      toast("Analysis applied — save to keep it", "success");
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : controller.signal.aborted
            ? "Analysis canceled."
            : "Couldn’t analyze your texts. Try again.";
      setAnalysisError(message === "Analysis canceled." ? null : message);
    } finally {
      window.clearTimeout(timeoutId);
      if (analysisAbortRef.current === controller) analysisAbortRef.current = null;
      setIsAnalyzing(false);
    }
  };

  const cancelAnalysis = () => {
    analysisAbortRef.current?.abort(new Error("Analysis canceled."));
  };

  const handleSave = async () => {
    if (saving || !hasUnsavedEdits) return;
    const mergedSamples = mergeSampleTexts(profileDraft.rawSamples, sampleTexts, initialSampleSeedRef.current);
    const nextProfile: UserStyleProfile = { ...profileDraft, rawSamples: mergedSamples };
    setSaving(true);
    try {
      await saveUserProfile(nextProfile);
      const nextSeed = padSampleSeed(mergedSamples);
      initialSampleSeedRef.current = nextSeed;
      draftEditedRef.current = false;
      samplesEditedRef.current = false;
      setProfileDraft(nextProfile);
      setSampleTexts([...nextSeed]);
      setSavedSnapshot(profileKey(nextProfile));
      setScreenshots([]);
      setAnalyzedShots([]);
      setPreviewShot(null);
      toast("Voice profile saved", "success");
      goBack();
    } catch (error) {
      const raw = error instanceof Error ? error.message : "";
      const message =
        raw === "account_changed"
          ? "Your session changed. Sign in again to save."
          : raw || "Could not save profile";
      toast(message, "error");
    } finally {
      setSaving(false);
    }
  };

  const updateProfile = (patch: Partial<UserStyleProfile>) => {
    draftEditedRef.current = true;
    setProfileDraft((prev) => ({ ...prev, ...patch }));
  };

  const deleteLearnedSample = (index: number) => {
    draftEditedRef.current = true;
    setProfileDraft((prev) => {
      const learned = prev.learnedSamples || [];
      const remaining = learned.filter((_, i) => i !== index);
      if (remaining.length === 0) {
        return {
          ...prev,
          learnedSamples: remaining,
          sampleCount: 0,
          cadenceNotes: undefined,
        };
      }
      return {
        ...prev,
        learnedSamples: remaining,
        sampleCount: Math.max(remaining.length, (prev.sampleCount ?? learned.length) - 1),
      };
    });
  };

  const confirmModal = confirmState ? (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="myvoice-confirm-title"
      className="fixed inset-0 z-[200] flex items-center justify-center px-6"
      style={{ backgroundColor: "rgba(26,18,8,0.38)", backdropFilter: "blur(2px)" }}
      onClick={() => setConfirmState(null)}
    >
      <div
        className="w-full max-w-[332px]"
        style={{
          backgroundColor: "#FDFAF5",
          borderRadius: 16,
          padding: 20,
          border: "1px solid rgba(26,18,8,0.09)",
          boxShadow: "0 12px 36px rgba(26,18,8,0.2)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <h2
          id="myvoice-confirm-title"
          style={{
            fontFamily: "'Cormorant Garamond', Georgia, serif",
            fontSize: 24,
            fontWeight: 700,
            lineHeight: 1.1,
            letterSpacing: "-0.01em",
            color: "#1A1208",
          }}
        >
          {confirmState.title}
        </h2>
        <p
          style={{
            fontFamily: "'DM Sans', sans-serif",
            fontSize: 13,
            color: "rgba(26,18,8,0.6)",
            lineHeight: 1.5,
            marginTop: 8,
          }}
        >
          {confirmState.message}
        </p>
        <div className="mt-5 flex gap-2">
          <button
            type="button"
            onClick={() => setConfirmState(null)}
            className="cursor-pointer flex-1 fade-press"
            style={{
              height: 44,
              borderRadius: 12,
              border: "1px solid #E8E0D4",
              backgroundColor: "#FDFAF5",
              color: "#1A1208",
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 14,
              fontWeight: 500,
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={confirmState.onConfirm}
            className="cursor-pointer flex-1 fade-press"
            style={{
              height: 44,
              borderRadius: 12,
              border: "none",
              backgroundColor: "#C8522A",
              color: "#FFFFFF",
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 14,
              fontWeight: 600,
            }}
          >
            {confirmState.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  ) : null;

  if (mode === "intro") {
    return (
      <div
        className="relative min-h-screen flex flex-col justify-center items-center px-5 pb-[calc(84px+env(safe-area-inset-bottom))]"
        style={{ backgroundColor: "#F5EFE6", paddingTop: "max(16px, env(safe-area-inset-top))" }}
      >
        <GrainOverlay />
        <div className="relative z-10 w-full max-w-[430px] mx-auto text-center flex flex-col items-center">
          <div className="flex items-center justify-center mb-5" style={{ width: 60, height: 60, borderRadius: 30, backgroundColor: "#F5E8E0" }}>
            <Sparkles size={28} color="#C8522A" strokeWidth={1.5} />
          </div>
          <h1 style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 32, fontWeight: 700, color: "#1A1208", lineHeight: 1.1, marginBottom: 10 }}>
            Find Your Voice
          </h1>
          <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 15, color: "rgba(26,18,8,0.6)", lineHeight: 1.5, marginBottom: 24, maxWidth: 280 }}>
            Take a quick 6-question quiz so Kai matches how you actually text.
          </p>
          <button
            onClick={() => startQuiz("intro")}
            className="hover-scale fade-press w-full cursor-pointer"
            style={{
              backgroundColor: "#C8522A",
              color: "#FFFFFF",
              borderRadius: 100,
              padding: "14px 20px",
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 16,
              fontWeight: 600,
              border: "none",
              boxShadow: "0 4px 14px rgba(200,82,42,0.25)",
            }}
          >
            Start Quiz
          </button>
          <button
            onClick={goBack}
            className="mt-4 fade-press cursor-pointer flex items-center justify-center gap-2"
            style={{
              backgroundColor: "#FDFAF5",
              color: "rgba(26,18,8,0.6)",
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 14,
              border: "1px solid #E8E0D4",
              borderRadius: 999,
              padding: "10px 18px",
              fontWeight: 500,
            }}
          >
            Skip for now
          </button>
          <div className="mt-6 flex flex-col items-center gap-2">
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.35)" }}>
              You can always redo this later
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (mode === "quiz") {
    return (
      <div className="relative min-h-screen flex flex-col pb-[calc(84px+env(safe-area-inset-bottom))]" style={{ backgroundColor: "#F5EFE6" }}>
        <GrainOverlay />
        <div
          className="relative z-10 flex flex-col flex-1 max-w-[430px] mx-auto w-full px-5"
          style={{ paddingTop: "max(16px, env(safe-area-inset-top))" }}
        >
          <div className="relative flex items-center justify-center w-full min-h-[44px]">
            <button
              onClick={handleBack}
              className="absolute left-0 cursor-pointer flex items-center justify-center hover-scale fade-press"
              style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: "#FDFAF5", border: "1px solid #E8E0D4", zIndex: 10 }}
              title="Back"
              aria-label="Back"
            >
              <ChevronLeft size={22} color="#1A1208" />
            </button>
            <div className="flex items-center justify-center gap-2">
              {Array.from({ length: totalQuestions }).map((_, i) => (
                <div
                  key={i}
                  style={{
                    width: 16,
                    height: 8,
                    borderRadius: 999,
                    backgroundColor: i <= currentQ ? "#C8522A" : "rgba(26,18,8,0.12)",
                    opacity: i <= currentQ ? 1 : 0.45,
                    transition: "all 0.3s ease",
                  }}
                />
              ))}
            </div>
          </div>

          <AnimatePresence mode="wait">
            <motion.div
              key={currentQ}
              initial={{ opacity: 0, y: 15 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -15 }}
              transition={{ duration: 0.3, ease: "easeOut" }}
              className="flex-1 flex flex-col items-center justify-center w-full"
            >
              <div
                className="flex items-center justify-center"
                style={{ width: 48, height: 48, borderRadius: "50%", backgroundColor: "#F5E8E0" }}
              >
                <Icon size={24} strokeWidth={1.8} color="#C8522A" />
              </div>
              <p
                className="mt-5 text-center"
                style={{
                  fontFamily: "'Cormorant Garamond', serif",
                  fontSize: 26,
                  fontWeight: 700,
                  color: "#1A1208",
                  lineHeight: 1.3,
                  maxWidth: 300,
                }}
              >
                {question.question}
              </p>
              <div className="w-full mt-6 flex flex-col gap-2">
                {question.options.map((option, i) => (
                  <button
                    key={i}
                    onClick={() => setSelectedOption(i)}
                    aria-pressed={selectedOption === i}
                    className="cursor-pointer hover-scale fade-press"
                    style={{
                      minHeight: 48,
                      borderRadius: 16,
                      backgroundColor: selectedOption === i ? "rgba(200,82,42,0.08)" : "#FDFAF5",
                      border: selectedOption === i ? "2px solid #C8522A" : "1px solid #E8E0D4",
                      color: selectedOption === i ? "#C8522A" : "#1A1208",
                      fontFamily: "'DM Sans', sans-serif",
                      fontSize: 15,
                      fontWeight: selectedOption === i ? 600 : 500,
                      textAlign: "center",
                      padding: "12px 16px",
                      transition: "all 0.2s ease",
                    }}
                  >
                    {option}
                  </button>
                ))}

                {dictating ? (
                  <div className="mt-2 p-3" style={{ backgroundColor: "#FDFAF5", borderRadius: 16, border: "1px solid #E8E0D4" }}>
                    <VoiceRecorder
                      mode="myvoice"
                      onCancel={() => setDictating(false)}
                      onTranscriptionComplete={(result) => {
                        const text = (result.cleanedTranscript || result.transcript || "").trim();
                        setDictating(false);
                        if (!text) {
                          toast("Didn't catch any words. Try again.", "error");
                          return;
                        }
                        setDictatedAnswers((prev) => prev.map((value, i) => (i === currentQ ? text : value)));
                        toast(`Dictation added to answer ${currentQ + 1} of ${totalQuestions}`, "success");
                      }}
                    />
                  </div>
                ) : (
                  <button
                    onClick={() => setDictating(true)}
                    className="cursor-pointer flex items-center justify-center gap-2"
                    style={{
                      minHeight: 44,
                      borderRadius: 16,
                      backgroundColor: "transparent",
                      border: "1px dashed rgba(200,82,42,0.4)",
                      color: "#C8522A",
                      fontFamily: "'DM Sans', sans-serif",
                      fontSize: 13,
                      fontWeight: 500,
                    }}
                  >
                    <Mic size={14} />
                    Dictate your answer
                  </button>
                )}

                {dictatedText && (
                  <p className="mt-1 text-center" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontStyle: "italic", color: "#6B5E52" }}>
                    "{dictatedText}"
                  </p>
                )}
              </div>
            </motion.div>
          </AnimatePresence>

          <div>
            <button
              onClick={handleNext}
              disabled={!hasAnswer}
              className="fade-press cursor-pointer"
              style={{
                width: "100%",
                height: 52,
                borderRadius: 100,
                backgroundColor: hasAnswer ? "#C8522A" : "rgba(26, 18, 8, 0.06)",
                color: hasAnswer ? "#FFFFFF" : "rgba(26, 18, 8, 0.3)",
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 15,
                fontWeight: 600,
                border: "none",
                pointerEvents: hasAnswer ? "auto" : "none",
                cursor: hasAnswer ? "pointer" : "default",
                opacity: hasAnswer ? 1 : 0.5,
                transition: "all 0.3s cubic-bezier(0.4, 0, 0.2, 1)",
                transform: hasAnswer ? "scale(1)" : "scale(0.98)",
                boxShadow: hasAnswer ? "0 4px 14px rgba(200,82,42,0.25)" : "none",
              }}
            >
              {isLast ? "Finish →" : "Next →"}
            </button>
            {analysisError && (
              <p
                role="alert"
                className="mt-3 text-center"
                style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "#A8401C", lineHeight: 1.4 }}
              >
                {analysisError}
              </p>
            )}
            {canAnalyzeInQuiz ? (
              <>
                <button
                  type="button"
                  onClick={() => void analyzeWithAI()}
                  disabled={isAnalyzing}
                  className="cursor-pointer fade-press flex items-center justify-center gap-2"
                  style={{
                    width: "100%",
                    marginTop: 12,
                    backgroundColor: "#F5E8E0",
                    border: "1px solid #E8E0D4",
                    borderRadius: 100,
                    color: "#C8522A",
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 14,
                    fontWeight: 600,
                    minHeight: 52,
                    padding: "10px 16px",
                    opacity: isAnalyzing ? 0.8 : 1,
                    cursor: isAnalyzing ? "default" : "pointer",
                  }}
                >
                  {isAnalyzing ? (
                    <Loader2 size={16} color="#C8522A" className="animate-spin" />
                  ) : (
                    <Sparkles size={16} color="#C8522A" />
                  )}
                  {isAnalyzing ? "Analyzing your texts…" : "Let AI analyze my texts instead"}
                </button>
                {isAnalyzing && (
                  <button
                    type="button"
                    onClick={cancelAnalysis}
                    className="cursor-pointer"
                    style={{
                      width: "100%",
                      marginTop: 6,
                      minHeight: 44,
                      border: "none",
                      background: "none",
                      color: "#6B5E52",
                      fontFamily: "'DM Sans', sans-serif",
                      fontSize: 13,
                      fontWeight: 500,
                    }}
                  >
                    Cancel analysis
                  </button>
                )}
              </>
            ) : (
              <button
                type="button"
                onClick={() => {
                  const nextAnswers = [...answers];
                  if (selectedOption !== null) nextAnswers[currentQ] = selectedOption;
                  else delete nextAnswers[currentQ];
                  setDictating(false);
                  setProfileDraft(buildQuizProfile(nextAnswers));
                  draftEditedRef.current = true;
                  setAnalysisError(null);
                  setMode("result");
                }}
                className="cursor-pointer fade-press flex items-center justify-center gap-2"
                style={{
                  width: "100%",
                  marginTop: 12,
                  backgroundColor: "#F5E8E0",
                  border: "1px solid #E8E0D4",
                  borderRadius: 100,
                  color: "#C8522A",
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 14,
                  fontWeight: 600,
                  minHeight: 52,
                  padding: "10px 16px",
                }}
              >
                Finish with quiz defaults
              </button>
            )}
          </div>
        </div>
        {confirmModal}
      </div>
    );
  }

  const learnedSamples = computedProfile.learnedSamples || [];
  const sampleCount = computedProfile.sampleCount ?? learnedSamples.length;
  const autoLearnOn = appSettings.autoLearnVoice;
  const hasCadence = Boolean(computedProfile.cadenceNotes) && sampleCount > 0;
  const favoriteEmojis = computedProfile.favoriteEmojis || [];
  const signaturePatterns = computedProfile.signaturePatterns || [];
  const hasTraitsCard = favoriteEmojis.length > 0 || signaturePatterns.length > 0;

  const learnedSummary =
    sampleCount > 0
      ? `${sampleCount} message${sampleCount === 1 ? "" : "s"} from screenshots and confirmed edits · Auto-learn ${autoLearnOn ? "on" : "off"}`
      : autoLearnOn
        ? "Auto-learn is on — screenshots you share in chats will show up here."
        : "Auto-learn is off — turn it on in Settings to learn from chat screenshots.";

  const tuneFields: Array<{
    key: string;
    label: string;
    value: string;
    onChange: (value: string) => void;
    options: Array<[string, string]>;
  }> = [
    {
      key: "emoji",
      label: "Emoji use",
      value: computedProfile.emojiUsage,
      onChange: (value) => updateProfile({ emojiUsage: value as UserStyleProfile["emojiUsage"] }),
      options: [
        ["none", "None"],
        ["minimal", "Minimal"],
        ["moderate", "Moderate"],
        ["heavy", "Heavy"],
      ],
    },
    {
      key: "length",
      label: "Message length",
      value: computedProfile.averageLength,
      onChange: (value) => updateProfile({ averageLength: value as UserStyleProfile["averageLength"] }),
      options: [
        ["short", "Short"],
        ["medium", "Medium"],
        ["long", "Long"],
      ],
    },
    {
      key: "tone",
      label: "Tone",
      value: computedProfile.preferredTone,
      onChange: (value) => updateProfile({ preferredTone: value as UserStyleProfile["preferredTone"] }),
      options: [
        ["chill", "Chill"],
        ["playful", "Playful"],
        ["direct", "Direct"],
        ["sweet", "Sweet"],
      ],
    },
    {
      key: "speed",
      label: "Reply speed",
      value: computedProfile.responseSpeed || "normal",
      onChange: (value) => updateProfile({ responseSpeed: value as UserStyleProfile["responseSpeed"] }),
      options: [
        ["slow", "Slow"],
        ["normal", "Normal"],
        ["instant", "Instant"],
      ],
    },
    {
      key: "flirt",
      label: "Flirt level",
      value: computedProfile.flirtLevel || "subtle",
      onChange: (value) => updateProfile({ flirtLevel: value as UserStyleProfile["flirtLevel"] }),
      options: [
        ["none", "None"],
        ["subtle", "Subtle"],
        ["moderate", "Moderate"],
        ["bold", "Bold"],
      ],
    },
    {
      key: "humor",
      label: "Humor",
      value: computedProfile.humorStyle || "playful",
      onChange: (value) => updateProfile({ humorStyle: value as UserStyleProfile["humorStyle"] }),
      options: [
        ["dry", "Dry"],
        ["playful", "Playful"],
        ["sarcastic", "Sarcastic"],
        ["wholesome", "Wholesome"],
      ],
    },
    {
      key: "energy",
      label: "Energy",
      value: computedProfile.energy || "medium",
      onChange: (value) => updateProfile({ energy: value as UserStyleProfile["energy"] }),
      options: [
        ["low", "Low"],
        ["medium", "Medium"],
        ["high", "High"],
      ],
    },
  ];

  const saveStatus = saving
    ? "Saving…"
    : hasUnsavedEdits
      ? "Unsaved changes"
      : isAnalyzing
        ? "Analyzing samples…"
        : hasPendingScreenshots
          ? "Screenshots not applied yet"
          : "All changes saved";
  const saveHint = saving
    ? undefined
    : hasPendingScreenshots
      ? hasUnsavedEdits
        ? `${pendingScreenshots.length} screenshot${pendingScreenshots.length === 1 ? "" : "s"} still need${pendingScreenshots.length === 1 ? "s" : ""} AI analysis`
        : "Use AI analysis to apply them"
      : undefined;

  return (
    <div
      className="relative min-h-screen"
      style={{ backgroundColor: "#F5EFE6", paddingBottom: "calc(16px + env(safe-area-inset-bottom))" }}
    >
      <GrainOverlay />
      <div
        className="relative z-10 px-3 max-w-[440px] mx-auto"
        style={{ paddingTop: "max(10px, env(safe-area-inset-top))" }}
      >
        <header className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={requestBack}
            className="cursor-pointer flex items-center justify-center shrink-0 transition-transform active:scale-95"
            style={{
              width: 34,
              height: 34,
              borderRadius: 17,
              backgroundColor: "#FDFAF5",
              border: "none",
              boxShadow: "0 0 0 1px rgba(26,18,8,0.09)",
            }}
            aria-label="Back"
            title="Back"
          >
            <ChevronLeft size={18} color="#1A1208" />
          </button>
          <div className="flex-1 min-w-0">
            <h1
              style={{
                fontFamily: "'Cormorant Garamond', Georgia, serif",
                fontSize: 25,
                fontWeight: 700,
                lineHeight: 1.05,
                color: "#1A1208",
                letterSpacing: "-0.02em",
              }}
            >
              My Voice
            </h1>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#6B5E52", marginTop: 1 }}>
              Your texting style
            </p>
          </div>
          <button
            type="button"
            onClick={requestRetake}
            className="shrink-0 cursor-pointer px-2 h-8 rounded-lg hover:bg-black/5"
            style={{
              border: "none",
              background: "none",
              color: "#6B5E52",
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 12,
              fontWeight: 600,
            }}
          >
            Retake quiz
          </button>
        </header>

        {computedProfile.aiSummary && <div
          className="mt-3"
          style={{
            backgroundColor: "#F5E8E0",
            borderRadius: 12,
            padding: "11px 13px",
            boxShadow: "0 0 0 1px rgba(168,64,28,0.12)",
          }}
        >
          <p
            className="text-center"
            style={{
              fontFamily: "'Cormorant Garamond', Georgia, serif",
              fontSize: 16.5,
              fontStyle: "italic",
              color: "#1A1208",
              lineHeight: 1.42,
              margin: 0,
            }}
          >
            {computedProfile.aiSummary}
          </p>
          {analysisResult && typeof analysisResult.confidence === "number" && Number.isFinite(analysisResult.confidence) && (
            <div className="mt-2 flex items-center justify-center gap-1.5">
              <Sparkles size={12} color="#A8401C" />
              <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 10.5, color: "#A8401C" }}>
                AI confidence {Math.round(analysisResult.confidence)}%
              </span>
            </div>
          )}
        </div>}

        <div className="mt-3" style={cardStyle}>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p style={cardTitleStyle}>Learned from your chats</p>
              <p style={{ ...cardSubStyle, marginTop: 2 }}>{learnedSummary}</p>
            </div>
            {learnedSamples.length > 0 && (
              <button
                type="button"
                onClick={() => setShowLearnedSamples((value) => !value)}
                aria-expanded={showLearnedSamples}
                className="shrink-0 cursor-pointer fade-press"
                style={{
                  minHeight: 40,
                  padding: "0 6px",
                  margin: "-8px -6px 0 0",
                  border: "none",
                  background: "none",
                  color: "#C8522A",
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 12.5,
                  fontWeight: 600,
                }}
              >
                {showLearnedSamples ? "Hide" : "Show"}
              </button>
            )}
          </div>
          {showLearnedSamples && learnedSamples.length > 0 && (
            <div className="mt-2.5 flex flex-col gap-1.5">
              {learnedSamples.map((sample, idx) => (
                <div
                  key={`${idx}-${sample}`}
                  className="flex items-start gap-2"
                  style={{ backgroundColor: "#F5EFE6", borderRadius: 10, padding: "8px 8px 8px 10px" }}
                >
                  <p
                    className="flex-1 min-w-0"
                    style={{
                      fontFamily: "'DM Sans', sans-serif",
                      fontSize: 12.5,
                      color: "#1A1208",
                      lineHeight: 1.45,
                      wordBreak: "break-word",
                    }}
                  >
                    {sample}
                  </p>
                  <button
                    type="button"
                    onClick={() => deleteLearnedSample(idx)}
                    aria-label={`Delete learned sample ${idx + 1}`}
                    title="Delete sample"
                    className="cursor-pointer flex items-center justify-center shrink-0"
                    style={{
                      width: 44,
                      height: 44,
                      margin: "-10px -8px -10px 0",
                      border: "none",
                      background: "none",
                    }}
                  >
                    <Trash2 size={14} color="rgba(26,18,8,0.5)" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {hasCadence && (
          <div className="mt-3" style={cardStyle}>
            <p style={cardTitleStyle}>Your texting cadence</p>
            <p
              style={{
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 13,
                color: "#1A1208",
                lineHeight: 1.55,
                marginTop: 4,
              }}
            >
              {computedProfile.cadenceNotes}
            </p>
          </div>
        )}

        <div className="mt-3" style={cardStyle}>
          <p style={cardTitleStyle}>Fine-tune profile</p>
          <div className="mt-2.5 grid grid-cols-2 gap-x-2 gap-y-2.5">
            {tuneFields.map((field) => (
              <label key={field.key} className="block min-w-0">
                <span
                  className="block mb-1"
                  style={{
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 12,
                    fontWeight: 600,
                    color: "rgba(26,18,8,0.62)",
                  }}
                >
                  {field.label}
                </span>
                <select
                  value={field.value}
                  onChange={(e) => field.onChange(e.target.value)}
                  className={selectClassName}
                  style={{ fontFamily: "'DM Sans', sans-serif" }}
                >
                  {field.options.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        </div>

        {hasTraitsCard && (
          <div className="mt-3" style={cardStyle}>
            {favoriteEmojis.length > 0 && (
              <div>
                <p style={cardTitleStyle}>Favorite emojis</p>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {favoriteEmojis.map((emoji, i) => (
                    <span
                      key={i}
                      className="flex items-center justify-center"
                      style={{
                        width: 34,
                        height: 34,
                        fontSize: 19,
                        borderRadius: 10,
                        backgroundColor: "#F5EFE6",
                      }}
                    >
                      {emoji}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {signaturePatterns.length > 0 && (
              <div className={favoriteEmojis.length > 0 ? "mt-3 pt-3" : undefined} style={favoriteEmojis.length > 0 ? { borderTop: "1px solid rgba(26,18,8,0.07)" } : undefined}>
                <p style={cardTitleStyle}>Signature patterns</p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {signaturePatterns.map((pattern, i) => (
                    <span
                      key={`${pattern}-${i}`}
                      style={{
                        borderRadius: 999,
                        padding: "4px 10px",
                        fontFamily: "'DM Sans', sans-serif",
                        fontSize: 12,
                        fontWeight: 500,
                        color: "#A8401C",
                        backgroundColor: "#F5E8E0",
                      }}
                    >
                      {pattern}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <div className="mt-3" style={cardStyle}>
          <p style={cardTitleStyle}>Refine with AI</p>
          <p style={{ ...cardSubStyle, marginTop: 2 }}>
            Add real texts or chat screenshots, then run analysis.
          </p>

          <div className="mt-3 space-y-2.5">
            {sampleTexts.map((sample, idx) => (
              <div key={idx}>
                <label
                  htmlFor={`myvoice-sample-${idx}`}
                  className="block mb-1"
                  style={{
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 12,
                    fontWeight: 600,
                    color: "rgba(26,18,8,0.62)",
                  }}
                >
                  Text sample {idx + 1}
                </label>
                <textarea
                  id={`myvoice-sample-${idx}`}
                  value={sample}
                  onChange={(e) => {
                    samplesEditedRef.current = true;
                    const value = e.target.value;
                    setSampleTexts((prev) => prev.map((item, i) => (i === idx ? value : item)));
                  }}
                  placeholder="Paste a message you’ve sent…"
                  rows={2}
                  className="w-full min-h-[56px] rounded-xl border border-[#E8E0D4] bg-white p-2.5 text-[13px] leading-relaxed text-[#1A1208] outline-none resize-y transition-all duration-200 placeholder:text-[rgba(26,18,8,0.35)] focus:border-[#C8522A] focus:ring-[3px] focus:ring-[#C8522A]/15"
                  style={{ fontFamily: "'DM Sans', sans-serif" }}
                />
              </div>
            ))}
          </div>

          <div className="mt-4">
            <div className="flex items-baseline justify-between gap-2 mb-2">
              <p style={{ ...cardTitleStyle, fontSize: 12.5 }}>Chat screenshots</p>
              <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: "#6B5E52" }}>
                {screenshots.length}/{MAX_SCREENSHOTS}
              </span>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              style={{ display: "none" }}
              onChange={(e) => {
                const input = e.currentTarget;
                const files = input.files;
                void handleFileUpload(files).finally(() => {
                  input.value = "";
                });
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={processingShots}
              className="w-full cursor-pointer fade-press flex items-center justify-center gap-2"
              style={{
                height: 44,
                borderRadius: 12,
                border: "1px dashed rgba(26,18,8,0.18)",
                backgroundColor: "#F5EFE6",
                color: "#1A1208",
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 13,
                fontWeight: 600,
                opacity: processingShots ? 0.7 : 1,
                cursor: processingShots ? "default" : "pointer",
              }}
            >
              {processingShots ? (
                <Loader2 size={15} color="#C8522A" className="animate-spin" />
              ) : (
                <ImageIcon size={15} color="#C8522A" />
              )}
              {processingShots ? "Processing screenshots…" : "Add chat screenshots"}
            </button>

            {screenshots.length > 0 && (
              <div className="mt-2.5 grid grid-cols-2 gap-2.5">
                {screenshots.map((img, idx) => (
                  <div
                    key={idx}
                    className="overflow-hidden"
                    style={{ borderRadius: 12, border: "1px solid #E8E0D4", backgroundColor: "#F5EFE6" }}
                  >
                    <button
                      type="button"
                      onClick={() => setPreviewShot(idx)}
                      aria-label={`Preview uploaded screenshot ${idx + 1}`}
                      style={{ display: "block", width: "100%", padding: 0, border: "none", background: "none", cursor: "zoom-in" }}
                    >
                      <img
                        src={img}
                        alt={`Uploaded screenshot ${idx + 1}`}
                        style={{ display: "block", width: "100%", aspectRatio: "3 / 4", objectFit: "cover" }}
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeScreenshot(idx)}
                      aria-label={`Remove uploaded screenshot ${idx + 1}`}
                      className="w-full cursor-pointer flex items-center justify-center gap-1.5 transition-colors hover:bg-[#FBECE6]"
                      style={{
                        height: 44,
                        border: "none",
                        borderTop: "1px solid rgba(26,18,8,0.08)",
                        backgroundColor: "#FDFAF5",
                        color: "#A8401C",
                        fontFamily: "'DM Sans', sans-serif",
                        fontSize: 12.5,
                        fontWeight: 600,
                      }}
                    >
                      <Trash2 size={13} /> Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {analysisError && (
            <p
              role="alert"
              style={{
                marginTop: 10,
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 12.5,
                color: "#A8401C",
                lineHeight: 1.4,
              }}
            >
              {analysisError}
            </p>
          )}

          <button
            type="button"
            onClick={() => void analyzeWithAI()}
            disabled={!canAnalyze || isAnalyzing}
            style={{
              width: "100%",
              marginTop: 10,
              height: 40,
              borderRadius: 10,
              border: "none",
              backgroundColor: !canAnalyze ? "#E8E0D4" : "#1A1208",
              color: !canAnalyze ? "rgba(26,18,8,0.35)" : "#FFFFFF",
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 13.5,
              fontWeight: 600,
              cursor: !canAnalyze || isAnalyzing ? "not-allowed" : "pointer",
              opacity: isAnalyzing ? 0.8 : 1,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 7,
            }}
          >
            {isAnalyzing && <Loader2 size={15} color="#FFFFFF" className="animate-spin" />}
            {isAnalyzing ? "Analyzing your texts…" : "Analyze my real texts"}
          </button>
          {isAnalyzing && (
            <button
              type="button"
              onClick={cancelAnalysis}
              className="cursor-pointer"
              style={{
                width: "100%",
                marginTop: 4,
                height: 36,
                border: "none",
                background: "none",
                color: "#6B5E52",
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 12.5,
                fontWeight: 500,
              }}
            >
              Cancel analysis
            </button>
          )}
        </div>

        <div
          className="mt-3 flex items-center justify-between gap-2.5"
          style={{
            backgroundColor: "#FDFAF5",
            borderRadius: 12,
            boxShadow: "0 0 0 1px rgba(26,18,8,0.08), 0 1px 2px rgba(26,18,8,0.03)",
            padding: "7px 8px 7px 12px",
          }}
        >
          <div className="min-w-0">
            <p
              style={{
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 12,
                fontWeight: 600,
                color: hasUnsavedWork ? "#A8401C" : "rgba(26,18,8,0.5)",
                lineHeight: 1.35,
                margin: 0,
              }}
            >
              {saveStatus}
            </p>
            {saveHint && (
              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, color: "#6B5E52", lineHeight: 1.35, marginTop: 1 }}>
                {saveHint}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving || !hasUnsavedEdits}
            className="shrink-0 active:scale-[0.98]"
            style={{
              height: 36,
              padding: "0 18px",
              borderRadius: 10,
              border: "none",
              backgroundColor: hasUnsavedEdits ? "#A8401C" : "#E8E0D4",
              color: hasUnsavedEdits ? "#FFFFFF" : "rgba(26,18,8,0.35)",
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 13.5,
              fontWeight: 600,
              cursor: saving ? "default" : hasUnsavedEdits ? "pointer" : "not-allowed",
              opacity: saving ? 0.75 : 1,
            }}
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>

      {confirmModal}

      <AnimatePresence>
        {previewShot !== null && screenshots[previewShot] && (
          <motion.div
            key="myvoice-shot-preview"
            role="dialog"
            aria-modal="true"
            aria-label={`Screenshot ${previewShot + 1} of ${screenshots.length}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setPreviewShot(null)}
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 200,
              backgroundColor: "rgba(26,18,8,0.72)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 16,
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              onClick={(e) => e.stopPropagation()}
              style={{
                width: "100%",
                maxWidth: 380,
                maxHeight: "88dvh",
                backgroundColor: "#FDFAF5",
                borderRadius: 16,
                border: "1px solid rgba(26,18,8,0.09)",
                padding: 12,
                display: "flex",
                flexDirection: "column",
                gap: 10,
              }}
            >
              <img
                src={screenshots[previewShot]}
                alt={`Uploaded screenshot ${previewShot + 1}`}
                style={{
                  width: "100%",
                  flex: "1 1 auto",
                  minHeight: 0,
                  maxHeight: "66dvh",
                  objectFit: "contain",
                  borderRadius: 10,
                  backgroundColor: "#F5EFE6",
                }}
              />
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setPreviewShot((cur) => (cur !== null && cur > 0 ? cur - 1 : cur))}
                  disabled={previewShot === 0}
                  aria-label="Previous screenshot"
                  className="cursor-pointer flex items-center justify-center shrink-0"
                  style={{
                    width: 44,
                    height: 44,
                    borderRadius: 12,
                    border: "1px solid #E8E0D4",
                    backgroundColor: previewShot === 0 ? "#F5EFE6" : "#FFFFFF",
                    color: "#1A1208",
                    opacity: previewShot === 0 ? 0.35 : 1,
                  }}
                >
                  <ChevronLeft size={18} />
                </button>
                <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "#6B5E52" }}>
                  Screenshot {previewShot + 1} of {screenshots.length}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setPreviewShot((cur) => (cur !== null && cur < screenshots.length - 1 ? cur + 1 : cur))
                  }
                  disabled={previewShot === screenshots.length - 1}
                  aria-label="Next screenshot"
                  className="cursor-pointer flex items-center justify-center shrink-0"
                  style={{
                    width: 44,
                    height: 44,
                    borderRadius: 12,
                    border: "1px solid #E8E0D4",
                    backgroundColor: previewShot === screenshots.length - 1 ? "#F5EFE6" : "#FFFFFF",
                    color: "#1A1208",
                    opacity: previewShot === screenshots.length - 1 ? 0.35 : 1,
                  }}
                >
                  <ChevronRight size={18} />
                </button>
              </div>
              <button
                type="button"
                onClick={() => setPreviewShot(null)}
                className="w-full cursor-pointer fade-press"
                style={{
                  height: 44,
                  borderRadius: 12,
                  border: "none",
                  backgroundColor: "#1A1208",
                  color: "#FFFFFF",
                  fontFamily: "'DM Sans', sans-serif",
                  fontSize: 14,
                  fontWeight: 600,
                }}
              >
                Close
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
