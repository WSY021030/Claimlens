
import { useMemo, useState, useEffect, useRef } from "react";
import {
  prepareClaimSelection,
  submitClaimExtraction,
  waitForClaimTask,
  loadSavedClaims,
} from "../api/claimOnly.js";
import {
  ArrowLeft,
  BookOpen,
  FileText,
  Search,
  LayoutGrid,
  MessageSquareText,
  Highlighter,
  BarChart3,
  Table2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Plus,
  Network,
  ListTree,
  PanelLeftClose,
  PanelLeftOpen,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import usePaperChat from "./hooks/usePaperChat";
import {
  runSelectedAnalysis,
  loadMappedAnalysis,
  loadReaderWorkspace,
  loadStandaloneEvidence,
} from "../api/selectedAnalysis.js";


import GraphPane from './GraphPane.jsx';
import PaperPane from './PaperPane.jsx';
import DetailPanel from './DetailPanel.jsx';
import { analysisToGraph } from '../lib/graphAdapter.js';
import RecentPapersPanel from './RecentPapersPanel.jsx';
// import { examplePapers } from '../data/mockAnalysis.js';
import { getRecentPapers } from '../api/papers.js';
import ChatPanel from './ChatPanel.jsx';

import './ReaderPage.css';

// const TEST_PAPER_SOURCE = {
//   type: "processed-html",
//   paperId: "acm_10_1145_3653982",
//   htmlUrl: "/acm_10_1145_3653982/standardlized.html",
// };


// Keep one current Mapping per Claim and only its actually adopted Evidence.
function mergeMappedResult(previous, incoming) {
  if (!previous) return incoming;
  if (previous.paper_id && previous.paper_id !== incoming.paper_id) {
    throw new Error("Mapping belongs to a different paper.");
  }
  if (previous.paper_revision && previous.paper_revision !== incoming.paper_revision) {
    throw new Error("Mapping belongs to a different paper revision.");
  }

  const claimPool = { ...(previous.claim_pool ?? {}), ...(incoming.claim_pool ?? {}) };
  const mappingByClaim = {
    ...(previous.mapping_by_claim ?? {}),
    ...(incoming.mapping_by_claim ?? {}),
  };
  const activeMappingIds = new Set(Object.values(mappingByClaim));
  const allMappings = { ...(previous.mappings ?? {}), ...(incoming.mappings ?? {}) };
  const mappings = Object.fromEntries(
    Object.entries(allMappings).filter(([id]) => activeMappingIds.has(id))
  );
  const usedEvidenceIds = new Set();
  for (const mapping of Object.values(mappings)) {
    for (const analysis of mapping.claim_analyses ?? []) {
      for (const id of analysis.evidence_ids_used ?? []) usedEvidenceIds.add(id);
    }
  }
  const allEvidence = { ...(previous.evidence_pool ?? {}), ...(incoming.evidence_pool ?? {}) };
  const evidencePool = Object.fromEntries(
    Object.entries(allEvidence).filter(([id]) => usedEvidenceIds.has(id))
  );

  return {
    ...previous,
    paper_id: incoming.paper_id,
    paper_revision: incoming.paper_revision,
    analysis_stage: "mapping",
    claim_pool: claimPool,
    evidence_pool: evidencePool,
    mappings,
    mapping_by_claim: mappingByClaim,
  };
}

function readScopePreference(paperId, revision, taskId) {
  try {
    const value = JSON.parse(localStorage.getItem(`claimlens.scope.v1.${paperId}`) || "null");
    if (value?.revision === revision && value?.taskId === taskId && value.scope === "all") return "all";
  } catch { /* View preference is optional. */ }
  return "current";
}

function rememberScopePreference(paperId, revision, taskId, scope) {
  try {
    localStorage.setItem(`claimlens.scope.v1.${paperId}`, JSON.stringify({ revision, taskId, scope }));
  } catch { /* The server workspace remains authoritative. */ }
}

const DOCUMENT_CATALOG_PAGE_SIZE = 20;
const DOCUMENT_MEDIA_PAGE_SIZE = 10;
const EMPTY_DOCUMENT_CATALOG = {
  kind: null, items: [], total: 0, snapshotId: null, page: 0,
  paperId: null, revision: null, loading: false, error: null,
};

export default function ReaderPage({
  paper,
  documentSource,
  selectedId,
  onSelect,
  onNewAnalysis,
  onOpenPaper,
}) {
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [direction, setDirection] = useState('RADIAL');

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [chatFocused, setChatFocused] = useState(false);
  const [chatHeightPercent, setChatHeightPercent] = useState(() => {
    try {
      const saved = Number(window.localStorage.getItem("claimlens.chatHeightPercent.v1"));
      if (Number.isFinite(saved) && saved >= 22 && saved <= 80) return saved;
    } catch { /* Chat layout preferences are optional. */ }
    return 45;
  });
  const chatRegionRef = useRef(null);
  const chatResizeRef = useRef(null);

  useEffect(() => {
    try {
      window.localStorage.setItem("claimlens.chatHeightPercent.v1", String(chatHeightPercent));
    } catch { /* Ignore storage restrictions; current layout still works. */ }
  }, [chatHeightPercent]);

  function updateChatHeightFromPointer(event) {
    if (!chatResizeRef.current || !chatRegionRef.current) return;
    const bounds = chatRegionRef.current.getBoundingClientRect();
    if (!bounds.height) return;
    const height = ((bounds.bottom - event.clientY) / bounds.height) * 100;
    setChatHeightPercent(Math.round(Math.min(80, Math.max(22, height))));
  }

  function startChatResize(event) {
    if (event.button !== 0 || chatFocused) return;
    event.preventDefault();
    chatResizeRef.current = { pointerId: event.pointerId };
    event.currentTarget.setPointerCapture(event.pointerId);
    updateChatHeightFromPointer(event);
  }

  function stopChatResize(event) {
    if (chatResizeRef.current?.pointerId === event.pointerId) {
      chatResizeRef.current = null;
    }
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function handleChatResizeKeyboard(event) {
    const increase = event.key === "ArrowUp";
    const decrease = event.key === "ArrowDown";
    if (!increase && !decrease && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    setChatHeightPercent((current) => event.key === "Home"
      ? 80
      : event.key === "End"
        ? 22
        : Math.min(80, Math.max(22, current + (increase ? 5 : -5))));
  }
  const sidebarScrollRef = useRef(null);
  const documentListTopRef = useRef(null);
  const [navPage, setNavPage] = useState(0);
  const [catalogReload, setCatalogReload] = useState(0);

  function changeDocumentPage(nextPage) {
    if (nextPage < 0 || nextPage === navPage) return;
    setNavPage(nextPage);
    const scrollPane = sidebarScrollRef.current;
    const list = documentListTopRef.current;
    if (scrollPane && list) {
      const newTop = list.getBoundingClientRect().top -
        scrollPane.getBoundingClientRect().top + scrollPane.scrollTop - 8;
      scrollPane.scrollTo({ top: Math.max(0, newTop), behavior: "smooth" });
    }
  }

  const [sectionsOpen, setSectionsOpen] = useState(true);
  const [layersOpen, setLayersOpen] = useState(true);
  const [activeNav, setActiveNav] = useState('overview');
  const [activeTab, setActiveTab] = useState('graph');
  const [paperSections, setPaperSections] = useState([]);
  const [activeSectionId, setActiveSectionId] = useState(null);
  const [sectionsLoading, setSectionsLoading] = useState(false);
  const [sectionsError, setSectionsError] = useState(null);

  // const [analysis, setAnalysis] = useState(null);
  // const [analysisLoading, setAnalysisLoading] = useState(false);
  const [showClaimHighlights, setShowClaimHighlights] = useState(true);

  const [mappingAnalysis, setMappingAnalysis] = useState(null);
  const [analysisStatus, setAnalysisStatus] = useState("idle");
  const [selectedGraphId, setSelectedGraphId] = useState(null);

  // Canonical paper data from FastAPI
  const [canonicalPaper, setCanonicalPaper] = useState(null);
  // Both saved catalogs are read-only and load one page at a time.
  const [documentCatalog, setDocumentCatalog] = useState(EMPTY_DOCUMENT_CATALOG);

  // Selection-based Claim-only analysis
  // null: no selection was extracted during this page session.
  // []: extraction completed but returned no Claims.
  const [selectionClaims, setSelectionClaims] = useState(null);
  const [claimView, setClaimView] = useState("all");
  const [currentViewType, setCurrentViewType] = useState("claim");
  const [workspaceTaskId, setWorkspaceTaskId] = useState(null);
  const [selectionAnalysisLoading, setSelectionAnalysisLoading] = useState(false);
  const [selectionAnalysisError, setSelectionAnalysisError] = useState(null);
  const [selectionTaskId, setSelectionTaskId] = useState(null);
  const [selectionTaskStatus, setSelectionTaskStatus] = useState(null);
  const analysisControllerRef = useRef(null);
  const restoreControllerRef = useRef(null);

  const [targetSectionId, setTargetSectionId] = useState(null);
  const [documentItems, setDocumentItems] = useState({
    figure: [],
    table: [],
    reference: [],
  });

  const [targetElementId, setTargetElementId] = useState(null);
  const [navigationRequest, setNavigationRequest] = useState(0);

  const navigateToElement = (elementId) => {
    if (!elementId) return;

    setTargetElementId(elementId);
    setNavigationRequest((value) => value + 1);
  };

  // Recent Papers from FastAPI
  const [recentPapers, setRecentPapers] = useState([]);
  const [recentPapersLoading, setRecentPapersLoading] = useState(true);
  const [recentPapersError, setRecentPapersError] = useState(null);

  useEffect(() => {
    let cancelled = false;

    async function loadRecentPapers() {
      setRecentPapersLoading(true);
      setRecentPapersError(null);

      try {
        const papers = await getRecentPapers();

        if (!cancelled) {
          setRecentPapers(
            Array.isArray(papers) ? papers : []
          );
        }
      } catch (error) {
        console.error('Failed to load recent papers:', error);

        if (!cancelled) {
          setRecentPapersError(error.message);
        }
      } finally {
        if (!cancelled) {
          setRecentPapersLoading(false);
        }
      }
    }

    loadRecentPapers();

    return () => {
      cancelled = true;
    };
  }, []);

      // Use the same source currently passed to PaperPane.
// For local testing, use processedPaperSource.
// Later, switch to documentSource from the backend.
  // const currentPaperSource = TEST_PAPER_SOURCE;
  const currentPaperSource = documentSource;
  
  const handleSectionClick = (sectionId) => {
    setActiveSectionId(sectionId);
    setTargetSectionId(sectionId);
  };
  const [layers, setLayers] = useState({ claims: true, evidence: true });
  const handleChatAnalysis = async (result, taskId, signal) => {
    // A successful chat task commits the same server-side workspace as Analysis.
    // Extension prompts and unanswerable responses do not replace it.
    if (!result.analysis || signal.aborted) return;
    const info = await refreshReaderWorkspace(result.paper_id, result.paper_revision, signal, { finishedTaskId: taskId });
    if (!signal.aborted && info?.workspace?.task_id !== taskId) {
      throw new Error("The latest saved workspace belongs to a different task.");
    }
  };
  const chat = usePaperChat({
    paperId: currentPaperSource?.paperId,
    paperRevision: canonicalPaper?.paper_id === currentPaperSource?.paperId ? canonicalPaper?.paper_revision : null,
    onAnalysisReceived: handleChatAnalysis,
    blocked: selectionAnalysisLoading,
  });
// Load analysis data when the current paper changes.

// Load the last successful task and its exact Mapping versions. No model calls.
const refreshReaderWorkspace = async (paperId, revision, signal, { finishedTaskId = null, prefetchedInfo = null } = {}) => {
  const info = prefetchedInfo ?? await loadReaderWorkspace(paperId, revision, signal);
  const savedClaims = await loadSavedClaims(paperId, revision, signal);
  if (signal.aborted) return info;
  const workspace = info.workspace;
  const plain = {
    paper_id: paperId, paper_revision: revision, analysis_stage: "claim",
    claim_pool: savedClaims, evidence_pool: {}, mappings: {}, mapping_by_claim: {},
  };
  if (!["completed", "partial"].includes(workspace?.status)) {
    setMappingAnalysis(plain);
    setSelectionClaims(null);
    setWorkspaceTaskId(null);
    setCurrentViewType("claim");
    setClaimView("all");
    setCategoryFilter("claim");
    setAnalysisStatus("completed");
    return info;
  }
  if (workspace.paper_id !== paperId || workspace.paper_revision !== revision ||
      !Array.isArray(workspace.claim_ids) || !workspace.claim_ids.every(id => Object.hasOwn(savedClaims, id))) {
    setMappingAnalysis(previous => previous ?? plain);
    throw new Error("Saved selection does not match the current paper revision or Claim pool.");
  }
  const isAnalysis = ["selected_analysis", "chat"].includes(workspace.operation);
  let mapped = plain;
  if (isAnalysis) {
    try {
      const exact = await loadMappedAnalysis(paperId, revision, workspace.claim_ids, signal,
        workspace.mapping_by_claim ?? {});
      const directIds = workspace.standalone_evidence_ids ?? [];
      const directPool = await loadStandaloneEvidence(paperId, revision, directIds, signal);
      mapped = { ...exact, claim_pool: savedClaims,
        evidence_pool: { ...exact.evidence_pool, ...directPool },
        standalone_evidence_ids: directIds };
    } catch (error) {
      if (!signal.aborted) setMappingAnalysis(previous => previous ?? plain);
      throw error;
    }
  }
  if (signal.aborted) return info;
  const newSuccess = Boolean(finishedTaskId && workspace.task_id === finishedTaskId);
  const nextScope = newSuccess ? "current" : readScopePreference(paperId, revision, workspace.task_id);
  setMappingAnalysis(mapped);
  setSelectionClaims(workspace.claim_ids);
  setWorkspaceTaskId(workspace.task_id);
  setCurrentViewType(isAnalysis ? "mapping" : "claim");
  setClaimView(nextScope);
  setCategoryFilter(nextScope === "current" && isAnalysis ? "all" : "claim");
  setActiveNav(nextScope === "current" && isAnalysis ? "overview" : "claims");
  setSelectedGraphId(null);
  setActiveTab("graph");
  setAnalysisStatus("completed");
  if (newSuccess) rememberScopePreference(paperId, revision, workspace.task_id, "current");
  if (workspace.status === "partial") setSelectionAnalysisError("Saved analysis is partial. Only available results are shown.");
  return info;
};

const handleClaimOnly = async (selection) => {
  const paperId = currentPaperSource?.paperId;
  const paperRevision = canonicalPaper?.paper_revision;

  if (!paperId || !paperRevision) {
    setSelectionAnalysisError(
      "Canonical paper is not ready."
    );
    return;
  }

  analysisControllerRef.current?.abort();
  restoreControllerRef.current?.abort();

  const controller = new AbortController();
  analysisControllerRef.current = controller;

  setSelectionAnalysisLoading(true);
  setSelectionAnalysisError(null);
  setSelectionTaskStatus("validating");
  setSelectionTaskId(null);

  try {
    const scope = await prepareClaimSelection(
      paperId,
      paperRevision,
      selection,
      controller.signal
    );

    const requestId = crypto.randomUUID();
    let task;

    try {
      task = await submitClaimExtraction(
        paperId,
        paperRevision,
        scope,
        requestId,
        false,
        controller.signal
      );
    } catch (error) {
      if (error.code !== "SPEND_CONFIRMATION_REQUIRED") {
        throw error;
      }

      const confirmed = window.confirm(
        "Extract Claims using the AI model?\n\n" +
        "Maximum budget: $0.50 for this task.\n" +
        "Previously completed extraction ranges will be reused."
      );

      if (!confirmed) {
        setSelectionTaskStatus("cancelled");
        return;
      }

      task = await submitClaimExtraction(
        paperId,
        paperRevision,
        scope,
        requestId,
        true,
        controller.signal
      );
    }

    if (controller.signal.aborted) return;

    setSelectionTaskId(task.task_id);
    setSelectionTaskStatus(task.state);
    // Keep the currently selected saved Claim visible while the new task runs.
    setAnalysisStatus("running");

    const completedTask = await waitForClaimTask(
      task.task_id,
      controller.signal,
      setSelectionTaskStatus
    );

    if (controller.signal.aborted) return;

    const result = completedTask.result;

    if (!result || !result.claim_pool) {
      throw new Error(
        "Claim extraction finished without a valid result."
      );
    }

    const info = await refreshReaderWorkspace(paperId, paperRevision, controller.signal, {
      finishedTaskId: completedTask.task_id,
    });
    if (controller.signal.aborted) return;
    if (completedTask.state === "completed" && info?.workspace?.task_id !== completedTask.task_id) {
      throw new Error("Claims were saved, but the reader workspace was not updated.");
    }
    setSelectionTaskStatus(completedTask.state);
    if (completedTask.state === "partial") {
      setSelectionAnalysisError("Claim extraction was partial. The last successful selection is preserved.");
    }

    console.log(
      "[ClaimLens] Claim-only extraction:",
      {
        claimCount: Object.keys(result.claim_pool).length,
        cacheHit: result.cache_hit,
        status: completedTask.state,
      }
    );
  } catch (error) {
    if (controller.signal.aborted) return;

    console.error(
      "[ClaimLens] Claim-only extraction failed:",
      error
    );

    setSelectionAnalysisError(
      error.message || "Claim extraction failed."
    );
    setSelectionTaskStatus("failed");
    setAnalysisStatus("failed");
  } finally {
    if (!controller.signal.aborted) {
      setSelectionAnalysisLoading(false);
    }
  }
};

const handleFullAnalysis = async (selection) => {
  const paperId = currentPaperSource?.paperId;
  const revision = canonicalPaper?.paper_revision;
  if (!paperId || !revision || canonicalPaper?.paper_id !== paperId) {
    setSelectionAnalysisError("Canonical paper is not ready.");
    return;
  }

  analysisControllerRef.current?.abort();
  restoreControllerRef.current?.abort();
  const controller = new AbortController();
  analysisControllerRef.current = controller;
  setSelectionAnalysisLoading(true);
  setSelectionAnalysisError(null);
  setSelectionTaskStatus("validating");
  setSelectionTaskId(null);

  try {
    const task = await runSelectedAnalysis(
      paperId, revision, selection, controller.signal, setSelectionTaskStatus
    );
    if (controller.signal.aborted) return;
    if (!task) {
      setSelectionTaskStatus("cancelled");
      return;
    }

    const outcome = task.result;
    if (!outcome || !Array.isArray(outcome.claim_ids)) {
      throw new Error("Selected Analysis finished without a saved Claim scope.");
    }

    const info = await refreshReaderWorkspace(paperId, revision, controller.signal, {
      finishedTaskId: task.task_id,
    });
    if (controller.signal.aborted) return;
    if (task.state === "completed" && info?.workspace?.task_id !== task.task_id) {
      throw new Error("Analysis was saved, but the reader workspace was not updated.");
    }
    setSelectionTaskStatus(task.state);

    if (task.state === "partial") {
      setSelectionAnalysisError(
        info?.workspace?.task_id === task.task_id
          ? "Selected Analysis is partial. Available Mapping results are shown."
          : "Selected Analysis was partial without usable Mapping. The last successful selection is preserved."
      );
    }
  } catch (error) {
    if (controller.signal.aborted) return;
    console.error("[ClaimLens] Selected Analysis failed:", error);
    setSelectionAnalysisError(error.message || "Selected Analysis failed.");
    setSelectionTaskStatus("failed");
    setAnalysisStatus("failed");
    // Intentionally do not clear saved Claims, Evidence or Mapping.
  } finally {
    if (!controller.signal.aborted) setSelectionAnalysisLoading(false);
  }
};

const handleSelectionAction = async (action, selection) => {
  if (["analyze", "analysis", "evidence"].includes(action) && (selectionAnalysisLoading || chat.sending)) {
    setSelectionAnalysisError("A selection task is running or being restored. Please wait for it to finish.");
    return;
  }
  if (action === "analyze") {
    await handleClaimOnly(selection);
    return;
  }

  if (action === "analysis" || action === "evidence") {
    await handleFullAnalysis(selection);
    return;
  }

  if (action === "chat") {
    chat.addChatContext(selection);
  }
};

  useEffect(() => {
    analysisControllerRef.current?.abort();
    setSelectionAnalysisLoading(false);
    setSelectionTaskStatus(null);
    setMappingAnalysis(null);
    setAnalysisStatus("idle");
    setSelectedGraphId(null);

    const paperId = currentPaperSource?.paperId;
    setCanonicalPaper(null);
    setSelectionClaims(null);
    setWorkspaceTaskId(null);
    setClaimView("all");
    setCurrentViewType("claim");
    setSelectionAnalysisError(null);
    setSelectionTaskId(null);

    if (!paperId || currentPaperSource?.type !== 'processed-html') {
      setPaperSections([]);
      setActiveSectionId(null);
      return;
    }

    const controller = new AbortController();

    const loadSections = async () => {
      setSectionsLoading(true);
      setSectionsError(null);
      setPaperSections([]);
      setActiveSectionId(null);
      setCanonicalPaper(null);

      try {
        const baseUrl = `/api/papers/${encodeURIComponent(paperId)}`;

        // Load the real paper metadata and section outline.
        const [paperResponse, sectionsResponse] = await Promise.all([
          fetch(baseUrl, { signal: controller.signal }),
          fetch(`${baseUrl}/sections?offset=0&limit=100`, {
            signal: controller.signal,
          }),
        ]);

        if (!paperResponse.ok) {
          throw new Error(
            `Failed to load paper metadata: HTTP ${paperResponse.status}`
          );
        }

        if (!sectionsResponse.ok) {
          throw new Error(
            `Failed to load sections: HTTP ${sectionsResponse.status}`
          );
        }

        const [paperResult, sectionsResult] = await Promise.all([
          paperResponse.json(),
          sectionsResponse.json(),
        ]);

        if (
          paperResult.status !== "success" ||
          sectionsResult.status !== "success"
        ) {
          throw new Error("Backend returned an unsuccessful response.");
        }

        const paperData = paperResult.data;
        const sectionsData = sectionsResult.data;

        if (
          !paperData?.paper_revision ||
          !Array.isArray(sectionsData?.items)
        ) {
          throw new Error("Invalid paper or section data.");
        }

        if (
          paperData.paper_id !== sectionsData.paper_id ||
          paperData.paper_revision !== sectionsData.paper_revision
        ) {
          throw new Error("Paper and section versions do not match.");
        }

        if (controller.signal.aborted) return;

        setCanonicalPaper(paperData);
        setPaperSections(sectionsData.items);

      } catch (error) {
        if (error.name !== "AbortError") {
          console.error("Failed to load sections:", error);
          setSectionsError(error.message);
        }
      } finally {
        if (!controller.signal.aborted) {
          setSectionsLoading(false);
        }
      }
    };


    loadSections();

    return () => {
      controller.abort();
      analysisControllerRef.current?.abort();
    };
  }, [currentPaperSource?.paperId, currentPaperSource?.type]);

  // Switching papers must not display the previous paper's catalog page.
  useEffect(() => {
    setNavPage(0);
    setDocumentCatalog(EMPTY_DOCUMENT_CATALOG);
    setCatalogReload((value) => value + 1);
  }, [currentPaperSource?.paperId]);

  // Refresh saved global counts after a completed task or workspace restore.
  // This reads the existing overview endpoint; it never starts model work.
  useEffect(() => {
    const paperId = currentPaperSource?.paperId;
    const revision = canonicalPaper?.paper_revision;
    if (currentPaperSource?.type !== "processed-html" || !paperId ||
        canonicalPaper?.paper_id !== paperId || !revision) return;
    const controller = new AbortController();
    fetch(`/api/papers/${encodeURIComponent(paperId)}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Overview HTTP ${response.status}`);
        const payload = await response.json();
        return payload.data ?? payload;
      })
      .then((next) => {
        if (controller.signal.aborted || next.paper_id !== paperId ||
            next.paper_revision !== revision || !next.counts) return;
        setCanonicalPaper((current) => {
          if (current?.paper_id !== paperId || current.paper_revision !== revision) return current;
          const oldCounts = current.counts ?? {};
          const countsChanged = Object.entries(next.counts).some(
            ([key, value]) => oldCounts[key] !== value
          );
          return countsChanged ? { ...current, counts: next.counts } : current;
        });
      })
      .catch((error) => {
        if (!controller.signal.aborted) console.warn("Unable to refresh saved counts:", error);
      });
    return () => controller.abort();
  }, [currentPaperSource?.paperId, currentPaperSource?.type,
      canonicalPaper?.paper_id, canonicalPaper?.paper_revision, mappingAnalysis]);

  // Read only the current page of the saved Claim or Evidence catalog.
  // A snapshot ID locks subsequent pages to the same saved analysis version.
  useEffect(() => {
    const kind = activeNav === "claims" ? "claims" : activeNav === "text" ? "evidence" : null;
    const paperId = currentPaperSource?.paperId;
    const revision = canonicalPaper?.paper_revision;
    if (!kind || currentPaperSource?.type !== "processed-html" || !paperId ||
        canonicalPaper?.paper_id !== paperId || !revision) return;

    const snapshotId = navPage > 0 && documentCatalog.kind === activeNav &&
      documentCatalog.paperId === paperId && documentCatalog.revision === revision
      ? documentCatalog.snapshotId : null;
    if (navPage > 0 && !snapshotId) return;

    const controller = new AbortController();
    const fetchPage = async () => {
      setDocumentCatalog((previous) => ({
        ...previous, kind: activeNav, paperId, revision, page: navPage,
        items: [], loading: true, error: null,
      }));
      try {
        const offset = navPage * DOCUMENT_CATALOG_PAGE_SIZE;
        const params = new URLSearchParams({
          offset: String(offset), limit: String(DOCUMENT_CATALOG_PAGE_SIZE),
        });
        if (snapshotId) params.set("snapshot_id", snapshotId);
        const response = await fetch(
          `/api/papers/${encodeURIComponent(paperId)}/${kind}?${params.toString()}`,
          { signal: controller.signal }
        );
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(payload.error?.message || `Saved ${kind} HTTP ${response.status}`);
        }
        const data = payload.data ?? payload;
        if (data.paper_id !== paperId || data.paper_revision !== revision ||
            !Array.isArray(data.items) || !data.snapshot_id ||
            !Number.isInteger(data.page?.total) || data.page?.offset !== offset) {
          throw new Error(`Saved ${kind} do not match this paper or page. Reopen the list.`);
        }
        if (controller.signal.aborted) return;
        setDocumentCatalog({
          kind: activeNav, paperId, revision, page: navPage,
          items: data.items, total: data.page.total, snapshotId: data.snapshot_id,
          loading: false, error: null,
        });
      } catch (error) {
        if (!controller.signal.aborted) {
          setDocumentCatalog((previous) => ({
            ...previous, kind: activeNav, paperId, revision, page: navPage,
            items: [], loading: false, error: error.message,
          }));
        }
      }
    };
    fetchPage();
    return () => controller.abort();
  }, [activeNav, navPage, currentPaperSource?.paperId, currentPaperSource?.type,
      canonicalPaper?.paper_id, canonicalPaper?.paper_revision, catalogReload,
      mappingAnalysis]);

  // New saved analysis can invalidate the server snapshot for a paged list.
  useEffect(() => {
    if (activeNav !== "claims" && activeNav !== "text") return;
    setNavPage(0);
    setDocumentCatalog(EMPTY_DOCUMENT_CATALOG);
    setCatalogReload((value) => value + 1);
  }, [mappingAnalysis]);

  // Restore the durable workspace when a paper opens, including after reload.
  useEffect(() => {
    const paperId = currentPaperSource?.paperId;
    const revision = canonicalPaper?.paper_revision;
    if (currentPaperSource?.type !== "processed-html" || !paperId ||
        canonicalPaper?.paper_id !== paperId || !revision) return;
    const controller = new AbortController();
    restoreControllerRef.current = controller;
    setSelectionAnalysisLoading(true);
    const restore = async () => {
      try {
        const info = await loadReaderWorkspace(paperId, revision, controller.signal);
        if (controller.signal.aborted) return;
        const pending = info?.pending_task;
        try {
          await refreshReaderWorkspace(paperId, revision, controller.signal, { prefetchedInfo: info });
        } catch (error) {
          // A running task can change the saved analysis snapshot during a read.
          // Reconnect to that existing task and reload after it finishes.
          if (!pending || !["queued", "running"].includes(pending.state)) throw error;
          if (!controller.signal.aborted) console.warn("Workspace will reload after the existing task finishes:", error);
        }
        if (controller.signal.aborted) return;
        if (pending?.state === "needs_reconciliation") {
          setSelectionAnalysisError("A previous task was interrupted. Saved results remain available; the task was not resubmitted.");
        } else if (pending && ["queued", "running"].includes(pending.state)) {
          setSelectionTaskId(pending.task_id);
          setSelectionTaskStatus(pending.state);
          try {
            const finished = await waitForClaimTask(pending.task_id, controller.signal, setSelectionTaskStatus);
            if (!controller.signal.aborted) {
              const restored = await refreshReaderWorkspace(paperId, revision, controller.signal, { finishedTaskId: finished.task_id });
              if (finished.state === "partial" && restored?.workspace?.task_id !== finished.task_id) {
                setSelectionAnalysisError("The task was partial. The last successful selection is preserved.");
              }
            }
          } catch (error) {
            if (!controller.signal.aborted) setSelectionAnalysisError(error.message);
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          console.error("[ClaimLens] Workspace restore failed:", error);
          setSelectionAnalysisError(`Unable to restore the workspace: ${error.message}`);
          setAnalysisStatus("failed");
        }
      } finally {
        if (!controller.signal.aborted) setSelectionAnalysisLoading(false);
      }
    };
    restore();
    return () => controller.abort();
  }, [currentPaperSource?.paperId, currentPaperSource?.type, canonicalPaper?.paper_id, canonicalPaper?.paper_revision]);

// Limit only the Graph display, leaving saved Claims, details, and source
// highlights backed by the full analysis.
const graphAnalysis = useMemo(() => {
  if (!mappingAnalysis) return null;

  const source = mappingAnalysis.data ?? mappingAnalysis;
  const selectedIds = new Set(selectionClaims ?? []);
  const claimPool = claimView === "all" ? (source.claim_pool ?? {}) : Object.fromEntries(
    Object.entries(source.claim_pool ?? {}).filter(([id]) => selectedIds.has(id))
  );

  // All Claims and Claim-only Current Selection never show Mapping relations.
  if (claimView === "all" || currentViewType === "claim") {
    return {
      paper_id: source.paper_id,
      paper_revision: source.paper_revision,
      analysis_stage: "claim",
      claim_pool: claimPool,
      evidence_pool: {},
      mappings: {},
      mapping_by_claim: {},
    };
  }

  const mappingByClaim = Object.fromEntries(
    Object.entries(source.mapping_by_claim ?? {}).filter(([id]) => selectedIds.has(id))
  );
  const mappingIds = new Set(Object.values(mappingByClaim));
  const mappings = Object.fromEntries(
    Object.entries(source.mappings ?? {}).filter(([id]) => mappingIds.has(id))
  );
  const evidenceIds = new Set(source.standalone_evidence_ids ?? []);
  for (const mapping of Object.values(mappings)) {
    for (const analysis of mapping.claim_analyses ?? []) {
      for (const id of analysis.evidence_ids_used ?? []) evidenceIds.add(id);
    }
  }
  const evidencePool = Object.fromEntries(
    Object.entries(source.evidence_pool ?? {}).filter(([id]) => evidenceIds.has(id))
  );
  return {
    paper_id: source.paper_id,
    paper_revision: source.paper_revision,
    analysis_stage: "mapping",
    claim_pool: claimPool,
    evidence_pool: evidencePool,
    mappings,
    mapping_by_claim: mappingByClaim,
    standalone_evidence_ids: source.standalone_evidence_ids ?? [],
  };
}, [mappingAnalysis, claimView, currentViewType, selectionClaims]);

// Convert the full analysis for document counts and node details.
// The GraphPane itself receives graphAnalysis, not this unfiltered view.
const graph = useMemo(() => {
  if (!mappingAnalysis) {
    return { nodes: [], edges: [] };
  }

  try {
    const result = analysisToGraph(mappingAnalysis);
    console.log(
      "Graph data:",
      analysisToGraph(mappingAnalysis)
    );

    return {
      nodes: Array.isArray(result?.nodes) ? result.nodes : [],
      edges: Array.isArray(result?.edges) ? result.edges : [],
    };
  } catch (error) {
    console.error("Mapping graph conversion failed:", error);
    return { nodes: [], edges: [] };
  }
}, [mappingAnalysis]);


// Details use the same scope as Graph. Source highlights retain all saved Claims.
const visibleGraph = useMemo(() => analysisToGraph(graphAnalysis), [graphAnalysis]);
const paperHighlightAnalysis = useMemo(() => graphAnalysis ? {
  ...graphAnalysis,
  claim_pool: mappingAnalysis?.claim_pool ?? {},
} : null, [graphAnalysis, mappingAnalysis]);
const selected = visibleGraph.nodes.find(node => node.id === selectedGraphId) ?? null;
const incidentEdges = visibleGraph.edges.filter(edge => selectedGraphId &&
  (edge.source === selectedGraphId || edge.target === selectedGraphId));

// Chat references are validated by the backend and are bound to each reply.
// Prefer visible Graph details; otherwise navigate to the original paper.
const handleChatCitationClick = (source) => {
  if (!source?.source_id) return;
  // A citation belongs to the saved answer that produced it. Never open a
  // different Mapping version merely because it analyzes the same Claim.
  setChatFocused(false);
  const sourceId = source.source_id;
  const mappingCitation = source.source_type === "mapping";
  const nodeId = mappingCitation ? source.claim_id : sourceId;
  const currentNode = graph.nodes.find((node) => node.id === nodeId);
  const mappingVersionMatches = mappingCitation &&
    currentViewType === "mapping" &&
    mappingAnalysis?.mapping_by_claim?.[source.claim_id] === sourceId &&
    currentNode?.data?.mappingId === sourceId &&
    (selectionClaims ?? []).includes(source.claim_id);

  // Mapping citations must point to this exact saved version, not just a
  // Claim with the same ID. For other sources the stable source ID is enough.
  const canOpenCurrentGraph = mappingCitation
    ? mappingVersionMatches
    : currentViewType === "mapping" && Boolean(currentNode) &&
      (source.source_type !== "claim" || (selectionClaims ?? []).includes(nodeId));

  if (canOpenCurrentGraph) {
    setClaimView("current");
    setCategoryFilter("all");
    setActiveNav("overview");
    setSelectedGraphId(nodeId);
    setActiveTab("details");
    rememberScopePreference(currentPaperSource?.paperId,
      canonicalPaper?.paper_revision, workspaceTaskId, "current");
    return;
  }

  // A Claim can also be viewed in the All Claims collection, whose content
  // does not make any unverified Mapping association.
  if (!mappingCitation && source.source_type === "claim" &&
      visibleGraph.nodes.some((node) => node.id === nodeId)) {
    setCategoryFilter("all");
    setSelectedGraphId(nodeId);
    setActiveTab("details");
    return;
  }

  // Historical Mapping versions may no longer be in the active workspace.
  // Navigate to their *original source text* rather than silently opening
  // the latest (potentially different) Mapping for the same Claim.
  if (source.source_element_id) {
    setSelectedGraphId(null);
    navigateToElement(source.source_element_id);
  }
};

// Document navigation counts use the full saved paper, not Graph nodes.
const counts = useMemo(() => {
  const sourceCounts = canonicalPaper?.counts ?? {};
  return {
    claim: sourceCounts.claims ?? Object.keys(mappingAnalysis?.claim_pool ?? {}).length,
    evidence: sourceCounts.evidence,
    figure: sourceCounts.figures,
    table: sourceCounts.tables,
    reference: sourceCounts.references,
  };
}, [canonicalPaper, mappingAnalysis]);

  const catalogPageReady = documentCatalog.kind === activeNav &&
    documentCatalog.page === navPage &&
    documentCatalog.paperId === currentPaperSource?.paperId &&
    documentCatalog.revision === canonicalPaper?.paper_revision;
  const allDocumentItems = documentItems[activeNav] || [];
  const visibleDocumentItems = (activeNav === "figure" || activeNav === "table")
    ? allDocumentItems.slice(navPage * DOCUMENT_MEDIA_PAGE_SIZE,
        (navPage + 1) * DOCUMENT_MEDIA_PAGE_SIZE)
    : allDocumentItems;

  const navigation = [
    {
      id: 'overview',
      label: 'Overview',
      icon: LayoutGrid,
    },
    {
      id: 'claims',
      label: 'Claims',
      icon: MessageSquareText,
      count: counts.claim,
    },
    {
      id: 'text',
      label: 'Evidence',
      icon: Highlighter,
      count: counts.evidence,
    },
    {
      id: 'figure',
      label: 'Figures',
      icon: BarChart3,
      count: counts.figure,
    },
    {
      id: 'table',
      label: 'Tables',
      icon: Table2,
      count: counts.table,
    },
    {
      id: 'reference',
      label: 'References',
      icon: BookOpen,
      count: counts.reference,
    },
  ];

  // Apply the selected category to the graph.

  function handleNavigation(id) {
    setActiveNav(id);
    setNavPage(0);
    setDocumentCatalog(EMPTY_DOCUMENT_CATALOG);
    setCatalogReload((value) => value + 1);

    if (id === "overview") {
      setCategoryFilter("all");
    } else if (id === "claims") {
      // Left Claims shows the full saved collection, not the last selection.
      setClaimView("all");
      rememberScopePreference(currentPaperSource?.paperId,
        canonicalPaper?.paper_revision, workspaceTaskId, "all");
      setCategoryFilter("claim");
    } else if (id === "text") {
      // Show the current Analysis's adopted Evidence, without Claims or edges.
      if (currentViewType === "mapping" && selectionClaims !== null) {
        setClaimView("current");
        rememberScopePreference(currentPaperSource?.paperId,
          canonicalPaper?.paper_revision, workspaceTaskId, "current");
      }
      setSelectedGraphId(null);
      setSearchQuery("");
      setCategoryFilter("evidence");
    } else {
      setCategoryFilter(id);
    }

    setActiveTab("graph");

    if (id === "reference") {
      navigateToElement("references");
    }
  }


  function toggleLayer(key) {
    setLayers((previous) => ({
      ...previous,
      [key]: !previous[key],
    }));
  }

  return (
    <div className="cr-reader">
      {/* Global header */}
      <header className="cr-header">
        <div className="cr-header-left">
          <button
            className="cr-icon-button"
            onClick={() => setSidebarOpen(!sidebarOpen)}
            title={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
            aria-label="Toggle sidebar"
          >
            {sidebarOpen ? (
              <PanelLeftClose size={19} />
            ) : (
              <PanelLeftOpen size={19} />
            )}
          </button>

          <div className="cr-brand">
            <span className="cr-brand-icon">
              <BookOpen size={19} />
            </span>
            <strong>ClaimLens</strong>
          </div>

          <span className="cr-header-divider" />
          <span className="cr-workspace-label">Paper Reader</span>
        </div>

        
        <div className="cr-header-paper">
          <FileText size={17} />
          <div>
            <strong title={canonicalPaper?.metadata?.title || ""}>
              {canonicalPaper?.metadata?.title || "Loading paper..."}
            </strong>
            <small>
              {canonicalPaper?.metadata
                ? [
                    canonicalPaper.metadata.authors?.join(", "),
                    canonicalPaper.metadata.publication ||
                      canonicalPaper.metadata.source_platform,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : "Loading metadata..."}
            </small>
          </div>
        </div>


        <div className="cr-header-right">
          <button
            className="cr-back-button"
            onClick={onNewAnalysis}
          >
            <ArrowLeft size={16} />
            <span>Back to Home</span>
          </button>
        </div>
      </header>

      <div className={`cr-workspace${chatFocused ? " cr-chat-focus-mode" : ""}`}>
        {/* Left document sidebar */}
        {sidebarOpen && (
          <aside className="cr-sidebar">
            <div className="cr-sidebar-scroll" ref={sidebarScrollRef}>
              <div className="cr-sidebar-section">
                <div className="cr-sidebar-heading">
                  DOCUMENT
                </div>

                <div className="cr-nav-list">
                  {navigation.map((item) => {
                    const Icon = item.icon;

                    return (
                      <button
                        key={item.id}
                        className={`cr-nav-item ${
                          activeNav === item.id ? 'active' : ''
                        }`}
                        onClick={() => handleNavigation(item.id)}
                      >
                        <Icon size={17} />
                        <span>{item.label}</span>

                        {item.count !== undefined && (
                          <small>{item.count}</small>
                        )}
                      </button>
                    );
                  })}
                  {(["claims", "text"].includes(activeNav)) && (
                    <div ref={documentListTopRef} className="cr-sections-list cr-document-catalog"
                         aria-label={activeNav === "claims" ? "Saved Claims" : "Saved Evidence"}>
                      <div className="cr-section-status cr-catalog-caption">
                        {activeNav === "claims" ? "Saved Claims" : "Saved Evidence"} · Click an item to locate its source
                      </div>
                      {documentCatalog.error && (
                        <div className="cr-section-status" role="alert">
                          {documentCatalog.error} Reopen this section to refresh.
                        </div>
                      )}
                      {catalogPageReady && !documentCatalog.error && (
                        <SidebarPager
                          page={navPage}
                          pageSize={DOCUMENT_CATALOG_PAGE_SIZE}
                          total={documentCatalog.total}
                          loading={documentCatalog.loading}
                          onChange={changeDocumentPage}
                        />
                      )}
                      {(!catalogPageReady || documentCatalog.loading) && !documentCatalog.error && (
                        <div className="cr-section-status">Loading saved records...</div>
                      )}
                      {catalogPageReady && !documentCatalog.loading && !documentCatalog.error &&
                        documentCatalog.items.map((item) => (
                          <button
                            key={item.claim_id || item.evidence_id}
                            type="button"
                            className="cr-section-item cr-document-entry"
                            title={item.preview?.text || item.source_element_id}
                            onClick={() => navigateToElement(item.source_element_id)}
                          >
                            <strong>
                              {item.claim_id || item.evidence_id} · {item.kind || item.type}
                            </strong>
                            <span>{item.preview?.text || item.source_element_id}</span>
                          </button>
                        ))}
                      {catalogPageReady && !documentCatalog.loading && !documentCatalog.error &&
                        documentCatalog.items.length === 0 && (
                          <div className="cr-section-status">
                            {activeNav === "claims" ? "No saved Claims yet." : "No saved Evidence yet."}
                          </div>
                        )}
                    </div>
                  )}
                  {(["figure", "table", "reference"].includes(activeNav)) && (
                    <div ref={documentListTopRef} className="cr-sections-list cr-document-catalog">
                      {(["figure", "table"].includes(activeNav)) && (
                        <SidebarPager
                          page={navPage}
                          pageSize={DOCUMENT_MEDIA_PAGE_SIZE}
                          total={(documentItems[activeNav] || []).length}
                          onChange={changeDocumentPage}
                        />
                      )}
                      {visibleDocumentItems.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          className="cr-section-item"
                          title={item.description || item.title}
                          onClick={() => navigateToElement(item.id)}
                        >
                          <span>{item.title}</span>
                        </button>
                      ))}
                      {(documentItems[activeNav] || []).length === 0 && (
                        <div className="cr-section-status">No indexed items found.</div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              
              {/* Paper section navigation */}
              <div className="cr-sidebar-section">
                <button
                  className="cr-sidebar-heading collapsible"
                  onClick={() => setSectionsOpen(!sectionsOpen)}
                  aria-expanded={sectionsOpen}
                >
                  <span>SECTIONS</span>
                  {sectionsOpen ? (
                    <ChevronDown size={15} />
                  ) : (
                    <ChevronRight size={15} />
                  )}
                </button>

                {sectionsOpen && (
                  <div className="cr-sections-list">
                    {sectionsLoading ? (
                      <div className="cr-section-status">
                        Loading sections...
                      </div>
                    ) : sectionsError ? (
                      <div className="cr-section-status">
                        Unable to load sections.
                      </div>
                    ) : paperSections.length === 0 ? (
                      <div className="cr-section-status">
                        No sections available.
                      </div>
                    ) : (
                      paperSections.map((section) => (
                        <button
                          key={section.section_id}
                          type="button"
                          className={`cr-section-item ${
                            activeSectionId === section.section_id
                              ? 'active'
                              : ''
                          }`}
                          style={{
                            paddingLeft: `${
                              12 + (section.level - 1) * 14
                            }px`,
                          }}
                          title={section.title}
                          onClick={() =>
                            handleSectionClick(section.section_id)
                          }
                        >
                          <span>{section.title}</span>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>


              {/* Highlight preferences */}
              <div className="cr-sidebar-section">
                <button
                  className="cr-sidebar-heading collapsible"
                  onClick={() => setLayersOpen(!layersOpen)}
                  aria-expanded={layersOpen}
                >
                  <span>DISPLAY LAYERS</span>
                  {layersOpen ? (
                    <ChevronDown size={15} />
                  ) : (
                    <ChevronRight size={15} />
                  )}
                </button>

                {layersOpen && (
                  <div className="cr-layer-list">
                    {[
                      ['claims', 'Claim highlights'],
                      ['evidence', 'Evidence highlights'],
                    ].map(([key, label]) => (
                      <label className="cr-layer-item" key={key}>
                        <input
                          type="checkbox"
                          checked={layers[key]}
                          onChange={() => toggleLayer(key)}
                        />
                        <span>{label}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            </div>
            {recentPapersLoading ? (
              <div className="cr-section-status">
                Loading recent papers...
              </div>
            ) : recentPapersError ? (
              <div className="cr-section-status">
                Unable to load recent papers.
              </div>
            ) : (
              <RecentPapersPanel
                papers={recentPapers}
                currentPaperId={currentPaperSource?.paperId}
                onOpenPaper={(paperId) => {
                  if (
                    !paperId ||
                    paperId === currentPaperSource?.paperId
                  ) {
                    return;
                  }

                  onOpenPaper?.(paperId);
                }}
              />
            )}
            <div className="cr-sidebar-footer">
              <button
                className="cr-new-analysis"
                onClick={onNewAnalysis}
              >
                <Plus size={17} />
                New Analysis
              </button>
            </div>
          </aside>
        )}

        {/* Main paper viewer */}
        <section className="cr-paper-column">
          <div className="cr-panel-header">
            <div className="cr-panel-title">
              <FileText size={17} />
              <strong>Original Paper</strong>
            </div>

            <div className="cr-panel-actions">
              <label className="cr-search">
                <Search size={15} />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(event) =>
                    setSearchQuery(event.target.value)
                  }
                  placeholder="Search claims..."
                />
                {searchQuery && (
                  <button
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear search"
                  >
                    <X size={13} />
                  </button>
                )}
              </label>
            </div>
          </div>

          <div className="cr-paper-legend">
            <span className="cr-legend-item">
              <i className="claim" /> Claim
            </span>
            <span className="cr-legend-item">
              <i className="evidence" /> Evidence
            </span>
            <span className="cr-legend-item">
              <i className="figure" /> Figure
            </span>
            <span className="cr-legend-item">
              <i className="table" /> Table
            </span>
            <span className="cr-legend-item">
              <i className="reference" /> Reference
            </span>
          </div>

          <div className="cr-paper-content">
            <PaperPane
              source={currentPaperSource}
              selectedId={selectedGraphId ?? selectedId}
              onSelect={onSelect}
              targetSectionId={targetSectionId}
              targetElementId={targetElementId}
              navigationRequest={navigationRequest}
              onDocumentIndex={setDocumentItems}
              onSelectionAction={handleSelectionAction}
              analysis={paperHighlightAnalysis}
              showClaimHighlights={layers.claims && showClaimHighlights}
              showEvidenceHighlights={layers.evidence}
            />
          </div>
        </section>

        
        {/* Right analysis workspace */}
        <section
          className={`cr-analysis-column${chatFocused ? " cr-chat-focused" : ""}`}
          ref={chatRegionRef}
          style={{ "--cr-chat-height": `${chatHeightPercent}%` }}
        >

          {/* Upper area: Graph / Details */}
          <div className="cr-analysis-upper">

            <div className="cr-analysis-header">
              <div className="cr-panel-title">
                <Network size={18} />
                <strong>Analysis</strong>
              </div>

              <div className="cr-analysis-tabs">
                <button
                  className={activeTab === 'graph' ? 'active' : ''}
                  onClick={() => setActiveTab('graph')}
                >
                  <Network size={15} />
                  Graph
                </button>

                <button
                  className={activeTab === 'details' ? 'active' : ''}
                  onClick={() => setActiveTab('details')}
                >
                  <ListTree size={15} />
                  Details
                </button>
              </div>
            </div>

            {/* A new task must never replace previously saved nodes or details. */}
            {selectionAnalysisError && (
              <div
                role="alert"
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 10,
                  padding: "9px 16px",
                  borderBottom: "1px solid #e2e8f0",
                  color: "#9a5b1b",
                  fontSize: 12,
                }}
              >
                <span style={{ flex: 1 }}>
                  {selectionAnalysisError}
                  {mappingAnalysis
                    ? " Previously saved results remain available."
                    : ""}
                </span>
                <button
                  type="button"
                  aria-label="Dismiss task message"
                  title="Dismiss message"
                  onClick={() => setSelectionAnalysisError(null)}
                  style={{
                    border: "none",
                    background: "transparent",
                    color: "inherit",
                    cursor: "pointer",
                    padding: 0,
                  }}
                >
                  <X size={15} />
                </button>
              </div>
            )}
            {activeTab === 'graph' ? (
              <>
                {/* Only show this for an active backend selection task. */}
                {selectionAnalysisLoading && selectionTaskStatus &&
                  !["completed", "partial", "failed", "cancelled"].includes(selectionTaskStatus) && (
                    <div className="cr-graph-task-notice" role="status" aria-live="polite">
                      <span className="cr-graph-task-spinner" aria-hidden="true" />
                      <span>
                        {selectionTaskStatus === "queued"
                          ? "Analysis queued..."
                          : selectionTaskStatus === "validating"
                            ? "Preparing analysis..."
                            : "Analysis in progress..."}
                        <span className="cr-graph-task-note">Saved results remain available.</span>
                      </span>
                    </div>
                  )}
                <div className="cr-graph-toolbar">
                  <div className="cr-filter-group">
                    <select
                      className="cr-scope-select"
                      value={claimView}
                      aria-label="Claim display scope"
                      onChange={(event) => {
                        const scope = event.target.value;
                        const mappedScope = scope === "current" && currentViewType === "mapping";
                        setClaimView(scope);
                        setCategoryFilter(mappedScope ? "all" : "claim");
                        setActiveNav(mappedScope ? "overview" : "claims");
                        setSelectedGraphId(null);
                        rememberScopePreference(currentPaperSource?.paperId, canonicalPaper?.paper_revision, workspaceTaskId, scope);
                      }}
                    >
                      <option value="all">
                        All Claims ({Object.keys(mappingAnalysis?.claim_pool ?? {}).length})
                      </option>
                      <option value="current" disabled={selectionClaims === null}>
                        {currentViewType === "mapping"
                          ? `Current Analysis (${selectionClaims?.length ?? 0} Claims · ${Object.keys(mappingAnalysis?.evidence_pool ?? {}).length} Evidence)`
                          : `Current Claims (${selectionClaims?.length ?? 0})`}
                      </option>
                    </select>
                  </div>
                  <div className="cr-filter-group">
                    <SlidersHorizontal size={15} />

                    <select
                      value={categoryFilter}
                      onChange={(event) => {
                        setCategoryFilter(event.target.value);
                        setActiveNav(
                          event.target.value === 'all'
                            ? 'overview'
                            : event.target.value === 'claim'
                              ? 'claims'
                              : event.target.value === 'evidence'
                              ? 'text'
                              : event.target.value
                        );
                      }}
                      aria-label="Filter graph nodes"
                    >
                      <option value="all">All nodes</option>
                      <option value="claim">Claims</option>
                      <option value="evidence">All evidence</option>
                      <option value="text">Text evidence</option>
                      <option value="figure">Figures</option>
                      <option value="table">Tables</option>
                      <option value="reference">References</option>
                    </select>
                  </div>

                  <div className="cr-filter-group">
                    <select
                      value={direction}
                      onChange={(event) =>
                        setDirection(event.target.value)
                      }
                      aria-label="Graph layout"
                    >
                      <option value="RADIAL">Network</option>
                      <option value="DOWN">Hierarchical</option>
                      <option value="RIGHT">Horizontal</option>
                    </select>
                  </div>
                </div>


                <div className="cr-graph-scroll">
                  {graphAnalysis &&
                      Object.keys(graphAnalysis.claim_pool ?? {}).length === 0 &&
                      Object.keys(graphAnalysis.evidence_pool ?? {}).length === 0 &&
                      Object.keys(graphAnalysis.mappings ?? {}).length === 0 ? (
                    <div className="cr-section-status">
                      {claimView === "current"
                        ? "No substantive Claims were found in the current selection."
                        : "No saved Claims are available for this paper."}
                    </div>
                  ) : graphAnalysis ? (
                    <GraphPane
                      analysis={graphAnalysis}
                      selectedId={selectedGraphId}
                      onSelect={(nodeId) => {
                        setSelectedGraphId(nodeId);
                        setActiveTab("details");
                      }}
                      categoryFilter={categoryFilter}
                      searchQuery={searchQuery}
                      direction={direction}
                    />
                  ) : (
                    <div className="cr-section-status">
                      {analysisStatus === "running"
                        ? "Processing selected text..."
                        : "Select a paragraph and click Claim to extract Claims."}
                    </div>
                  )}
                </div>

              </>
            ) : (


          <div className="cr-details-main">
            {selected ? (
              <DetailPanel
                selected={selected}
                incidentEdges={incidentEdges}
                onSelect={setSelectedGraphId}
                onClose={() => setSelectedGraphId(null)}
              />
            ) : (
              <div className="cr-section-status">
                {analysisStatus === "running" && !mappingAnalysis
                  ? "Processing selected text..."
                  : "Select a node in the Graph tab to view its details."}
              </div>
            )}
          </div>


            )}
          </div>

          {/* Resizable separator; drag or use Up/Down arrow keys. */}
          <div
            className="cr-chat-splitter"
            role="separator"
            aria-label="Resize Analysis and Research Assistant"
            aria-orientation="horizontal"
            aria-valuemin={22}
            aria-valuemax={80}
            aria-valuenow={chatHeightPercent}
            tabIndex={chatFocused ? -1 : 0}
            title="Drag to resize chat; use arrow keys for fine adjustment"
            onPointerDown={startChatResize}
            onPointerMove={updateChatHeightFromPointer}
            onPointerUp={stopChatResize}
            onPointerCancel={stopChatResize}
            onLostPointerCapture={() => { chatResizeRef.current = null; }}
            onKeyDown={handleChatResizeKeyboard}
          >
            <span className="cr-chat-splitter-grip" aria-hidden="true" />
          </div>

          {/* Lower area: Persistent Chat */}
          <div className="cr-chat-section">
            <ChatPanel
              paper={paper}
              selected={selected}
              messages={chat.messages}
              pendingContexts={chat.pendingContexts}
              onRemoveContext={chat.removeContext}
              onClearConversation={chat.clearConversation}
              onSendMessage={chat.sendMessage}
              onExpandScope={chat.expandScope}
              onCitationClick={handleChatCitationClick}
              expanded={chatFocused}
              onToggleExpanded={() => setChatFocused((value) => !value)}
              sending={chat.sending}
              error={chat.error}
            />
          </div>

        </section>

      </div>
    </div>
  );
}

/**
 * Placeholder related items.
 * Replace these with real relationships from analysis data.
 */
function RelatedContent({ onSelect }) {
  const items = [
    { id: 'F3', label: 'Figure 3', type: 'figure' },
    { id: 'T2', label: 'Table 2', type: 'table' },
    { id: 'E1', label: 'Text evidence', type: 'text' },
    { id: 'R12', label: 'Reference 12', type: 'reference' },
  ];

  return (
    <div className="cr-related">
      <div className="cr-related-header">
        <strong>Related Content</strong>
        <span>{items.length} items</span>
      </div>

      <div className="cr-related-list">
        {items.map((item) => (
          <button
            key={item.id}
            className={`cr-related-item ${item.type}`}
            onClick={() => onSelect(item.id)}
          >
            <span className="cr-related-type">{item.id}</span>
            <span>{item.label}</span>
            <ChevronRight size={14} />
          </button>
        ))}
      </div>
    </div>
  );
}

function SidebarPager({ page, pageSize, total, loading = false, onChange }) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="cr-document-pager" role="group" aria-label="Document list pages">
      <button
        type="button"
        aria-label="Previous page"
        title="Previous page"
        disabled={loading || page <= 0}
        onClick={() => onChange(page - 1)}
      >
        <ChevronLeft size={15} />
      </button>
      <span aria-live="polite">{page + 1} / {pageCount}</span>
      <button
        type="button"
        aria-label="Next page"
        title="Next page"
        disabled={loading || page + 1 >= pageCount}
        onClick={() => onChange(page + 1)}
      >
        <ChevronRight size={15} />
      </button>
    </div>
  );
}
