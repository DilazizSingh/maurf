// The release this build was made with. The release-refresh workflow compares it with GitHub's
// latest.json and triggers a rebuild when they differ.
import { releaseData } from '../lib/github.mjs';

export async function GET() {
  const { latest } = await releaseData();
  return new Response(JSON.stringify({ version: latest?.version ?? null, builtAt: new Date().toISOString() }), {
    headers: { 'Content-Type': 'application/json' },
  });
}
