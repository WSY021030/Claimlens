
import { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Upload,
  FileText,
  ArrowRight,
  Clock3,
  FolderOpen,
  CheckCircle2,
  AlertCircle,
  ChevronDown,
} from 'lucide-react';
import { uploadPaper, getRecentPapers } from '../api/papers.js';



import './LandingPage.css';


const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50 MB

export default function LandingPage({ onUpload, onLoadExample }) {
  
const folderInputRef = useRef(null);

const [error, setError] = useState('');
const [isUploading, setIsUploading] = useState(false);
const [fetchSpringerTables, setFetchSpringerTables] = useState(false);
const [uploadMessage, setUploadMessage] = useState('');
const [showAllPapers, setShowAllPapers] = useState(false);

// Recent papers from backend
const [recentPapers, setRecentPapers] = useState([]);
const [isLoadingPapers, setIsLoadingPapers] = useState(true);
const [papersError, setPapersError] = useState('');

const INITIAL_VISIBLE_COUNT = 3;


useEffect(() => {
  let cancelled = false;

  async function loadRecentPapers() {
    setIsLoadingPapers(true);
    setPapersError('');

    try {
      const papers = await getRecentPapers();

      if (!cancelled) {
        setRecentPapers(papers);
      }

    } catch (err) {
      console.error('Failed to load recent papers:', err);

      if (!cancelled) {
        setPapersError(
          err.message || 'Unable to load recent papers.'
        );
      }

    } finally {
      if (!cancelled) {
        setIsLoadingPapers(false);
      }
    }
  }

  loadRecentPapers();

  return () => {
    cancelled = true;
  };
}, []);


// Find the HTML paper and its matching resource folder.
function validatePaperFolder(files) {
  if (!files.length) {
    throw new Error('Please select a paper folder.');
  }

  // Example:
  // ACM Paper/acm.html
  // ACM Paper/acm_files/figure1.png
  //
  // Remove the selected parent folder name.
  const entries = files.map((file) => ({
    file,
    path: file.webkitRelativePath.split('/').slice(1).join('/'),
  }));

  // Find HTML files in the selected folder root.
  const htmlEntries = entries.filter(
    ({ path }) =>
      !path.includes('/') && /\.html?$/i.test(path)
  );

  if (htmlEntries.length !== 1) {
    throw new Error(
      'Please select a folder containing exactly one HTML file.'
    );
  }

  const htmlFile = htmlEntries[0].file;

  if (htmlFile.size === 0 || htmlFile.size > MAX_FILE_SIZE) {
    throw new Error(
      'The HTML file must be nonempty and no larger than 20 MB.'
    );
  }

  const baseName = htmlFile.name.replace(/\.html?$/i, '');
  const resourceFolder = `${baseName}_files`;

  const resourceEntries = entries.filter(
    ({ path }) => path.startsWith(`${resourceFolder}/`)
  );

  // The companion folder is required for this workflow.
  if (resourceEntries.length === 0) {
    throw new Error(
      `Cannot find ${resourceFolder}/. Please include the matching resource folder.`
    );
  }

  for (const { file } of resourceEntries) {
    if (file.size > MAX_FILE_SIZE) {
      throw new Error(
        `Resource exceeds 20 MB: ${file.name}`
      );
    }
  }

  return {
    htmlFile,
    resources: resourceEntries.map(({ file, path }) => ({
      file,
      path,
    })),
  };
}

async function handleFolderSelection(event) {
  const files = Array.from(event.target.files || []);

  // Allow selecting the same folder again.
  event.target.value = '';

  if (!files.length || isUploading) return;

  setError('');
  setIsUploading(true);
  setUploadMessage('Checking paper files...');

  try {
    const { htmlFile, resources } =
      validatePaperFolder(files);

    setUploadMessage(
      `Uploading ${htmlFile.name} and ${resources.length} resources...`
    );

    const paper = await uploadPaper(htmlFile, resources, { fetchSpringerTables });

    console.log('Upload successful:', paper);

    setUploadMessage('Paper ready. Opening reader...');

    // Notify App.jsx and navigate to ReaderPage.
    onUpload(paper);
  } catch (err) {
    console.error('Upload failed:', err);
    setError(err.message || 'Unable to upload paper.');
    setUploadMessage('');
  } finally {
    setIsUploading(false);
  }
}

function openFolderPicker() {
  if (!isUploading) {
    folderInputRef.current?.click();
  }
}

function scrollToRecent() {
  document
    .getElementById('recent-papers')
    ?.scrollIntoView({ behavior: 'smooth' });
}

  // Show only the first 3 papers unless expanded.
  const visiblePapers = showAllPapers
    ? recentPapers
    : recentPapers.slice(0, INITIAL_VISIBLE_COUNT);

  const hasMorePapers = recentPapers.length > INITIAL_VISIBLE_COUNT;
  return (
    <div className="cl-landing">
      {/* Header */}
      <header className="cl-header">
        <div className="cl-header-inner">
          <div className="cl-brand">
            <div className="cl-brand-icon">
              <BookOpen size={21} strokeWidth={2} />
            </div>

            <span className="cl-brand-name">ClaimLens</span>
            <span className="cl-prototype-badge">Prototype</span>
          </div>

          <nav className="cl-navigation">
            <button className="cl-nav-link active">
              Home
            </button>

            <button
              className="cl-nav-link"
              onClick={scrollToRecent}
            >
              My Papers
            </button>
          </nav>
        </div>
      </header>

      {/* Main content */}
      <main className="cl-main">
        {/* Hero section */}
        <section className="cl-hero">
          <div className="cl-eyebrow">
            <span className="cl-status-dot" />
            Research Paper Reading Helper
          </div>

          <h1>
            Understand the evidence.
            <br />
            <span>Explore the claims.</span>
          </h1>

          <p>
            Discover key claims, trace supporting evidence,
            and explore how ideas connect across a research paper.
          </p>
        </section>


        {/* Upload section */}
        <section className="cl-upload-card">
          <div className="cl-card-heading">
            <h2>Start a new analysis</h2>
          </div>

          <input
            ref={folderInputRef}
            type="file"
            webkitdirectory=""
            multiple
            onChange={handleFolderSelection}
            className="cl-file-input"
            tabIndex={-1}
          />

          <div className={`cl-upload-zone ${isUploading ? 'uploading' : ''}`}>
            <div className="cl-upload-icon">
              <FolderOpen size={29} strokeWidth={1.8} />
            </div>

            <h3>
              {isUploading
                ? 'Preparing your paper...'
                : 'Upload your research paper'}
            </h3>

            <p>
              Select a folder containing your HTML paper
              <br />
              and its resources
            </p>

            <button
              type="button"
              className="cl-primary-button"
              onClick={openFolderPicker}
              disabled={isUploading}
            >
              {isUploading ? (
                <>
                  <Clock3 size={17} />
                  Processing...
                </>
              ) : (
                <>
                  <FolderOpen size={17} />
                  Browse paper folder
                  <ArrowRight size={17} />
                </>
              )}
            </button>

            <span className="cl-upload-hint">
              {isUploading
                ? uploadMessage
                : 'Automatically validates and uploads your files'}
            </span>
          </div>

          <div className="cl-upload-guidance">
            <FolderOpen size={15} />
            <span>
              Expected: <strong>paper.html</strong> +{' '}
              <strong>paper_files/</strong>
            </span>
          </div>

          <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10,
                          marginTop: 14, fontSize: 13, color: '#536477', cursor: 'pointer' }}>
            <input type="checkbox" checked={fetchSpringerTables}
              disabled={isUploading}
              onChange={(event) => setFetchSpringerTables(event.target.checked)}
              style={{ marginTop: 3 }} />
            <span>
              Try recovering separate SpringerLink table pages online (optional).
              Only tables from the same article are accepted. Publisher access
              restrictions may prevent recovery.
            </span>
          </label>

          {error && (
            <div className="cl-file-message error">
              <AlertCircle size={16} />
              <span>{error}</span>
            </div>
          )}
        </section>


        {/* Section divider */}
        <div className="cl-section-divider">
          <span />
          <p>OR CONTINUE READING</p>
          <span />
        </div>

        
      {/* Recent papers */}
      <section
        className="cl-recent-section"
        id="recent-papers"
      >
        <div className="cl-recent-heading">
          <div>
            <h2>Recent papers</h2>
            <p>Pick up where you left off</p>
          </div>

          <span className="cl-paper-count">
            {recentPapers.length}{' '}
            {recentPapers.length === 1 ? 'paper' : 'papers'}
          </span>
        </div>

        <div className="cl-paper-list">
          {isLoadingPapers ? (

            <div className="cl-empty-state">
              <Clock3 size={27} />
              <strong>Loading recent papers...</strong>
              <p>Fetching your papers from the server.</p>
            </div>

          ) : papersError ? (

            <div className="cl-empty-state">
              <AlertCircle size={27} />
              <strong>Unable to load papers</strong>
              <p>{papersError}</p>
            </div>

          ) : visiblePapers.length > 0 ? (

            visiblePapers.map((paper, index) => (
              <RecentPaper
                key={paper.paper_id}
                paper={paper}
                index={index}
                onClick={() => onLoadExample(paper.paper_id)}
              />
            ))

          ) : (

            <div className="cl-empty-state">
              <FolderOpen size={27} />
              <strong>No recent papers</strong>
              <p>
                Upload a paper to start your first analysis.
              </p>
            </div>

          )}
        </div>

        {/* Expand / collapse control */}
        {hasMorePapers && (
          <button
            type="button"
            className="cl-show-more-button"
            onClick={() => setShowAllPapers((prev) => !prev)}
            aria-expanded={showAllPapers}
          >
            <span>
              {showAllPapers
                ? 'Show less'
                : `Show all papers (${recentPapers.length})`}
            </span>

            <ChevronDown
              size={16}
              className={showAllPapers ? 'rotated' : ''}
            />
          </button>
        )}
      </section>

      </main>

      {/* Footer */}
      <footer className="cl-footer">
        <span>ClaimLens</span>
        <span className="cl-footer-dot">·</span>
        <span>Research Prototype</span>
        <span className="cl-footer-dot">·</span>
        <span>Claim &amp; Evidence Exploration</span>
      </footer>
    </div>
  );
}

/**
 * Recent paper card.
 * Displays recent papers returned by the backend.
 */
function RecentPaper({ paper, index, onClick }) {
  const colors = ['violet', 'blue', 'green', 'orange'];
  const color = colors[index % colors.length];

  function formatDate(dateString) {
    if (!dateString) return 'Previously uploaded';

    const date = new Date(dateString);

    if (Number.isNaN(date.getTime())) {
      return 'Previously uploaded';
    }

    return date.toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    });
  }

  return (
    <button
      type="button"
      className="cl-paper-card"
      onClick={onClick}
    >
      <div className={`cl-paper-icon ${color}`}>
        <FileText size={20} strokeWidth={1.8} />
      </div>

      <div className="cl-paper-information">
        <strong title={paper.title}>
          {paper.title || 'Untitled Paper'}
        </strong>

        <div className="cl-paper-meta">
          <Clock3 size={12} />

          <span>
            {formatDate(paper.created_at)}
          </span>

          <span className="cl-meta-separator">·</span>

          <span>
            {paper.ingestion_status === 'ready'
              ? 'Ready to read'
              : paper.ingestion_status || 'Unknown'}
          </span>
        </div>
      </div>

      <ArrowRight
        size={19}
        className="cl-paper-arrow"
      />
    </button>
  );
}
