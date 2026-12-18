# Simple LocalShare

Kirim file dari iPhone ke PC melalui jaringan lokal langsung dari browser.

- [Situs produksi](https://share.bintangxd.my.id)
- [Preview dengan transfer multipart dan indikator kecepatan](https://simple-localshare-pts57l60l-bintangxd112s-projects.vercel.app)

## Cara pakai

1. Sambungkan iPhone dan PC ke jaringan lokal yang sama. Buka URL yang sama di kedua perangkat. Koneksi internet diperlukan untuk memuat halaman dan menukar data pairing.
2. Di iPhone, pilih **Kirim dari iPhone**. Kode delapan karakter berlaku selama tiga menit.
3. Di PC, pilih **Terima di PC**, masukkan kode dari iPhone, lalu klik **Hubungkan**.
4. Setelah status **Terhubung** muncul, pilih file di iPhone dan klik **Kirim file**. Klik **Unduh** di PC setelah file diterima.

Jika koneksi lokal gagal, pastikan kedua tab tetap terbuka, gunakan jaringan yang mengizinkan komunikasi antarperangkat, dan izinkan akses jaringan lokal jika browser memintanya. Jaringan Wi-Fi tamu sering mengisolasi perangkat.

## Fitur di branch main dan preview

- Satu kode pairing, status koneksi per tahap, dan tombol **Coba lagi**.
- File di atas 500 MB (500.000.000 byte) dikirim dalam beberapa bagian. Browser PC merakit bagian tersebut menjadi satu unduhan dengan nama file asli.
- Indikator upload di iPhone dan download di PC selama transfer.

Perakitan menggunakan memori browser PC. File besar memerlukan memori yang cukup, dan transfer yang terputus harus dimulai ulang. Perakitan multipart telah diuji dengan simulasi dan hasilnya identik byte demi byte. Transfer file besar melalui Safari di iPhone fisik ke PC masih perlu diuji.

## Arsitektur

| Berkas | Fungsi |
| --- | --- |
| `index.html`, `style.css` | Tampilan aplikasi statis yang dihosting di Vercel |
| `app.js` | Pairing, kanal data WebRTC, pengiriman bagian file, serta perakitan di PC |
| `signaling/worker.js` | Cloudflare Worker dan Durable Object untuk menukar offer dan answer sementara |
| `vercel.json` | Konfigurasi Vercel dengan deploy otomatis dari `main` dinonaktifkan |

Cloudflare menangani data pairing. Isi file melewati kanal data WebRTC langsung antarperangkat di jaringan lokal. Aplikasi menggunakan kandidat host dan tidak menyediakan relay.

## Pengembangan dan pengujian

Untuk memeriksa tampilan dari root repo, jalankan `python3 -m http.server 8000`, lalu buka `http://localhost:8000`. Untuk menguji pairing, gunakan deployment HTTPS yang origin-nya terdaftar di `allowedOrigins` pada Worker. Jika memakai Worker sendiri, arahkan `signalingUrl` di `app.js` ke URL Worker tersebut dan siapkan binding Durable Object `ROOMS` untuk kelas `PairingRoom`.

Sebelum promosi ke produksi, uji di iPhone dan PC pada jaringan yang sama dengan file di bawah, tepat pada, dan di atas 500 MB. Bandingkan hash SHA-256 file asli dan unduhan untuk memastikan isinya identik.
