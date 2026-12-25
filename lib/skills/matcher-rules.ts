import "server-only";

export const SKILL_STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "when", "where", "your", "user",
  "use", "using", "uses", "build", "create", "make", "code", "file", "files", "app",
  "apps", "project", "tool", "tools", "skill", "skills", "guide", "guidance", "expert",
  "dan", "yang", "untuk", "dari", "dengan", "buat", "buatkan", "saya", "aku", "tolong",
  "bisa", "ada", "atau", "jadi", "agar", "bagus", "dalam", "pada", "ini", "itu",
]);

export const LONGFORM_CLARITY_PROMPT_RE =
  /\b(jelaskan secara detail|jelaskan lengkap|ajarkan|tutorial lengkap|buatkan artikel|tulis artikel|tulis email|buat email|tulis esai|ceritakan|explain in detail|teach me|write an article|write an email|write an essay|long explanation)\b/i;

export const BILINGUAL_SKILL_SYNONYMS: Array<{ promptRe: RegExp; skillHints: string[] }> = [
  {
    promptRe: /\b(unslop|redesign|audit\s+(?:ui|ux|tampilan|desain)|polish|poles|rapikan\s+(?:ui|ux|tampilan)|perbaiki\s+(?:ui|ux|tampilan)|hilangkan\s+slop|anti[- ]?slop)\b/i,
    skillHints: ["unslop", "redesign", "web-design-guidelines"],
  },
  {
    promptRe: /\b(landing\s*page|website|web\s*app|webapp|halaman\s+web|desain|design|tampilan|ui|ux|css|tailwind|animasi|motion|komponen|component)\b/i,
    skillHints: ["hallmark", "frontend-design", "frontend", "apple-design", "wingo", "shadcn"],
  },
  {
    promptRe: /\b(database|sql|postgres|postgresql|supabase|rls|migration|migrasi|prisma|drizzle|sql table|tabel database)\b/i,
    skillHints: ["supabase", "postgres", "database"],
  },
  {
    promptRe: /\b(auth0|clerk|better auth|oauth|jwt|rbac|passkey|webauthn|sso|login flow|sign-?in flow)\b/i,
    skillHints: ["auth0", "auth"],
  },
  {
    promptRe: /\b(figma|mockup|wireframe|ui\s+prototype|interactive\s+prototype|flowchart|mermaid|architecture\s+diagram)\b/i,
    skillHints: ["figma", "diagram", "mobbin"],
  },
  {
    promptRe: /\b(vercel|vercel\.json|vercel cli|vercel firewall|vercel sandbox|vercel cron|vercel queue|vercel blob|vercel flags)\b/i,
    skillHints: ["vercel", "cdn-caching", "deployments-cicd"],
  },
  {
    promptRe: /\b(android|apk|kotlin|compose|emulator|adb)\b/i,
    skillHints: ["android", "compose"],
  },
  {
    promptRe: /\b(rust|cargo|crate|clippy|tdd)\b/i,
    skillHints: ["rust", "tdd", "rtk"],
  },
  {
    promptRe: /\b(react|next\.?js|hydration|rerender|lighthouse|bundle)\b/i,
    skillHints: ["react", "next", "vercel"],
  },
  {
    promptRe: /\b(animasi|animation|janky|choppy|stutter|60fps|will-change|keyframes|frame\s*budget)\b/i,
    skillHints: ["animation-performance", "animate", "review-animations"],
  },
  {
    promptRe: /\b(ai sdk|vercel ai|generateText|streamText|tool calling|mcp server)\b/i,
    skillHints: ["ai-sdk", "build-agents", "mcp-app"],
  },
  {
    promptRe: /\b(gemini|google-genai|google genai|veo|imagen|genie 4)\b/i,
    skillHints: ["gemini-api", "genie-4"],
  },
  {
    promptRe: /\b(graphify|knowledge graph|god node|arsitektur|architecture|dependensi|dependency|hubungan file|struktur repo|struktur codebase|peta kode|codebase map)\b/i,
    skillHints: ["graphify"],
  },
  {
    promptRe: /\b(bitter-cli|bitter cli|cli-anything|cli-hub|gimp|blender|obs studio|libreoffice|inkscape|audacity|kdenlive|shotcut|draw\.?io|obsidian|calibre|freecad|krita|godot|comfyui|joplin|zotero|musescore|qgis|rekam layar|edit gambar|edit foto|edit video|edit audio|konversi pdf|convert pdf|3d model|transcribe audio)\b/i,
    skillHints: ["bitter-cli", "cli-anything", "cli-hub"],
  },
];

export const GENERIC_EXTERNAL_SKILL_SLUGS = new Set([
  "auth", "verification", "search", "ship", "performance", "migration", "workflow",
  "domains", "queues", "daemons", "bootstrap", "plugin", "design-patterns",
  "plain-writing", "best-practices", "code-simplifier", "security-guardian",
  "automation", "conversations", "cavecrew",
]);

export const NON_RESEARCH_SKILL_SLUGS = new Set([
  "windows-desktop-automation", "animation-performance", "performance",
  "systematic-debugging", "verification-before-completion", "playwright",
  "agent-browser", "supabase",
]);

export const EXTERNAL_VENDOR_GATES: Array<{ labelToken: string; msgRe: RegExp }> = [
  { labelToken: "vercel", msgRe: /\b(vercel|next\.?js|react|ai sdk|flags sdk)\b/i },
  { labelToken: "supabase", msgRe: /\b(supabase|postgres|postgresql|rls|edge function)\b/i },
  { labelToken: "figma", msgRe: /\b(figma|figjam)\b/i },
  { labelToken: "mobbin", msgRe: /\b(mobbin|redesign screen)\b/i },
  { labelToken: "auth0", msgRe: /\b(auth0)\b/i },
  { labelToken: "android", msgRe: /\b(android|adb|avd|kotlin|jetpack compose)\b/i },
  { labelToken: "wingo", msgRe: /\b(wingo)\b/i },
];

export const BITTER_CLI_EXPLICIT_RE =
  /\b(bitter-cli|bitter cli|cli-anything|cli-hub|gimp|blender|obs|libreoffice|inkscape|audacity|kdenlive|shotcut|draw\.?io|obsidian|calibre|freecad|krita|godot|comfyui|joplin|zotero|musescore|qgis)\b/i;

export const STRICT_TRIGGER_ONLY_SLUGS = new Set([
  "windows-desktop-automation",
  "bitter-cli",
  "animation-performance",
]);
