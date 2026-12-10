// The release this build was made with, so anyone can check the live site is current
// (the Website workflow rebuilds it after every release).
import { releaseData } from '../lib/github.mjs';

export async function GET() {
  const { latest } = await releaseData();
  return new Response(JSON.stringify({ version: latest?.version ?? null, builtAt: new Date().toISOString() }), {
    headers: { 'Content-Type': 'application/json' },
  });
}
