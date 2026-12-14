const fs = require('fs');
const path = require('path');

const MANIFEST_DIR = path.resolve(__dirname, '../../scratch/fixture_manifests');

/**
 * Persists only runId + synthetic ObjectId lists (zero credentials or PII)
 * so interrupted test runs retain exact document ownership for recovery.
 */
function createFixtureManifest(suiteTag, runId, created) {
  const safeTag = String(suiteTag || 'suite').replace(/[^a-z0-9_-]/gi, '');
  const safeRunId = String(runId || 'run').replace(/[^a-z0-9_-]/gi, '');
  const manifestPath = path.join(MANIFEST_DIR, `${safeTag}-${safeRunId}.json`);
  let cleaned = false;

  function persist() {
    if (cleaned) return;
    try {
      fs.mkdirSync(MANIFEST_DIR, { recursive: true });
      const snapshot = {
        suite: safeTag,
        runId: safeRunId,
        updatedAt: new Date().toISOString(),
      };
      for (const [key, list] of Object.entries(created || {})) {
        if (Array.isArray(list)) {
          snapshot[key] = [...new Set(list.filter(Boolean).map((id) => String(id)))];
        }
      }
      fs.writeFileSync(manifestPath, JSON.stringify(snapshot, null, 2), 'utf8');
    } catch {
      // Non-fatal recovery aid
    }
  }

  function remove() {
    cleaned = true;
    try {
      if (fs.existsSync(manifestPath)) {
        fs.unlinkSync(manifestPath);
      }
    } catch {
      // Non-fatal
    }
  }

  return { path: manifestPath, persist, remove };
}

module.exports = { createFixtureManifest };
