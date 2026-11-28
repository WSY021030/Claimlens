
import { useEffect, useState } from 'react';
import LandingPage from './components/LandingPage.jsx';
import ReaderPage from './components/ReaderPage.jsx';


const API_BASE = window.location.origin;
const OPEN_PAPER_KEY = "claimlens.open-paper.v1";

function readOpenPaper() {
  try {
    const id = localStorage.getItem(OPEN_PAPER_KEY);
    return /^[A-Za-z0-9_-]{2,100}$/.test(id ?? "") ? id : null;
  } catch { return null; }
}

function rememberOpenPaper(id) {
  try {
    if (id) localStorage.setItem(OPEN_PAPER_KEY, id);
    else localStorage.removeItem(OPEN_PAPER_KEY);
  } catch { /* Storage may be disabled; Recent Papers still works. */ }
}

function restoredSource(id) {
  return id ? {
    type: "processed-html", paperId: id,
    htmlUrl: new URL(`/api/papers/${encodeURIComponent(id)}/html`, API_BASE).href,
    paperUrl: new URL(`/api/papers/${encodeURIComponent(id)}`, API_BASE).href,
  } : { type: "mock" };
}

export default function App() {
  const [initialPaperId] = useState(readOpenPaper);
  const [screen, setScreen] = useState(initialPaperId ? "reader" : "landing");
  const [documentSource, setDocumentSource] = useState(() => restoredSource(initialPaperId));

  const [currentPaper, setCurrentPaper] = useState(null);
  const [selectedId, setSelectedId] = useState(null);


  useEffect(() => {
    let active = true;

    async function handleExtensionImport(event) {
      const paperId = event.detail?.paperId;

      if (
        typeof paperId !== 'string' ||
        !/^[A-Za-z0-9_-]+$/.test(paperId)
      ) {
        return;
      }

      try {
        const response = await fetch(
          `${API_BASE}/api/papers/${encodeURIComponent(paperId)}`
        );

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const result = await response.json();

        if (!active) return;

        const paper = result.data;

        if (!paper || typeof paper !== 'object') {
          throw new Error('Invalid paper response');
        }

        openProcessedPaper(
          {
            paper_id: paperId,
            paper_revision: paper.paper_revision,
            html_url: `/api/papers/${paperId}/html`,
            paper_url:
              `/api/papers/${paperId}`
          },
          paper
        );

      } catch (error) {
        console.error(
          'Failed to open imported paper:',
          error
        );
      }
    }

    window.addEventListener(
      'claimlens:paper-imported',
      handleExtensionImport
    );

    return () => {
      active = false;

      window.removeEventListener(
        'claimlens:paper-imported',
        handleExtensionImport
      );
    };
  }, []);


  function openProcessedPaper(paper, canonicalPaper = null) {
    const paperId = paper?.paper_id;

    if (!paperId) {
      alert('Missing paper ID.');
      return;
    }

    const htmlUrl =
      paper.htmlUrl ||
      paper.html_url ||
      `/api/papers/${paperId}/html`;

    const paperUrl =
      paper.paperUrl ||
      paper.paper_url ||
      `/api/papers/${paperId}`;

    setDocumentSource({
      type: 'processed-html',
      paperId,
      paperRevision:
        paper.paper_revision || paper.paperRevision,
      htmlUrl: new URL(htmlUrl, API_BASE).href,
      paperUrl: new URL(paperUrl, API_BASE).href,
    });

    setCurrentPaper(canonicalPaper);
    setSelectedId(null);
    rememberOpenPaper(paperId);
    setScreen('reader');
  }

  // Open a newly uploaded paper.
  function handleUpload(paper) {
    openProcessedPaper(paper);
  }

  // Open an existing paper from Recent Papers.
  async function handleLoadRecentPaper(paperId) {
    try {
      const response = await fetch(
        `${API_BASE}/api/papers/${encodeURIComponent(paperId)}`
      );

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const result = await response.json();
      const paper = result.data;

      if (!paper || typeof paper !== 'object') {
        throw new Error('Invalid canonical paper response');
      }

      console.log('Opening paper:', paperId, paper);

      openProcessedPaper(
        {
          paper_id: paperId,
          paper_revision: paper.paper_revision,
          html_url: `/api/papers/${paperId}/html`,
          paper_url:
            `/api/papers/${paperId}`,
        },
        paper
      );

    } catch (error) {
      console.error('Failed to open recent paper:', error);
      alert(`Unable to open paper: ${error.message}`);
    }
  }

  if (screen === 'reader') {
    return (
      <ReaderPage
        key={documentSource.paperId || 'mock'}
        paper={currentPaper}
        analysis={null}
        documentSource={documentSource}
        selectedId={selectedId}
        onSelect={setSelectedId}
        onNewAnalysis={() => { rememberOpenPaper(null); setScreen('landing'); }}
        onOpenPaper={handleLoadRecentPaper}
      />
    );
  }

  return (
    <LandingPage
      onUpload={handleUpload}
      onLoadExample={handleLoadRecentPaper}
    />
  );
}
