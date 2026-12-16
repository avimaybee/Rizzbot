import { optimizeImageFile } from "../utils/imageOptimize";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import {
  Image as ImageIcon,
  Loader2,
  MessageCircle,
  Mic,
  Smile,
  Smartphone,
  Sparkles,
  Trash2,
  ChevronLeft,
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

const toDataUrl = async (file: File): Promise<string> => (await optimizeImageFile(file)).preview;

export function MyVoiceScreen() {
  const navigate = useNavigate();
  const location = useLocation();
  const { toast } = useToast();
  const { userProfile, saveUserProfile } = useAppContext();
  const normalizedUserProfile = useMemo(
    () => (userProfile ? { ...userProfile, preferredTone: normalizePreferredTone(userProfile.preferredTone) } : null),
    [userProfile]
  );

  const draftEditedRef = useRef(false);
  const samplesEditedRef = useRef(false);
  const initialSampleSeedRef = useRef<string[]>((normalizedUserProfile?.rawSamples || []).slice(0, 6));
  const analysisAbortRef = useRef<AbortController | null>(null);
  const quizReturnRef = useRef<"intro" | "result">("intro");

  const [mode, setMode] = useState<"intro" | "quiz" | "result">(() => (normalizedUserProfile ? "result" : "intro"));
  const [currentQ, setCurrentQ] = useState(0);
  const [selectedOption, setSelectedOption] = useState<number | null>(null);
  const [answers, setAnswers] = useState<number[]>([]);
  const [profileDraft, setProfileDraft] = useState<UserStyleProfile>(() => normalizedUserProfile || defaultProfile);
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(() =>
    normalizedUserProfile ? profileKey(normalizedUserProfile) : null
  );
  const [analysisResult, setAnalysisResult] = useState<StyleExtractionResponse | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [sampleTexts, setSampleTexts] = useState<string[]>(() => {
    const seed = [...initialSampleSeedRef.current];
    while (seed.length < 6) seed.push("");
    return seed;
  });
  const [screenshots, setScreenshots] = useState<string[]>([]);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dictating, setDictating] = useState(false);
  const [dictatedText, setDictatedText] = useState("");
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
    if (!normalizedUserProfile) return;
    if (!draftEditedRef.current) setProfileDraft(normalizedUserProfile);
    setSavedSnapshot((prev) => (prev === null ? profileKey(normalizedUserProfile) : prev));
    if (!samplesEditedRef.current) {
      const seed = (normalizedUserProfile.rawSamples || []).slice(0, 6);
      initialSampleSeedRef.current = seed;
      const nextSamples = [...seed];
      while (nextSamples.length < 6) nextSamples.push("");
      setSampleTexts(nextSamples);
    }
    setMode((prev) => (prev === "intro" ? "result" : prev));
  }, [normalizedUserProfile]);

  const question = questions[currentQ];
  const Icon = question.icon;
  const totalQuestions = questions.length;
  const isLast = currentQ === totalQuestions - 1;
  const hasAnswer = selectedOption !== null || dictatedText.trim().length > 0;

  const computedProfile = useMemo(() => {
    if (mode === "result") return profileDraft;
    return normalizedUserProfile || defaultProfile;
  }, [mode, profileDraft, normalizedUserProfile]);

  const isDirty = mode === "result" && (savedSnapshot === null || profileKey(profileDraft) !== savedSnapshot);

  const goBack = () => {
    if (location.key !== "default") navigate(-1);
    else navigate("/settings");
  };

  const buildQuizProfile = (nextAnswers: number[], samples: string[]): UserStyleProfile => {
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
      rawSamples: samplesEditedRef.current ? samples.filter((sample) => sample.trim()) : base.rawSamples || [],
    };
  };

  const startQuiz = (returnTo: "intro" | "result") => {
    analysisAbortRef.current?.abort(new Error("Analysis canceled."));
    quizReturnRef.current = returnTo;
    setCurrentQ(0);
    setSelectedOption(null);
    setAnswers([]);
    setDictatedText("");
    setDictating(false);
    setAnalysisResult(null);
    setAnalysisError(null);
    setMode("quiz");
  };

  const requestRetake = () => {
    if (isDirty) {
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
    if (isDirty) {
      setConfirmState({
        title: "Leave without saving?",
        message: "Your edits to My Voice will be discarded.",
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
    const nextSamples = [...sampleTexts];
    if (trimmedDictation) {
      nextSamples[currentQ] = trimmedDictation;
      samplesEditedRef.current = true;
    }
    setAnswers(nextAnswers);
    if (trimmedDictation) setSampleTexts(nextSamples);
    setDictatedText("");
    setDictating(false);
    if (isLast) {
      setProfileDraft(buildQuizProfile(nextAnswers, nextSamples));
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
      setDictatedText("");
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
        setDictatedText("");
        setCurrentQ(0);
        setSelectedOption(null);
        setAnswers([]);
        setMode(quizReturnRef.current);
      },
    });
  };

  const handleFileUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const remaining = Math.max(0, 5 - screenshots.length);
    if (remaining === 0) {
      toast("Maximum 5 screenshots reached", "info");
      return;
    }
    const allFiles = Array.from(files);
    const selected = allFiles.slice(0, remaining);
    try {
      const encoded = await Promise.all(selected.map((file) => toDataUrl(file)));
      setScreenshots((prev) => [...prev, ...encoded].slice(0, 5));
      const added = encoded.length;
      const label = `screenshot${added === 1 ? "" : "s"}`;
      if (allFiles.length > remaining) {
        toast(`Added ${added} of ${allFiles.length} ${label} (max 5)`, "success");
      } else {
        toast(`Added ${added} ${label} (max 5)`, "success");
      }
    } catch {
      toast("Could not process screenshot", "error");
    }
  };

  const canAnalyze =
    sampleTexts.some((t) => t.trim()) ||
    screenshots.length > 0 ||
    dictatedText.trim().length > 0;

  const getFreshQuizSamples = (nextSamples: string[]): string[] =>
    nextSamples
      .map((text, i) => ({ text: text.trim(), seeded: (initialSampleSeedRef.current[i] || "").trim() }))
      .filter(({ text, seeded }) => text && text !== seeded)
      .map(({ text }) => text);

  const quizSamplesWithDictation = [...sampleTexts];
  if (dictatedText.trim()) quizSamplesWithDictation[currentQ] = dictatedText.trim();
  const canAnalyzeInQuiz = screenshots.length > 0 || getFreshQuizSamples(quizSamplesWithDictation).length > 0;

  const analyzeWithAI = async () => {
    if (isAnalyzing) return;
    const trimmedDictation = dictatedText.trim();
    const nextSamples = [...sampleTexts];
    if (trimmedDictation) {
      nextSamples[currentQ] = trimmedDictation;
      setSampleTexts(nextSamples);
      samplesEditedRef.current = true;
    }
    setDictatedText("");
    setDictating(false);
    const inQuiz = mode === "quiz";
    const cleanSamples = inQuiz
      ? getFreshQuizSamples(nextSamples)
      : nextSamples.map((t) => t.trim()).filter(Boolean);
    if (cleanSamples.length === 0 && screenshots.length === 0) {
      if (inQuiz) setAnalysisError("Add a text sample or screenshot first.");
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
      const extracted = mapExtractionToProfile(result, cleanSamples);
      const base = profileDraft;
      const mergedRawSamples = inQuiz
        ? [...new Set([...(base.rawSamples || []), ...(extracted.rawSamples || [])])]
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
    if (saving) return;
    setSaving(true);
    try {
      await saveUserProfile(computedProfile);
      setSavedSnapshot(profileKey(computedProfile));
      draftEditedRef.current = false;
      samplesEditedRef.current = false;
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
      return {
        ...prev,
        learnedSamples: learned.filter((_, i) => i !== index),
        sampleCount: Math.max(0, (prev.sampleCount ?? learned.length) - 1),
      };
    });
  };

  const confirmModal = confirmState ? (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="myvoice-confirm-title"
      className="fixed inset-0 z-[200] flex items-center justify-center px-6"
      style={{ backgroundColor: "rgba(26,18,8,0.35)" }}
      onClick={() => setConfirmState(null)}
    >
      <div
        className="w-full max-w-[340px]"
        style={{
          backgroundColor: "#FDFAF5",
          borderRadius: 20,
          padding: 20,
          border: "1px solid #E8E0D4",
          boxShadow: "0 8px 30px rgba(26,18,8,0.18)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <p
          id="myvoice-confirm-title"
          style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 22, fontWeight: 700, color: "#1A1208" }}
        >
          {confirmState.title}
        </p>
        <p
          style={{
            fontFamily: "'DM Sans', sans-serif",
            fontSize: 13.5,
            color: "rgba(26,18,8,0.65)",
            lineHeight: 1.5,
            marginTop: 6,
          }}
        >
          {confirmState.message}
        </p>
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={() => setConfirmState(null)}
            className="cursor-pointer flex-1"
            style={{
              height: 44,
              borderRadius: 100,
              border: "1px solid #E8E0D4",
              backgroundColor: "transparent",
              color: "#1A1208",
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 14,
              fontWeight: 600,
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={confirmState.onConfirm}
            className="cursor-pointer flex-1"
            style={{
              height: 44,
              borderRadius: 100,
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
      <div className="relative min-h-screen flex flex-col justify-center items-center px-5 pb-[calc(84px+env(safe-area-inset-bottom))]" style={{ backgroundColor: "#F5EFE6" }}>
        <GrainOverlay />
        <div className="relative z-10 w-full max-w-[430px] mx-auto text-center flex flex-col items-center">
          <div className="flex items-center justify-center mb-5" style={{ width: 60, height: 60, borderRadius: 30, backgroundColor: "#F5E8E0" }}>
            <Sparkles size={28} color="#C8522A" strokeWidth={1.5} />
          </div>
          <h1 style={{ fontFamily: "'Cormorant Garamond', serif", fontSize: 32, fontWeight: 700, color: "#1A1208", lineHeight: 1.1, marginBottom: 10 }}>
            Find Your Voice
          </h1>
          <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 15, color: "rgba(26,18,8,0.6)", lineHeight: 1.5, marginBottom: 24, maxWidth: 280 }}>
            Take a quick 6-question quiz so Kai and Quick Mode match how you actually text.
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
              boxShadow: "0 4px 14px rgba(200,82,42,0.25)"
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
        <div className="relative z-10 flex flex-col flex-1 max-w-[430px] mx-auto w-full px-5 pt-4">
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
                        setDictatedText(text);
                        toast(`Dictation saved as text sample ${currentQ + 1}`, "success");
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
                  <p className="mt-1 text-center" style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, fontStyle: "italic", color: "rgba(26,18,8,0.55)" }}>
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
                      color: "rgba(26,18,8,0.55)",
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
                  const nextSamples = [...sampleTexts];
                  if (dictatedText.trim()) {
                    nextSamples[currentQ] = dictatedText.trim();
                    samplesEditedRef.current = true;
                  }
                  setDictating(false);
                  setDictatedText("");
                  setProfileDraft(buildQuizProfile(nextAnswers, nextSamples));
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

  return (
    <div className="relative min-h-screen pb-[calc(168px+env(safe-area-inset-bottom))]" style={{ backgroundColor: "#F5EFE6" }}>
      <GrainOverlay />
      <div className="relative z-10 px-5 pt-4 max-w-[430px] mx-auto">
        <div className="relative flex items-center justify-center w-full min-h-[44px]">
          <button
            type="button"
            onClick={requestBack}
            className="absolute left-0 cursor-pointer flex items-center justify-center hover-scale fade-press"
            style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: "#FDFAF5", border: "1px solid #E8E0D4", zIndex: 10 }}
            aria-label="Back"
            title="Back"
          >
            <ChevronLeft size={22} color="#1A1208" />
          </button>
          <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 22, fontWeight: 600, color: "#1A1208" }}>
            My Voice
          </p>
          <button
            type="button"
            onClick={requestRetake}
            className="absolute right-0 cursor-pointer fade-press"
            style={{
              minHeight: 44,
              padding: "0 4px",
              border: "none",
              background: "none",
              color: "rgba(26,18,8,0.55)",
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 13,
              fontWeight: 500,
            }}
          >
            Retake quiz
          </button>
        </div>

        <div className="mt-6">
          <p
            style={{
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 13,
              letterSpacing: "0.15em",
              color: "rgba(26, 18, 8, 0.55)",
              textTransform: "uppercase",
            }}
          >
            Your style
          </p>
          {(computedProfile.sampleCount ?? 0) > 0 ? (
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "#7A9E7E", marginTop: 4 }}>
              Learned from {computedProfile.sampleCount} of your real texts across Quick Mode screenshots
            </p>
          ) : (
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.45)", marginTop: 4 }}>
              Auto-learns as you use Quick Mode — every screenshot you upload sharpens Your Style automatically.
            </p>
          )}
          <p
            style={{
              fontFamily: "'Cormorant Garamond', serif",
              fontSize: 44,
              fontWeight: 800,
              color: "#1A1208",
              lineHeight: 1,
              marginTop: 4,
            }}
          >
            DNA
          </p>
          <div style={{ width: 48, height: 3, backgroundColor: "#C8522A", borderRadius: 100, marginTop: 6 }} />
        </div>

        <div
          className="mt-4"
          style={{
            backgroundColor: "#F5E8E0",
            borderRadius: 20,
            padding: "20px 16px",
            boxShadow: "0 2px 16px rgba(26, 18, 8, 0.07)",
          }}
        >
          <p
            className="text-center"
            style={{
              fontFamily: "'Cormorant Garamond', serif",
              fontSize: 18,
              fontStyle: "italic",
              color: "#1A1208",
              lineHeight: 1.55,
            }}
          >
            "{computedProfile.aiSummary || "Your voice profile is ready."}"
          </p>
          {analysisResult && typeof analysisResult.confidence === "number" && Number.isFinite(analysisResult.confidence) && (
            <div className="mt-3 flex items-center justify-center gap-2">
              <Sparkles size={14} color="#C8522A" />
              <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, color: "#C8522A" }}>
                AI confidence {Math.round(analysisResult.confidence)}%
              </span>
            </div>
          )}
        </div>

        {computedProfile.cadenceNotes && (
          <div className="mt-4" style={{ backgroundColor: "#FDFAF5", borderRadius: 20, padding: "16px", border: "1px solid #E8E0D4" }}>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11, letterSpacing: "0.12em", color: "rgba(26,18,8,0.55)", textTransform: "uppercase" }}>
              Your observed texting cadence
            </p>
            <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 13.5, color: "#1A1208", lineHeight: 1.6, marginTop: 6 }}>
              {computedProfile.cadenceNotes}
            </p>
          </div>
        )}

        {((computedProfile.learnedSamples?.length ?? 0) > 0 || (computedProfile.sampleCount ?? 0) > 0) && (
          <div className="mt-4" style={{ backgroundColor: "#FDFAF5", borderRadius: 20, padding: 14, border: "1px solid #E8E0D4" }}>
            <div className="flex items-center justify-between gap-2">
              <div>
                <p
                  style={{
                    fontFamily: "'DM Sans', sans-serif",
                    fontSize: 11,
                    letterSpacing: "0.12em",
                    textTransform: "uppercase",
                    color: "rgba(26,18,8,0.55)",
                  }}
                >
                  Learned from Quick Mode
                </p>
                <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.5)", marginTop: 2 }}>
                  {computedProfile.sampleCount ?? computedProfile.learnedSamples?.length ?? 0} sample
                  {(computedProfile.sampleCount ?? computedProfile.learnedSamples?.length ?? 0) === 1 ? "" : "s"} from your chats
                </p>
              </div>
              {(computedProfile.learnedSamples?.length ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={() => setShowLearnedSamples((value) => !value)}
                  aria-expanded={showLearnedSamples}
                  className="cursor-pointer fade-press shrink-0"
                  style={{
                    minHeight: 40,
                    padding: "0 8px",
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
            {showLearnedSamples && (computedProfile.learnedSamples?.length ?? 0) > 0 && (
              <div className="mt-2 flex flex-col gap-2">
                {(computedProfile.learnedSamples || []).map((sample, idx) => (
                  <div
                    key={`${idx}-${sample}`}
                    className="flex items-start gap-2"
                    style={{ backgroundColor: "#F5EFE6", borderRadius: 10, padding: "8px 10px" }}
                  >
                    <p
                      className="flex-1"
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
                        margin: "-10px -10px -10px 0",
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
            {showLearnedSamples && (computedProfile.learnedSamples?.length ?? 0) === 0 && (
              <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12.5, color: "rgba(26,18,8,0.5)", marginTop: 8 }}>
                No individual samples stored.
              </p>
            )}
          </div>
        )}

        <div
          className="mt-4"
          style={{
            backgroundColor: "#FDFAF5",
            borderRadius: 24,
            boxShadow: "0 2px 16px rgba(26, 18, 8, 0.07)",
            padding: "14px 14px 8px",
          }}
        >
          <p
            style={{
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 11,
              letterSpacing: "0.12em",
              textTransform: "uppercase",
              color: "rgba(26,18,8,0.55)",
              marginBottom: 8,
            }}
          >
            Fine-tune profile
          </p>
          <div className="grid grid-cols-2 gap-2">
            <select
              value={computedProfile.emojiUsage}
              onChange={(e) => updateProfile({ emojiUsage: e.target.value as UserStyleProfile["emojiUsage"] })}
              className="h-[40px] rounded-[10px] border border-[#E8E0D4] px-[10px] text-[13px] text-[#1A1208] bg-[#FFFFFF] outline-none transition-all duration-300 focus:border-[#C8522A] focus:ring-[3px] focus:ring-[#C8522A]/20"
            >
              <option value="none">emoji: none</option>
              <option value="minimal">emoji: minimal</option>
              <option value="moderate">emoji: moderate</option>
              <option value="heavy">emoji: heavy</option>
            </select>
            <select
              value={computedProfile.averageLength}
              onChange={(e) => updateProfile({ averageLength: e.target.value as UserStyleProfile["averageLength"] })}
              className="h-[40px] rounded-[10px] border border-[#E8E0D4] px-[10px] text-[13px] text-[#1A1208] bg-[#FFFFFF] outline-none transition-all duration-300 focus:border-[#C8522A] focus:ring-[3px] focus:ring-[#C8522A]/20"
            >
              <option value="short">length: short</option>
              <option value="medium">length: medium</option>
              <option value="long">length: long</option>
            </select>
            <select
              value={computedProfile.preferredTone}
              onChange={(e) => updateProfile({ preferredTone: e.target.value as UserStyleProfile["preferredTone"] })}
              className="h-[40px] rounded-[10px] border border-[#E8E0D4] px-[10px] text-[13px] text-[#1A1208] bg-[#FFFFFF] outline-none transition-all duration-300 focus:border-[#C8522A] focus:ring-[3px] focus:ring-[#C8522A]/20"
            >
              <option value="chill">tone: chill</option>
              <option value="playful">tone: playful</option>
              <option value="direct">tone: direct</option>
              <option value="sweet">tone: sweet</option>
            </select>
            <select
              value={computedProfile.responseSpeed || "normal"}
              onChange={(e) => updateProfile({ responseSpeed: e.target.value as UserStyleProfile["responseSpeed"] })}
              className="h-[40px] rounded-[10px] border border-[#E8E0D4] px-[10px] text-[13px] text-[#1A1208] bg-[#FFFFFF] outline-none transition-all duration-300 focus:border-[#C8522A] focus:ring-[3px] focus:ring-[#C8522A]/20"
            >
              <option value="slow">speed: slow</option>
              <option value="normal">speed: normal</option>
              <option value="instant">speed: instant</option>
            </select>
            <select
              value={computedProfile.flirtLevel || "subtle"}
              onChange={(e) => updateProfile({ flirtLevel: e.target.value as UserStyleProfile["flirtLevel"] })}
              className="h-[40px] rounded-[10px] border border-[#E8E0D4] px-[10px] text-[13px] text-[#1A1208] bg-[#FFFFFF] outline-none transition-all duration-300 focus:border-[#C8522A] focus:ring-[3px] focus:ring-[#C8522A]/20"
            >
              <option value="none">flirt: none</option>
              <option value="subtle">flirt: subtle</option>
              <option value="moderate">flirt: moderate</option>
              <option value="bold">flirt: bold</option>
            </select>
            <select
              value={computedProfile.humorStyle || "playful"}
              onChange={(e) => updateProfile({ humorStyle: e.target.value as UserStyleProfile["humorStyle"] })}
              className="h-[40px] rounded-[10px] border border-[#E8E0D4] px-[10px] text-[13px] text-[#1A1208] bg-[#FFFFFF] outline-none transition-all duration-300 focus:border-[#C8522A] focus:ring-[3px] focus:ring-[#C8522A]/20"
            >
              <option value="dry">humor: dry</option>
              <option value="playful">humor: playful</option>
              <option value="sarcastic">humor: sarcastic</option>
              <option value="wholesome">humor: wholesome</option>
            </select>
            <select
              value={computedProfile.energy || "medium"}
              onChange={(e) => updateProfile({ energy: e.target.value as UserStyleProfile["energy"] })}
              className="h-[40px] rounded-[10px] border border-[#E8E0D4] px-[10px] text-[13px] text-[#1A1208] bg-[#FFFFFF] outline-none transition-all duration-300 focus:border-[#C8522A] focus:ring-[3px] focus:ring-[#C8522A]/20"
            >
              <option value="low">energy: low</option>
              <option value="medium">energy: medium</option>
              <option value="high">energy: high</option>
            </select>
          </div>
        </div>

        {computedProfile.favoriteEmojis && computedProfile.favoriteEmojis.length > 0 && (
          <div className="mt-4" style={{ backgroundColor: "#FDFAF5", borderRadius: 20, padding: 14 }}>
            <p
              style={{
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 11,
                letterSpacing: "0.12em",
                textTransform: "uppercase",
                color: "rgba(26,18,8,0.55)",
                marginBottom: 8,
              }}
            >
              Favorite emojis
            </p>
            <div className="flex gap-3">
              {computedProfile.favoriteEmojis.map((emoji, i) => (
                <span key={i} style={{ fontSize: 24 }}>{emoji}</span>
              ))}
            </div>
          </div>
        )}

        {computedProfile.signaturePatterns.length > 0 && (
          <div className="mt-4" style={{ backgroundColor: "#FDFAF5", borderRadius: 20, padding: 14 }}>
            <p
              style={{
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 11,
                letterSpacing: "0.12em",
                textTransform: "uppercase",
                color: "rgba(26,18,8,0.55)",
                marginBottom: 8,
              }}
            >
              Signature patterns
            </p>
            <div className="flex flex-wrap gap-2">
              {computedProfile.signaturePatterns.map((pattern, i) => (
                <span
                  key={`${pattern}-${i}`}
                  style={{
                    borderRadius: 999,
                    padding: "4px 10px",
                    fontSize: 12,
                    color: "#C8522A",
                    backgroundColor: "#F5E8E0",
                  }}
                >
                  {pattern}
                </span>
              ))}
            </div>
          </div>
        )}

        <div className="mt-5" style={{ backgroundColor: "#FDFAF5", borderRadius: 24, padding: 16 }}>
          <p
            style={{
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 11,
              letterSpacing: "0.12em",
              textTransform: "uppercase",
              color: "rgba(26,18,8,0.55)",
              marginBottom: 8,
            }}
          >
            Refine with AI extraction
          </p>
          <p style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 12, color: "rgba(26,18,8,0.5)", marginBottom: 8 }}>
            Manual samples — only used when you run AI analysis
          </p>

          <div className="space-y-2">
            {sampleTexts.map((sample, idx) => (
              <textarea
                key={idx}
                value={sample}
                onChange={(e) => {
                  samplesEditedRef.current = true;
                  setSampleTexts((prev) => prev.map((value, i) => (i === idx ? e.target.value : value)));
                }}
                placeholder={`Text sample ${idx + 1}`}
                className="w-full min-h-[48px] rounded-[12px] border border-[#E8E0D4] p-3 text-[13px] text-[#1A1208] outline-none resize-y transition-all duration-300 focus:border-[#C8522A] focus:ring-[3px] focus:ring-[#C8522A]/20 shadow-sm"
                style={{ fontFamily: "'DM Sans', sans-serif" }}
              />
            ))}
          </div>

          <div className="mt-3">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              style={{ display: "none" }}
              onChange={(e) => {
                const input = e.currentTarget;
                void handleFileUpload(input.files).finally(() => {
                  input.value = "";
                });
              }}
            />
            <button
              onClick={() => fileInputRef.current?.click()}
              style={{
                width: "100%",
                height: 44,
                borderRadius: 999,
                border: "1px solid #E8E0D4",
                backgroundColor: "transparent",
                color: "#1A1208",
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 13,
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 8,
              }}
            >
              <ImageIcon size={14} color="#C8522A" />
              Upload chat screenshots
            </button>
          </div>

          {screenshots.length > 0 && (
            <div className="mt-3 grid grid-cols-4 gap-2">
              {screenshots.map((img, idx) => (
                <div key={idx} className="relative">
                  <img
                    src={img}
                    alt=""
                    style={{
                      width: "100%",
                      aspectRatio: "9/16",
                      objectFit: "cover",
                      borderRadius: 8,
                      border: "1px solid #E8E0D4",
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => setScreenshots((prev) => prev.filter((_, i) => i !== idx))}
                    aria-label={`Remove screenshot ${idx + 1}`}
                    title={`Remove screenshot ${idx + 1}`}
                    style={{
                      position: "absolute",
                      top: -8,
                      right: -8,
                      width: 44,
                      height: 44,
                      padding: 0,
                      border: "none",
                      backgroundColor: "transparent",
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "flex-start",
                      justifyContent: "flex-end",
                      zIndex: 1,
                    }}
                  >
                    <span
                      aria-hidden="true"
                      style={{
                        width: 20,
                        height: 20,
                        marginTop: 12,
                        marginRight: 12,
                        borderRadius: "50%",
                        backgroundColor: "rgba(26,18,8,0.6)",
                        color: "#FFFFFF",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <Trash2 size={11} />
                    </span>
                  </button>
                </div>
              ))}
            </div>
          )}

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
              marginTop: 12,
              height: 46,
              borderRadius: 999,
              border: "none",
              backgroundColor: !canAnalyze ? "#E8E0D4" : "#1A1208",
              color: !canAnalyze ? "rgba(26,18,8,0.35)" : "#FFFFFF",
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 14,
              fontWeight: 600,
              cursor: !canAnalyze || isAnalyzing ? "not-allowed" : "pointer",
              opacity: isAnalyzing ? 0.8 : 1,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
            }}
          >
            {isAnalyzing && <Loader2 size={16} color="#FFFFFF" className="animate-spin" />}
            {isAnalyzing ? "Analyzing your texts…" : "Analyze my real texts"}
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
                color: "rgba(26,18,8,0.55)",
                fontFamily: "'DM Sans', sans-serif",
                fontSize: 13,
                fontWeight: 500,
              }}
            >
              Cancel analysis
            </button>
          )}
        </div>
      </div>

      <div
        className="fixed left-0 right-0 z-40 px-5"
        style={{
          bottom: "calc(56px + env(safe-area-inset-bottom))",
          backgroundColor: "#F5EFE6",
          borderTop: "1px solid rgba(26,18,8,0.08)",
        }}
      >
        <div className="max-w-[430px] mx-auto flex items-center justify-between gap-3 py-2.5">
          <span
            style={{
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 12.5,
              fontWeight: 600,
              color: isDirty ? "#C8522A" : "rgba(26,18,8,0.45)",
            }}
          >
            {saving ? "Saving..." : isDirty ? "Unsaved changes" : "All changes saved"}
          </span>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving || !isDirty}
            className="fade-press"
            style={{
              height: 44,
              padding: "0 24px",
              borderRadius: 100,
              border: "none",
              backgroundColor: isDirty ? "#C8522A" : "#E8E0D4",
              color: isDirty ? "#FFFFFF" : "rgba(26,18,8,0.35)",
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 14,
              fontWeight: 600,
              cursor: saving ? "default" : isDirty ? "pointer" : "not-allowed",
              opacity: saving ? 0.7 : 1,
            }}
          >
            {saving ? "Saving..." : "Save"}
          </button>
        </div>
      </div>
      {confirmModal}
    </div>
  );
}

