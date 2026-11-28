
// const API_BASE = 'http://localhost:8000';
const API_BASE = window.location.origin;

export async function uploadPaper(htmlFile, resources = [], options = {}) {
  const formData = new FormData();

  formData.append('html_file', htmlFile, htmlFile.name);

  for (const resource of resources) {
    formData.append('resource_files', resource.file, resource.file.name);
    formData.append('resource_paths', resource.path);
  }

  formData.append('client_request_id', crypto.randomUUID());
  formData.append('fetch_springer_tables', String(Boolean(options.fetchSpringerTables)));

  const response = await fetch(
    `${API_BASE}/api/papers/upload`,
    {
      method: 'POST',
      body: formData,
    }
  );

  const result = await response.json();

  if (!response.ok) {
    throw new Error(
      result.error?.message ||
      `Upload failed (${response.status})`
    );
  }

  return {
    ...result.data,
    htmlUrl: new URL(result.data.html_url, API_BASE).href,
    paperUrl: new URL(result.data.paper_url, API_BASE).href,
  };
}
export async function getRecentPapers() {
  const response = await fetch(
    `${API_BASE}/api/papers`
  );

  if (!response.ok) {
    throw new Error(
      `Failed to fetch recent papers: ${response.status}`
    );
  }

  const result = await response.json();

  return result.data.papers;
}