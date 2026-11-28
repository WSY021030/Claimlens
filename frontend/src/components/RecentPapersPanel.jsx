
import { useState } from 'react';
import {
  Clock3,
  FileText,
  ChevronDown,
} from 'lucide-react';

import './RecentPapersPanel.css';

const DEFAULT_VISIBLE_COUNT = 3;

export default function RecentPapersPanel({
  papers = [],
  currentPaperId,
  onOpenPaper,
}) {
  const [expanded, setExpanded] = useState(false);

  // Display a limited number of papers by default.
  const visiblePapers = expanded
    ? papers
    : papers.slice(0, DEFAULT_VISIBLE_COUNT);

  const hasMore = papers.length > DEFAULT_VISIBLE_COUNT;

  return (
    <section className="cr-recent-panel">
      <div className="cr-recent-header">
        <div className="cr-recent-title">
          <Clock3 size={15} />
          <strong>Recent Papers</strong>
        </div>
        <span>{papers.length}</span>
      </div>

      <div className="cr-recent-items">
        {visiblePapers.length === 0 ? (
          <p className="cr-recent-empty">
            No recent papers yet.
          </p>
        ) : (
          visiblePapers.map((paper) => {
            const paperId = paper.paper_id;
            const isActive = currentPaperId === paperId;

            return (
              <button
                key={paperId}
                type="button"
                className={`cr-recent-paper ${
                  isActive ? 'active' : ''
                }`}
                onClick={() => {
                  if (!isActive) {
                    onOpenPaper?.(paperId);
                  }
                }}
                disabled={isActive}
                title={paper.title || 'Untitled Paper'}
              >
                <FileText size={15} />
                <span>
                  {paper.title || 'Untitled Paper'}
                </span>
              </button>
            );
          })
        )}
      </div>

      {hasMore && (
        <button
          type="button"
          className="cr-recent-toggle"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
        >
          {expanded
            ? 'Show less'
            : `Show all (${papers.length})`}

          <ChevronDown
            size={14}
            className={expanded ? 'rotated' : ''}
          />
        </button>
      )}
    </section>
  );
}
