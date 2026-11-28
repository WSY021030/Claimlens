
import React from "react";
import {
  ScanSearch,
  Network,
  MessageCircle,
  X
} from "lucide-react";

export default function SelectionToolbar({
  selection,
  position,
  onAction,
  onClear
}) {
  if (!selection || !position) return null;

  const isFixed = position.fixed;

  const style = isFixed
    ? {
        position: "absolute",
        bottom: 16,
        left: "50%",
        transform: "translateX(-50%)"
      }
    : {
        position: "fixed",
        top: Math.max(12, position.y - 54),
        left: Math.max(
          150,
          Math.min(window.innerWidth - 150, position.x)
        ),
        transform: "translateX(-50%)"
      };

  return (
    <div
      className="claimlens-selection-toolbar"
      style={style}
    >
      {isFixed && (
        <span className="claimlens-selection-count">
          {selection.elementIds.length} selected
        </span>
      )}

      <button
        type="button"
        onClick={() => onAction("analyze", selection)}
        title="Extract Claims"
      >
        <ScanSearch size={15} />
        Claim
      </button>

      <button
        type="button"
        onClick={() => onAction("analysis", selection)}
        title="Analyze Selection"
      >
        <Network size={15} />
        Analysis
      </button>

      <button
        type="button"
        onClick={() => onAction("chat", selection)}
        title="Ask AI"
      >
        <MessageCircle size={15} />
        Add to Chat
      </button>

      <button
        type="button"
        className="claimlens-toolbar-close"
        onClick={onClear}
        title="Clear selection"
      >
        <X size={15} />
      </button>
    </div>
  );
}
