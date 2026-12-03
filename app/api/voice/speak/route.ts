import { NextResponse } from "next/server";
import { z } from "zod";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolveAuth } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const execFileAsync = promisify(execFile);

const speakSchema = z.object({
  text: z.string().min(1).max(2_500),
  lang: z.string().max(16).optional(),
});

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON." }, { status: 400 });
  }

  const parsed = speakSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: "Invalid TTS payload." }, { status: 400 });
  }

  if (process.platform !== "win32") {
    return NextResponse.json({
      ok: false,
      error: "Offline Windows SAPI5 TTS is only available on Windows.",
    });
  }

  const textB64 = Buffer.from(parsed.data.text, "utf8").toString("base64");
  const langPrefix = (parsed.data.lang || "en").split(/[-_]/)[0].toLowerCase().replace(/[^a-z]/g, "");

  const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$text = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${textB64}'))
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.Rate = 1
$synth.Volume = 100
$langPrefix = '${langPrefix}'
if ($langPrefix) {
  $matchVoice = $synth.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq $langPrefix } | Select-Object -First 1
  if ($matchVoice) {
    $synth.SelectVoice($matchVoice.VoiceInfo.Name)
  }
}
$ms = New-Object System.IO.MemoryStream
$synth.SetOutputToWaveStream($ms)
$synth.Speak($text)
$synth.Dispose()
[Convert]::ToBase64String($ms.ToArray())
$ms.Dispose()
`;

  try {
    const encodedCmd = Buffer.from(psScript, "utf16le").toString("base64");
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encodedCmd],
      {
        timeout: 15_000,
        maxBuffer: 12 * 1024 * 1024,
        windowsHide: true,
      }
    );
    const wavB64 = (stdout || "").trim();
    if (!wavB64) {
      return NextResponse.json({ ok: false, error: "Empty SAPI5 audio output." });
    }
    return NextResponse.json({
      ok: true,
      audioBase64: wavB64,
      mimeType: "audio/wav",
      engine: "windows-sapi5",
    });
  } catch (err) {
    return NextResponse.json({
      ok: false,
      error: err instanceof Error ? err.message : "Windows SAPI5 TTS failed.",
    });
  }
}
