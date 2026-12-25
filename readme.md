# Yorum Akışı – YouTube için

YouTube'da bir yoruma cevap geldiğinde *"Bundan önce ne yazmıştık?"* diye geriye dönüp bakmak neredeyse imkansızdır. Onlarca kapalı **"Daha fazla yanıt göster"** butonu, sayfa zıplamaları ve kaybolan diyalog silsileleri yüzünden tartışmayı takip etmek işkenceye döner.

**Yorum Akışı – YouTube için**, bu sorunu çözmek için geliştirilmiş hafif ve açık kaynaklı bir Chrome eklentisidir.

## Özellikler

- **Kapalı Yanıtları Tek Tıkla Çeker:** Sayfayı kaydırmadan ve zıplatmadan tüm kapalı yanıtları arka planda sessizce toplar.
- **Sadece Silsilem Modu:** Kendi `@kullaniciadi` bilginizi kaydedin; yüzlerce yanıt arasından sadece sizin yazdıklarınızı, sizi etiketleyenleri ve cevap verdiğiniz kişilerin mesajlarını süzsün.
- **Bu Videodaki Yorumlarım Tarayıcısı:** Hem normal videolarda hem de **YouTube Shorts**'ta, yorumları tek tek açmadan kendi yorumlarınızı ve alt yanıtlarınızı arka planda tarayıp listeler.
- **Ortalanmış Okuma Penceresi & Önbellek:** Uzun metinleri ekranın ortasında ferah bir arayüzde okumanızı sağlar; aynı videoda pencereyi kapatıp açtığınızda verileri önbellekten anında getirir.
- **API Anahtarı / Kota Yok:** Tamamen tarayıcınızda lokal olarak çalışır, hiçbir veriyi dışarıya göndermez.

## Kurulum (Chrome / Brave / Edge)

1. Bu repoyu bilgisayarınıza indirin (`Code` -> `Download ZIP` veya `git clone`).
2. Tarayıcınızda `chrome://extensions` adresine gidin.
3. Sağ üstten **Geliştirici modu (Developer mode)** seçeneğini aktif edin.
4. Sol üstten **Paketlenmemiş öğe yükle (Load unpacked)** butonuna tıklayıp indirdiğiniz klasörü seçin.
5. Herhangi bir YouTube videosunu veya Shorts'u açın. Sağ alttaki **Benim Yorumlarım** butonunu veya her yorumun yanındaki **Akışı Aç** butonunu kullanabilirsiniz.

## Katkıda Bulunma

Hata bildirimleri, yeni özellik önerileri ve Pull Request'ler her zaman memnuniyetle karşılanır.

## Gizlilik

Ayrıntılar için [Gizlilik Politikası](PRIVACY.md) sayfasına bakın.

## Mağaza Paketi

Değişiklikler commit edildikten sonra paketi oluşturmak için:

```bash
mkdir -p dist
git archive --format=zip -o dist/yorum-akisi.zip HEAD manifest.json content.js styles.css icons
```

Yeni sürümlerde önce `manifest.json` içindeki `version` değerini artırın. Başvuru metinleri ve görseller `store/` klasöründedir.

## Lisans

[MIT](LICENSE)
