import React from 'react';
import { Clock, MessageSquareQuote } from 'lucide-react';

interface FriendSummaryCardProps {
  summary: string;
  shouldWait: boolean;
  extractedUnrepliedMessages?: string[];
}

export const FriendSummaryCard: React.FC<FriendSummaryCardProps> = ({
  summary,
  shouldWait,
  extractedUnrepliedMessages = [],
}) => {
  return (
    <section
      aria-label="The Read"
      style={{
        backgroundColor: '#FDFAF5',
        boxShadow: '0 0 0 1px rgba(26, 18, 8, 0.08), 0 1px 2px rgba(26, 18, 8, 0.03)',
        borderRadius: 12,
        padding: '10px 12px',
        fontFamily: "'DM Sans', sans-serif",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5 mb-1.5">
        <div className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            style={{
              width: 5,
              height: 5,
              borderRadius: '50%',
              backgroundColor: '#C8522A',
              flexShrink: 0,
            }}
          />
          <h3
            style={{
              fontFamily: "'DM Sans', sans-serif",
              fontSize: 10.5,
              fontWeight: 600,
              letterSpacing: '0.09em',
              textTransform: 'uppercase',
              color: '#9E3B1A',
              margin: 0,
            }}
          >
            The Read
          </h3>
        </div>

        {shouldWait && (
          <span
            className="inline-flex items-center gap-1"
            style={{
              padding: '2px 8px',
              borderRadius: 6,
              fontSize: 10.5,
              fontWeight: 600,
              backgroundColor: '#FEF3E2',
              color: '#7A5400',
              boxShadow: '0 0 0 1px rgba(212,168,83,0.35)',
            }}
          >
            <Clock size={11} strokeWidth={2} color="#B8860B" />
            Hold off
          </span>
        )}
      </div>

      <p
        style={{
          fontFamily: "'DM Sans', sans-serif",
          fontSize: 13.5,
          lineHeight: 1.48,
          letterSpacing: '-0.005em',
          color: '#1A1208',
          margin: 0,
        }}
      >
        {summary}
      </p>

      {extractedUnrepliedMessages.length > 0 && (
        <div
          className="mt-2 pt-2"
          style={{ borderTop: '1px solid rgba(26, 18, 8, 0.07)' }}
        >
          <div
            className="flex items-center gap-1.5 mb-1.5"
            style={{
              fontSize: 10,
              fontWeight: 600,
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
              color: 'rgba(26,18,8,0.48)',
            }}
          >
            <MessageSquareQuote size={11} strokeWidth={2} color="#C8522A" />
            <span>
              Replying to {extractedUnrepliedMessages.length} active topic
              {extractedUnrepliedMessages.length > 1 ? 's' : ''}
            </span>
          </div>
          <div className="flex flex-wrap gap-1">
            {extractedUnrepliedMessages.map((msg, idx) => (
              <span
                key={idx}
                className="max-w-full"
                title={msg}
                style={{
                  fontSize: 11.5,
                  lineHeight: 1.35,
                  padding: '2.5px 8px',
                  borderRadius: 7,
                  backgroundColor: '#F5EFE6',
                  boxShadow: '0 0 0 1px rgba(26,18,8,0.08)',
                  color: 'rgba(26,18,8,0.72)',
                  whiteSpace: 'normal',
                  overflowWrap: 'anywhere',
                  textAlign: 'left',
                }}
              >
                &quot;{msg}&quot;
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
