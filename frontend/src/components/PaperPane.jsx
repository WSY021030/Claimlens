import { useEffect, useRef, useState } from 'react';
import { ExternalLink } from 'lucide-react';

import usePaperSelection from './hooks/usePaperSelection';
import SelectionToolbar from './SelectionToolbar';
import './SelectionToolbar.css';

import {
  highlightPaper,
  clearPaperHighlights,
  focusPaperNode,
  installPaperHighlightStyles,
} from "./utils/claimHighlighter.js";


const PAPER_ELEMENT_SELECTOR = [
  '[data-source-id]',
  'figure[id]',
  '.equation[id]',
].join(', ');


function ProcessedPaper({
  source,
  selectedId,
  onSelect,
  onSelectionAction,
  targetSectionId,
  analysis = null,
  showClaimHighlights = true,
  showEvidenceHighlights = true,
  targetElementId,
  navigationRequest = 0,
  onDocumentIndex,
}) {
  const iframeRef = useRef(null);
  const focusedElementRef = useRef(null);
  const [loadError, setLoadError] = useState(false);
  // const [setAnalysis] = useState(null);
  const [iframeReady, setIframeReady] = useState(false);

  const htmlUrl = source.htmlUrl;



  const {
    selection,
    toolbar,
    clearSelection
  } = usePaperSelection(iframeRef, htmlUrl);

  // Clear the extraction selection when focusing a Graph node.
  useEffect(() => {
    if (!iframeReady || !selectedId || !analysis) {
      return;
    }

    clearSelection();
  }, [
    selectedId,
    analysis,
    iframeReady,
    clearSelection,
  ]);

  // Graph focus is independent of user selection.

  const focusElement = (id, shouldScroll = true) => {
    const doc = iframeRef.current?.contentDocument;
    if (!doc) return;

    focusPaperNode(doc, analysis, id, {
      scroll: shouldScroll,
    });
  };

  // Automatically highlight claims after HTML and JSON are loaded.

useEffect(() => {
  if (!iframeReady) return;

  const doc = iframeRef.current?.contentDocument;
  if (!doc) return;

  installPaperHighlightStyles(doc);

  // Before Analyze, or while Analyze is running:
  // no analysis highlights.
  if (!analysis) {
    clearPaperHighlights(doc);
    return;
  }

  // After Analyze completes:
  // highlight claims and evidence.
  const result = highlightPaper(doc, analysis, {
    showClaims: showClaimHighlights && !selectedId,
    showEvidence: showEvidenceHighlights && !selectedId,
  });

  console.log(
    "[ClaimLens] Analysis highlights applied:",
    result
  );

  return () => {
    clearPaperHighlights(doc);
  };
}, [
  analysis,
  iframeReady,
  htmlUrl,
  showClaimHighlights,
  showEvidenceHighlights,
  selectedId,
]);



  // Focus the selected Graph node after persistent highlights update.
  useEffect(() => {
    if (!iframeReady) return;

    const doc = iframeRef.current?.contentDocument;
    if (!doc) return;

    if (!analysis) return;

    const success = focusPaperNode(
      doc,
      analysis,
      selectedId,
      { scroll: Boolean(selectedId) }
    );

    console.log(
      "[ClaimLens] Graph to Paper:",
      selectedId,
      success
    );
  }, [
    selectedId,
    analysis,
    iframeReady,
    htmlUrl,
    showClaimHighlights,
  showEvidenceHighlights,
  ]);

  // Section navigation.

  // Section navigation.
  useEffect(() => {
    if (!targetSectionId) return;

    const doc = iframeRef.current?.contentDocument;
    const section = doc?.getElementById(targetSectionId);

    section?.scrollIntoView({
      behavior: "smooth",
      block: "start"
    });
  }, [targetSectionId, htmlUrl]);

  useEffect(() => {
    setLoadError(false);
    setIframeReady(false);
    focusedElementRef.current = null;
  }, [htmlUrl]);

  // Navigate to a specific source figure, table, or reference.
  useEffect(() => {
    if (!iframeReady || !targetElementId) return;

    const doc = iframeRef.current?.contentDocument;
    const element = doc?.getElementById(targetElementId);

    if (!element) {
      console.warn(
        "Source element not found:",
        targetElementId
      );
      return;
    }

    element.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  }, [
    targetElementId,
    navigationRequest,
    iframeReady,
    htmlUrl,
  ]);


  const handleIframeLoad = () => {
    const iframe = iframeRef.current;
    const doc = iframe?.contentDocument;

    if (!doc) return;

    // Build a navigation index from the standardized paper.
    const cleanText = (value) =>
      (value || "").replace(/\s+/g, " ").trim();

    const collectFigures = (kind, fallback) =>
      Array.from(
        doc.querySelectorAll(`figure[data-kind="${kind}"][id]`)
      ).map((node, index) => ({
        id: node.id,
        title:
          cleanText(
            node.querySelector(".figure-label")?.textContent
          ) || `${fallback} ${index + 1}`,
        description: cleanText(
          node.querySelector("figcaption")?.textContent
        ),
      }));

    const references = Array.from(
      doc.querySelectorAll("#references li[id]")
    ).map((node, index) => ({
      id: node.id,
      title: `[${index + 1}] ${cleanText(node.textContent).slice(0, 90)}`,
    }));

    onDocumentIndex?.({
      figure: collectFigures("figure", "Figure"),
      table: collectFigures("table", "Table"),
      reference: references,
    });


    if (!doc.getElementById("claimlens-interaction-style")) {
      const style = doc.createElement("style");
      style.id = "claimlens-interaction-style";

      style.textContent = `
        [data-source-id],
        figure[id],
        .equation[id] {
          scroll-margin-top: 100px;
          transition: background-color 0.15s ease;
        }

        [data-source-id]:hover {
          background: rgba(59, 130, 246, 0.04);
          cursor: pointer;
        }

        .claimlens-user-selected {
          background: rgba(59, 130, 246, 0.13) !important;
          outline: 2px solid #3b82f6;
          outline-offset: 3px;
          border-radius: 3px;
        }

        .claimlens-focused {
          box-shadow: inset 3px 0 0 #8b5cf6;
        }

        ::selection {
          background: rgba(59, 130, 246, 0.28);
        }
      `;

      doc.head.appendChild(style);
    }

    focusElement(selectedId, false);
    setIframeReady(true);
  };

  const handleAction = (action, currentSelection) => {
    onSelectionAction?.(action, currentSelection);
  };

  if (!htmlUrl) {
    return (
      <div className="paper-pane-message">
        No processed HTML URL was provided.
      </div>
    );
  }

  return (
    <div
      className="uploaded-document-wrap"
      style={{ position: "relative" }}
    >
      {loadError ? (
        <div className="paper-pane-message">
          Unable to load the processed paper.
        </div>
      ) : (
        <>
          <iframe
            key={htmlUrl}
            ref={iframeRef}
            title="Processed Research Paper"
            src={htmlUrl}
            className="uploaded-document-frame"
            onLoad={handleIframeLoad}
            onError={() => setLoadError(true)}
          />

          <SelectionToolbar
            selection={selection}
            position={toolbar}
            onAction={handleAction}
            onClear={clearSelection}
          />
        </>
      )}
    </div>
  );
}


export default function PaperPane({
  source,
  selectedId,
  onSelect,
  onSelectionAction,
  targetSectionId,
  analysis = null,
  showClaimHighlights = true,
  showEvidenceHighlights = true,
  targetElementId,
  navigationRequest = 0,
  onDocumentIndex,
}) {
  if (source?.type === 'processed-html') {
    return (
      <ProcessedPaper
        source={source}
        selectedId={selectedId}
        onSelect={onSelect}
        onSelectionAction={onSelectionAction}
        targetSectionId={targetSectionId}
        targetElementId={targetElementId}
        navigationRequest={navigationRequest}
        onDocumentIndex={onDocumentIndex}
        analysis={analysis}
        showClaimHighlights={showClaimHighlights}
        showEvidenceHighlights={showEvidenceHighlights}
      />
    );
  }

  if (source?.type === 'pdf') {
    return (
      <div className="uploaded-document-wrap">
        <div className="mock-analysis-banner">
          Uploaded PDF preview
        </div>

        <iframe
          title="Uploaded PDF"
          src={source.objectUrl}
          className="uploaded-document-frame"
        />
      </div>
    );
  }

  if (source?.type === 'html') {
    return (
      <div className="uploaded-document-wrap">
        <div className="mock-analysis-banner">
          Uploaded HTML preview
        </div>

        <iframe
          title="Uploaded HTML"
          srcDoc={source.html}
          sandbox=""
          className="uploaded-document-frame"
        />
      </div>
    );
  }

  return (
    <MockPaper
      selectedId={selectedId}
      onSelect={onSelect}
    />
  );
}


function MockPaper({ selectedId, onSelect }) {
  const refs = useRef({});
  useEffect(() => {
    refs.current[selectedId]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [selectedId]);

  const register = (id) => (el) => { refs.current[id] = el; };

  return (
    <article className="paper-page">
      <h2>3.2&nbsp;&nbsp; Study Procedure</h2>
      <p>We conducted a within-subjects study with 24 participants. Participants completed two ideation tasks with the baseline and AI-assisted interfaces. Each task lasted 15 minutes.</p>

      <ClickableBlock refFn={register('C7')} id="C7" tone="claim" selectedId={selectedId} onSelect={onSelect}>
        Participants using our system generated significantly more diverse ideas than in the baseline condition (p &lt; 0.05).
      </ClickableBlock>

      <ClickableBlock refFn={register('E1')} id="E1" tone="evidence" selectedId={selectedId} onSelect={onSelect}>
        The diversity score was computed using semantic distance between generated ideas (Equation 1). Two independent coders also rated the novelty of each idea, with high inter-rater reliability (κ = 0.82).
      </ClickableBlock>

      <div className="equation-block">
        <span>D = </span><span className="fraction"><i>1</i><i>n</i></span><span> Σ distance(eᵢ, centroid)</span><b>(1)</b>
      </div>

      <ClickableFigure refFn={register('F3')} id="F3" selectedId={selectedId} onSelect={onSelect} />

      <ClickableBlock refFn={register('R12')} id="R12" tone="reference" selectedId={selectedId} onSelect={onSelect}>
        This finding aligns with prior work on creativity support tools [12], which suggest that human–AI collaboration can help users explore more diverse ideas.
      </ClickableBlock>

      <h2>3.3&nbsp;&nbsp; Measures</h2>
      <p>We measured idea diversity, novelty, and usefulness using established metrics and self-report instruments.</p>

      <h2>4.&nbsp;&nbsp; Results</h2>
      <ClickableBlock refFn={register('C8')} id="C8" tone="claim" selectedId={selectedId} onSelect={onSelect}>
        Participants reported lower perceived effort when using the AI-assisted interface than when using the baseline interface.
      </ClickableBlock>
      <ClickableBlock refFn={register('E3')} id="E3" tone="evidence" selectedId={selectedId} onSelect={onSelect}>
        Perceived effort was lower in the AI-assisted condition (M = 3.2, SD = 1.1) than the baseline condition (M = 4.1, SD = 1.2).
      </ClickableBlock>
      <MockTable refFn={register('T3')} id="T3" selectedId={selectedId} onSelect={onSelect} />
    </article>
  );
}

function ClickableBlock({ id, tone, children, selectedId, onSelect, refFn }) {
  return (
    <div ref={refFn} className={`paper-highlight ${tone} ${selectedId === id ? 'active' : ''}`} onClick={() => onSelect(id)}>
      <span className="paper-id">{id}</span>
      <span>{children}</span>
      <ExternalLink size={14} />
    </div>
  );
}

function ClickableFigure({ id, selectedId, onSelect, refFn }) {
  return (
    <figure ref={refFn} className={`paper-figure ${selectedId === id ? 'active' : ''}`} onClick={() => onSelect(id)}>
      <span className="paper-id figure-id">F3</span>
      <div className="large-chart">
        <div className="chart-axis y" /><div className="chart-axis x" />
        <div className="bar gray"><i /></div><div className="bar blue"><i /></div>
        <span className="bar-label first">Baseline</span><span className="bar-label second">Our system</span>
        <span className="y-label">Number of ideas</span>
      </div>
      <figcaption><strong>Figure 3.</strong> Number of ideas generated by condition.</figcaption>
    </figure>
  );
}

function MockTable({ id, selectedId, onSelect, refFn }) {
  return (
    <div ref={refFn} className={`paper-table ${selectedId === id ? 'active' : ''}`} onClick={() => onSelect(id)}>
      <span className="paper-id table-id">T3</span>
      <table><thead><tr><th>Condition</th><th>Mean effort</th><th>SD</th></tr></thead><tbody><tr><td>Baseline</td><td>4.1</td><td>1.2</td></tr><tr><td>AI-assisted</td><td>3.2</td><td>1.1</td></tr></tbody></table>
    </div>
  );
}
