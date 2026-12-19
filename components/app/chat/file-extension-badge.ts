

interface FileBadgeSpec {
  label: string;
  colorClass: string;
}

const fileBadges = new Map<string, FileBadgeSpec>([
  ["ts", { label: "TS", colorClass: "text-[#3178C6] dark:text-[#60A5FA]" }],
  ["tsx", { label: "TSX", colorClass: "text-[#0284C7] dark:text-[#38BDF8]" }],
  ["js", { label: "JS", colorClass: "text-amber-600 dark:text-[#FACC15]" }],
  ["mjs", { label: "JS", colorClass: "text-amber-600 dark:text-[#FACC15]" }],
  ["cjs", { label: "JS", colorClass: "text-amber-600 dark:text-[#FACC15]" }],
  ["jsx", { label: "JSX", colorClass: "text-amber-600 dark:text-[#FDE047]" }],
  ["rs", { label: "RS", colorClass: "text-orange-600 dark:text-[#FB923C]" }],
  ["py", { label: "PY", colorClass: "text-sky-600 dark:text-[#60A5FA]" }],
  ["json", { label: "JSON", colorClass: "text-amber-600 dark:text-[#FBBF24]" }],
  ["css", { label: "CSS", colorClass: "text-purple-600 dark:text-[#C084FC]" }],
  ["scss", { label: "CSS", colorClass: "text-purple-600 dark:text-[#C084FC]" }],
  ["html", { label: "HTML", colorClass: "text-orange-600 dark:text-[#F87171]" }],
  ["md", { label: "MD", colorClass: "text-slate-500 dark:text-[#94A3B8]" }],
  ["sql", { label: "SQL", colorClass: "text-emerald-600 dark:text-[#34D399]" }],
  ["sh", { label: "SH", colorClass: "text-emerald-600 dark:text-[#4ADE80]" }],
  ["ps1", { label: "SH", colorClass: "text-emerald-600 dark:text-[#4ADE80]" }],
  ["bat", { label: "SH", colorClass: "text-emerald-600 dark:text-[#4ADE80]" }],
  ["toml", { label: "CFG", colorClass: "text-violet-600 dark:text-[#A78BFA]" }],
  ["yaml", { label: "CFG", colorClass: "text-violet-600 dark:text-[#A78BFA]" }],
  ["yml", { label: "CFG", colorClass: "text-violet-600 dark:text-[#A78BFA]" }],
  ["exe", { label: "EXE", colorClass: "text-muted-foreground" }],
]);

export function getFileExtensionBadge(raw: string): FileBadgeSpec | null {
  const cleaned = raw.split("#")[0].split("?")[0].trim();
  const match = /\.([a-zA-Z0-9]{1,6})$/.exec(cleaned);
  if (!match) return null;
  const ext = match[1].toLowerCase();
  const badge = fileBadges.get(ext);
  return badge ? { ...badge } : null;
}
