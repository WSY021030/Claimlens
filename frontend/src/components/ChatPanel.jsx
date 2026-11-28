
import { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  BookOpen,
  Check,
  ChevronDown,
  CheckCircle2,
  LoaderCircle,
  MessageSquareText,
  Maximize2,
  Minimize2,
  RotateCcw,
  Sparkles,
  Target,
} from 'lucide-react';

import './ChatPanel.css';

import CitationMarkdown from "./CitationMarkdown.jsx";

const INITIAL_MESSAGE = {
  id: 'welcome',
  role: 'assistant',
  content:
    'Hi! I can help you explore the claims and evidence in this paper. Select a claim in the graph or ask a question about the whole paper.',
};


/**
 * ChatPanel
 *
 * Props:
 * - paper: Current paper metadata
 * - selected: Currently selected graph node
 * - onSendMessage: Optional async backend handler
 *
 * Backend handler signature:
 * async ({ message, context, history }) => string
 */
export default function ChatPanel({
  paper,
  selected,
  messages = [],
  pendingContexts = [],
  onRemoveContext,
  onSendMessage,
  onExpandScope,
  onClearConversation,
  onCitationClick,
  expanded = false,
  onToggleExpanded,
  sending = false,
  error = null,
}) {
  const [input, setInput] = useState('');
  // const [contextMode, setContextMode] = useState('paper');
  // const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const isSending = sending;

  const bottomRef = useRef(null);
  const textareaRef = useRef(null);
  

  // Only claims are eligible for claim-specific context.
  // const selectedClaim =
  //   selected?.data?.semanticType === 'claim'
  //     ? selected
  //     : null;

  // const hasClaim = Boolean(selectedClaim);

  // Fall back to paper context if no claim is available.
  // const effectiveMode =
  //   contextMode === 'claim' && hasClaim
  //     ? 'claim'
  //     : 'paper';

  // const context = {
  //   mode: effectiveMode,
  //   paperTitle: paper?.title || '',
  //   claimId:
  //     effectiveMode === 'claim'
  //       ? selectedClaim?.id
  //       : null,
  //   claimText:
  //     effectiveMode === 'claim'
  //       ? selectedClaim?.data?.raw?.claim || ''
  //       : null,
  // };

  // Scroll to the newest message.
  useEffect(() => {
    bottomRef.current?.scrollIntoView({
      behavior: 'smooth',
      block: 'nearest',
    });
  }, [messages, isSending]);

  // Automatically use claim context when a claim is selected.
  // useEffect(() => {
  //   if (hasClaim) {
  //     setContextMode('claim');
  //   } else {
  //     setContextMode('paper');
  //   }
  // }, [selectedClaim?.id, hasClaim]);

async function handleSend() {
  const message = input.trim();

  if (!message || isSending) return;

  setInput("");

  try {
    const accepted = await onSendMessage?.({ message });
    if (accepted === false) setInput(message);
  } catch (err) {
    setInput(message);
    console.error("Failed to send:", err);
  }

  textareaRef.current?.focus();
}

  function handleKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey) {
      if (event.nativeEvent.isComposing) return;

      event.preventDefault();
      handleSend();
    }
  }

  return (
    <section className="chat-panel">
      {/* Panel header */}
      <div className="chat-panel-header">
        <div className="chat-panel-brand">
          <span className="chat-panel-icon">
            <MessageSquareText size={18} />
          </span>

          <div className="chat-panel-heading">
            <strong>Research Assistant</strong>
            <small>Explore claims and evidence</small>
          </div>
        </div>

        <div className="chat-panel-header-actions">
          <button
            type="button"
            className="chat-view-button"
            onClick={() => onToggleExpanded?.()}
            title={expanded ? "Restore paper and graph" : "Expand Research Assistant to full workspace"}
            aria-label={expanded ? "Restore split view" : "Expand Research Assistant"}
            aria-pressed={expanded}
          >
            {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </button>
          <button
            type="button"
            className="chat-clear-button"
            onClick={() => {
              onClearConversation?.();
              setInput("");
              // setContextMenuOpen(false);
            }}
            title="Clear conversation"
            aria-label="Clear conversation"
            disabled={isSending}
          >
            <RotateCcw size={16} />
          </button>
        </div>
      </div>

      {/* Conversation context selector */}
      {/* <div className="chat-context-bar">
        <div className="chat-context-label">
          <Target size={14} />
          <span>Context</span>
        </div>

        <div className="chat-context-wrapper">
          <button
            type="button"
            className="chat-context-button"
            onClick={() =>
              setContextMenuOpen((prev) => !prev)
            }
            aria-expanded={contextMenuOpen}
          >
            {effectiveMode === 'claim' ? (
              <Target size={13} />
            ) : (
              <BookOpen size={13} />
            )}

            <span>
              {effectiveMode === 'claim'
                ? `Selected Claim ${selectedClaim?.id}`
                : 'Whole Paper'}
            </span>

            <ChevronDown size={13} />
          </button>

          {contextMenuOpen && (
            <div className="chat-context-menu">
              <button
                type="button"
                onClick={() => {
                  setContextMode('paper');
                  setContextMenuOpen(false);
                }}
              >
                <BookOpen size={15} />
                <span>Whole Paper</span>
                {effectiveMode === 'paper' && (
                  <Check size={14} />
                )}
              </button>

              <button
                type="button"
                disabled={!hasClaim}
                onClick={() => {
                  setContextMode('claim');
                  setContextMenuOpen(false);
                }}
              >
                <Target size={15} />
                <span>
                  {hasClaim
                    ? `Selected Claim ${selectedClaim.id}`
                    : 'Select a claim first'}
                </span>
                {effectiveMode === 'claim' && (
                  <Check size={14} />
                )}
              </button>
            </div>
          )}
        </div>
      </div> */}

      {/* Message history */}
      <div className="chat-messages" aria-live="polite">
        {messages.map((message) => (
          <div
            key={message.id}
            className={`chat-message ${message.role}`}
          >
            {message.role === 'assistant' && (
              <div className="chat-avatar">
                <Sparkles size={15} />
              </div>
            )}


            <div
              className={`chat-bubble ${
                message.error ? "error" : ""
              }`}
            >
              {message.role === "user" && message.scope === "paper" && (
                <div className="chat-message-scope">
                  <BookOpen size={13} />
                  <span>Full paper</span>
                </div>
              )}
              {message.contexts?.length > 0 && (
                <div className="chat-message-contexts">
                  {message.contexts.map((item) => (
                    <div
                      key={item.context_id}
                      className="chat-message-context"
                    >
                      <strong>{item.label}</strong>
                      <p>{item.preview}</p>
                    </div>
                  ))}
                </div>
              )}

              <div className="chat-markdown">
                {message.role === "assistant" ? (
                  <CitationMarkdown
                    content={message.content}
                    referenceIndex={message.reference_index}
                    onCitationClick={(source) => onCitationClick?.(source)}
                  />
                ) : (
                  String(message.content ?? "").replace(/\n{3,}/g, "\n\n").trim()
                )}
              </div>
                {message.role === "assistant" &&
                  message.need_extend === true && (
                    <div className="chat-scope-expansion">
                      {message.scope_expanded ? (
                        <span className="chat-scope-expanded">
                          <CheckCircle2 size={15} />
                          Full paper search requested
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="chat-expand-button"
                          disabled={isSending}
                          onClick={() => onExpandScope?.(message.id)}
                        >
                          <BookOpen size={15} />
                          Search full paper
                        </button>
                      )}
                    </div>
                  )}
            </div>

          </div>
        ))}

        {isSending && (
          <div className="chat-message assistant">
            <div className="chat-avatar">
              <Sparkles size={15} />
            </div>

            <div className="chat-bubble thinking">
              <LoaderCircle
                size={15}
                className="chat-spinner"
              />
              <span>Thinking...</span>
            </div>
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {/* Message composer */}
      <div className="chat-composer-container">

        {pendingContexts.length > 0 && (
          <div className="chat-pending-contexts">
            <div className="chat-pending-label">
              Attached paper context
            </div>

            {pendingContexts.map((item) => (
              <div
                key={item.context_id}
                className="chat-context-attachment"
              >
                <div className="chat-attachment-header">
                  <span>{item.label}</span>

                  <button
                    type="button"
                    onClick={() => onRemoveContext?.(item.context_id)}
                    aria-label="Remove context"
                  >
                    ×
                  </button>
                </div>

                <div className="chat-attachment-preview">
                  {item.preview}
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="chat-composer">
          <textarea
            ref={textareaRef}
            value={input}
            onChange={(event) =>
              setInput(event.target.value)
            }
            onKeyDown={handleKeyDown}
            placeholder= 'Ask something about...'
            rows={2}
            disabled={isSending}
          />

          <div className="chat-composer-footer">
            <span>Enter to send · Shift+Enter for new line</span>

            <button
              type="button"
              className="chat-send-button"
              onClick={handleSend}
              disabled={!input.trim() || isSending}
              aria-label="Send message"
            >
              <ArrowUp size={18} />
            </button>
          </div>
        </div>

        <div className="chat-footer-note">
          {onSendMessage
            ? 'AI responses may contain mistakes.'
            : 'Demo mode · Backend not connected'}
        </div>
        {error && (
          <div className="chat-error" role="alert">
            {error}
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * Temporary response for UI testing.
 * Replace with a FastAPI / LangGraph endpoint later.
 */
function getMockResponse(context) {
  if (context.mode === 'claim') {
    return (
      `You are exploring ${context.claimId}. ` +
      'This is a frontend demonstration. Once the backend is connected, ' +
      'I will be able to explain this claim and its supporting evidence.'
    );
  }

  return (
    'This is a frontend demonstration. Once the backend is connected, ' +
    'I will be able to answer questions about the paper and help you ' +
    'explore its claims and evidence.'
  );
}
