import React, { useEffect, useRef, useState } from 'react';
import { X, Square, RotateCcw } from 'lucide-react';
import { useVoiceRecorder } from '../hooks/useVoiceRecorder';
import { transcribeAudio, TranscriptionResponse } from '../../services/voiceService';

interface VoiceRecorderProps {
  mode: 'therapist' | 'practice' | 'myvoice';
  onTranscriptionComplete: (result: TranscriptionResponse) => void;
  onCancel: () => void;
}

const METER_BARS = [0.5, 0.85, 1, 0.65];
const FALLBACK_TRANSCRIPTION_ERROR = 'Transcription failed. Please try again.';

const VoiceRecorder: React.FC<VoiceRecorderProps> = ({ mode, onTranscriptionComplete, onCancel }) => {
  const { isRecording, recordingTime, error, startRecording, stopRecording, volume } = useVoiceRecorder();
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isPreparing, setIsPreparing] = useState(false);
  const [transcriptionError, setTranscriptionError] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  // Auto-start recording the moment the bar appears
  useEffect(() => {
    mountedRef.current = true;
    void startRecording();
    return () => {
      mountedRef.current = false;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSend = async () => {
    if (isTranscribing || isPreparing) return;
    setTranscriptionError(null);
    setIsPreparing(true);
    let blob: Blob | null = null;
    try {
      blob = await stopRecording();
    } finally {
      if (mountedRef.current) setIsPreparing(false);
    }
    if (!mountedRef.current) return;
    if (!blob) {
      setTranscriptionError('Didn’t catch that recording. Try again.');
      return;
    }
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setIsTranscribing(true);
    try {
      const result = await transcribeAudio(blob, mode, controller.signal);
      if (controller.signal.aborted || !mountedRef.current) return;
      onTranscriptionComplete(result);
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current) return;
      console.error('Transcription error:', err);
      const raw = err instanceof Error ? err.message.trim() : '';
      setTranscriptionError(raw && raw !== 'Transcription failed' ? raw : FALLBACK_TRANSCRIPTION_ERROR);
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        if (mountedRef.current) setIsTranscribing(false);
      }
    }
  };

  const handleCancel = () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    void stopRecording();
    setIsTranscribing(false);
    setIsPreparing(false);
    setTranscriptionError(null);
    onCancel();
  };

  const handleRetry = () => {
    setTranscriptionError(null);
    void startRecording();
  };

  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  const showError = transcriptionError || error;
  const level = Math.min(100, Math.max(0, volume || 0));

  const discardButtonStyle: React.CSSProperties = {
    height: 44,
    flex: 1,
    borderRadius: 12,
    border: '1px solid #E8E0D4',
    backgroundColor: 'transparent',
    color: 'rgba(26,18,8,0.7)',
    fontFamily: "'DM Sans', sans-serif",
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  };

  const primaryButtonStyle: React.CSSProperties = {
    height: 44,
    flex: 1,
    padding: '0 14px',
    borderRadius: 12,
    border: 'none',
    backgroundColor: '#A8401C',
    color: '#FFFFFF',
    fontFamily: "'DM Sans', sans-serif",
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  };

  return (
    <div className="flex w-full flex-col gap-2.5" style={{ fontFamily: "'DM Sans', sans-serif" }}>
      {/* Status row */}
      <div className="flex items-center gap-2 min-w-0">
        <div className="flex-1 min-w-0 flex items-center gap-2">
          {isRecording ? (
            <>
              <span className="relative flex h-2.5 w-2.5 shrink-0">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#C8522A] opacity-60" />
                <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-[#C8522A]" />
              </span>
              <span className="shrink-0" style={{ fontSize: 13, fontWeight: 600, color: '#1A1208' }}>
                Recording
              </span>
              <span
                className="shrink-0 tabular-nums"
                style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 13, fontWeight: 600, color: '#C8522A' }}
              >
                {formatTime(recordingTime)}
              </span>
              <span className="ml-0.5 flex items-end gap-[2px] h-4 shrink-0" aria-hidden="true">
                {METER_BARS.map((factor, idx) => (
                  <span
                    key={idx}
                    style={{
                      width: 3,
                      height: `${Math.max(3, Math.round(3 + (level / 100) * 13 * factor))}px`,
                      borderRadius: 99,
                      backgroundColor: '#C8522A',
                      opacity: 0.45 + (level / 100) * 0.55,
                      transition: 'height 80ms ease-out',
                    }}
                  />
                ))}
              </span>
            </>
          ) : isTranscribing ? (
            <>
              <span
                className="w-4 h-4 rounded-full animate-spin shrink-0"
                style={{ border: '2px solid rgba(200,82,42,0.2)', borderTopColor: '#C8522A' }}
              />
              <span className="truncate" style={{ fontSize: 13, fontWeight: 500, color: 'rgba(26,18,8,0.68)' }}>
                Transcribing…
              </span>
            </>
          ) : isPreparing ? (
            <>
              <span
                className="w-4 h-4 rounded-full animate-spin shrink-0"
                style={{ border: '2px solid rgba(200,82,42,0.2)', borderTopColor: '#C8522A' }}
              />
              <span className="truncate" style={{ fontSize: 13, fontWeight: 500, color: 'rgba(26,18,8,0.6)' }}>
                Preparing clip…
              </span>
            </>
          ) : showError ? (
            <span role="alert" style={{ fontSize: 12.5, fontWeight: 500, color: '#A8401C', lineHeight: 1.4 }}>
              {showError}
            </span>
          ) : (
            <>
              <span
                className="w-4 h-4 rounded-full animate-spin shrink-0"
                style={{ border: '2px solid rgba(200,82,42,0.2)', borderTopColor: '#C8522A' }}
              />
              <span style={{ fontSize: 13, fontWeight: 500, color: 'rgba(26,18,8,0.55)' }}>
                Starting microphone…
              </span>
            </>
          )}
        </div>
        <button
          type="button"
          onClick={handleCancel}
          className="cursor-pointer flex items-center justify-center shrink-0 transition-colors hover:bg-[#F5EFE6]"
          style={{
            width: 44,
            height: 44,
            borderRadius: 12,
            border: 'none',
            backgroundColor: 'transparent',
            color: 'rgba(26,18,8,0.45)',
          }}
          title="Cancel"
          aria-label="Cancel recording"
        >
          <X size={18} />
        </button>
      </div>

      {/* Action row */}
      {isTranscribing || isPreparing ? null : showError ? (
        <div className="flex items-center gap-2">
          <button type="button" onClick={handleCancel} className="fade-press" style={discardButtonStyle}>
            Discard
          </button>
          <button type="button" onClick={handleRetry} className="fade-press" style={primaryButtonStyle}>
            <RotateCcw size={14} />
            Try again
          </button>
        </div>
      ) : isRecording ? (
        <div className="flex items-center gap-2">
          <button type="button" onClick={handleCancel} className="fade-press" style={discardButtonStyle}>
            Discard
          </button>
          <button type="button" onClick={() => void handleSend()} className="fade-press" style={primaryButtonStyle}>
            <Square size={10} fill="#FFFFFF" />
            Transcribe
          </button>
        </div>
      ) : null}
    </div>
  );
};

export default VoiceRecorder;
