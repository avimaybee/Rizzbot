import React, { useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { resolveMediaUrl } from '../../../services/mediaService';
import { isR2MediaKey } from '../../utils/imageOptimize';

interface R2ImageProps extends Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src'> {
  srcOrKey: string;
}

const toLegacySrc = (srcOrKey: string): string => {
  if (srcOrKey.startsWith('data:') || srcOrKey.startsWith('blob:') || srcOrKey.startsWith('http')) return srcOrKey;
  return `data:image/jpeg;base64,${srcOrKey}`;
};

export const R2Image: React.FC<R2ImageProps> = ({ srcOrKey, alt = 'Screenshot', className, ...rest }) => {
  const [resolvedSrc, setResolvedSrc] = useState<string>(() =>
    isR2MediaKey(srcOrKey) ? '' : toLegacySrc(srcOrKey)
  );
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setFailed(false);

    if (!isR2MediaKey(srcOrKey)) {
      setResolvedSrc(toLegacySrc(srcOrKey));
      return;
    }

    setResolvedSrc('');
    resolveMediaUrl(srcOrKey)
      .then((url) => {
        if (active) setResolvedSrc(url);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
    };
  }, [srcOrKey]);

  // Callers normally size the image (thumbnails, grid tiles). When they only pass
  // max-width/max-height (e.g. the chat lightbox), keep a visible placeholder shape
  // instead of collapsing to zero height while loading or after a failure.
  const callerStyle = rest.style;
  const hasExplicitSize =
    callerStyle?.width != null ||
    callerStyle?.height != null ||
    (callerStyle as React.CSSProperties | undefined)?.aspectRatio != null;
  const placeholderSize: React.CSSProperties = hasExplicitSize
    ? { minWidth: 48, minHeight: 48 }
    : { minWidth: 160, minHeight: 120 };

  if (failed) {
    return (
      <div
        className={`flex flex-col items-center justify-center gap-1.5 rounded-xl bg-[#F5EFE6] px-2 text-center text-[#1A1208]/65 ${className || ''}`}
        style={{
          border: "1px solid #E8E0D4",
          ...placeholderSize,
          ...callerStyle,
        }}
        role="img"
        aria-label={alt}
      >
        <ImageOff size={18} strokeWidth={1.8} className="shrink-0 text-[#1A1208]/45" aria-hidden="true" />
        <span style={{ fontFamily: "'DM Sans', sans-serif", fontSize: 11.5, fontWeight: 500, lineHeight: 1.3 }}>
          Image unavailable
        </span>
      </div>
    );
  }

  if (!resolvedSrc) {
    return (
      <div
        style={{ ...placeholderSize, ...callerStyle }}
        role="status"
        aria-label="Loading image"
        aria-busy="true"
        className={`animate-pulse rounded-xl bg-[#E8E0D4] ${className || ''}`}
      />
    );
  }

  return (
    <img
      src={resolvedSrc}
      alt={alt}
      className={className}
      loading="lazy"
      decoding="async"
      {...rest}
      onError={(event) => {
        setFailed(true);
        rest.onError?.(event);
      }}
    />
  );
};
