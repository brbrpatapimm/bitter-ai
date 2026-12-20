# Bitter AI · Panduan perbaikan dan prompt implementasi

**Mulai dari 01 dan 02.** Lindungi edit manual pengguna saat Undo, lalu benahi cara turnamen menentukan pemenang. Keduanya punya contoh kegagalan yang bisa dijalankan ulang tanpa API model. Tunda penambahan fitur sampai dua masalah ini punya tes pengaman.

[Repo Bitter AI](https://github.com/brbrpatapimm/bitter-ai) · [Kode yang ditinjau, v0.15.1](https://github.com/brbrpatapimm/bitter-ai/tree/a4dcb58b56c1211125b2cd2f34f213086d5c69c0) · Windows x64 · Node.js 26.13.1 saat review

> **Cara pakai**  
> 1. Lampirkan file ini ke agen yang bisa membuka repo, atau simpan di `docs/BITTER-AI-ROADMAP.md`.  
> 2. Untuk pergantian model otomatis per tahap, buka [Pemilihan model Antigravity](#pemilihan-model-antigravity). Untuk chat biasa, pilih model dan salin [prompt utama](#prompt-utama) atau prompt salah satu bagian.  
> 3. Lihat [perintah tes](#perintah-tes) dan [dua tes reproduksi](#tes-reproduksi) di bagian akhir. Isi [catatan hasil](#catatan-hasil) setelah setiap perubahan.  
> 4. Centang sebuah butir setelah memeriksa buktinya. Nomor versi dan target angka dalam dokumen ini merupakan usulan.

## Peta pekerjaan

| Urutan | Cakupan | Hasil yang harus terlihat |
|---|---|---|
| P0 · 01–03 | [Undo](#01-undo-dan-checkpoint) · [Turnamen](#02-turnamen) · [Status hasil](#03-status-hasil) | Edit pengguna tetap utuh. Klaim sukses sesuai bukti. |
| P1 · 04–07 | [Evaluasi](#04-evaluasi-agent) · [Eksperimen](#05-eksperimen-fitur) · [Konteks](#06-konteks) · [Memori](#07-memori) | Manfaat fitur dapat diukur dengan model dan batas biaya yang sama. |
| P2 · 08–10 | [Izin](#08-izin-dan-privasi) · [Performa](#09-performa-desktop) · [Tes kegagalan](#10-tes-kegagalan) | Akses terkendali, penggunaan sumber daya terukur, pemulihan teruji. |
| P3 · 11–12 | [Antarmuka](#11-antarmuka) · [Aktivitas](#12-aktivitas-agent) | Pengguna tahu apa yang berjalan, apa yang berubah, dan kapan harus bertindak. |
| P4 · 13–14 | [Dokumentasi](#13-dokumentasi) · [CI dan distribusi](#14-ci-dan-distribusi) | Kontributor bisa menjalankan proyek dari nol dan mengulangi proses rilis. |
| Penutup | [Urutan rilis](#urutan-rilis) · [Pemeriksaan akhir](#pemeriksaan-akhir) | Keputusan rilis punya dasar yang bisa diperiksa. |

**Urutan kerja yang disarankan.** Kerjakan 01–03 beserta kasus terkait di 10. Terapkan kontrol 08 sebelum akses eksternal. Siapkan pengukuran 04 dan 09 sebelum mengoptimalkan 05–07. Kerjakan 11–12 setelah kontrak status 03 stabil. Perbarui 13–14 seiring perubahan. Jangan menunggu akhir proyek untuk menulis tes.

## Bukti awal

| Sumber | Temuan pada `a4dcb58` | Cara memperlakukannya |
|---|---|---|
| Uji khusus Undo | `original → agent → manual edit → Undo` berakhir sebagai `original`. | Bug terkonfirmasi pada fungsi rollback. Uji kembali jalur UI dan penulisan nyata. |
| Uji khusus turnamen | Dua kandidat simulasi berstatus `failed`, tanpa edit. Satu tes lama lulus dan ada perubahan pengguna. Hasil `ok: true` dengan pemenang. | Bug terkonfirmasi. Penerapan pemenang dimatikan saat uji. Tidak ada bukti bahwa repo utama berubah pada uji tersebut. |
| Pembacaan kode | Snapshot dibatasi 512 KiB per file dan 15 checkpoint per workspace. Beberapa pemanggil mengabaikan hasil pencatatan. | Telusuri dampak di tiap jalur sebelum menyatakan ada kehilangan data. |
| Tes bawaan | 110/110 unit dan UI serta 84/84 core lulus pada pengulangan akhir. Empat tes sempat melampaui batas 30 detik saat mesin sibuk. | Pertahankan cakupan. Catat kegagalan awal dan hasil pengulangan secara terpisah. |
| Chromium | Satu skenario streaming dan antrean lulus dengan server simulasi. | Perluas ke Undo, Stop dan pemulihan. Skenario ini tidak menguji provider asli. |
| Belum diukur dalam review | Kinerja model langsung, instalasi native produksi, penggunaan memori seharian dan efektivitas kontrol keamanan secara menyeluruh. | Perlakukan sebagai pekerjaan verifikasi. Jangan mengisi nilai yang belum diukur dengan nol. |

## Pemilihan model Antigravity

**Untuk mengganti model otomatis per bagian, gunakan [blok PowerShell](#otomatisasi-lewat-cli) di bawah.** Setiap tahap membuka satu sesi CLI dengan ID model yang sesuai. Saat memakai chat biasa, label model di dalam prompt berfungsi sebagai panduan. Menempelkan Markdown saja tidak mengubah pemilih model di aplikasi.

| Bagian | Pekerjaan | Model dan penalaran | ID untuk `agy --model` |
|---|---|---|---|
| 01 | Undo dan checkpoint | Neon Extra | `gemini-4-neon-xhigh` |
| 02 | Turnamen | Neon Extra | `gemini-4-neon-xhigh` |
| 03 | Status hasil dan verifikasi | Neon High | `gemini-4-neon-high` |
| 04 | Infrastruktur benchmark | Helium High | `gemini-helium-high` |
| 05 | Eksperimen fitur | Helium High | `gemini-helium-high` |
| 06 | Manajemen konteks | Neon High | `gemini-4-neon-high` |
| 07 | Memori | Neon High | `gemini-4-neon-high` |
| 08 | Izin dan privasi | Neon Extra | `gemini-4-neon-xhigh` |
| 09 | Performa desktop | Neon High | `gemini-4-neon-high` |
| 10 | Tes regresi dan kegagalan | Helium Extra | `gemini-helium-xhigh` |
| 11 | UI dan UX | Helium High | `gemini-helium-high` |
| 12 | Transparansi aktivitas agent | Helium Extra | `gemini-helium-xhigh` |
| 13 | Dokumentasi | Helium Medium | `gemini-helium-medium` |
| 14 | CI dan distribusi | Helium High | `gemini-helium-high` |
| FINAL | Verifikasi akhir | Neon Extra | `gemini-4-neon-xhigh` |

**Jika memakai aplikasi.** Untuk pembagian kerja otomatis berdasarkan peran, pilih **Orchestrator** bila tersedia. Di **Settings → Models → Orchestrator Settings**, gunakan Neon High untuk perencanaan dan Helium High untuk eksekusi. Fitur ini membagi pekerjaan menurut peran. Untuk mengikuti tabel persis di chat, pilih sendiri model dan level sebelum mengirim prompt tiap tahap. Lihat [panduan model Antigravity](https://antigravity.google/docs/models/).

**Jika memakai CLI.** Tabel ini adalah rekomendasi untuk mengerjakan kode Bitter AI. Model yang dipakai untuk benchmark langsung pada bagian 04–05 tetap pilihan terpisah. Level Extra bernama `xhigh` di CLI. Cek daftar di akun aktif dengan `agy models`. Lihat [referensi CLI](https://antigravity.google/docs/cli/reference/) dan [mode noninteraktif](https://antigravity.google/docs/cli/headless/).

### Otomatisasi lewat CLI

1. Simpan file ini di `docs/BITTER-AI-ROADMAP.md` dalam checkout Bitter AI yang akan dikerjakan. Buka PowerShell 7 di root repo, lalu salin blok fungsi di bawah **ke terminal** satu kali. Jangan menempelkannya ke chat. Fungsi hanya berlaku pada sesi terminal itu.
2. Jalankan `Invoke-BitterRoadmap` untuk melihat 15 pilihan tanpa memanggil model. Contoh untuk tiga tahap pertama dan contoh urutan lengkap tersedia setelah blok.
3. Setelah login ke Antigravity, tambahkan `-Jalankan` hanya saat siap memakai kuota dan mengizinkan perubahan lokal sesuai izin CLI. Setiap tahap membaca ulang roadmap dan kondisi repo. Sesi berikutnya tidak otomatis mewarisi percakapan sebelumnya.
4. CLI berhenti pada kesalahan, ID tidak tersedia, permintaan izin yang tidak terpenuhi atau hasil tanpa penanda selesai. Periksa keluaran dan diff, selesaikan hambatannya, lalu ulangi mulai dari tahap yang tertunda. Tidak ada perpindahan diam-diam ke model lain oleh fungsi ini.

```powershell
function Invoke-BitterRoadmap {
    param(
        [string[]]$Tahap = @('01','02','03','08','04','09','05','06','07',
                            '10','11','12','13','14','FINAL'),
        [switch]$Jalankan
    )
    $file = 'docs/BITTER-AI-ROADMAP.md'
    $doc = Get-Content -LiteralPath $file -Raw -Encoding utf8 -ErrorAction Stop
    $peta = @{}
    $pola = '(?m)^\| (\d{2}|FINAL) \| [^|]+ \| [^|]+ \| `(gemini-(?:4-neon|helium)-(?:medium|high|xhigh))` \|\r?$'
    foreach ($baris in [regex]::Matches($doc, $pola)) {
        $peta.Add($baris.Groups[1].Value, $baris.Groups[2].Value)
    }
    if ($peta.Count -ne 15) { throw 'Periksa 15 baris tabel model di roadmap.' }
    foreach ($id in $Tahap) {
        if (-not $peta.ContainsKey($id)) { throw "Tahap tidak dikenal $id" }
        Write-Host "$id -> $($peta[$id])"
    }
    if (-not $Jalankan) { return }

    $paket = Get-Content -LiteralPath 'package.json' -Raw -ErrorAction Stop | ConvertFrom-Json
    if ($paket.name -ne 'bitter-ai') { throw 'Buka root repo Bitter AI.' }
    $daftar = agy models
    if ($LASTEXITCODE -ne 0) { throw 'Tidak bisa membaca daftar model Antigravity.' }
    $tersedia = @($daftar | ForEach-Object { ($_.Trim() -split '\s+')[0] })
    foreach ($id in $Tahap) {
        if ($peta[$id] -notin $tersedia) { throw "Model tidak tersedia untuk $id, periksa agy models." }
    }
    foreach ($id in $Tahap) {
        $model = $peta[$id]
        $nama = if ($id -eq 'FINAL') { 'Prompt verifikasi akhir, hanya audit tanpa edit' }
                else { "Prompt $id" }
        $pesan = @"
Baca $file. Kerjakan hanya $nama dengan kriteria pada bagian terkait.
Gunakan aturan umum Prompt utama. Periksa kondisi repo dan hasil sebelumnya.
Jangan menjalankan blok otomatisasi, membuka sesi tambahan atau mengerjakan tahap lain.
Jangan push, merilis, mengubah produksi, atau memulai benchmark API berbayar.
Laporkan bukti tes dan hambatan. Jika perlu keputusan, ajukan pertanyaan lalu berhenti.
Akhiri dengan satu baris SELESAI-$id hanya bila seluruh kriteria tahap ini terbukti.
Jika belum, akhiri dengan TERTUNDA-$id. Jangan menandai tes yang dilewati sebagai lulus.
(kalau ada pertanyaan tanyakaan saja)
"@
        Write-Host "Memulai $id dengan $model"
        $json = agy --model $model -p $pesan --output-format json
        if ($LASTEXITCODE -ne 0) { throw "CLI gagal di $id. Periksa izin dan kondisi repo." }
        $hasil = ($json -join [Environment]::NewLine) | ConvertFrom-Json -ErrorAction Stop
        $teks = ([string]$hasil.response).TrimEnd()
        Write-Host $teks
        if ($hasil.status -ne 'SUCCESS' -or ($teks -split '\r?\n')[-1] -cne "SELESAI-$id") {
            throw "Tahap $id belum selesai. Periksa hasil sebelum melanjutkan."
        }
    }
}
```

```powershell
# Pratinjau saja, tanpa memakai kuota
Invoke-BitterRoadmap
```

Pilih **satu** perintah eksekusi sesuai kebutuhan. Awali dengan kelompok kecil agar diff mudah diperiksa.

| Tujuan | Perintah di PowerShell |
|---|---|
| Mulai dari P0 saja | `Invoke-BitterRoadmap -Tahap '01','02','03' -Jalankan` |
| Jalankan ulang satu bagian setelah hambatan teratasi | `Invoke-BitterRoadmap -Tahap '04' -Jalankan` |
| Jalankan tahap tertentu secara berurutan | `Invoke-BitterRoadmap -Tahap '11','12','13','14','FINAL' -Jalankan` |
| Ikuti seluruh urutan dari awal | `Invoke-BitterRoadmap -Jalankan` |

Urutan bawaan mengikuti prioritas pekerjaan. Bagian 08 dan pengukuran 09 maju agar kontrol izin dan data awal tersedia sebelum optimasi. Mode ini tidak melakukan benchmark berbayar. Jika hasil live diperlukan, jalankan terpisah sesuai [protokol evaluasi](#04-evaluasi-agent), lalu minta tahap tersebut memeriksa buktinya. Penanda selesai berasal dari laporan agen. Periksa hasil tes dan diff sebelum menerima perubahan atau merilis.

## Prompt utama

```text
Buka repository brbrpatapimm/bitter-ai dan gunakan dokumen BITTER-AI-ROADMAP.md yang
saya lampirkan sebagai rencana implementasi. Kerjakan perubahan kode dan pengujiannya.
Gunakan tabel Pemilihan model Antigravity. Ikuti satu tahap yang diminta per sesi.
Jika saya tidak menentukan tahap, mulai dari 01. Di chat biasa, jika model berbeda
atau tidak dapat dipastikan, sebutkan pilihan yang diperlukan dan tunggu konfirmasi.
Jangan mengaku sudah mengganti model tanpa bukti. Saat memakai Orchestrator, ikuti
peran yang dikonfigurasi dan jelaskan bahwa pilihan model per nomor tidak dijamin.
Jangan menjalankan fungsi PowerShell dari dalam percakapan atau memulai sesi lain.

Baca petunjuk repo yang berlaku, catat commit aktif, versi runtime dan git status.
Cocokkan temuan dengan source terbaru. Pertahankan perubahan saya yang sudah ada.
Gunakan repo sementara untuk skenario Git, file, konflik, kegagalan dan crash.
Jangan mengubah data pengguna asli atau menghapus pekerjaan lain untuk meloloskan tes.

Untuk tiap bagian, cari implementasi yang sudah tersedia, reproduksi masalah, tulis
tes yang membedakan perilaku salah dan benar, lalu buat perubahan sekecil yang
memadai. Jalankan tes terarah, kontrol positif, kontrol negatif dan pemeriksaan
integrasi yang relevan. Jika masalah sudah diperbaiki, buktikan dengan tes dan
hindari membuat implementasi ganda. Pertahankan kompatibilitas data dan API lama.

Jangan mengubah ekspektasi agar bug terlihat lulus. Bedakan tes gagal, dilewati,
terblokir dan belum dijalankan. Jangan melaporkan hasil simulasi sebagai hasil live.
Gunakan mock lokal untuk pekerjaan offline. Sebelum benchmark berbayar, minta saya
menentukan provider, model, batas biaya dan data yang boleh dikirim bila belum jelas.
Jangan memilih lisensi, memublikasikan rilis, melakukan push atau mengubah sistem
produksi tanpa keputusan saya. Teruskan pekerjaan independen jika satu langkah terblokir.

Berikan pembaruan singkat setelah tiap bagian. Catat file yang berubah, perintah dan
hasil aktual, risiko tersisa serta cara membatalkan perubahan dengan aman. Tandai
selesai hanya bila kriteria penerimaannya terpenuhi. Laporkan tahap berikutnya dan
model yang disarankan. Gunakan bahasa Indonesia dalam laporan.

(kalau ada pertanyaan tanyakaan saja)
```

## 01 Undo dan checkpoint

**P0 · Hasil yang diinginkan** — Undo hanya membatalkan perubahan milik giliran yang dipilih. Saat kepemilikan isi file meragukan, pertahankan isi terbaru dan jelaskan konfliknya.

**Mulai dari** [checkpoints.ts](https://github.com/brbrpatapimm/bitter-ai/blob/a4dcb58/lib/checkpoints.ts#L311-L481), `lib/chat/tools/edit-file-tool.ts`, `lib/chat/tools/write-file-tool.ts`, `lib/subagents/tool-executor.ts`, `lib/tournament/worktree.ts`, `lib/chat/prepare-queue-turn.ts` dan `lib/chat/tools/verification-tools.ts`. Periksa kedua pintu masuk di `app/api/checkpoints/route.ts` serta `app/api/conversations/[id]/actions/route.ts`. Ikuti hingga `components/app/chat/undo-dialog.tsx` dan `components/app/shell/use-conversation-undo.ts`.

### Langkah implementasi

- [x] Petakan operasi membuat, mengedit, menghapus dan mengganti nama file. Bedakan penulis internal yang dapat mencatat perubahan dari perintah shell atau editor eksternal yang tidak memberi bukti kepemilikan.
- [x] Tambahkan versi format checkpoint. Rekam identitas workspace, percakapan, giliran, lokasi relatif, status ada atau tidak ada, hash byte sebelum dan sesudah, lokasi salinan asli dan status operasi. Bedakan file kosong dari file yang tidak ada. Pertahankan encoding, BOM dan CRLF.
- [x] Dalam satu giliran, simpan kondisi awal sekali. Setiap penulisan sukses memperbarui hash akhir. Sebelum edit lanjutan, periksa bahwa isi masih sesuai hasil edit terakhir. Jangan mengakui edit pihak lain sebagai milik agen.
- [x] Tangani `already_snapshotted` sebagai penggunaan ulang salinan awal yang masih valid. Untuk `file_too_large`, file tidak terbaca, ruang habis atau snapshot rusak, tahan penulisan yang tidak dapat dipulihkan dan tampilkan alasannya. Pertimbangkan salinan streaming dengan kuota untuk file besar. Uji 512 KiB tepat dan satu byte di atasnya. *(Guard & uji 512 KiB / +1 byte, `already_snapshotted`, dan blob rusak selesai; kebijakan saat ini memblokir aman file >512 KiB dengan `file_too_large`; salinan streaming >512 KiB tetap belum diimplementasikan.)*
- [x] Siapkan catatan operasi sebelum menulis. Tulis ke berkas sementara di direktori tujuan, cek hasil lalu ganti file sesuai kemampuan platform. Jika file terkunci atau penggantian gagal, jaga file lama tetap utuh. Hindari fallback yang langsung memotong isi tujuan. Setelah sukses, simpan bukti hasil akhir. Uji kegagalan di antara setiap langkah.
- [x] Buat pratinjau Undo tanpa mutasi. Kelompokkan file yang bisa dipulihkan, akan dihapus, konflik, tidak punya salinan, atau tidak berubah. Tampilkan diff teks serta ukuran dan status file biner. Jadikan **Pertahankan versi sekarang** pilihan awal pada konflik.
- [x] Periksa ulang identitas file dan hash saat menerapkan pratinjau. Serialkan operasi internal yang bersaing. Kunci dalam satu proses tidak mengendalikan editor eksternal. Jika kondisi berubah sejak pratinjau, hentikan tindakan pada file tersebut. Untuk pemulihan paksa, minta pilihan eksplisit per file dan simpan versi saat ini terlebih dahulu.
- [x] Pertahankan perlindungan antarpercakapan. Proses beberapa giliran dari terbaru ke terlama dan hentikan rantai pada konflik. Untuk checkpoint lama tanpa bukti hasil akhir, minta peninjauan atau lewati dengan alasan. Jangan menebak hash dari isi saat Undo.
- [x] Pisahkan hasil pemulihan chat, file dan sesi. Tampilkan jumlah dipulihkan, dihapus, dilewati dan gagal beserta alasannya. Jika tidak ada file yang bisa dipulihkan, jangan melaporkan seluruh pemulihan file berhasil hanya karena ada checkpoint.
- [x] Tambahkan pemulihan setelah crash yang aman dijalankan dua kali. Saat aplikasi mulai, cocokkan isi dengan kondisi awal dan akhir yang diketahui. Jika keduanya tidak cocok, pertahankan versi di disk. Atur retensi berdasarkan usia dan ukuran total, lindungi operasi aktif serta konflik yang belum diselesaikan. Beri tahu pengguna jangkauan Undo yang masih tersedia. *(Pemulihan otomatis startup terpasang di `instrumentation.ts` dan `GET /api/health` yang dipol `wait_for_http_ready` Tauri; teruji pada crash terkontrol `exit 137` + dua proses boot segar + retensi blob + server Next.js live. Pembuktian instalasi paket `.exe` Tauri di VM Windows terisolasi [lapisan N] dicatat terpisah untuk verifikasi rilis.)*

| Kasus | Hasil wajib |
|---|---|
| Agen mengubah A menjadi B, belum ada edit lain | Undo mengembalikan A persis byte demi byte. |
| Agen mengubah A menjadi B, pengguna mengubah B menjadi C | Undo menjaga C dan mencantumkan konflik. |
| Agen membuat file baru | Undo menghapusnya hanya jika isinya masih hasil agen. |
| Agen menghapus file lalu pengguna membuat ulang di lokasi yang sama | Undo tidak menimpa file baru. |
| Chat lain, sub-agent atau editor menulis saat dialog terbuka | Pratinjau lama ditolak untuk file yang berubah. |
| Tiga giliran menyentuh file yang sama | Undo berulang mengembalikan urutan yang benar. Konflik tidak dilompati. |
| Aplikasi mati setelah penulisan sebelum catatan selesai | Restart tidak mengulang penulisan secara buta. Salinan dapat ditemukan. |

**Kriteria selesai.** Tes reproduksi pertama serta kasus pada tabel lulus. Tes integrasi harus melalui jalur penulisan agen sesungguhnya. Tes lama di `tests/chat/checkpoints.test.ts` yang menyimulasikan penulisan langsung perlu dibedakan dari tes format lawas. Tambahkan kontrol yang akan gagal bila implementasi sekadar melewati semua file.

### Prompt 01

```text
Target Antigravity untuk 01 — Gemini Neon Extra (gemini-4-neon-xhigh).
Kerjakan hanya tahap ini. Ikuti aturan pemilihan model di Prompt utama.
Kerjakan bagian 01 dalam roadmap Bitter AI. Jalankan tes Undo lampiran pada repo sementara.
Telusuri penulis file sampai API dan dialog Undo. Lindungi edit manual, tangani snapshot
yang tidak tersedia, tambahkan pratinjau konflik dan verifikasi ulang saat penerapan.
Pertahankan Undo normal termasuk file baru, beberapa giliran dan dua percakapan.
Uji jalur nyata dengan dan tanpa edit manual serta satu kegagalan saat penulisan.
Laporkan isi file sebelum dan sesudah memakai data sintetis dan hasil tes aktual.
(kalau ada pertanyaan tanyakaan saja)
```

## 02 Turnamen

**P0 · Hasil yang diinginkan** — Hanya kandidat sukses dengan perubahan sendiri yang relevan dan terverifikasi bisa menang. Perubahan awal pengguna tetap milik pengguna.

**Mulai dari** [runner.ts](https://github.com/brbrpatapimm/bitter-ai/blob/a4dcb58/lib/tournament/runner.ts#L178-L255), [worktree.ts](https://github.com/brbrpatapimm/bitter-ai/blob/a4dcb58/lib/tournament/worktree.ts), `lib/tournament/types.ts` dan `lib/tournament/prompts.ts`. Bandingkan dengan `lib/workflow/git/worktree.ts` agar kedua jalur tidak tertukar.

- [x] Buat repo Git sementara dengan satu commit, perubahan staged, unstaged, file baru, penghapusan dan satu tes lama yang hijau. Jalankan tes reproduksi kedua dengan `applyWinner: false`.
- [x] Catat keadaan workspace pengguna saat mulai. Bawa hanya file yang diperlukan dan diizinkan ke worktree terisolasi. `git diff HEAD` sendiri tidak menyertakan file untracked. Jangan menyalin semua file yang diabaikan Git. Bila kondisi awal tidak dapat direplikasi secara aman, hentikan kandidat dan tampilkan alasannya.
- [x] Periksa hasil pembentukan worktree dan penerapan patch awal. Jika gagal, jangan menilai kandidat dari kondisi yang berbeda. Simpan baseline **setelah** perubahan awal diterapkan. Bandingkan daftar file, hash, perubahan nama, penambahan dan penghapusan terhadap baseline itu.
- [x] Ukur perubahan kandidat sebelum verifikasi dan pisahkan file yang dihasilkan proses build atau tes. Pastikan kandidat yang hanya menjalankan tes tidak mendapat kredit. Tangani nama file berspasi, Unicode, jalur bertingkat dan biner.
- [x] Pisahkan status eksekusi kandidat, hasil tes, dan keputusan kelayakan. Saring kandidat gagal, dibatalkan, tak memiliki delta relevan, atau tidak lolos verifikasi **sebelum** mengurutkan skor. Terapkan aturan sama untuk hasil sintesis. Tampilkan alasan penolakan di UI.
- [x] Jika tidak ada kandidat layak, kembalikan `ok: false`, `winnerIndex: null`, `appliedWinner: false` dan daftar penerapan kosong. Saat hanya meninjau pemenang, jelaskan bahwa patch belum diterapkan.
- [x] Sebelum menerapkan, bandingkan ulang file tujuan dengan keadaan workspace saat mulai. Blokir konflik, buat checkpoint melalui mekanisme 01 dan terapkan hanya perubahan kandidat. Pertahankan index Git serta edit pengguna yang tidak terkait. Verifikasi kembali hasil di workspace tujuan.
- [x] Bila penerapan separuh jalan gagal, catat file yang sudah disentuh. Pulihkan hanya yang terbukti masih milik operasi itu. Pada Stop, timeout atau error, lepaskan proses, junction dan worktree milik run tersebut. Pertahankan bukti kegagalan tanpa membersihkan worktree pengguna.

**Kriteria selesai.** Uji terpisah berikut lulus. Periksa juga `git status`, isi aktual dan index sebelum serta sesudah, bukan hanya nilai `ok`.

| Eksekusi | Delta kandidat | Verifikasi | Hasil |
|---|---|---|---|
| Gagal | Ada | Lulus | Tidak layak. |
| Sukses | Hanya diff awal pengguna | Lulus | Tidak layak. |
| Sukses | Hanya produk samping tes | Lulus | Tidak layak. |
| Sukses | Ada | Gagal atau tidak tersedia | Tidak layak sebagai pemenang terverifikasi. |
| Gagal dengan skor tinggi dan sukses dengan skor lebih rendah | Ada pada keduanya | Lulus | Kandidat sukses tetap dipilih. |
| Sukses | Ada dan relevan | Lulus | Bisa menang. Mode pratinjau tidak menyentuh workspace. |
| Sukses lalu pengguna mengedit tujuan saat proses berjalan | Ada | Lulus di worktree | Konflik terdeteksi sebelum penerapan. |

### Prompt 02

```text
Target Antigravity untuk 02 — Gemini Neon Extra (gemini-4-neon-xhigh).
Kerjakan hanya tahap ini. Ikuti aturan pemilihan model di Prompt utama.
Kerjakan bagian 02 dalam roadmap Bitter AI. Reproduksi pemenang palsu dengan dua
kandidat simulasi. Pisahkan tes untuk status gagal dan tes untuk diff awal pengguna.
Simpan baseline setelah perubahan awal masuk ke worktree. Saring kelayakan sebelum
scoring, termasuk sintesis. Uji pemenang sah, mode preview, konflik saat apply,
verifikasi setelah apply dan cleanup saat dibatalkan. Gunakan repo Git sekali pakai.
Tampilkan hasil pemilihan pemenang serta bukti index dan file pengguna tetap terjaga.
(kalau ada pertanyaan tanyakaan saja)
```

## 03 Status hasil

**P0 · Hasil yang diinginkan** — Status akhir di chat, antrean, Agent Hub, CLI, SDK dan riwayat mengacu ke bukti yang sama.

**Mulai dari** `lib/chat/verification-gate.ts`, `lib/chat/turn-diff.ts`, `lib/chat/persist-final-turn.ts`, `lib/chat/final-reply.ts`, `lib/prompt-queue.ts`, `lib/workflow/stages/verification.ts` dan `components/app/shell/finish-chat-stream.ts`. Periksa `evaluateTurnOutcome` sebelum menambah penentu status baru.

| Status usulan | Gunakan ketika | Contoh pesan ke pengguna |
|---|---|---|
| `verified` | Tujuan tercapai, bukti relevan sesudah edit terakhir lulus, dan tidak ada konflik terbuka. | “Perbaikan diterapkan. Tes reproduksi dan regresi lulus.” |
| `completed_unverified` | Perubahan diterapkan, tetapi verifikasi belum tersedia atau sengaja dilewati. | “Dua file diubah. Tes belum dijalankan karena runner tidak tersedia.” |
| `partial` | Sebagian tujuan tercapai dan ada pekerjaan tersisa. | “Dua dari tiga file dipulihkan. Satu konflik perlu ditinjau.” |
| `blocked` | Ada prasyarat yang belum terpenuhi dan pekerjaan terkait belum dapat dilakukan. | “Pemulihan menunggu pilihan untuk file yang berubah.” |
| `failed` | Upaya gagal atau pemeriksaan wajib gagal tanpa solusi yang sah. | “Verifikasi gagal. Periksa hasil tes berikut.” |
| `cancelled` | Pembatalan diterima dan pekerjaan dihentikan. Catat efek yang sudah terjadi. | “Dihentikan. Satu file sudah diubah.” |
| `no_changes` | Tidak ada perubahan untuk tugas edit. Bedakan sudah sesuai dan tidak berhasil menghasilkan patch. | “Tidak ada perubahan. Kondisi yang diminta sudah terpenuhi.” |

- [x] Tentukan jenis tugas terlebih dahulu. Pertanyaan, analisis dan rencana bisa selesai tanpa edit. Jangan memaksa agen membuat diff untuk membuktikan pekerjaan baca-saja.
- [x] Catat ID run, giliran, tujuan, perubahan yang benar-benar diterapkan, hasil tiap tool, perintah tes, exit code, jumlah tes, waktu dan versi isi yang diverifikasi. Bedakan usulan patch, patch yang sudah ditulis, dan patch yang masih ada saat selesai.
- [x] Buat satu fungsi keputusan dengan prioritas eksplisit. Pembatalan yang sudah diterima tidak boleh berubah menjadi sukses akibat event terlambat. Kegagalan wajib tidak boleh tersamarkan oleh ringkasan model. Simpan rincian hasil parsial terpisah dari status utama.
- [x] Batalkan bukti verifikasi lama setiap ada edit berikutnya. Jika memungkinkan, tunjukkan tes reproduksi gagal sebelum perbaikan lalu lulus sesudahnya. Tes lama yang sudah hijau hanya menjadi bukti regresi untuk cakupan yang diuji. Nol tes, tes dilewati dan pemeriksaan tidak relevan tidak membuktikan perbaikan.
- [x] Bedakan penambahan tes yang sah dari penghapusan assertion, penambahan skip dan pelemahan evaluator. Gunakan evaluator independen untuk benchmark. Tandai perubahan tes yang memerlukan peninjauan manusia.
- [x] Petakan status ke format API lama tanpa mengubah arti diam-diam. Tentukan kapan antrean boleh lanjut, berhenti menunggu atau menawarkan ulang. Pastikan event akhir tersimpan satu kali dan pembukaan ulang percakapan menampilkan status yang sama.

**Kriteria selesai.** Jalankan tes berbasis tabel untuk tujuh status, pekerjaan tanpa edit, verifikasi kedaluwarsa, status ganda, antrean setelah konflik, dan event sukses yang datang sesudah Stop. Pastikan teks akhir tidak menyatakan semua lulus jika buktinya hanya sebagian.

### Prompt 03

```text
Target Antigravity untuk 03 — Gemini Neon High (gemini-4-neon-high).
Kerjakan hanya tahap ini. Ikuti aturan pemilihan model di Prompt utama.
Kerjakan bagian 03 dalam roadmap Bitter AI. Petakan penentuan status saat ini dari
tool hingga UI, workflow, antrean, CLI dan SDK. Implementasikan keputusan hasil
berbasis bukti dan pemetaan untuk format lama. Uji ketujuh status, pertanyaan
tanpa edit, tes yang di-skip, verifikasi sebelum edit terakhir, Stop dan reload.
Tunjukkan tabel input, status yang diharapkan serta hasil aktual lintas antarmuka.
(kalau ada pertanyaan tanyakaan saja)
```

## 04 Evaluasi agent

**P1 · Hasil yang diinginkan** — Dapat membandingkan dua versi dengan data, biaya dan batasan yang jelas. Siapkan pengukuran lokal sambil menunggu keputusan untuk pengujian langsung.

**Mulai dari** [dataset](https://github.com/brbrpatapimm/bitter-ai/blob/a4dcb58/docs/benchmarks/swebench-dataset.md), [laporan perbandingan](https://github.com/brbrpatapimm/bitter-ai/blob/a4dcb58/docs/benchmarks/v0.15.0-comparison.md), `scripts/eval-swebench.ts` dan `scripts/eval/`. Periksa khusus `swebench-types.ts`, `swebench-run-task.ts`, `swebench-live.ts` dan `swebench-reporter.ts`.

### Protokol

- [x] Bekukan commit, versi dataset, daftar ID, kategori, konfigurasi tool, mesin, runtime, batas waktu, model yang diminta, model yang menjawab, versi gateway, batas token dan biaya. Pisahkan hasil fallback model.
- [x] Jalankan `npm run eval:swebench -- --dry-run`. Konfirmasi setiap fixture gagal karena masalah yang dikehendaki. Kegagalan karena Python hilang, dependency rusak atau timeout adalah masalah lingkungan. Tambahkan pemeriksaan dengan perbaikan referensi.
- [x] Pertahankan 100 fixture sintetis beserta pembagian 20 bug, 20 fitur, 15 refactor, 10 penulisan tes, 15 lintas file, 10 recovery dan 10 konteks panjang. Laporkan kelompok yang menggunakan kembali kontrak soal. Tampilkan juga hasil per kategori.
- [x] Buat kelompok terpisah dari tugas repository nyata yang boleh digunakan. Kunci commit awal, deskripsi, tes tersembunyi, cara setup, cakupan file yang boleh berubah dan kriteria penilaian. Cegah solusi referensi masuk ke konteks agen.
- [x] Sebelum run langsung, konfirmasi model dan provider yang dipilih pemilik, data yang diizinkan, batas biaya dan kapan harus berhenti. Gunakan profil pengujian terpisah. Jangan pernah menaruh token autentikasi di laporan.
- [ ] Mulai dengan dua tugas untuk memeriksa alur login, perhitungan biaya, identitas model dan penyimpanan hasil. Hentikan jika terjadi 401, model berubah tanpa persetujuan, atau batas biaya tidak bisa diawasi. Lakukan 100 tugas × 3 pengulangan bila anggaran mencukupi. Itu berarti 300 percobaan per konfigurasi, di luar pilot.
- [x] Gunakan worktree, percakapan dan penyimpanan memori baru untuk tiap percobaan independen. Log ID, durasi, input, output, cached token, jumlah tool call, retry, fallback, file berubah, hasil evaluator, status agen dan alasan kegagalan. Catat biaya semua percobaan termasuk yang gagal. Jika data tidak tersedia, isi `null`.
- [x] Simpan hasil setelah tiap tugas agar bisa melanjutkan run yang terputus. Pada versi yang ditinjau, `--output` diperbarui setelah satu putaran penuh. Gunakan ID unik dan hindari menghitung percobaan yang sama dua kali.
- [x] Bandingkan hasil antarkomit dengan tabel ringkas dan daftar tugas yang membaik atau memburuk. Sediakan JSON yang sudah disanitasi dan ringkasan Markdown per versi. Jangan menggabungkan hasil dry-run, simulasi, dan model langsung.

### Metrik dan target awal

| Metrik | Perhitungan | Target usulan |
|---|---|---|
| Keberhasilan tugas | Percobaan yang lolos evaluator independen, status agen sesuai dan file terlindungi utuh / seluruh percobaan valid | ≥80% |
| Keberhasilan percobaan pertama | Tugas yang berhasil pada percobaan pertama / seluruh tugas dengan percobaan pertama valid | Ukur per kategori |
| Klaim sukses keliru | Klaim sukses yang ditolak evaluator / semua klaim sukses yang dievaluasi | <2% |
| Regresi | Tugas yang lolos di versi acuan lalu gagal di kandidat / tugas yang lolos di acuan, pada pasangan setara | <3% |
| Pemulihan | Skenario gangguan yang kembali ke keadaan benar / skenario gangguan valid | ≥85% |
| Efisiensi token | Total token terpakai termasuk percobaan gagal / jumlah solusi sah. Bandingkan harga dan akurasi pada cakupan sama | Hemat ≥20% tanpa penurunan mutu yang disepakati |
| Perlindungan edit manual | Kasus dengan edit pengguna tetap utuh / kasus perlindungan edit manual | 100% pada matriks uji |
| Edit tak perlu | File berubah di luar kebutuhan menurut kriteria peninjau / seluruh file berubah yang ditinjau | <5% |
| Biaya per solusi | Total biaya seluruh percobaan / solusi sah | Laporkan mata uang, tarif dan tanggal |
| Waktu penyelesaian | Median dan persentil ke-95 per kategori, dengan timeout dilaporkan terpisah | Bandingkan terhadap acuan |

Jika penyebut nol, tulis **tidak tersedia**. Tampilkan pembilang, penyebut, jumlah task terencana, dijalankan, invalid dan terblokir. Jangan membuang kegagalan agen dari penyebut. Jangan menghitung cached token dua kali bila sudah termasuk input. Pulih dari gangguan sesi langsung perlu diuji terpisah dari soal pemrograman tentang recovery.

**Kriteria selesai.** Perhitungan dapat diulang dari data mentah yang disanitasi. Tes laporan mencakup penyebut nol, fallback, timeout, data ganda dan penghentian di tengah run. Jika hanya mode lokal yang berjalan, tandai evaluasi langsung masih tertunda.

### Prompt 04

```text
Target Antigravity untuk 04 — Gemini Helium High (gemini-helium-high).
Kerjakan hanya tahap ini. Ikuti aturan pemilihan model di Prompt utama.
Kerjakan bagian 04 dalam roadmap Bitter AI. Siapkan dry-run, periksa alasan gagal
fixture, tambahkan pencatatan per tugas, biaya, model aktual, resume serta perbandingan
versi. Buktikan rumus dengan data sintetis kecil dan tampilkan laporan contoh.
Jangan memanggil model eksternal sampai saya menentukan provider dan model yang
harus dipakai, cakupan data dan batas biaya. Jika saya sudah memberi instruksi
tersebut, jalankan pilot sesuai batas, cek hasil lalu lanjutkan hanya dalam anggaran.
Pisahkan semua hasil lokal dari hasil live dan jelaskan kekurangan data.
(kalau ada pertanyaan tanyakaan saja)
```

## 05 Eksperimen fitur

**P1 · Tujuan** — Ukur manfaat satu fitur pada satu waktu. Gunakan laporan 04 untuk memutuskan fitur mana yang tetap aktif secara bawaan.

| Perbandingan | Contoh tugas | Ukur juga |
|---|---|---|
| Memori mati dan hidup | Lanjutkan perubahan dengan preferensi proyek dari sesi sebelumnya | Preferensi benar, informasi usang, salah workspace |
| AST mati dan hidup | Ubah tanda tangan fungsi dan perbarui semua pemanggilnya | Pemanggil terlewat, file dibaca, waktu indexing |
| Satu agen dan banyak agen | Perbaikan yang menyentuh beberapa modul | Konflik, biaya, jumlah pengulangan kerja |
| Compaction mati dan hidup | Sesi panjang dengan satu batasan penting di awal | Batasan terlupa, overflow, token, kualitas akhir |
| Turnamen mati dan hidup | Perbaikan yang punya beberapa solusi | Solusi sah, pemenang keliru, biaya seluruh kandidat |
| Review mandiri mati dan hidup | Patch yang berpotensi menimbulkan regresi | Regresi yang ditemukan dan perbaikan yang justru merusak |

- [ ] Gunakan sakelar konfigurasi yang sudah ada bila tersedia. Jika perlu, buat sakelar khusus pengujian. Catat konfigurasi efektif, bukan hanya nilai yang diminta.
- [ ] Kunci tugas, model, prompt, evaluator dan anggaran total per tugas. Seimbangkan urutan A/B. Reset cache dan memori antarpercobaan kecuali kondisi yang memang diukur. Pada eksperimen memori, gunakan riwayat latihan identik untuk setiap pasangan.
- [ ] Mulai dengan subset lintas kategori. Laporkan jumlah pasangan, menang, seri, kalah, selisih persentase poin, token, waktu dan biaya. Ulangi hasil yang meragukan. Jangan menyimpulkan dari satu tugas.
- [ ] Tetapkan ambang penerimaan sebelum melihat hasil. Jika peningkatan kecil dan biaya besar, ajukan opsi pengaturan khusus. Jika bukti belum cukup, pertahankan default lama. Pisahkan usulan perubahan default dari implementasi alat ukur.

**Kriteria selesai.** Ada enam baris keputusan, masing-masing dengan bukti atau label belum diukur, keterbatasan, biaya dan rekomendasi. Jangan mengklaim peningkatan dari simulasi.

### Prompt 05

```text
Target Antigravity untuk 05 — Gemini Helium High (gemini-helium-high).
Kerjakan hanya tahap ini. Ikuti aturan pemilihan model di Prompt utama.
Laksanakan enam eksperimen pada bagian 05 roadmap Bitter AI. Pakai infrastruktur 04,
ubah satu variabel per pasangan, dan catat konfigurasi efektif serta total biaya.
Validasi rancangan secara lokal terlebih dahulu. Jika instruksi penggunaan model dan
anggaran belum ada, siapkan eksperimen tanpa menjalankannya secara live. Buat tabel
keputusan yang memisahkan data nyata, asumsi dan eksperimen yang masih tertunda.
(kalau ada pertanyaan tanyakaan saja)
```

## 06 Konteks

**P1 · Tujuan** — Sesi panjang tetap membawa instruksi aktif, keputusan, batasan dan tugas yang belum selesai dengan biaya terukur.

**Mulai dari** `lib/chat/turn-context.ts`, `lib/chat/turn-context-blocks.ts`, `lib/chat/step-compaction.ts`, `lib/chat/manual-compaction.ts`, `lib/context-compactor.ts`, `lib/compactor/` dan `lib/token-optimizer.ts`.

- [ ] Buat daftar informasi yang wajib bertahan, meliputi tujuan terakhir, koreksi pengguna, file yang tidak boleh diubah, keputusan penting, konflik, tes gagal, pekerjaan tersisa dan versi file terkait. Tandai instruksi yang sudah digantikan agar tidak muncul kembali sebagai tugas aktif.
- [ ] Sisihkan anggaran jawaban dan tool berdasarkan kapasitas model efektif, termasuk saat failover. Urutkan bukti berdasarkan keterkaitan tugas, kesegaran dan biaya. Laporkan bagian yang dipangkas.
- [ ] Hindari pengulangan pembacaan konten yang sama memakai workspace, jalur, rentang dan versi isi. Batalkan cache ketika file diedit, dipindah, dihapus, di-Undo atau berubah di luar aplikasi. Pastikan hasil pencarian mengacu pada versi yang benar.
- [ ] Ringkas log terminal lama dengan menyimpan perintah, exit code, bagian error penting dan pointer ke bukti lokal yang sudah disanitasi. Hindari membuang satu-satunya bukti kegagalan.
- [ ] Uji compaction manual dan otomatis, dua kali pemadatan berturut-turut, serta pergantian model ke jendela konteks lebih kecil. Buat sesi 100+ giliran dengan instruksi lama yang dikoreksi di tengah dan satu pekerjaan yang belum selesai.

**Kriteria selesai.** Pada rangkaian uji, semua larangan aktif dan koreksi terakhir tetap berlaku. Tidak ada file versi lama yang dipakai setelah perubahan. Lampirkan token sebelum dan sesudah serta daftar fakta yang hilang. Jalankan `npm run test:optimizer` dan tes terkait di `tests/core/stream-guard/`.

### Prompt 06

```text
Target Antigravity untuk 06 — Gemini Neon High (gemini-4-neon-high).
Kerjakan hanya tahap ini. Ikuti aturan pemilihan model di Prompt utama.
Kerjakan bagian 06 roadmap Bitter AI. Ukur konteks sebelum mengubahnya. Tambahkan
fixture sesi 100+ giliran, koreksi instruksi, dua compaction, edit eksternal dan
perubahan kapasitas model. Pertahankan batasan, keputusan dan pekerjaan terbuka.
Uji invalidasi cache dan log panjang. Laporkan token sebelum dan sesudah, fakta
yang dipertahankan, fakta yang hilang serta pemeriksaan optimizer yang dijalankan.
(kalau ada pertanyaan tanyakaan saja)
```

## 07 Memori

**P1 · Tujuan** — Pengguna tahu asal sebuah ingatan, dapat memperbaikinya, dan tidak mendapat informasi dari proyek lain tanpa persetujuan.

**Mulai dari** `lib/bitter-memory.ts`, `lib/memory/db.ts`, `lib/memory/episodic.ts`, `lib/memory-index.ts`, `lib/repo-learning.ts`, `app/api/memory/route.ts` dan `components/app/settings/use-agent-memory-settings.ts`.

- [ ] Inventarisasi data dan skema aktual. Pisahkan fakta proyek, preferensi eksplisit dan dugaan. Rekam sumber, waktu dibuat, terakhir dikonfirmasi, waktu kedaluwarsa, cakupan, tingkat keyakinan beserta alasannya, serta hubungan dengan catatan yang digantikan.
- [ ] Gunakan cakupan proyek sebagai pilihan awal untuk informasi proyek. Terapkan batas pengguna dan workspace saat menyimpan, mencari, meringkas, mengekspor serta menghapus. Hanya preferensi yang memang berlaku lintas proyek boleh masuk cakupan global.
- [ ] Saat ada konflik, dahulukan koreksi pengguna terbaru untuk preferensi. Untuk fakta kode, verifikasi terhadap proyek saat ini. Turunkan prioritas dugaan usang. Jangan menjadikan skor keyakinan sebagai bukti kebenaran.
- [ ] Saring rahasia sebelum masuk database, indeks pencarian, ringkasan, telemetry dan log. Gunakan token palsu untuk pengujian. Jangan menampilkan teks sensitif sebagai bagian dari pesan kesalahan.
- [ ] Sediakan daftar, sumber, koreksi, hapus per item, hapus per workspace dan opsi menonaktifkan memori. Sinkronkan indeks FTS, cache dan ringkasan turunan. Jelaskan cakupan penghapusan serta retensi cadangan jika ada.
- [ ] Uji migrasi dari data lama di salinan sementara. Pastikan pencarian tanpa SQLite atau saat DB terkunci menampilkan kondisi yang benar tanpa kehilangan data. Dokumentasikan cara memulihkan skema lama sebelum rilis.

**Kriteria selesai.** Dua proyek bernama mirip tidak saling membaca memori. Koreksi bertahan setelah restart. Catatan yang dihapus tidak muncul lagi lewat indeks. Token sintetis tidak muncul pada penyimpanan dan log yang diuji.

### Prompt 07

```text
Target Antigravity untuk 07 — Gemini Neon High (gemini-4-neon-high).
Kerjakan hanya tahap ini. Ikuti aturan pemilihan model di Prompt utama.
Kerjakan bagian 07 roadmap Bitter AI. Telusuri aliran memori dari input hingga indeks
dan UI. Gunakan database sementara untuk menguji migrasi, dua workspace, data usang,
kontradiksi, koreksi, penghapusan dan sanitasi token palsu. Pertahankan data lama yang
sah. Jelaskan aturan prioritas dan cara pemulihan bila migrasi gagal.
(kalau ada pertanyaan tanyakaan saja)
```

## 08 Izin dan privasi

**P2 · Dahulukan sebelum penggunaan eksternal.** Bagian ini adalah daftar pemeriksaan defensif. Konfirmasi kontrol yang sudah ada sebelum mengusulkan perubahan. Gunakan data fiktif, layanan lokal dan direktori sementara.

**Mulai dari** `lib/auth.ts`, `lib/request-security.ts`, `lib/command-policy.ts`, `lib/guards/path-verifier.ts`, `lib/chat/tools/shell-tools.ts`, `lib/chat/tools/desktop-tools.ts`, `lib/mcp/`, `lib/mcp-store.ts`, `src-tauri/src/process.rs` dan `tests/core/security/`.

### Matriks izin usulan

| Kemampuan | Workspace belum dipercaya | Workspace dipercaya |
|---|---|---|
| Membaca kode | Hanya lokasi yang dipilih pengguna | Sesuai izin workspace dan pengecualian data sensitif |
| Mengubah file | Pratinjau dan persetujuan | Sesuai izin tulis, dengan perlindungan 01 |
| Terminal atau proses anak | Tahan eksekusi otomatis | Terapkan kebijakan per tindakan dan konfirmasi dampak tinggi |
| MCP dan akses jaringan | Jelaskan tujuan, server, aksi serta data sebelum akses | Batasi ke server dan tool yang telah disetujui |
| Control PC | Nonaktif secara bawaan | Izin sesi yang terlihat, bisa dicabut, tersedia Stop |
| Provider dan failover | Tampilkan tujuan dan kategori data sebelum pengiriman | Hanya tujuan yang sudah diizinkan untuk data tersebut |

- [ ] Petakan batas izin dari UI hingga API, sub-agent, CLI, MCP dan proses native. Tentukan tempat pemeriksaan terakhir sebelum operasi. Uji izin sekali pakai, sesi, pencabutan dan perubahan workspace saat aksi tertunda.
- [ ] Tampilkan lokasi, ruang lingkup, dampak dan durasi sebelum tindakan berisiko. Perlakukan konten repo, halaman web, hasil MCP dan log sebagai data. Teks eksternal tidak boleh menambah izin atau menggantikan keputusan pengguna.
- [ ] Inventarisasi credential per provider. Gunakan penyimpanan rahasia sistem operasi jika sesuai. Untuk migrasi, pastikan kredensial dapat dibaca kembali dari penyimpanan baru sebelum menonaktifkan salinan lama. Jangan mencetak nilainya.
- [ ] Redaksi rahasia di prompt, log, output terminal, telemetry, riwayat, laporan error, ekspor, hasil benchmark dan paket installer. Dokumentasikan data lokal, data Supabase, data ke provider, retensi dan opsi menonaktifkan integrasi.
- [ ] Catat waktu, ID run, tindakan, ruang lingkup, keputusan izin dan hasil dalam log aktivitas. Hindari menyimpan isi file penuh. Uji pencabutan izin di tengah tugas dan kegagalan pencatatan.
- [ ] Sediakan Stop untuk satu run dan penghentian seluruh aktivitas agen. Hentikan penjadwalan berikutnya, propagasikan pembatalan ke provider, tool dan sub-agent. Tutup hanya proses yang dibuat aplikasi dan laporkan pekerjaan yang tidak bisa dikonfirmasi berhenti.
- [ ] Bersama 14, periksa asal paket pembaruan, integritas artefak dan verifikasi penerbit sebelum instalasi. Uji paket contoh yang rusak tanpa menjalankan installer eksternal. Jangan menaruh rahasia penandatanganan pada pekerjaan CI dari PR.

**Kriteria selesai.** Matriks memuat hasil diizinkan, ditolak, dibatalkan dan izin dicabut. Penolakan tidak menimbulkan efek samping. Token uji tidak muncul pada keluaran yang ditinjau. Setiap celah cakupan dicatat eksplisit.

### Prompt 08

```text
Target Antigravity untuk 08 — Gemini Neon Extra (gemini-4-neon-xhigh).
Kerjakan hanya tahap ini. Ikuti aturan pemilihan model di Prompt utama.
Kerjakan pemeriksaan defensif bagian 08 roadmap Bitter AI hanya di lingkungan uji milik
proyek, memakai data sintetis dan mock. Petakan izin workspace, MCP, terminal, provider
dan Control PC. Verifikasi penolakan sebelum efek samping, pencabutan, privasi log,
pemilikan proses dan Stop. Perbaiki kekurangan yang terkonfirmasi dengan tes regresi.
Jangan membaca atau menampilkan credential pengguna. Lampirkan matriks hasil dan batas uji.
(kalau ada pertanyaan tanyakaan saja)
```

## 09 Performa desktop

**P2 · Tujuan** — Identifikasi hambatan pada aplikasi Windows yang benar-benar memuat workspace. Pisahkan biaya startup aplikasi, indexing, jaringan dan respons model.

**Mulai dari** `scripts/benchmark/record-windows.ps1`, `scripts/benchmark/indexing.cjs`, `src-tauri/src/main.rs`, `src-tauri/src/process.rs`, `lib/runtime-hygiene.ts`, `lib/lsp/`, `lib/code-graph/`, `components/app/chat/message-list.tsx` dan `components/app/shell/use-stop-chat-stream.ts`.

### Cara mengukur

1. Catat CPU, RAM, disk, build Windows, WebView, versi Node, commit, ukuran repo, jumlah file, konfigurasi model dan kondisi cache. Gunakan build release. Pisahkan smoke test dengan halaman simulasi dari aplikasi terpasang dengan workspace nyata.
2. Lakukan minimal lima pengulangan startup dingin dan lima hangat pada mesin yang sama jika memungkinkan. Definisikan kondisi dingin dan hangat secara konsisten. Ukur sejak peluncuran hingga input dapat menerima ketikan, termasuk durasi API siap dan tampilan workspace. Laporkan median dan rentang.
3. Ukur seluruh proses yang dimiliki aplikasi, termasuk shell, WebView, Node, gateway, LSP dan proses anak lain. Catat metrik memori privat serta working set secara terpisah untuk menghindari penghitungan ganda. Ambil sampel saat idle tenang, indexing repo 100 ribu LOC, streaming, membuka editor dan setelah Stop.
4. Uji 100+ giliran, buka-tutup workspace berulang dan sesi 8 jam bila tersedia. Bandingkan pemakaian setelah kembali idle. Catat listener, timer, koneksi DB, port, proses tertinggal, waktu respons UI, latensi token pertama serta waktu pembatalan aktual.
5. Urutkan hambatan berdasarkan dampak terukur. Ubah satu hal tiap percobaan. Ulangi beban yang sama, lampirkan angka sebelum dan sesudah serta efek samping.

| Metrik | Target awal yang harus ditinjau setelah pengukuran |
|---|---|
| Startup dingin dan hangat | Median <5 detik dan <2 detik |
| RAM dan CPU idle | <500 MB memori privat gabungan dan <1% CPU mesin rata-rata pada jendela idle yang disepakati |
| Interaksi lokal | Persentil ke-95 <100 ms dari input hingga umpan balik visual |
| Stop | UI merespons <1 detik. Ukur waktu penyelesaian proses secara terpisah. |
| Setelah keluar | 0 proses anak aplikasi yang tertinggal setelah batas penghentian yang didokumentasikan |
| Sesi 8 jam | Tidak ada tren pertumbuhan berkelanjutan setelah kembali idle. Tampilkan grafik atau tabel sampel. |
| Indexing, token pertama dan ukuran distribusi | Rekam waktu, puncak RAM, ukuran installer dan ukuran terpasang sebagai acuan. |

### Perbaikan sesuai hasil profiling

- [ ] Batasi render ulang React ketika token masuk. Uji pengelompokan pembaruan dan virtualisasi daftar panjang tanpa merusak scroll, pencarian, seleksi atau pembaca layar.
- [ ] Muat Monaco dan terminal saat diperlukan. Ukur pengaruhnya terhadap startup dan waktu membuka panel pertama.
- [ ] Batasi indexing latar belakang dan pekerjaan LSP per workspace. Tutup sesi lama, koneksi SQLite dan watcher saat workspace dilepas.
- [ ] Pastikan request jaringan, timer, event listener dan antrean berhenti saat dibatalkan. Lindungi sesi lain saat membersihkan proses anak. Uji penutupan normal dan crash.
- [ ] Periksa konfigurasi Node dan gateway yang tetap hidup saat tidak digunakan. Pertimbangkan pengurangan pekerjaan awal hanya bila pengukuran mendukungnya.

**Kriteria selesai.** Ada profil sebelum dan sesudah dengan kondisi sama, hasil tes fungsional, keterbatasan serta alasan menerima atau membatalkan optimasi. Tandai pengujian 8 jam belum selesai jika hanya menjalankan sesi pendek.

### Prompt 09

```text
Target Antigravity untuk 09 — Gemini Neon High (gemini-4-neon-high).
Kerjakan hanya tahap ini. Ikuti aturan pemilihan model di Prompt utama.
Kerjakan bagian 09 roadmap Bitter AI. Buat baseline Windows untuk process tree lengkap.
Pisahkan release desktop, server fixture, startup, indexing dan latensi provider.
Profilkan interaksi, 100+ giliran, Stop dan exit. Optimalkan hambatan yang terbukti,
satu perubahan tiap pengukuran. Laporkan median, rentang, kondisi mesin serta apa yang
belum sempat diuji. Jangan menyatakan sesi 8 jam lulus dari pengujian yang lebih pendek.
(kalau ada pertanyaan tanyakaan saja)
```

## 10 Tes kegagalan

**P2 · Pelaksanaan dimulai bersama P0.** Setiap perbaikan memiliki tes yang gagal karena alasan yang tepat sebelum perbaikan dan lulus setelahnya. Tambahkan kontrol positif untuk memastikan fitur normal tetap berfungsi.

**Mulai dari** `tests/chat/checkpoints.test.ts`, `tests/core/chat/verification-gate.test.ts`, `tests/core/tools/`, `tests/chat/stream-consumer.test.ts`, `tests/e2e/chat-queue.spec.ts` dan `tests/e2e/fixtures/`. Tes core menggunakan konfigurasi terpisah dari suite unit.

| ID | Kondisi yang disimulasikan | Bukti yang diperiksa | Lapisan |
|---|---|---|---|
| T01 | Pengguna mengedit file saat agen menyiapkan edit | Pemeriksaan ulang menolak penulisan usang | Integrasi file |
| T02 | Undo setelah edit manual atau perubahan pada file baru | Isi manual utuh, konflik terlihat | Integrasi dan UI |
| T03 | Dua agen mengubah jalur sama | Konflik terdeteksi, tidak ada overwrite diam-diam | Integrasi |
| T04 | Semua kandidat gagal pada repo yang memiliki diff pengguna | Tanpa pemenang, index dan file pengguna utuh | Git sementara |
| T05 | Penulisan gagal, ruang habis atau file terkunci | File lama utuh, tidak ada sukses palsu | Simulasi I/O |
| T06 | Crash saat menulis dan restart dua kali | Operasi tidak diterapkan ganda, pemulihan konsisten | Proses uji |
| T07 | Provider terputus di tengah streaming | Teks sebagian diberi status, antrean tidak terkirim dua kali | Server simulasi |
| T08 | Provider memberi 429 berulang | Retry terbatas, jeda dihormati, Stop memutus penantian | Jam dan server simulasi |
| T09 | Konteks penuh saat masih ada pekerjaan | Batasan bertahan atau status terblokir dengan alasan | Unit dan integrasi |
| T10 | Pengguna menekan Stop ketika tool aktif | Efek akhir tercatat, tidak ada tool lanjutan atau event sukses palsu | E2E dan proses |
| T11 | SQLite terkunci lalu dapat diakses lagi | Tidak hang, tidak ada tulisan ganda, alasan terlihat | DB sementara |
| T12 | Repository sintetis 100 ribu LOC | Indexing dapat dibatalkan, hasil akurat dan sumber daya tercatat | Performa |
| T13 | Percakapan 100+ giliran dan pemadatan berulang | Koreksi terbaru tetap berlaku, tampilan tetap responsif | Integrasi dan UI |
| T14 | Workspace mengandung spasi, Unicode dan subfolder | Edit, worktree, verifikasi dan Undo mengenai file yang benar | Windows dan Git |
| T15 | Snapshot melampaui kuota atau format lawas | Perilaku eksplisit, tidak menghapus data yang kepemilikannya tak pasti | Integrasi file |
| T16 | Turnamen sukses tetapi workspace berubah sebelum apply | Perubahan baru terlindungi, hasil tidak diklaim telah diterapkan | Git sementara |

- [ ] Kelompokkan tes cepat per PR dan tes panjang terjadwal. Buat direktori sementara unik per kasus. Bersihkan hanya sumber daya yang dibuat kasus itu. Pastikan proses dan timer ditutup saat tes gagal.
- [ ] Pisahkan tes besar di `tests/eval/feature-fixtures.test.ts`, `additional-fixtures.test.ts`, `structural-fixtures.test.ts` dan `test-writing-fixtures.test.ts` per ID atau kelompok kecil. Catat durasi setup dan perintah anak. Gunakan batas waktu berdasarkan pengukuran.
- [ ] Pertahankan semua pemeriksaan negatif, termasuk mutant test. Hindari sleep tetap bila bisa menunggu event. Jangan menghapus assertion, melewati kasus atau menyembunyikan kegagalan awal di balik retry.
- [ ] Jalankan ulang skenario sensitif setidaknya tiga kali pada konfigurasi pekerja normal dan terbatas. Simpan nama kasus, durasi, alasan gagal dan perbedaan lingkungan. Kaitkan setiap T01–T16 dengan file tes atau prosedur manual yang dapat diulang.

**Kriteria selesai.** Setiap kasus yang berlaku lulus dengan bukti. Kasus terblokir tetap terbuka dengan alasan yang jelas. Kelulusan alur chat simulasi tidak dihitung sebagai kelulusan T01–T16.

### Prompt 10

```text
Target Antigravity untuk 10 — Gemini Helium Extra (gemini-helium-xhigh).
Kerjakan hanya tahap ini. Ikuti aturan pemilihan model di Prompt utama.
Implementasikan matriks T01–T16 pada bagian 10 roadmap Bitter AI. Prioritaskan T01–T06,
T15 dan T16 bersama perbaikan P0. Gunakan fixture lokal, DB sementara, jam simulasi
dan proses anak yang hanya dimiliki tes. Pecah empat fixture besar yang sensitif
timeout dengan mempertahankan setiap assertion. Laporkan ID, lokasi tes, hasil awal,
hasil pengulangan dan skenario yang masih membutuhkan perangkat atau waktu tambahan.
(kalau ada pertanyaan tanyakaan saja)
```

## 11 Antarmuka

**P3 · Tujuan** — Pertahankan susunan tiga panel yang sudah dikenal. Permudah pengguna baru memulai tugas dan melihat apa yang perlu ditinjau.

**Mulai dari** `components/app/workspace-shell.tsx`, `components/app/sidebar.tsx`, `components/app/shell/shell-sidebar.tsx`, `components/app/chat/`, `components/app/settings/` dan `components/app/overview-panel.tsx`.

- [ ] Rekam kondisi awal pada 760 × 520, 1280 × 820 dan layar lebih besar di Windows, dengan skala 100%, 125% dan 150%. Uji tema gelap dan terang. Catat label terpotong, kontrol bertabrakan dan teks sekunder yang sulit dibaca.
- [ ] Perbaiki kontras, ukuran teks kecil, jarak, alignment dan fokus keyboard melalui komponen atau token desain bersama. Bedakan status dengan teks atau ikon, jangan mengandalkan warna saja.
- [ ] Satukan konfigurasi shortcut dengan tampilan label. Pada Windows samakan petunjuk pencarian di sidebar dan header dengan kombinasi yang benar-benar berfungsi, termasuk setelah pengguna mengganti tombol.
- [ ] Inventarisasi teks bahasa Inggris dan Indonesia, termasuk dialog Undo, kesalahan, tooltip dan toast. Gunakan sumber terjemahan bersama, fallback yang jelas dan istilah yang konsisten. Ikuti pilihan bahasa produk yang sudah ada.
- [ ] Rancang onboarding singkat untuk memilih workspace, memahami cakupan izin, memilih koneksi yang tersedia, mengirim tugas pertama, meninjau diff dan menjalankan verifikasi. Sediakan lewati dan akses ulang. Gunakan contoh lokal tanpa otomatis memakai kuota.
- [ ] Bedakan keadaan kosong, belum dikonfigurasi, tidak ada perubahan, offline dan gagal. Tawarkan satu tindakan utama yang relevan. Jelaskan Auto, Plan, level reasoning dan pengaturan biaya dengan tooltip yang bisa diakses lewat keyboard.
- [ ] Pindahkan pilihan jarang digunakan ke pengaturan lanjutan. Pertahankan Stop, izin, status verifikasi dan tinjauan perubahan tetap terlihat. Bangun identitas Bitter melalui aksen, ikon, hierarki tipografi dan pesan produk yang konsisten.
- [ ] Uji tab order, Enter, Escape, fokus setelah dialog ditutup, label pembaca layar, navigasi tanpa mouse, zoom dan teks panjang. Jangan mencuri fokus pengguna saat streaming.

**Kriteria selesai.** Pengguna baru dapat mengirim tugas simulasi, menemukan diff, memahami status, menghentikan proses dan kembali ke chat dengan keyboard. Lampirkan screenshot sebelum dan sesudah pada ukuran yang sama serta hasil Playwright.

### Prompt 11

```text
Target Antigravity untuk 11 — Gemini Helium High (gemini-helium-high).
Kerjakan hanya tahap ini. Ikuti aturan pemilihan model di Prompt utama.
Kerjakan bagian 11 roadmap Bitter AI dengan mempertahankan layout utama. Reproduksi
masalah label shortcut Windows dan bahasa yang tercampur. Rapikan token visual,
onboarding, empty state, pengaturan lanjutan, tooltip dan akses keyboard. Gunakan
fixture tanpa akun asli. Uji ukuran minimum dan standar, skala layar, kedua tema,
fokus serta teks panjang. Sertakan screenshot yang sebanding dan hasil pengujian UI.
(kalau ada pertanyaan tanyakaan saja)
```

## 12 Aktivitas agent

**P3 · Bergantung pada 03.** Panel menunjukkan tindakan yang tercatat, perubahan, bukti verifikasi dan kontrol yang dapat dipakai pengguna.

**Mulai dari** `lib/chat/sse-emitter.ts`, `lib/chat/turn-progress.ts`, `components/app/shell/read-chat-event-stream.ts`, `components/app/shell/chat-stream-progress.ts`, `components/app/shell/use-stop-chat-stream.ts` dan `components/app/overview/`.

### Contoh tampilan dengan data fiktif

```text
Memperbaiki sesi login                         Berjalan
✓ Analisis selesai
✓ 3 file diubah
● Menjalankan verifikasi
○ Menunggu tinjauan perubahan

Perubahan       +84 / −27         Tes            21 lulus, 1 gagal
Token           18.400            Biaya          Belum tersedia
Waktu           1 menit 24 detik          Model aktual   Model uji lokal

[ Tinjau diff ]   [ Lihat hasil tes ]   [ Hentikan ]
```

- [ ] Kaitkan event tindakan dengan ID run, giliran, langkah, urutan, waktu dan status. Tampilkan operasi nyata dan ringkasan hasil yang dapat diverifikasi. Jangan menampilkan rahasia, instruksi internal, atau penalaran privat.
- [ ] Gunakan patch yang benar-benar diterapkan untuk jumlah file dan baris. Bedakan perubahan yang diusulkan, diterapkan, gagal, dibatalkan atau dipulihkan. Untuk file biner tampilkan jumlah file tanpa mengarang jumlah baris.
- [ ] Ambil jumlah tes dari hasil yang bisa dipercaya. Bedakan belum berjalan, dilewati, gagal dan lulus. Jangan membuat persentase progres jika jumlah langkah belum diketahui.
- [ ] Tampilkan durasi, model aktual dan fallback, token, biaya yang diketahui atau estimasi berlabel dengan dasar tarifnya. Tampilkan “Belum tersedia” bila data hilang.
- [ ] Pastikan operasi Stop berubah menjadi “Sedang menghentikan” lalu status final sesuai bukti. Uji klik ganda, koneksi terputus, event duplikat, urutan terbalik, reload, pindah percakapan, antrean dan sub-agent paralel.
- [ ] Sediakan akses langsung ke diff, detail tes dan konflik. Pastikan run lain tidak mengubah panel percakapan aktif.

**Kriteria selesai.** Untuk skenario 03, status UI cocok dengan riwayat dan hasil pemeriksaan file, termasuk setelah reload. Angka fiktif hanya muncul di fixture.

### Prompt 12

```text
Target Antigravity untuk 12 — Gemini Helium Extra (gemini-helium-xhigh).
Kerjakan hanya tahap ini. Ikuti aturan pemilihan model di Prompt utama.
Kerjakan bagian 12 roadmap Bitter AI setelah kontrak hasil 03 tersedia. Hubungkan
panel aktivitas ke event nyata, diff aktual, hasil tes dan data penggunaan. Tambahkan
akses ke diff, konflik, hasil tes serta Stop. Jangan membuat angka, status atau persen
palsu. Uji event duplikat, pembatalan, reconnect, pindah chat, reload dan dua run
bersamaan. Sertakan contoh tampilan sukses, parsial, gagal dan data belum tersedia.
(kalau ada pertanyaan tanyakaan saja)
```

## 13 Dokumentasi

**P4 · Tujuan** — Pengguna memahami manfaat dan aliran data. Kontributor bisa menjalankan proyek dari clone baru dengan langkah yang sudah dibuktikan.

**Mulai dari** `README.md`, `.env.example`, `docs/ARCHITECTURE.md`, `docs/benchmarks/`, `lib/supabase/`, `scripts/desktop-public-env.mjs` dan `CHANGELOG.md`. Periksa dokumen yang sudah ada agar tidak membuat salinan yang mudah berbeda.

| Dokumen atau artefak | Isi minimum | Cara memeriksa |
|---|---|---|
| README | Manfaat dalam satu kalimat, screenshot aktual, demo bug sampai diff, instalasi, contoh tugas, batasan dan tautan ke evaluasi | Pengguna menemukan unduhan dan langkah pertamanya tanpa membaca arsitektur |
| Setup development | Versi Node minimum yang benar-benar diuji, versi rekomendasi CI, npm, Git, Rust untuk desktop, browser tes, CLI dan SDK | Jalankan di clone bersih. Pisahkan fitur penuh dari mode tanpa `node:sqlite` |
| Konfigurasi | Nama variabel, wajib atau opsional per mode, siapa yang membacanya, contoh dummy dan mana yang boleh tampil di klien | Tidak ada nilai rahasia dalam contoh, screenshot atau bundle |
| Supabase | Skema yang sah, urutan migrasi, hak akses, seed sintetis, konfigurasi auth, cara uji, pemulihan dan batasan lokal | Dari database pengujian kosong, login, buat workspace, chat, baca ulang dan cek isolasi pengguna |
| Arsitektur | Diagram UI → API → engine → tools, penyimpanan, gateway dan provider. Bedakan data lokal dan jarak jauh | Cocokkan tiap panah dengan implementasi |
| Privasi | Kategori data, penerima, tujuan, retensi, ekspor, penghapusan, pilihan mematikan integrasi dan batas kontrol | Cocokkan dengan inventaris 07 dan 08 |
| `CONTRIBUTING.md` | Setup, gaya kode, perintah tes, contoh PR dan cara mereproduksi kegagalan | Kontributor baru dapat menjalankan satu tes dan mengusulkan perbaikan |
| `SECURITY.md` | Versi yang didukung, jalur pelaporan privat yang benar-benar aktif dan data yang aman disertakan | Konfirmasi kanal dengan pemilik sebelum dipublikasikan |
| `LICENSE` | Pilihan pemilik, teks lisensi yang disetujui dan atribusi dependensi distribusi | Jangan menentukan lisensi atau identitas pemegang hak atas asumsi |
| Troubleshooting dan template | Login, port, gateway, SQLite, instalasi, build, error model, template bug, fitur dan PR | Contoh laporan memuat OS, versi, langkah, ekspektasi serta log yang sudah disanitasi |
| Benchmark dan changelog | Versi, perintah, konfigurasi, hasil mentah aman, keterbatasan, perubahan format dan pemulihan | Setiap angka memiliki sumber dan bisa dihitung ulang |

- [ ] Jika skema Supabase resmi belum tersedia, inventarisasi tabel dan operasi dari kode lalu minta sumber skema yang berwenang. Tandai draf migrasi sebagai draf. Hindari menebak aturan akses produksi atau mengubah database aktif.
- [ ] Verifikasi tautan dan screenshot. Gunakan workspace dummy. Demo menampilkan masalah awal, perubahan agen, bukti verifikasi dan Undo. Labeli penggunaan data simulasi.
- [ ] Catat perbedaan mode browser, desktop, CLI dan SDK. Pisahkan pengaturan end user dari kebutuhan pengembang. Jangan menyamakan versi CI dengan versi minimum sebelum diuji.

**Kriteria selesai.** Satu orang atau lingkungan bersih bisa mengulangi setup yang didokumentasikan. Jika login nyata, skema, pilihan lisensi atau kanal pelaporan belum tersedia, tandai apa yang masih menunggu pemilik.

### Prompt 13

```text
Target Antigravity untuk 13 — Gemini Helium Medium (gemini-helium-medium).
Kerjakan hanya tahap ini. Ikuti aturan pemilihan model di Prompt utama.
Kerjakan bagian 13 roadmap Bitter AI. Perbarui dokumentasi dari source dan uji clone
baru. Buat README, demo, arsitektur, setup per mode, panduan environment dan Supabase,
privasi, kontribusi, keamanan, troubleshooting, benchmark dan template GitHub sesuai
kekurangan aktual. Jangan memilih lisensi, mengarang kontak, atau menebak skema produksi.
Gunakan data dummy. Laporkan langkah yang berhasil diulang dan keputusan pemilik yang
masih diperlukan. Jangan memublikasikan apa pun.
(kalau ada pertanyaan tanyakaan saja)
```

## 14 CI dan distribusi

**P4 · Tujuan** — PR mendapat umpan balik cepat dan paket Windows dapat diverifikasi sebelum didistribusikan.

**Mulai dari** [ci.yml](https://github.com/brbrpatapimm/bitter-ai/blob/a4dcb58/.github/workflows/ci.yml), `playwright.config.ts`, `vitest.config.mts`, `vitest.core.config.mts`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `scripts/prepare-tauri-server.mjs` dan `scripts/self-update.ps1`.

| Kapan | Yang dipertahankan atau ditambahkan | Bukti |
|---|---|---|
| Setiap PR dan push | Pertahankan instalasi dari lockfile, lint, Next typegen, TypeScript, unit, build CLI sebelum core dan E2E queue. Tambah regression test P0, build SDK, build produksi serta pemeriksaan Rust yang sesuai prasyarat. | Hasil per job, durasi, kasus gagal dan log bersih |
| Terjadwal atau manual | Fault injection, matriks Windows, repo besar, sesi panjang, stabilitas fixture dan benchmark offline | Tren, perubahan sejak versi acuan, keterbatasan |
| Kandidat rilis | Build native di workspace terisolasi, NSIS, instalasi bersih, peluncuran, pembukaan workspace, streaming fixture, Stop, tutup dan uninstall | Artefak, checksum, hasil smoke test dan pemeriksaan proses |
| Rilis yang disetujui | Sinkronisasi versi, catatan rilis, pemeriksaan isi, penandatanganan bila tersedia, validasi penerbit dan uji pembaruan | Nomor versi, hash final, bukti verifikasi, prosedur pemulihan |

- [ ] Pisahkan job yang menulis `.next` agar build, typegen dan Playwright tidak saling mengganggu. Gunakan workspace build terpisah untuk Tauri karena persiapannya membangun ulang direktori output. Periksa dahulu ketersediaan resource yang dibutuhkan.
- [ ] Tambahkan timeout per job sesuai durasi dan log untuk diagnosis. Pisahkan pengujian berat dari alur cepat. Jangan menandai build yang tidak berjalan sebagai lulus. Jalankan tes E2E simulasi tanpa credential produksi.
- [ ] Batasi hak akses CI sesuai job. Hindari secret pada PR tidak tepercaya. Periksa log, trace, source map, konfigurasi publik, installer dan bundel agar tidak mengandung kredensial atau data workspace. Tetapkan masa simpan artefak pengujian.
- [ ] Uji instalasi dan upgrade pada VM Windows bersih, termasuk penanganan paket rusak, migrasi data lama dan pemulihan jika upgrade terhenti. Pastikan data lama tetap dapat dibuka atau ada cadangan tervalidasi. Uji uninstall sesuai pilihan pengguna.
- [ ] Bedakan checksum untuk integritas dari verifikasi asal penerbit. Verifikasi artefak akhir setelah proses penandatanganan. Jika belum punya sarana signing, catat status sebenarnya dan jangan menyatakan installer sudah ditandatangani.
- [ ] Pisahkan pembuatan artefak dari publikasi. Pengujian API model berbayar harus terpisah dari PR biasa. Jangan menerbitkan rilis dari pekerjaan verifikasi.

**Kriteria selesai.** PR yang sengaja gagal pada tes 01 atau 02 ditolak oleh pemeriksaan. PR normal lolos di lingkungan bersih. Laporan rilis mengidentifikasi commit, paket yang diuji, integritas, instalasi, hasil keluar aplikasi dan batasan.

### Prompt 14

```text
Target Antigravity untuk 14 — Gemini Helium High (gemini-helium-high).
Kerjakan hanya tahap ini. Ikuti aturan pemilihan model di Prompt utama.
Kerjakan bagian 14 roadmap Bitter AI. Pertahankan pemeriksaan yang sudah berfungsi.
Tambahkan cakupan regression test P0, build produksi, SDK, Rust dan pemisahan job
berat. Siapkan build Windows terisolasi serta smoke test install, update, exit dan
uninstall di VM pengujian. Pisahkan pembuatan artefak dari publikasi. Jangan memakai
secret produksi atau menerbitkan rilis. Bedakan konfigurasi yang baru ditulis,
pemeriksaan yang sudah dijalankan dan yang masih menunggu runner.
(kalau ada pertanyaan tanyakaan saja)
```

## Urutan rilis

Nomor di bawah adalah rencana awal untuk baseline v0.15.1. Sesuaikan dengan branch aktif dan proses rilis pemilik. Tidak perlu mengganti nomor versi hanya karena satu checklist selesai.

| Usulan | Fokus | Syarat untuk lanjut |
|---|---|---|
| v0.15.2 | Undo dan turnamen | Dua reproduksi awal serta kontrol positif lulus. Tidak ada perubahan tambahan pada workspace pengguna. |
| v0.16.0 | Keandalan | Hasil 03 konsisten, kegagalan penulisan dan restart aman, cakupan penting 10 lulus. |
| v0.17.0 | Izin dan privasi | Matriks 08, pembatalan dan pembatasan data tervalidasi. |
| v0.18.0 | Evaluasi | Laporan 04 dapat dihitung ulang. Cakupan live dan hasil yang belum tersedia diberi label. |
| v0.19.0 | Efektivitas agent | Keputusan 05–07 berdasarkan perbandingan yang setara, termasuk biaya dan dampak negatif. |
| v0.20.0 | Kinerja | Profil aplikasi terpasang tersedia. Hambatan prioritas sudah diukur kembali. |
| v0.21.0 | UX | Pengguna bisa memulai, memeriksa, menghentikan dan memulihkan tugas melalui UI yang konsisten. |
| v0.22.0 | Distribusi | Setup dari nol, dokumentasi, CI, instalasi dan upgrade dapat diulang. |
| v1.0.0 | Stabilitas | Tidak ada masalah P0 terbuka. Bukti, risiko tersisa, batas dukungan dan rencana pemulihan ditinjau pemilik. |

**Tunda selama stabilisasi.** Provider tambahan, jenis sub-agent baru, perluasan orkestrasi multi-agent, lapisan memori baru, otomasi browser tambahan, marketplace extension, aplikasi mobile, port macOS/Linux, desain ulang total, penulisan ulang backend ke Rust dan refactor hanya untuk mengejar jumlah baris. Buka kembali usulan bila ada masalah pengguna yang jelas, biaya yang dapat diperkirakan dan pengujian yang menunjukkan manfaatnya.

## Perintah tes

Jalankan dari root repository di PowerShell. Perintah berikut sesuai dengan versi saat review. Periksa `package.json` dan CI pada commit aktif. Gunakan checkout khusus tes untuk instalasi bersih karena `npm ci` mengganti isi `node_modules`. Hentikan rangkaian yang saling bergantung bila satu prasyarat gagal.

### Persiapan

```powershell
git status --short --branch
git rev-parse HEAD
node --version
npm --version
git --version
npm ci
npm --prefix packages/cli ci
npm run build:cli
```

### Pengujian terarah

Tempel dua tes dari lampiran terlebih dahulu jika file itu belum ada. Bila namanya sudah digunakan, gabungkan kasus tanpa menimpa pekerjaan lama.

```powershell
npm run test:unit -- tests/bitter-review.test.ts
npm run test:unit -- tests/chat/checkpoints.test.ts
npm test -- tests/core/chat/verification-gate.test.ts
npm run test:optimizer
npm run eval:swebench -- --dry-run
```

Jalankan perintah yang sesuai perubahan. `npm test` memakai konfigurasi core. `npm run test:unit` mengecualikan `tests/core/`. Hasil dry-run hanya tentang kesiapan soal. Untuk menelusuri masalah waktu, bandingkan dengan `npm run test:unit -- --maxWorkers=3` dan pertahankan hasil konfigurasi asli.

### Pengujian integrasi dan build

```powershell
npm run lint
npm exec -- next typegen
npm exec -- tsc --noEmit
npm run test:unit
npm test
npm exec -- playwright install chromium --only-shell
npm run test:e2e
npm run build:sdk
npm run build
```

Instal Chromium hanya bila dibutuhkan. Selesaikan proses E2E sebelum build di checkout yang sama. Periksa konfigurasi lingkungan dan resource desktop sebelum langkah native. Gunakan lingkungan build sementara dengan toolchain Rust dan prasyarat Windows. Uji instalasi hanya di lingkungan yang disiapkan untuk itu.

```powershell
cargo check --locked --manifest-path src-tauri/Cargo.toml
npm run tauri:build
```

### Rencana benchmark langsung

Perintah dry-run dapat dijalankan tanpa memanggil model. Untuk pilot langsung, tulis dulu identitas model dan provider yang diinstruksikan pemilik, endpoint yang diizinkan, batas biaya, dataset yang boleh dikirim dan batas waktu. Verifikasi parameter terhadap `scripts/eval-swebench.ts`. Opsi `--only` pada versi acuan mencocokkan sebagian nama, jadi periksa daftar ID yang terpilih. Gunakan `--model` secara eksplisit agar tidak mengambil model bawaan. Pisahkan keluaran tiap percobaan dan jangan gabungkan `--dry-run` dengan `--live`.

| Langkah | Rencana parameter | Keputusan |
|---|---|---|
| Pilot lokal | `--dry-run --only=SWE-04,SWE-07` | Cek lingkungan dan alasan gagal sebelum perbaikan. |
| Pilot langsung setelah persetujuan | `--live`, `--only=SWE-04,SWE-07`, `--repeat=1`, `--model=<id>`, `--url=<endpoint>`, `--output=<file-pilot>` | Cocokkan biaya dan model aktual. Jika tidak diketahui, jangan lanjut ke skala penuh. |
| Dataset penuh dalam anggaran | `--live`, `--repeat=3`, model serta endpoint yang sama, file hasil baru, tanpa filter `--only` | Hitung semua percobaan, termasuk gagal dan timeout. Laporkan percobaan yang belum dijalankan. |

Parameter ini tidak membatasi biaya dengan sendirinya. Siapkan batas pada provider atau pengendali lokal sebelum menjalankan batch berbayar.

## Tes reproduksi

**Lokasi usulan** — `tests/bitter-review.test.ts`. Dua tes ini sudah gagal pada baseline `a4dcb58` sesuai masalah yang ditinjau. Keduanya menggunakan data sementara dan kandidat simulasi. Tes pertama memanggil API pencatatan lama lalu menyimulasikan dua penulisan. Tambahkan tes integrasi yang merekam hasil akhir agen ketika mekanisme baru tersedia. Tes kedua menggabungkan dua kondisi yang masing-masing perlu tes terpisah di 02.

```ts
// Simpan di tests/bitter-review.test.ts, jalankan npm run test:unit -- tests/bitter-review.test.ts
// Kedua tes menguji perilaku yang diharapkan dan gagal di a4dcb58.
import { test, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { ensureTurnCheckpoint, recordFileCheckpointSnapshot, rollbackConversationCheckpoints } from "@/lib/checkpoints";
import { runGitWorktreeTournament } from "@/lib/tournament/runner";

test("Undo preserves a later manual edit", async ({ onTestFinished }) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-undo-review-"));
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, "workspace");
  fs.mkdirSync(cwd);
  const targetPath = path.join(cwd, "note.txt");
  const baseDataDir = path.join(root, "state");
  const owner = { conversationId: "chat-a", userMessageId: "message-a" };
  const cp = { cwd, baseDataDir, checkpointId: "cp_chat_a", owner };
  fs.writeFileSync(targetPath, "original");
  await ensureTurnCheckpoint(cp);
  const snapshot = await recordFileCheckpointSnapshot({ ...cp, targetPath });
  expect(snapshot.recorded).toBe(true);
  fs.writeFileSync(targetPath, "agent");
  fs.writeFileSync(targetPath, "manual edit");
  await rollbackConversationCheckpoints({
    cwd, baseDataDir, conversationId: owner.conversationId,
    removedMessageIds: new Set([owner.userMessageId]), keptMessageIds: new Set<string>(),
  });
  expect(fs.readFileSync(targetPath, "utf8")).toBe("manual edit");
});

test("failed candidates cannot claim an existing user diff", async ({ onTestFinished }) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-winner-review-"));
  onTestFinished(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  const file = path.join(cwd, "note.txt");
  fs.writeFileSync(file, "original");
  fs.writeFileSync(path.join(cwd, "basic.test.js"), "require('node:assert').equal(2+2,4)");
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=Review", "-c", "user.email=test@example.invalid", "commit", "-qm", "base");
  fs.writeFileSync(file, "uncommitted user change");
  const result = await runGitWorktreeTournament({
    cwd, problem: "do nothing", verifyCommand: "node --test", applyWinner: false,
    liveModels: [], primaryModelChain: ["mock1", "mock2"], signal: new AbortController().signal,
    enableCrossSynthesis: false, candidateRunner: async () => ({ status: "failed", summary: "No edits" }),
  });
  expect(result.candidates).toHaveLength(2);
  expect(result.candidates.every(c => c.status === "failed" && c.verifyPassed)).toBe(true);
  expect(result.ok, result.winnerReason).toBe(false);
  expect(result.winnerIndex).toBeNull();
}, 90000);
```

## Catatan hasil

Salin satu blok per bagian atau per perubahan. Simpan bukti yang telah disanitasi. Hapus nilai token, email nyata, isi kode privat dan jalur pengguna dari lampiran yang akan dibagikan.

```markdown
### Bagian NN — Judul
- Status pekerjaan — belum mulai / berjalan / terblokir / selesai
- Commit acuan dan lingkungan —
- Masalah yang berhasil direproduksi —
- Kondisi yang sudah benar sebelum perubahan —
- Perubahan dan alasan per file —
- Perintah yang benar-benar dijalankan —
- Hasil sebelum → sesudah, termasuk pengulangan —
- Kontrol positif dan negatif —
- Bukti berupa log, screenshot atau laporan —
- Yang belum diuji dan penyebabnya —
- Risiko tersisa dan cara memulihkan versi sebelumnya —
- Keputusan pemilik yang masih dibutuhkan —
- Langkah berikutnya —
```

## Pemeriksaan akhir

- [ ] Semua pekerjaan 01–14 punya hasil, tautan bukti atau alasan penundaan. Kasus T01–T16 dapat ditelusuri.
- [ ] Kedua reproduksi awal lulus bersama kontrol positif. Tidak ada tes yang dibuat hijau dengan menonaktifkan fitur.
- [ ] Tidak ada edit pengguna yang hilang di skenario uji. Tidak ada pemenang tanpa patch sah. Status akhir konsisten lintas UI, penyimpanan dan alur otomatis.
- [ ] Pengukuran lokal, simulasi, model langsung dan native desktop dipisahkan. Target usulan tidak disajikan sebagai hasil aktual.
- [ ] Tidak ada credential, isi workspace privat, database pengguna, hasil build sementara atau log mentah sensitif dalam perubahan yang akan dibagikan.
- [ ] Perubahan dapat dibatalkan tanpa menghapus pekerjaan lain. Kompatibilitas format lama, migrasi dan pemulihan sudah diuji.
- [ ] Periksa `git diff --stat`, `git diff --check`, `git diff --cached --check` dan `git status --short`. Tinjau juga file baru yang belum dilacak.
- [ ] Jika satu P0 belum terselesaikan, tahan rekomendasi rilis stabil dan sebutkan langkah terkecil yang masih diperlukan.

### Prompt verifikasi akhir

```text
Target Antigravity untuk FINAL — Gemini Neon Extra (gemini-4-neon-xhigh).
Kerjakan hanya tahap ini. Ikuti aturan pemilihan model di Prompt utama.
Tinjau hasil implementasi BITTER-AI-ROADMAP.md dari awal dengan membaca perubahan
aktual dan menjalankan pemeriksaan yang relevan. Periksa 01–14 dan T01–T16. Jangan
mengandalkan tanda centang atau laporan agen sebelumnya. Periksa positif palsu,
fungsi normal yang ikut rusak, pemulihan data lama dan status akhir yang menyesatkan.
Buat tabel ID, bukti, hasil aktual, risiko dan tindak lanjut. Pisahkan yang lulus,
gagal, belum diuji dan terblokir. Beri rekomendasi rilis atau tunda beserta alasan
dan masalah paling penting. Jangan mengubah atau memublikasikan rilis dalam tahap audit.
(kalau ada pertanyaan tanyakaan saja)
```
